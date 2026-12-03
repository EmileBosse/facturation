/* ============================================================
   session.js — connexion, jetons, appels API et moteur de synchro.

   Même fichier dans Facture+ et Plans : rien ici ne connaît les
   factures ni les dessins. L'application appelle d'abord
   Session.configurer({ application, prefixe, appVersion, nomApp }).
   Contrat : doc/architecture.md §8.5.

   Ce qui est stocké (localStorage, clés préfixées) :
     <préfixe>session    { accessToken, refreshToken, expiresAt, user, mustChangePassword }
     <préfixe>installId  identifiant de l'appareil (texte brut)
     <préfixe>courriel   dernier courriel connecté (prérempli)
   ============================================================ */
(function () {
  'use strict';

  /** Rafraîchir le jeton d'accès 60 s avant son expiration. */
  const MARGE_MS = 60 * 1000;
  /** Une requête qui ne répond pas bloquerait la synchro : on abandonne après ce délai. */
  const DELAI_REQUETE_MS = 60 * 1000;

  const reglages = { application: '', prefixe: '', appVersion: '1.0.0', nomApp: '' };
  const auditeurs = {};
  let rafraichissementEnCours = null;
  let fermetureEnCours = false;

  // -----------------------------------------------------------
  // Outils
  // -----------------------------------------------------------

  function configurer(options) {
    Object.assign(reglages, options || {});
  }

  function cle(nom) { return reglages.prefixe + nom; }

  function lire(nom) {
    try { return JSON.parse(localStorage.getItem(cle(nom))); } catch (e) { return null; }
  }

  function ecrire(nom, valeur) {
    if (valeur === null || valeur === undefined) localStorage.removeItem(cle(nom));
    else localStorage.setItem(cle(nom), JSON.stringify(valeur));
  }

  /** Adresses d'Auth et de l'API, lues dans config.js (window.CONFIG). */
  function bases() {
    const config = window.CONFIG || {};
    if (!config.authBase || !config.apiBase) {
      throw new ErreurSession('Configuration absente : config.js doit définir authBase et apiBase.', { type: 'serveur' });
    }
    return {
      auth: String(config.authBase).replace(/\/+$/, ''),
      api: String(config.apiBase).replace(/\/+$/, '')
    };
  }

  /** UUID v4. crypto.randomUUID manque sur les vieux Safari : repli sur getRandomValues. */
  function uuid() {
    if (window.crypto && crypto.randomUUID) return crypto.randomUUID();
    const o = crypto.getRandomValues(new Uint8Array(16));
    o[6] = (o[6] & 0x0f) | 0x40;
    o[8] = (o[8] & 0x3f) | 0x80;
    const h = Array.from(o, (b) => b.toString(16).padStart(2, '0')).join('');
    return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
  }

  function installId() {
    let id = localStorage.getItem(cle('installId'));
    if (!id) {
      id = uuid();
      localStorage.setItem(cle('installId'), id);
    }
    return id;
  }

  /** Nom lisible de l'appareil, affiché dans la liste des appareils côté Auth. */
  function etiquetteAppareil() {
    const ua = navigator.userAgent || '';
    const systeme = (/iPhone|iPad|Android|Windows|Macintosh|CrOS|Linux/.exec(ua) || ['Web'])[0];
    return `${reglages.nomApp || reglages.application} — ${systeme === 'Macintosh' ? 'Mac' : systeme}`;
  }

  function sur(evenement, fonction) {
    (auditeurs[evenement] = auditeurs[evenement] || []).push(fonction);
  }

  function emettre(evenement, donnee) {
    (auditeurs[evenement] || []).forEach((f) => {
      try { f(donnee); } catch (e) { console.error(e); }
    });
  }

  /**
   * Erreur portée par toutes les fonctions de ce fichier.
   * type : 'reseau' (rien n'a répondu), 'session' (il faut se reconnecter),
   *        'refus' (le serveur a dit non, voir statut), 'serveur' (panne côté serveur).
   */
  class ErreurSession extends Error {
    constructor(message, { type = 'serveur', statut = 0, probleme = null } = {}) {
      super(message);
      this.name = 'ErreurSession';
      this.type = type;
      this.statut = statut;
      this.probleme = probleme;
    }
  }

  const sessionExpiree = () => new ErreurSession(
    'Votre session a expiré. Reconnectez-vous ; vos données locales sont conservées.', { type: 'session' });

  /** Message lisible à partir d'une réponse en erreur (ProblemDetails ou rien). */
  function messageErreur(reponse, defaut) {
    const p = reponse && reponse.donnees;
    if (p && p.errors && typeof p.errors === 'object') {
      const premier = Object.values(p.errors)[0];
      if (Array.isArray(premier) && premier.length) return String(premier[0]);
    }
    if (p && (p.detail || p.title)) return String(p.detail || p.title);
    if (defaut) return defaut;
    if (reponse && reponse.statut === 429) return 'Trop de demandes. Réessayez dans quelques minutes.';
    if (reponse && reponse.statut >= 500) return `Le serveur ne répond pas correctement (${reponse.statut}). Réessayez plus tard.`;
    return `Demande refusée (${reponse ? reponse.statut : '?'}).`;
  }

  /**
   * fetch, sans jamais lever pour un statut HTTP : rend { statut, ok, donnees }.
   * Lève ErreurSession('reseau') si rien n'a répondu.
   */
  async function requete(url, { method = 'GET', body, headers = {}, jeton } = {}) {
    const entetes = { Accept: 'application/json', ...headers };
    if (body !== undefined) entetes['Content-Type'] = 'application/json';
    if (jeton) entetes.Authorization = `Bearer ${jeton}`;

    const abandon = new AbortController();
    const minuterie = setTimeout(() => abandon.abort(), DELAI_REQUETE_MS);
    let reponse;
    try {
      reponse = await fetch(url, {
        method,
        headers: entetes,
        body: body === undefined ? undefined : JSON.stringify(body),
        cache: 'no-store',
        signal: abandon.signal
      });
    } catch (e) {
      throw new ErreurSession('Impossible de joindre le serveur. Vérifiez votre connexion.', { type: 'reseau' });
    } finally {
      clearTimeout(minuterie);
    }

    let donnees = null;
    const type = reponse.headers.get('Content-Type') || '';
    if (reponse.status !== 204 && reponse.status !== 304 && type.includes('json')) {
      try { donnees = await reponse.json(); } catch (e) { donnees = null; }
    }
    return { statut: reponse.status, ok: reponse.ok, donnees };
  }

  // -----------------------------------------------------------
  // Session
  // -----------------------------------------------------------

  function session() { return lire('session'); }

  /** Utilisateur connecté ({ id, tenantId, email, fullName, roles }) ou null. */
  function utilisateur() {
    const s = session();
    return s && s.refreshToken ? s.user : null;
  }

  function estConnecte() { return Boolean(utilisateur()); }

  function doitChangerMotDePasse() {
    const s = session();
    return Boolean(s && s.mustChangePassword);
  }

  function courrielMemorise() { return localStorage.getItem(cle('courriel')) || ''; }

  /** Enregistre une AuthResponse (connexion ou rafraîchissement). */
  function enregistrer(reponse) {
    const precedente = session() || {};
    ecrire('session', {
      accessToken: reponse.accessToken,
      refreshToken: reponse.refreshToken,
      expiresAt: Date.now() + (Number(reponse.expiresIn) || 900) * 1000,
      user: reponse.user || precedente.user,
      mustChangePassword: Boolean(reponse.mustChangePassword)
    });
    if (reponse.user && reponse.user.email) localStorage.setItem(cle('courriel'), reponse.user.email);
  }

  /** Le rafraîchissement a définitivement échoué : on garde le courriel et les données. */
  function expirer() {
    const avant = session();
    ecrire('session', null);
    if (!fermetureEnCours) emettre('expiration', avant && avant.user);
  }

  async function connecter(courriel, motDePasse) {
    const r = await requete(`${bases().auth}/auth/login`, {
      method: 'POST',
      body: {
        email: String(courriel || '').trim(),
        password: motDePasse,
        application: reglages.application,
        device: {
          installId: installId(),
          label: etiquetteAppareil(),
          platform: 'web',
          appVersion: reglages.appVersion
        }
      }
    });

    if (!r.ok) {
      let message;
      if (r.statut === 401) message = 'Courriel ou mot de passe incorrect.';
      else if (r.statut === 403) message = messageErreur(r, 'Accès refusé.');
      else if (r.statut === 429) message = 'Trop d’essais de connexion. Réessayez dans quelques minutes.';
      else if (r.statut === 400) message = messageErreur(r, 'Le courriel et le mot de passe sont obligatoires.');
      else message = messageErreur(r);
      throw new ErreurSession(message, { type: 'refus', statut: r.statut, probleme: r.donnees });
    }

    enregistrer(r.donnees);
    emettre('connexion', r.donnees.user);
    return r.donnees.user;
  }

  /**
   * Un seul rafraîchissement à la fois : deux rafraîchissements avec le même jeton
   * déclenchent chez Auth la détection de réutilisation, qui révoque l'appareil.
   * Dans l'onglet, une promesse partagée ; entre onglets, un verrou Web Locks.
   */
  function rafraichir() {
    if (!rafraichissementEnCours) {
      const jetonAvant = (session() || {}).refreshToken;
      const travail = () => rafraichirMaintenant(jetonAvant);
      const promesse = navigator.locks && navigator.locks.request
        ? navigator.locks.request(cle('rafraichissement'), travail)
        : travail();
      rafraichissementEnCours = promesse.finally(() => { rafraichissementEnCours = null; });
    }
    return rafraichissementEnCours;
  }

  async function rafraichirMaintenant(jetonAvant) {
    const s = session();
    if (!s || !s.refreshToken) throw sessionExpiree();

    // Un autre onglet a fait tourner le jeton pendant qu'on attendait le verrou.
    if (s.refreshToken !== jetonAvant && s.expiresAt - MARGE_MS > Date.now()) return s;

    const r = await requete(`${bases().auth}/auth/refresh`, {
      method: 'POST',
      body: { refreshToken: s.refreshToken }
    });

    if (r.ok) {
      enregistrer(r.donnees);
      return session();
    }

    // Jeton inconnu, expiré, réutilisé, compte suspendu : il faut se reconnecter.
    if (r.statut === 400 || r.statut === 401 || r.statut === 403) {
      expirer();
      throw sessionExpiree();
    }

    // 429, 5xx : passager. La session reste, on réessaiera.
    throw new ErreurSession(messageErreur(r), { type: 'serveur', statut: r.statut, probleme: r.donnees });
  }

  /** Jeton d'accès valide pour encore au moins 60 s, rafraîchi au besoin. */
  async function jetonAcces() {
    const s = session();
    if (!s || !s.refreshToken) throw sessionExpiree();
    if (!s.accessToken || s.expiresAt - MARGE_MS <= Date.now()) return (await rafraichir()).accessToken;
    return s.accessToken;
  }

  /** Appel authentifié ; une seule reprise après un 401 (rafraîchissement puis rejeu). */
  async function appeler(base, chemin, options = {}) {
    let r = await requete(base + chemin, { ...options, jeton: await jetonAcces() });
    if (r.statut === 401) {
      const s = await rafraichir();
      r = await requete(base + chemin, { ...options, jeton: s.accessToken });
      if (r.statut === 401) {
        expirer();
        throw sessionExpiree();
      }
    }
    return r;
  }

  /** Appel à l'API de l'application : rend { statut, ok, donnees }. */
  function api(chemin, options) { return appeler(bases().api, chemin, options); }

  /** Appel authentifié au service Auth. */
  function auth(chemin, options) { return appeler(bases().auth, chemin, options); }

  async function changerMotDePasse(actuel, nouveau) {
    const r = await auth('/auth/password', {
      method: 'POST',
      body: { currentPassword: actuel, newPassword: nouveau }
    });
    if (!r.ok) {
      const message = r.statut === 429
        ? 'Trop d’essais. Réessayez dans quelques minutes.'
        : messageErreur(r, 'Le mot de passe n’a pas pu être changé.');
      throw new ErreurSession(message, { type: 'refus', statut: r.statut, probleme: r.donnees });
    }
    const s = session();
    if (s) {
      s.mustChangePassword = false;
      ecrire('session', s);
    }
  }

  /**
   * Révoque les jetons de l'appareil chez Auth (erreurs ignorées), puis oublie la session.
   * Pousser l'attente et effacer les données synchronisées revient à l'application.
   */
  async function deconnecter() {
    fermetureEnCours = true;
    try {
      if (session()) {
        const s = await jetonAcces().catch(() => null);
        if (s) await requete(`${bases().auth}/auth/logout`, { method: 'POST', jeton: s }).catch(() => null);
      }
    } finally {
      ecrire('session', null);
      fermetureEnCours = false;
    }
    emettre('deconnexion');
  }

  // -----------------------------------------------------------
  // Moteur de synchro
  // -----------------------------------------------------------

  /**
   * Déclenche executer() au démarrage, au retour du réseau, au retour au premier plan,
   * 2 s après une modification locale et toutes les 60 s au premier plan. Un seul passage à
   * la fois : une demande pendant un passage en relance un autre à la fin.
   * executer() doit d'abord pousser, puis tirer jusqu'à « suite: false ».
   * surEtat({ enCours, erreur }) : erreur = null | 'reseau' | 'session' | 'serveur'.
   */
  function creerSynchro({ executer, surEtat }) {
    let actif = false;
    let enCours = null;
    let relancer = false;
    let erreur = null;
    let delai = null;
    let intervalle = null;
    let ecoutes = false;

    const publier = () => { if (surEtat) surEtat({ enCours: Boolean(enCours), erreur }); };
    const peutTourner = () => actif && estConnecte() && !doitChangerMotDePasse();

    function lancer() {
      if (!peutTourner()) return Promise.resolve();
      if (enCours) {
        relancer = true;
        return enCours;
      }
      clearTimeout(delai);

      enCours = (async () => {
        do {
          relancer = false;
          try {
            await executer();
            erreur = null;
          } catch (e) {
            erreur = e && (e.type === 'reseau' || e.type === 'session') ? e.type : 'serveur';
            if (erreur === 'serveur') console.warn('Synchronisation :', e);
            break;
          }
        } while (relancer && peutTourner());
      })().finally(() => {
        enCours = null;
        publier();
      });

      publier();
      return enCours;
    }

    function signalerModification() {
      clearTimeout(delai);
      if (actif) delai = setTimeout(lancer, 2000);
      publier();
    }

    function auPremierPlan() {
      if (document.visibilityState === 'visible') lancer();
    }

    function demarrer() {
      actif = true;
      if (!ecoutes) {
        ecoutes = true;
        window.addEventListener('online', () => lancer());
        window.addEventListener('offline', publier);
        document.addEventListener('visibilitychange', auPremierPlan);
      }
      clearInterval(intervalle);
      intervalle = setInterval(auPremierPlan, 60 * 1000);
      return lancer();
    }

    function arreter() {
      actif = false;
      clearTimeout(delai);
      clearInterval(intervalle);
      publier();
    }

    return {
      demarrer,
      arreter,
      lancer,
      signalerModification,
      etat: () => ({ enCours: Boolean(enCours), erreur })
    };
  }

  window.Session = {
    configurer,
    uuid,
    installId,
    sur,
    utilisateur,
    estConnecte,
    doitChangerMotDePasse,
    courrielMemorise,
    connecter,
    rafraichir,
    api,
    auth,
    changerMotDePasse,
    deconnecter,
    messageErreur,
    creerSynchro,
    ErreurSession
  };
})();
