/* ============================================================
   Facture+ — logique de l'application
   Structure du fichier :
     1. L'état (les données)
     2. Le stockage local (le « magasin »)
     3. Le rendu (afficher l'état à l'écran)
     4. Les événements (réagir à l'utilisateur)
     5. Les exports (PDF / JPEG)
     6. La synchronisation avec le serveur
     7. La connexion, le compte, la migration
     8. Le démarrage + le service worker

   Hors ligne d'abord : le stockage local est la source de l'app.
   La synchro pousse les modifications et tire celles des autres
   appareils de la compagnie dès qu'il y a du réseau
   (doc/architecture.md §8).
   ============================================================ */

Session.configurer({
  application: 'facturation',
  prefixe: 'facture-plus.',
  appVersion: '2.0.0',
  nomApp: 'Facture+'
});

// -----------------------------------------------------------
// 1. L'ÉTAT
// Un seul objet contient TOUTES les données affichées : la
// facture ouverte + le profil émetteur de la compagnie.
// Règle d'or : on modifie l'état, puis on appelle rendre().
// -----------------------------------------------------------
let facture = {
  logo: '',            // image du logo encodée en texte (data URL), ou '' si aucun
  emetteurNom: '',
  emetteurInfos: '',
  noTps: '',           // numéro d'inscription TPS
  noTvq: '',           // numéro d'inscription TVQ
  clientNom: '',
  clientInfos: '',
  numero: 'F-0001',
  date: aujourdhui(),  // format AAAA-MM-JJ
  tps: 5,
  tvq: 9.975,
  notes: '',
  lignes: [
    { description: '', quantite: 1, prix: 0 }
  ]
};

/** Identifiant de la facture ouverte. Absente du magasin = brouillon pas encore modifié. */
let idCourant = null;

/** Champs du profil émetteur (partagé par la compagnie), pas de la facture. */
const CHAMPS_EMETTEUR = new Set(['logo', 'emetteurNom', 'emetteurInfos', 'noTps', 'noTvq']);
/** Champs de la facture qui deviennent aussi les valeurs proposées à la suivante. */
const CHAMPS_PROPOSES = new Set(['tps', 'tvq', 'notes']);

// Petit raccourci pour document.querySelector
const $ = (sel) => document.querySelector(sel);

// Formate un nombre en devise canadienne-française : 1 234,56 $
const argent = (n) =>
  new Intl.NumberFormat('fr-CA', { style: 'currency', currency: 'CAD' }).format(n || 0);

/** Date du jour (locale, pas UTC) au format AAAA-MM-JJ. */
function aujourdhui() {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}


// -----------------------------------------------------------
// 2. LE STOCKAGE LOCAL
// Clés (préfixe « facture-plus. ») :
//   emetteur      profil émetteur de la compagnie
//   f.<id>        une facture
//   curseur       révision du dernier tirage
//   courante      id de la facture ouverte
//   proprietaire  tenantId de la compagnie à qui appartiennent les données
// Marques sur un élément : aEnvoyer (à pousser), version (compteur
// local), refus (message du serveur : n'est plus renvoyé tant qu'on
// ne l'a pas modifié), supprime (suppression à pousser), adopte
// (profil d'avant la connexion : le profil du serveur l'emporte).
// -----------------------------------------------------------
const PREFIXE = 'facture-plus.';

const magasin = {
  emetteur: null,
  factures: {}
};

let stockagePleinSignale = false;

function lireLocal(nom) {
  try { return JSON.parse(localStorage.getItem(PREFIXE + nom)); } catch (e) { return null; }
}

function ecrireLocal(nom, valeur) {
  try {
    if (valeur === null || valeur === undefined) localStorage.removeItem(PREFIXE + nom);
    else localStorage.setItem(PREFIXE + nom, JSON.stringify(valeur));
  } catch (e) {
    console.warn('Stockage local :', e);
    if (!stockagePleinSignale) {
      stockagePleinSignale = true;
      alert('La mémoire de l’appareil est pleine : la dernière modification n’a pas pu être enregistrée.\n\nRetirez le logo ou supprimez d’anciennes factures.');
    }
  }
}

function chargerMagasin() {
  magasin.emetteur = lireLocal('emetteur');
  magasin.factures = {};
  for (let i = 0; i < localStorage.length; i++) {
    const cle = localStorage.key(i);
    if (!cle || !cle.startsWith(PREFIXE + 'f.')) continue;
    const f = lireLocal(cle.slice(PREFIXE.length));
    if (f && f.id) magasin.factures[f.id] = f;
  }
}

function enregistrerFactureLocale(f) {
  magasin.factures[f.id] = f;
  ecrireLocal('f.' + f.id, f);
}

function retirerFactureLocale(id) {
  delete magasin.factures[id];
  ecrireLocal('f.' + id, null);
}

function enregistrerEmetteurLocal(e) {
  magasin.emetteur = e;
  ecrireLocal('emetteur', e);
}

/** Efface les données synchronisées (déconnexion, autre compagnie). Garde session et appareil. */
function effacerDonneesLocales() {
  const cles = [];
  for (let i = 0; i < localStorage.length; i++) {
    const cle = localStorage.key(i);
    if (cle && cle.startsWith(PREFIXE + 'f.')) cles.push(cle);
  }
  cles.forEach((cle) => localStorage.removeItem(cle));
  ['emetteur', 'curseur', 'courante', 'proprietaire'].forEach((nom) => localStorage.removeItem(PREFIXE + nom));
  magasin.emetteur = null;
  magasin.factures = {};
}

function profilVide() {
  return { logo: '', nom: '', infos: '', noTps: '', noTvq: '', tps: 5, tvq: 9.975, notes: '', revision: 0, version: 0 };
}

/** Le profil émetteur local, ou un profil vide. */
function profil() {
  return magasin.emetteur || profilVide();
}

/** Factures visibles (sans celles dont la suppression attend d'être envoyée). */
function facturesVivantes() {
  return Object.values(magasin.factures).filter((f) => !f.supprime);
}

/** Nombre d'éléments à envoyer (hors refus). */
function enAttente() {
  const e = magasin.emetteur;
  const profil = e && e.aEnvoyer && !e.refus && !e.adopte ? 1 : 0;
  return profil + Object.values(magasin.factures).filter((f) => f.aEnvoyer && !f.refus).length;
}

/** Nombre d'éléments refusés par le serveur (numéro déjà pris…). */
function refusEnCours() {
  const e = magasin.emetteur;
  return (e && e.refus ? 1 : 0) + Object.values(magasin.factures).filter((f) => f.refus).length;
}

/** Compare deux objets sur une liste de clés (valeurs JSON). */
function memesDonnees(a, b, cles) {
  return cles.every((c) => JSON.stringify(a[c]) === JSON.stringify(b[c]));
}

const CLES_PROFIL = ['logo', 'nom', 'infos', 'noTps', 'noTvq', 'tps', 'tvq', 'notes'];
const CLES_FACTURE = ['numero', 'date', 'clientNom', 'clientInfos', 'tps', 'tvq', 'notes', 'lignes', 'emetteur'];


// -----------------------------------------------------------
// 3. LE RENDU
// -----------------------------------------------------------

/** Arrondi au cent, demi-cent vers le haut (comme l'API : MidpointRounding.AwayFromZero). */
function auCent(n) {
  return Math.sign(n) * Math.round(Math.abs(n) * 100 + 1e-6) / 100;
}

/**
 * Calcule les totaux. Fonction pure : elle ne modifie rien.
 * Sous-total au cent, chaque taxe au cent : la même règle que le serveur.
 */
function calculer(f = facture) {
  const sousTotal = auCent(f.lignes.reduce(
    (somme, l) => somme + (Number(l.quantite) || 0) * (Number(l.prix) || 0),
    0
  ));
  const mtTps = auCent(sousTotal * (Number(f.tps) || 0) / 100);
  const mtTvq = auCent(sousTotal * (Number(f.tvq) || 0) / 100);
  return { sousTotal, mtTps, mtTvq, total: auCent(sousTotal + mtTps + mtTvq) };
}

/** Ajuste la hauteur d'un textarea à son contenu. */
function ajusterHauteur(textarea) {
  textarea.style.height = 'auto';
  textarea.style.height = textarea.scrollHeight + 'px';
}

/** Redessine les champs de lignes dans le formulaire. */
function rendreFormulaireLignes() {
  const conteneur = $('#lignes');
  conteneur.innerHTML = ''; // on vide, puis on reconstruit

  facture.lignes.forEach((ligne, index) => {
    const div = document.createElement('div');
    div.className = 'ligne';
    // La description est un <textarea> : texte libre sur plusieurs lignes.
    div.innerHTML = `
      <textarea rows="1" placeholder="Description" enterkeyhint="next" data-ligne="${index}" data-prop="description"></textarea>
      <input type="number" placeholder="Qté"  step="0.01" enterkeyhint="next" data-ligne="${index}" data-prop="quantite">
      <input type="number" placeholder="Prix" step="0.01" enterkeyhint="next" data-ligne="${index}" data-prop="prix">
      <button class="supprimer" type="button" data-supprimer="${index}" title="Supprimer">&times;</button>
    `;
    // On assigne les valeurs en JS (et non dans le HTML) pour éviter
    // tout problème de caractères spéciaux dans le texte saisi.
    const desc = div.querySelector('[data-prop="description"]');
    desc.value = ligne.description;
    div.querySelector('[data-prop="quantite"]').value = ligne.quantite;
    div.querySelector('[data-prop="prix"]').value = ligne.prix;

    conteneur.appendChild(div);
    ajusterHauteur(desc); // après insertion : scrollHeight est alors mesurable
  });
}

/** Affiche une date AAAA-MM-JJ à la québécoise. */
function dateLisible(date) {
  return date ? new Date(date + 'T00:00:00').toLocaleDateString('fr-CA') : '—';
}

/** Met à jour l'aperçu de la facture (colonne de droite). */
function rendreApercu() {
  const t = calculer();

  // Logo : on l'affiche seulement s'il y en a un
  const logo = $('#p-logo');
  logo.hidden = !facture.logo;
  if (facture.logo) logo.src = facture.logo;

  $('#p-numero').textContent = facture.numero || '—';
  $('#p-date').textContent = dateLisible(facture.date);

  $('#p-emetteurNom').textContent = facture.emetteurNom || '—';
  $('#p-emetteurInfos').textContent = facture.emetteurInfos;

  // Numéros de taxes : on ne montre que ceux qui sont remplis
  $('#p-nosTaxes').textContent = [
    facture.noTps && `TPS : ${facture.noTps}`,
    facture.noTvq && `TVQ : ${facture.noTvq}`
  ].filter(Boolean).join('\n');

  $('#p-clientNom').textContent = facture.clientNom || '—';
  $('#p-clientInfos').textContent = facture.clientInfos;

  // Les lignes du tableau. On construit les cellules avec textContent :
  // aucune chaîne saisie n'est interprétée comme du HTML.
  const corps = $('#p-lignes');
  corps.textContent = '';

  facture.lignes.forEach((l) => {
    const total = (Number(l.quantite) || 0) * (Number(l.prix) || 0);
    const tr = document.createElement('tr');

    [
      [l.description || '—', ''],
      [String(Number(l.quantite) || 0), 'num'],
      [argent(l.prix), 'num'],
      [argent(total), 'num']
    ].forEach(([texte, classe]) => {
      const td = document.createElement('td');
      td.className = classe;
      td.textContent = texte; // les retours à la ligne sont rendus par white-space: pre-line
      tr.appendChild(td);
    });

    corps.appendChild(tr);
  });

  $('#p-labelTps').textContent = `TPS (${facture.tps || 0} %)`;
  $('#p-labelTvq').textContent = `TVQ (${facture.tvq || 0} %)`;
  $('#p-sousTotal').textContent = argent(t.sousTotal);
  $('#p-mtTps').textContent = argent(t.mtTps);
  $('#p-mtTvq').textContent = argent(t.mtTvq);
  $('#p-total').textContent = argent(t.total);
  $('#p-notes').textContent = facture.notes;
}

/** Bandeau au-dessus du formulaire : refus du serveur pour cette facture ou le profil. */
function rendreBandeau() {
  const messages = [];
  const f = magasin.factures[idCourant];
  if (f && f.refus) messages.push(f.refus + (f.conflit ? ' Changez le numéro pour pouvoir l’envoyer.' : ''));
  const e = magasin.emetteur;
  if (e && e.refus) messages.push('Profil émetteur : ' + e.refus);

  const bandeau = $('#bandeau-refus');
  bandeau.hidden = messages.length === 0;
  bandeau.textContent = messages.join('\n');
}

/**
 * Rendu complet + sauvegarde. `champ` : le champ que l'utilisateur
 * vient de modifier (sert à savoir quoi enregistrer).
 */
function rendre(champ) {
  rendreApercu();
  sauvegarder(champ);
}

/** Remplit les champs du formulaire avec l'état. */
function remplirFormulaire() {
  document.querySelectorAll('[data-field]').forEach((el) => {
    el.value = facture[el.dataset.field] ?? '';
  });
}

/** Redessine tout l'éditeur à partir de l'état (sans rien enregistrer). */
function rendreEditeur() {
  remplirFormulaire();
  rendreLogoFormulaire();
  rendreFormulaireLignes();
  rendreApercu();
  rendreBandeau();
}

// --- Liste « Mes factures » ---

function estVueListe() {
  return !$('#vue-liste').hidden;
}

function afficherListe() {
  $('#vue-liste').hidden = false;
  $('#vue-facture').hidden = true;
  $('#btn-liste').textContent = 'Retour à la facture';
  rendreListe();
  window.scrollTo(0, 0);
}

function afficherEditeur() {
  $('#vue-liste').hidden = true;
  $('#vue-facture').hidden = false;
  $('#btn-liste').textContent = 'Mes factures';
}

/** Tri : date la plus récente d'abord, puis numéro décroissant. */
function comparerFactures(a, b) {
  return String(b.date || '').localeCompare(String(a.date || ''))
    || String(b.numero || '').localeCompare(String(a.numero || ''), 'fr-CA', { numeric: true });
}

function rendreListe() {
  if (!estVueListe()) return;

  const liste = $('#liste-factures');
  liste.textContent = '';
  const factures = facturesVivantes().sort(comparerFactures);
  $('#liste-vide').hidden = factures.length > 0;

  factures.forEach((f) => {
    const li = document.createElement('li');
    li.className = 'fiche' + (f.id === idCourant ? ' courante' : '');

    const ouvrir = document.createElement('button');
    ouvrir.type = 'button';
    ouvrir.className = 'fiche-ouvrir';
    ouvrir.dataset.ouvrir = f.id;
    ouvrir.title = 'Ouvrir';

    const haut = document.createElement('span');
    haut.className = 'fiche-haut';
    const numero = document.createElement('span');
    numero.className = 'fiche-numero';
    numero.textContent = f.numero || '—';
    haut.appendChild(numero);

    if (f.refus) haut.appendChild(badge(f.conflit ? 'Conflit' : 'Refusée', 'conflit'));
    else if (f.aEnvoyer) haut.appendChild(badge('En attente', 'attente'));

    const total = document.createElement('span');
    total.className = 'fiche-total';
    total.textContent = argent(calculer(f).total);
    haut.appendChild(total);

    const bas = document.createElement('span');
    bas.className = 'fiche-bas';
    const client = document.createElement('span');
    client.className = 'fiche-client';
    client.textContent = f.clientNom || 'Client non précisé';
    const date = document.createElement('span');
    date.className = 'fiche-date';
    date.textContent = dateLisible(f.date);
    bas.append(client, date);

    ouvrir.append(haut, bas);

    const supprimer = document.createElement('button');
    supprimer.type = 'button';
    supprimer.className = 'supprimer';
    supprimer.dataset.supprimerFacture = f.id;
    supprimer.title = 'Supprimer';
    supprimer.setAttribute('aria-label', `Supprimer la facture ${f.numero || ''}`);
    supprimer.innerHTML = '&times;';

    li.append(ouvrir, supprimer);
    liste.appendChild(li);
  });
}

function badge(texte, classe) {
  const span = document.createElement('span');
  span.className = 'badge ' + classe;
  span.textContent = texte;
  return span;
}

// --- Indicateur de synchro ---

let etatSynchro = { enCours: false, erreur: null };

function rendreIndicateur() {
  const bouton = $('#etat-synchro');
  bouton.hidden = !Session.estConnecte();
  if (bouton.hidden) return;

  const n = enAttente();
  let texte;
  let classe;
  if (etatSynchro.enCours) {
    [texte, classe] = ['Synchronisation…', 'en-cours'];
  } else if (refusEnCours() > 0) {
    [texte, classe] = ['Conflit', 'conflit'];
  } else if (!navigator.onLine || etatSynchro.erreur === 'reseau') {
    [texte, classe] = [n ? `Hors ligne — ${n} en attente` : 'Hors ligne', 'hors-ligne'];
  } else if (etatSynchro.erreur === 'session') {
    [texte, classe] = ['Session expirée', 'conflit'];
  } else if (etatSynchro.erreur === 'serveur') {
    [texte, classe] = [n ? `Erreur de synchro — ${n} en attente` : 'Erreur de synchro', 'attente'];
  } else if (n > 0) {
    [texte, classe] = [`${n} en attente`, 'attente'];
  } else {
    [texte, classe] = ['Synchronisé', 'ok'];
  }

  $('#etat-texte').textContent = texte;
  bouton.className = 'etat-synchro ' + classe;
}


// -----------------------------------------------------------
// 4. LES ÉVÉNEMENTS
// -----------------------------------------------------------

// Champs simples : tout élément avec data-field="clé"
document.querySelectorAll('[data-field]').forEach((el) => {
  el.addEventListener('input', () => {
    facture[el.dataset.field] = el.value;
    rendre(el.dataset.field);
  });
});

// Champs de lignes : on écoute le conteneur (délégation d'événements).
// Avantage : ça marche aussi pour les lignes créées plus tard.
$('#lignes').addEventListener('input', (e) => {
  const index = e.target.dataset.ligne;
  if (index === undefined) return;
  facture.lignes[index][e.target.dataset.prop] = e.target.value;
  if (e.target.tagName === 'TEXTAREA') ajusterHauteur(e.target);
  rendre('lignes');
});

$('#lignes').addEventListener('click', (e) => {
  const index = e.target.dataset.supprimer;
  if (index === undefined) return;
  facture.lignes.splice(index, 1);            // retire la ligne
  if (facture.lignes.length === 0) ajouterLigne(false);
  rendreFormulaireLignes();
  rendre('lignes');
});

function ajouterLigne(redessiner = true) {
  facture.lignes.push({ description: '', quantite: 1, prix: 0 });
  if (redessiner) { rendreFormulaireLignes(); rendre('lignes'); }
}

$('#btn-ajouter').addEventListener('click', () => ajouterLigne());

// --- Touche « Entrée » = passer au champ suivant ---
// Sur mobile, le clavier affiche « Suivant » (enterkeyhint) au lieu de « Retour ».
// Exception : les zones de texte multilignes, où Entrée doit rester un saut de ligne.
const CHAMPS_MULTILIGNES = new Set(['emetteurInfos', 'clientInfos', 'notes']);

/** Tous les champs de saisie du formulaire, dans l'ordre du document. */
function champsSaisie() {
  return [...document.querySelectorAll('.panel [data-field], .panel [data-ligne]')];
}

document.addEventListener('keydown', (e) => {
  if (e.key !== 'Enter' || e.shiftKey) return; // Maj+Entrée : saut de ligne forcé

  const champ = e.target;
  const estChamp = champ.dataset.field !== undefined || champ.dataset.ligne !== undefined;
  if (!estChamp || CHAMPS_MULTILIGNES.has(champ.dataset.field)) return;

  e.preventDefault(); // empêche le saut de ligne dans les <textarea>

  const champs = champsSaisie();
  const suivant = champs[champs.indexOf(champ) + 1];
  if (!suivant) { champ.blur(); return; } // dernier champ : on ferme le clavier

  suivant.focus();
  if (suivant.tagName === 'TEXTAREA' || suivant.type === 'text' || suivant.type === 'number') {
    suivant.select();
  }
  suivant.scrollIntoView({ block: 'center', behavior: 'smooth' });
});

// « Nouvelle facture » : la facture en cours reste dans « Mes factures ».
// L'émetteur (logo, coordonnées, numéros de taxes), les taux de taxes
// et les notes sont repris : ils changent rarement. Le numéro proposé
// suit le plus grand numéro connu de la compagnie.
$('#btn-reset').addEventListener('click', () => nouvelleFacture());
$('#btn-liste-nouvelle').addEventListener('click', () => nouvelleFacture());

$('#btn-liste').addEventListener('click', () => {
  if (estVueListe()) afficherEditeur();
  else afficherListe();
});

$('#liste-factures').addEventListener('click', (e) => {
  const cible = e.target.closest('[data-ouvrir], [data-supprimer-facture]');
  if (!cible) return;
  if (cible.dataset.ouvrir) {
    const f = magasin.factures[cible.dataset.ouvrir];
    if (f) { ouvrirFacture(f); afficherEditeur(); window.scrollTo(0, 0); }
  } else {
    supprimerFacture(cible.dataset.supprimerFacture);
  }
});

/** Ouvre une facture (enregistrée ou brouillon) dans l'éditeur, sans rien enregistrer. */
function ouvrirFacture(f) {
  idCourant = f.id;
  ecrireLocal('courante', f.id);
  const p = profil();
  facture = {
    logo: p.logo,
    emetteurNom: p.nom,
    emetteurInfos: p.infos,
    noTps: p.noTps,
    noTvq: p.noTvq,
    clientNom: f.clientNom || '',
    clientInfos: f.clientInfos || '',
    numero: f.numero || '',
    date: f.date || aujourdhui(),
    tps: f.tps,
    tvq: f.tvq,
    notes: f.notes || '',
    lignes: (f.lignes && f.lignes.length ? f.lignes : [{ description: '', quantite: 1, prix: 0 }])
      .map((l) => ({ description: l.description || '', quantite: l.quantite, prix: l.prix }))
  };
  rendreEditeur();
  rendreListe();
}

/** Recopie le profil émetteur dans l'état affiché (après un tirage, par exemple). */
function appliquerProfilALaVue() {
  const p = profil();
  facture.logo = p.logo;
  facture.emetteurNom = p.nom;
  facture.emetteurInfos = p.infos;
  facture.noTps = p.noTps;
  facture.noTvq = p.noTvq;
}

/** Brouillon : il n'entre dans « Mes factures » qu'à la première modification. */
async function nouvelleFacture({ afficher = true } = {}) {
  const p = profil();
  const brouillon = {
    id: Session.uuid(),
    numero: numeroLocalSuivant(),
    date: aujourdhui(),
    clientNom: '',
    clientInfos: '',
    tps: p.tps,
    tvq: p.tvq,
    notes: p.notes,
    lignes: [{ description: '', quantite: 1, prix: 0 }]
  };
  ouvrirFacture(brouillon);
  if (afficher) {
    afficherEditeur();
    window.scrollTo(0, 0);
  }

  // Le serveur connaît peut-être un numéro plus grand (facture d'un collègue pas encore tirée).
  const numeroServeur = await numeroDuServeur();
  if (numeroServeur && idCourant === brouillon.id && !magasin.factures[brouillon.id]
      && facture.numero === brouillon.numero && valeurNumero(numeroServeur) > valeurNumero(brouillon.numero)) {
    facture.numero = numeroServeur;
    remplirFormulaire();
    rendreApercu();
  }
}

function supprimerFacture(id) {
  const f = magasin.factures[id];
  if (!f) return;
  if (!confirm(`Supprimer la facture ${f.numero || ''} ?\n\nElle disparaîtra aussi des autres appareils de la compagnie.`)) return;

  if (!f.revision) {
    // Jamais envoyée : personne d'autre ne la connaît.
    retirerFactureLocale(id);
  } else {
    enregistrerFactureLocale({ ...f, supprime: true, aEnvoyer: true, refus: null, conflit: false, version: (f.version || 0) + 1 });
    synchro.signalerModification();
  }

  if (id === idCourant) nouvelleFacture({ afficher: false });
  rendreListe();
  rendreIndicateur();
}

/**
 * Incrémente le dernier nombre trouvé dans le numéro de facture,
 * en conservant les zéros de tête.  « F-0007 » devient « F-0008 ».
 * Si aucun nombre n'est trouvé, on retourne le numéro tel quel.
 * (Même règle que Calculs.NumeroSuivant côté serveur.)
 */
function numeroSuivant(numero) {
  return String(numero || '').replace(/(\d+)(?!.*\d)/s, (chiffres) => {
    const suivant = String(BigInt(chiffres) + 1n);
    // padStart rajoute les zéros pour garder la même longueur qu'avant
    return suivant.padStart(chiffres.length, '0');
  });
}

/** Valeur du dernier nombre d'un numéro (BigInt), -1 s'il n'en a pas. */
function valeurNumero(numero) {
  const m = /(\d+)(?!.*\d)/s.exec(String(numero || ''));
  return m ? BigInt(m[1]) : -1n;
}

/** Numéro proposé d'après les factures locales : le plus grand connu, incrémenté. */
function numeroLocalSuivant() {
  const vivantes = facturesVivantes();
  const pris = new Set(vivantes.map((f) => String(f.numero || '').toLowerCase()));
  let plusGrand = null;
  vivantes.forEach((f) => {
    if (valeurNumero(f.numero) < 0n) return;
    if (!plusGrand || valeurNumero(f.numero) > valeurNumero(plusGrand.numero)) plusGrand = f;
  });

  let candidat = plusGrand ? numeroSuivant(plusGrand.numero) : 'F-0001';
  for (let essai = 0; essai < 1000 && pris.has(candidat.toLowerCase()); essai++) {
    candidat = numeroSuivant(candidat);
  }
  return candidat;
}

/** GET /factures/prochain-numero, en 3 s au plus ; null si hors ligne ou en erreur. */
async function numeroDuServeur() {
  if (!Session.estConnecte() || !navigator.onLine) return null;
  try {
    const delai = new Promise((resoudre) => setTimeout(() => resoudre(null), 3000));
    const r = await Promise.race([Session.api('/factures/prochain-numero'), delai]);
    if (!r || !r.ok || !r.donnees || !r.donnees.numero) return null;
    const pris = new Set(facturesVivantes().map((f) => String(f.numero || '').toLowerCase()));
    return pris.has(r.donnees.numero.toLowerCase()) ? null : r.donnees.numero;
  } catch (e) {
    return null;
  }
}

// --- Import du logo ---
// FileReader lit le fichier choisi et le convertit en "data URL" :
// une longue chaîne de texte (data:image/png;base64,...) qu'on peut
// mettre dans un <img src> et stocker dans localStorage.
$('#logo-input').addEventListener('change', (e) => {
  const fichier = e.target.files[0];
  if (!fichier) return;

  if (fichier.size > 1_000_000) {
    alert('Image trop lourde (max 1 Mo). Choisissez une version plus légère.');
    e.target.value = '';
    return;
  }

  const lecteur = new FileReader();
  lecteur.onload = () => {
    facture.logo = lecteur.result;
    rendreLogoFormulaire();
    rendre('logo');
  };
  lecteur.readAsDataURL(fichier);
});

$('#logo-retirer').addEventListener('click', () => {
  facture.logo = '';
  $('#logo-input').value = '';
  rendreLogoFormulaire();
  rendre('logo');
});

/** Affiche ou cache la vignette du logo dans le formulaire. */
function rendreLogoFormulaire() {
  const vignette = $('#logo-apercu');
  vignette.hidden = !facture.logo;
  if (facture.logo) vignette.src = facture.logo;
  $('#logo-retirer').hidden = !facture.logo;
}


// -----------------------------------------------------------
// 5. LES EXPORTS
// Principe : html2canvas « photographie » le bloc #facture
// et nous rend un <canvas>. Ensuite :
//   - JPEG : on télécharge directement l'image du canvas
//   - PDF  : on colle cette image dans une page A4 avec jsPDF
// -----------------------------------------------------------

function nomFichier(extension) {
  const nom = (facture.numero || 'facture').replace(/[^\w-]/g, '_');
  return `${nom}.${extension}`;
}

/** Transforme #facture en canvas haute résolution. */
async function capturer() {
  return html2canvas($('#facture'), {
    scale: 2,             // x2 = rendu net (rétine / impression)
    backgroundColor: '#ffffff',
    useCORS: true
  });
}

/** Vrai si la zone du canevas ne contient que du blanc (ou presque). */
function estBlanc(ctx, largeur, hauteur) {
  const pixels = ctx.getImageData(0, 0, largeur, hauteur).data;
  for (let p = 0; p < pixels.length; p += 4) {
    if (pixels[p] < 250 || pixels[p + 1] < 250 || pixels[p + 2] < 250) return false;
  }
  return true;
}

/** Construit le PDF et le retourne sous forme de Blob (fichier en mémoire). */
async function construirePdf() {
  const canvas = await capturer();

  // jsPDF est exposé dans window.jspdf par la version UMD
  const { jsPDF } = window.jspdf;
  const pdf = new jsPDF({ unit: 'mm', format: 'a4', orientation: 'portrait' });

  const LARGEUR_MM = 210;
  const HAUTEUR_MM = 297;

  // Hauteur d'une page A4 traduite en pixels de la capture,
  // en gardant le même rapport largeur/hauteur.
  const hauteurPage = Math.floor(canvas.width * HAUTEUR_MM / LARGEUR_MM);

  // La facture fait 297 mm de haut, mais les arrondis en pixels donnent
  // souvent une capture de 1 ou 2 px plus haute qu'une page : sans
  // tolérance, on obtenait une 2e page vide. On ignore donc ce surplus.
  const TOLERANCE = Math.ceil(hauteurPage * 0.01);
  const nbPages = Math.max(1, Math.ceil((canvas.height - TOLERANCE) / hauteurPage));

  // Canevas tampon : on y recopie une tranche de la capture par page.
  const tranche = document.createElement('canvas');
  tranche.width = canvas.width;
  let pagesAjoutees = 0;

  for (let i = 0; i < nbPages; i++) {
    const depart = i * hauteurPage;
    const hauteur = Math.min(hauteurPage, canvas.height - depart);

    tranche.height = hauteur; // redimensionner efface le canevas et remet le contexte à zéro
    const ctx = tranche.getContext('2d');
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, tranche.width, hauteur);
    ctx.drawImage(canvas, 0, depart, canvas.width, hauteur, 0, 0, canvas.width, hauteur);

    // Une page suivante entièrement blanche (ex. : seulement la marge du bas
    // qui déborde) ne sert à rien : on ne l'ajoute pas.
    if (i > 0 && estBlanc(ctx, tranche.width, hauteur)) continue;

    if (pagesAjoutees > 0) pdf.addPage();
    pagesAjoutees++;
    pdf.addImage(
      tranche.toDataURL('image/jpeg', 0.95),
      'JPEG',
      0, 0,
      LARGEUR_MM,
      hauteur * LARGEUR_MM / canvas.width
    );
  }

  return pdf.output('blob');
}

/** Construit le JPEG et le retourne sous forme de Blob. */
async function construireJpeg() {
  const canvas = await capturer();
  return new Promise((resoudre) => canvas.toBlob(resoudre, 'image/jpeg', 0.95));
}

/** Déclenche le téléchargement d'un Blob. */
function telecharger(blob, nom) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = nom;
  a.click();
  URL.revokeObjectURL(url); // on libère la mémoire
}

$('#btn-jpeg').addEventListener('click', async () => {
  telecharger(await construireJpeg(), nomFichier('jpg'));
});

$('#btn-pdf').addEventListener('click', async () => {
  telecharger(await construirePdf(), nomFichier('pdf'));
});

// --- Partage natif ---
// navigator.share ouvre le menu de partage du téléphone
// (courriel, Messenger, AirDrop, WhatsApp…).
// Disponible seulement en HTTPS et surtout sur mobile.
$('#btn-partager').addEventListener('click', async () => {
  const blob = await construirePdf();
  const fichier = new File([blob], nomFichier('pdf'), { type: 'application/pdf' });

  // canShare vérifie que l'appareil accepte de partager des fichiers
  if (navigator.canShare && navigator.canShare({ files: [fichier] })) {
    try {
      // Pas de propriété `text` : elle remplirait le corps du courriel.
      // `title` sert uniquement d'objet du message.
      await navigator.share({
        files: [fichier],
        title: `Facture ${facture.numero}`
      });
    } catch (err) {
      // L'utilisateur a fermé le menu : ce n'est pas une erreur.
      if (err.name !== 'AbortError') console.warn('Partage échoué :', err);
    }
    return;
  }

  // Solution de repli (ordinateur de bureau) : on télécharge le fichier.
  alert("Le partage n'est pas disponible sur cet appareil. Le PDF va être téléchargé.");
  telecharger(blob, nomFichier('pdf'));
});


// -----------------------------------------------------------
// 6. LA SYNCHRONISATION
// D'abord pousser (PUT / DELETE des éléments marqués), puis tirer
// jusqu'à « suite: false ». Le dernier enregistrement gagne : un
// élément du serveur remplace la copie locale SAUF si elle est
// marquée à envoyer (elle gagnera en partant).
// -----------------------------------------------------------

/**
 * Enregistre l'état affiché dans le magasin : le profil émetteur
 * (partagé) et la facture ouverte. Ne marque « à envoyer » que ce
 * qui a réellement changé.
 */
function sauvegarder(champ) {
  let modifie = false;

  // 1) Profil émetteur. tps / tvq / notes : seulement quand on vient
  //    de les changer, ils deviennent les valeurs proposées.
  const p = profil();
  const prochainProfil = {
    ...p,
    logo: facture.logo,
    nom: facture.emetteurNom,
    infos: facture.emetteurInfos,
    noTps: facture.noTps,
    noTvq: facture.noTvq
  };
  if (CHAMPS_PROPOSES.has(champ)) prochainProfil[champ] = facture[champ];

  if (!memesDonnees(p, prochainProfil, CLES_PROFIL)) {
    enregistrerEmetteurLocal({
      ...prochainProfil,
      aEnvoyer: true,
      adopte: false,
      refus: null,
      version: (p.version || 0) + 1
    });
    modifie = true;
  }

  // 2) Facture ouverte. Un brouillon n'est créé que par une modification
  //    de la facture elle-même (pas en corrigeant seulement l'émetteur).
  const projection = {
    numero: facture.numero,
    date: facture.date,
    clientNom: facture.clientNom,
    clientInfos: facture.clientInfos,
    tps: facture.tps,
    tvq: facture.tvq,
    notes: facture.notes,
    lignes: facture.lignes.map((l) => ({ description: l.description, quantite: l.quantite, prix: l.prix })),
    emetteur: { nom: facture.emetteurNom, infos: facture.emetteurInfos, noTps: facture.noTps, noTvq: facture.noTvq }
  };

  const f = magasin.factures[idCourant];
  if (f) {
    if (!memesDonnees(f, projection, CLES_FACTURE)) {
      enregistrerFactureLocale({
        ...f,
        ...projection,
        aEnvoyer: true,
        supprime: false,
        refus: null,
        conflit: false,
        version: (f.version || 0) + 1
      });
      modifie = true;
    }
  } else if (idCourant && !CHAMPS_EMETTEUR.has(champ)) {
    enregistrerFactureLocale({ id: idCourant, ...projection, revision: 0, aEnvoyer: true, version: 1 });
    modifie = true;
  }

  if (modifie) {
    synchro.signalerModification();
    rendreBandeau();
    rendreIndicateur();
  }
}

/** Corps de PUT /emetteur. */
function corpsEmetteur(e) {
  return {
    logo: e.logo || '',
    nom: e.nom || '',
    infos: e.infos || '',
    noTps: e.noTps || '',
    noTvq: e.noTvq || '',
    tps: Number(e.tps) || 0,
    tvq: Number(e.tvq) || 0,
    notes: e.notes || ''
  };
}

/** Corps de PUT /factures/{id} : nombres propres, date toujours présente. */
function corpsFacture(f) {
  const em = f.emetteur || {};
  return {
    numero: String(f.numero || '').trim(),
    date: f.date || aujourdhui(),
    clientNom: f.clientNom || '',
    clientInfos: f.clientInfos || '',
    tps: Number(f.tps) || 0,
    tvq: Number(f.tvq) || 0,
    notes: f.notes || '',
    lignes: (f.lignes || []).map((l) => ({
      description: l.description || '',
      quantite: Number(l.quantite) || 0,
      prix: Number(l.prix) || 0
    })),
    emetteur: { nom: em.nom || '', infos: em.infos || '', noTps: em.noTps || '', noTvq: em.noTvq || '' }
  };
}

/** Une réponse 4xx durable (pas 408 / 429) : l'élément est refusé jusqu'à sa prochaine modification. */
function estRefusDurable(r) {
  return r.statut >= 400 && r.statut < 500 && r.statut !== 408 && r.statut !== 429;
}

function erreurServeur(r) {
  return new Session.ErreurSession(Session.messageErreur(r), { type: 'serveur', statut: r.statut });
}

async function pousserEmetteur() {
  const e = magasin.emetteur;
  if (!e || !e.aEnvoyer || e.refus || e.adopte) return;

  const version = e.version;
  const r = await Session.api('/emetteur', { method: 'PUT', body: corpsEmetteur(e) });
  const actuel = magasin.emetteur;
  if (!actuel) return;

  if (r.ok) {
    enregistrerEmetteurLocal({ ...actuel, revision: r.donnees.revision, aEnvoyer: actuel.version !== version });
  } else if (estRefusDurable(r)) {
    if (actuel.version === version) enregistrerEmetteurLocal({ ...actuel, refus: Session.messageErreur(r) });
  } else {
    throw erreurServeur(r);
  }
}

async function pousserFactures() {
  for (const f of Object.values(magasin.factures)) {
    if (!f.aEnvoyer || f.refus) continue;
    const version = f.version;
    const chemin = '/factures/' + encodeURIComponent(f.id);

    if (f.supprime) {
      const r = await Session.api(chemin, { method: 'DELETE' });
      const actuel = magasin.factures[f.id];
      if (r.ok || r.statut === 404) {
        if (actuel && actuel.version === version) retirerFactureLocale(f.id);
      } else if (estRefusDurable(r)) {
        if (actuel && actuel.version === version) enregistrerFactureLocale({ ...actuel, refus: Session.messageErreur(r) });
      } else {
        throw erreurServeur(r);
      }
      continue;
    }

    const r = await Session.api(chemin, { method: 'PUT', body: corpsFacture(f) });
    const actuel = magasin.factures[f.id];
    if (!actuel) continue;

    if (r.ok) {
      enregistrerFactureLocale({
        ...actuel,
        revision: r.donnees.revision,
        sousTotal: r.donnees.sousTotal,
        total: r.donnees.total,
        modifieLe: r.donnees.modifieLe,
        aEnvoyer: actuel.version !== version
      });
    } else if (r.statut === 409 && !(r.donnees && r.donnees.errors && r.donnees.errors.numero)) {
      // Écriture concurrente ailleurs : passager, on réessaiera.
      throw erreurServeur(r);
    } else if (estRefusDurable(r)) {
      // Numéro déjà pris (409) ou facture invalide (400) : on ne la renvoie plus
      // tant qu'elle n'a pas été modifiée.
      if (actuel.version === version) {
        enregistrerFactureLocale({ ...actuel, refus: Session.messageErreur(r), conflit: r.statut === 409 });
      }
    } else {
      throw erreurServeur(r);
    }
  }
}

/** Profil du serveur → profil local. */
function profilDuServeur(d) {
  return {
    logo: d.logo || '',
    nom: d.nom || '',
    infos: d.infos || '',
    noTps: d.noTps || '',
    noTvq: d.noTvq || '',
    tps: d.tps,
    tvq: d.tvq,
    notes: d.notes || '',
    revision: d.revision,
    aEnvoyer: false,
    version: ((magasin.emetteur && magasin.emetteur.version) || 0) + 1
  };
}

/** Rend vrai si le profil local a changé. */
async function tirerEmetteur() {
  const e = magasin.emetteur;
  const entetes = e && e.revision && !e.adopte ? { 'If-None-Match': `"${e.revision}"` } : {};
  const r = await Session.api('/emetteur', { headers: entetes });

  if (r.statut === 304) return false;

  if (r.statut === 404) {
    // La compagnie n'a pas encore de profil : le profil adopté (d'avant la connexion) part.
    const actuel = magasin.emetteur;
    if (actuel && actuel.adopte) {
      enregistrerEmetteurLocal({ ...actuel, adopte: false, aEnvoyer: true });
      await pousserEmetteur();
    }
    return false;
  }

  if (!r.ok) throw erreurServeur(r);

  const actuel = magasin.emetteur;
  if (actuel && actuel.aEnvoyer && !actuel.adopte) return false; // le local gagnera en partant
  if (actuel && !actuel.adopte && actuel.revision === r.donnees.revision) return false;
  enregistrerEmetteurLocal(profilDuServeur(r.donnees));
  return true;
}

/** Facture du serveur → facture locale. */
function factureDuServeur(d) {
  return {
    id: d.id,
    numero: d.numero,
    date: d.date,
    clientNom: d.clientNom || '',
    clientInfos: d.clientInfos || '',
    tps: d.tps,
    tvq: d.tvq,
    notes: d.notes || '',
    lignes: (d.lignes || []).map((l) => ({ description: l.description || '', quantite: l.quantite, prix: l.prix })),
    emetteur: d.emetteur || {},
    sousTotal: d.sousTotal,
    total: d.total,
    revision: d.revision,
    modifieLe: d.modifieLe,
    aEnvoyer: false,
    version: 0
  };
}

/** Tire les factures jusqu'à « suite: false ». Rend les ids touchés. */
async function tirerFactures() {
  const touchees = new Set();
  let curseur = Number(lireLocal('curseur')) || 0;

  for (let tour = 0; tour < 10000; tour++) {
    const r = await Session.api('/factures?depuis=' + encodeURIComponent(curseur));
    if (!r.ok) throw erreurServeur(r);

    (r.donnees.elements || []).forEach((e) => {
      const local = magasin.factures[e.id];
      if (local && local.aEnvoyer) return;                 // le local gagnera en partant
      if (local && local.revision > e.revision) return;    // rejeu d'une version plus ancienne
      if (e.supprime) {
        if (local) { retirerFactureLocale(e.id); touchees.add(e.id); }
        return;
      }
      if (local && local.revision === e.revision) return;  // déjà à jour
      enregistrerFactureLocale({ ...factureDuServeur(e), version: ((local && local.version) || 0) + 1 });
      touchees.add(e.id);
    });

    curseur = r.donnees.curseur;
    ecrireLocal('curseur', curseur);
    if (!r.donnees.suite) break;
  }

  return touchees;
}

/** Un passage complet : pousser, puis tirer. */
async function executerSynchro() {
  await pousserEmetteur();
  await pousserFactures();

  const profilChange = await tirerEmetteur();
  const touchees = await tirerFactures();

  // L'éditeur suit le serveur, sauf pour ce que l'utilisateur est en train de modifier.
  if (idCourant && touchees.has(idCourant)) {
    const f = magasin.factures[idCourant];
    if (f) ouvrirFacture(f);
    else nouvelleFacture({ afficher: false });
  } else if (profilChange) {
    appliquerProfilALaVue();
    rendreEditeur();
  } else {
    rendreBandeau();
  }
  rendreListe();
}

const synchro = Session.creerSynchro({
  executer: executerSynchro,
  surEtat: (etat) => {
    etatSynchro = etat;
    rendreIndicateur();
  }
});

$('#etat-synchro').addEventListener('click', () => synchro.lancer());


// -----------------------------------------------------------
// 7. CONNEXION, COMPTE, MIGRATION
// -----------------------------------------------------------

/**
 * Ancienne sauvegarde (une seule facture sous « facture-plus », ou
 * « factureflash » avant) : découpée en profil émetteur et, si elle
 * contient un client ou une ligne remplie, en une première facture.
 * Ces données n'ont pas de propriétaire : elles seront adoptées par la
 * compagnie du premier login.
 */
function migrerAncienneSauvegarde() {
  const brut = localStorage.getItem('facture-plus') || localStorage.getItem('factureflash');
  if (!brut) return;

  let a = null;
  try { a = JSON.parse(brut); } catch (e) { a = null; }

  if (a && typeof a === 'object') {
    const nombre = (v, defaut) => (v === '' || v === null || v === undefined || isNaN(Number(v)) ? defaut : Number(v));
    const emetteur = {
      logo: a.logo || '',
      nom: a.emetteurNom || '',
      infos: a.emetteurInfos || '',
      noTps: a.noTps || '',
      noTvq: a.noTvq || ''
    };

    if (!magasin.emetteur) {
      enregistrerEmetteurLocal({
        ...emetteur,
        tps: nombre(a.tps, 5),
        tvq: nombre(a.tvq, 9.975),
        notes: a.notes || '',
        revision: 0,
        aEnvoyer: false,
        adopte: true,
        version: 1
      });
    }

    const lignes = Array.isArray(a.lignes) ? a.lignes : [];
    const remplie = String(a.clientNom || '').trim() || String(a.clientInfos || '').trim()
      || lignes.some((l) => l && (String(l.description || '').trim() || Number(l.prix)));

    if (remplie) {
      const id = Session.uuid();
      enregistrerFactureLocale({
        id,
        numero: a.numero || 'F-0001',
        date: a.date || aujourdhui(),
        clientNom: a.clientNom || '',
        clientInfos: a.clientInfos || '',
        tps: nombre(a.tps, 5),
        tvq: nombre(a.tvq, 9.975),
        notes: a.notes || '',
        lignes: lignes.map((l) => ({ description: (l && l.description) || '', quantite: l ? l.quantite : 1, prix: l ? l.prix : 0 })),
        emetteur: { nom: emetteur.nom, infos: emetteur.infos, noTps: emetteur.noTps, noTvq: emetteur.noTvq },
        revision: 0,
        aEnvoyer: false,
        version: 1
      });
      ecrireLocal('courante', id);
    }
  }

  localStorage.removeItem('facture-plus');
  localStorage.removeItem('factureflash');
}

/**
 * Les données locales appartiennent à une compagnie. Au premier login,
 * celles sans propriétaire sont adoptées et marquées à envoyer ; un login
 * dans une autre compagnie efface les données locales.
 */
function attribuerDonnees(user) {
  const proprietaire = localStorage.getItem(PREFIXE + 'proprietaire');

  if (!proprietaire) {
    Object.values(magasin.factures).forEach((f) => {
      enregistrerFactureLocale({ ...f, aEnvoyer: true, version: (f.version || 0) + 1 });
    });
    const e = magasin.emetteur;
    if (e) {
      const rempli = e.logo || e.nom || e.infos || e.noTps || e.noTvq;
      // Le profil du serveur, s'il existe, l'emportera au premier tirage.
      if (rempli) enregistrerEmetteurLocal({ ...e, adopte: true, aEnvoyer: false, revision: 0 });
      else enregistrerEmetteurLocal(null);
    }
    ecrireLocal('curseur', 0);
  } else if (proprietaire !== user.tenantId) {
    effacerDonneesLocales();
  }

  localStorage.setItem(PREFIXE + 'proprietaire', user.tenantId);
}

// --- Écran de connexion ---

function afficherConnexion({ expiree = false } = {}) {
  $('#ecran-mot-de-passe').hidden = true;
  $('#ecran-connexion').hidden = false;
  $('#connexion-courriel').value = Session.courrielMemorise() || $('#connexion-courriel').value;
  $('#connexion-mdp').value = '';
  $('#connexion-erreur').hidden = true;

  const note = $('#connexion-note');
  note.hidden = !expiree;
  note.textContent = expiree
    ? 'Votre session a expiré. Reconnectez-vous : vos factures restent sur cet appareil.'
    : '';

  ($('#connexion-courriel').value ? $('#connexion-mdp') : $('#connexion-courriel')).focus();
  rendreIndicateur();
}

$('#form-connexion').addEventListener('submit', async (e) => {
  e.preventDefault();
  const courriel = $('#connexion-courriel').value.trim();
  const motDePasse = $('#connexion-mdp').value;
  const erreur = $('#connexion-erreur');
  const bouton = $('#connexion-bouton');

  if (!courriel || !motDePasse) {
    erreur.textContent = 'Le courriel et le mot de passe sont obligatoires.';
    erreur.hidden = false;
    return;
  }

  bouton.disabled = true;
  bouton.textContent = 'Connexion…';
  erreur.hidden = true;
  try {
    const user = await Session.connecter(courriel, motDePasse);
    attribuerDonnees(user);
    $('#connexion-mdp').value = '';
    $('#ecran-connexion').hidden = true;

    // Les données ont peut-être été effacées (autre compagnie) : on rouvre.
    const courante = magasin.factures[lireLocal('courante')];
    if (courante) ouvrirFacture(courante);
    else nouvelleFacture({ afficher: false });

    if (Session.doitChangerMotDePasse()) afficherMotDePasse({ obligatoire: true });
    else entrerDansApp();
  } catch (err) {
    erreur.textContent = err.message || 'La connexion a échoué.';
    erreur.hidden = false;
  } finally {
    bouton.disabled = false;
    bouton.textContent = 'Se connecter';
  }
});

// --- Changement de mot de passe ---

let motDePasseObligatoire = false;

function afficherMotDePasse({ obligatoire = false } = {}) {
  motDePasseObligatoire = obligatoire;
  fermerMenuCompte();
  $('#ecran-mot-de-passe').hidden = false;
  $('#mdp-note').hidden = !obligatoire;
  $('#mdp-annuler').textContent = obligatoire ? 'Se déconnecter' : 'Annuler';
  ['#mdp-actuel', '#mdp-nouveau', '#mdp-confirmation'].forEach((s) => { $(s).value = ''; });
  $('#mdp-erreur').hidden = true;
  $('#mdp-actuel').focus();
}

$('#mdp-annuler').addEventListener('click', () => {
  if (motDePasseObligatoire) seDeconnecter();
  else $('#ecran-mot-de-passe').hidden = true;
});

$('#form-mot-de-passe').addEventListener('submit', async (e) => {
  e.preventDefault();
  const actuel = $('#mdp-actuel').value;
  const nouveau = $('#mdp-nouveau').value;
  const confirmation = $('#mdp-confirmation').value;
  const erreur = $('#mdp-erreur');
  const bouton = $('#mdp-bouton');

  const probleme = !actuel ? 'Entrez votre mot de passe actuel.'
    : nouveau.length < 10 ? 'Le nouveau mot de passe doit faire au moins 10 caractères.'
      : nouveau === actuel ? 'Le nouveau mot de passe doit être différent de l’actuel.'
        : nouveau !== confirmation ? 'La confirmation ne correspond pas au nouveau mot de passe.'
          : null;
  if (probleme) {
    erreur.textContent = probleme;
    erreur.hidden = false;
    return;
  }

  bouton.disabled = true;
  erreur.hidden = true;
  try {
    await Session.changerMotDePasse(actuel, nouveau);
    $('#ecran-mot-de-passe').hidden = true;
    if (motDePasseObligatoire) entrerDansApp();
    else alert('Mot de passe changé.');
  } catch (err) {
    if (err.type === 'session') return; // l'écran de connexion a pris le relais
    erreur.textContent = err.message || 'Le mot de passe n’a pas pu être changé.';
    erreur.hidden = false;
  } finally {
    bouton.disabled = false;
  }
});

// --- Menu « Compte » ---

function fermerMenuCompte() {
  $('#menu-compte').hidden = true;
  $('#btn-compte').setAttribute('aria-expanded', 'false');
}

function rendreCompte() {
  const user = Session.utilisateur();
  $('#compte-nom').textContent = (user && (user.fullName || user.email)) || '';
  $('#compte-courriel').textContent = (user && user.email) || '';
}

$('#btn-compte').addEventListener('click', (e) => {
  e.stopPropagation();
  const menu = $('#menu-compte');
  rendreCompte();
  menu.hidden = !menu.hidden;
  $('#btn-compte').setAttribute('aria-expanded', String(!menu.hidden));
});

document.addEventListener('click', (e) => {
  if (!e.target.closest('.compte')) fermerMenuCompte();
});

$('#btn-mot-de-passe').addEventListener('click', () => afficherMotDePasse({ obligatoire: false }));
$('#btn-deconnexion').addEventListener('click', () => seDeconnecter());

/**
 * Déconnexion : pousser l'attente, révoquer chez Auth, puis effacer session et
 * données synchronisées. S'il reste des envois impossibles, le dire d'abord.
 */
async function seDeconnecter() {
  fermerMenuCompte();

  if (navigator.onLine) {
    try { await synchro.lancer(); } catch (e) { /* l'état le dira */ }
  }

  const restants = enAttente() + refusEnCours();
  if (restants > 0 && !confirm(
    `${restants} modification(s) n’ont pas pu être envoyées au serveur. Elles seront perdues si vous vous déconnectez.\n\nSe déconnecter quand même ?`)) {
    return;
  }

  synchro.arreter();
  await Session.deconnecter();
  effacerDonneesLocales();
  nouvelleFacture({ afficher: false });
  afficherConnexion();
}

function entrerDansApp() {
  $('#ecran-connexion').hidden = true;
  $('#ecran-mot-de-passe').hidden = true;
  rendreCompte();
  rendreIndicateur();
  synchro.demarrer();
}

Session.sur('expiration', () => {
  synchro.arreter();
  afficherConnexion({ expiree: true });
});

// Un autre onglet a modifié les données ou la session.
window.addEventListener('storage', (e) => {
  if (!e.key || !e.key.startsWith(PREFIXE)) return;
  if (e.key === PREFIXE + 'session') {
    if (!Session.estConnecte() && $('#ecran-connexion').hidden) {
      synchro.arreter();
      afficherConnexion({ expiree: true });
    }
    return;
  }
  chargerMagasin();
  rendreListe();
  rendreBandeau();
  rendreIndicateur();
});


// -----------------------------------------------------------
// 8. DÉMARRAGE
// -----------------------------------------------------------
chargerMagasin();
migrerAncienneSauvegarde();

const derniere = magasin.factures[lireLocal('courante')];
if (derniere && !derniere.supprime) ouvrirFacture(derniere);
else nouvelleFacture({ afficher: false });

if (!Session.estConnecte()) {
  // Connexion obligatoire une première fois ; ensuite l'app vit hors ligne.
  afficherConnexion();
} else if (Session.doitChangerMotDePasse()) {
  afficherMotDePasse({ obligatoire: true });
} else {
  entrerDansApp();
}

// Le service worker rend l'app installable et utilisable hors-ligne.
if ('serviceWorker' in navigator) {
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('sw.js')
      .catch((err) => console.warn('Service worker non enregistré :', err));
  });
}
