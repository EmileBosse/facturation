# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

**Facture+** : PWA de facturation (export PDF/JPEG) hors ligne d'abord, avec une API qui
synchronise les factures et le profil émetteur de la compagnie. Contrat binding :
[../doc/architecture.md](../doc/architecture.md) §8 (et §2–3 pour les jetons et Auth).

## Commandes

```bash
# Front (statique, sans build) : http://localhost:8771
python -m http.server 8771

# API : http://localhost:5203, base « apps » sur localhost:15432 (docker compose de 5_Environnement)
cd api
dotnet build
dotnet test                                   # EF InMemory, aucune base ni réseau
dotnet run --project src/Facturation.Api
dotnet run --project src/Facturation.Api -- --migrate-only

node --check app.js session.js sw.js config.js   # aucun linter, aucun package.json
docker build -f api/src/Facturation.Api/Dockerfile .   # depuis la racine, sous-module initialisé
```

**Commun** est un sous-module (`Commun/`, `git submodule update --init`). `api/Directory.Build.props`
choisit `$(CommunDir)` : le sous-module s'il est initialisé, sinon le dépôt frère `../../Commun`.
Un changement de Commun ne compte pour Railway qu'une fois poussé **et** le sous-module avancé ici.
`api/Directory.Packages.props` garde les mêmes versions que Commun.

## Disposition

| Chemin | Rôle |
|---|---|
| `index.html`, `app.js`, `styles.css`, `sw.js`, `manifest.json` | front, servi tel quel |
| `config.js` | `window.CONFIG = { authBase, apiBase }` (adresses locales) ; réécrit sur Vercel par `outils/config.mjs` depuis `AUTH_BASE` / `API_BASE` |
| `session.js` | connexion, jetons, `api()`, moteur de synchro. Générique : ne connaît pas les factures |
| `vercel.json`, `.vercelignore` | front sur Vercel (`api/` et `Commun/` exclus) |
| `railway.json`, `.dockerignore` | API sur Railway, contexte = racine du dépôt |
| `api/src/Facturation.Api` | contrôleurs → services (`ErreurMetier` → ProblemDetails), EF sur le schéma `facturation` |
| `api/db/migrations` | Evolve, scripts **qualifiés** (`facturation.facture`) ; `changelog` dans le schéma |
| `api/tests/Facturation.UnitTests` | isolation, synchro, numéros, totaux, audience et politique |

## Règles de la synchro (à ne pas casser)

- Serveur : `revision` = `nextval('facturation.revision')` pris juste avant l'écriture
  (`ISourceDeRevision`, compteur dans les tests). `GET /factures?depuis=` rend 200 lignes au plus
  par révision croissante, pierres tombales comprises. Le curseur s'arrête au premier élément de
  **5 secondes ou moins** (`TimeProvider`) et `suite` n'est vrai que si la page entière a été
  franchie — sinon le client tirerait la même page en boucle.
- Isolation : clé `(tenant_id, id)`, filtre global sur `FacturationDbContext.TenantCourant`
  (claim `tid`). **Jamais `Find`** (il ignore le filtre). Aucun identifiant de compagnie ne vient
  du client.
- Numéro unique par compagnie parmi les factures vivantes (index partiel sur `lower(numero)`) :
  409 avec `errors.numero`. Totaux recalculés par l'API (sous-total au cent, chaque taxe au cent),
  même règle que `calculer()` dans `app.js`.
- Front : le stockage local est la source. Clés `facture-plus.` : `session`, `installId`,
  `courriel`, `emetteur`, `f.<id>`, `curseur`, `courante`, `proprietaire`. Un élément porte
  `aEnvoyer`, `version` (compteur local : un envoi n'efface `aEnvoyer` que si rien n'a changé
  pendant l'aller-retour), `refus` (4xx durable : plus renvoyé avant la prochaine modification),
  `supprime` (suppression à pousser). Pousser, puis tirer ; un élément du serveur ne remplace
  jamais une copie locale marquée `aEnvoyer`.
- `GET /emetteur` répond 304 à `If-None-Match: "<revision>"` : le logo (≤ 1 Mo) ne redescend
  pas toutes les 60 s.
- Les champs Émetteur modifient le **profil partagé** ; la facture ouverte en garde un instantané
  texte à chaque enregistrement. TPS, TVQ et notes modifiés deviennent les valeurs proposées à
  la facture suivante. Un brouillon (« Nouvelle facture ») n'entre dans la liste qu'à sa première
  modification propre (pas en corrigeant seulement l'émetteur).
- Migration : l'ancienne clé `facture-plus` (ou `factureflash`) est découpée au démarrage en
  profil (`adopte` : le profil du serveur l'emporte au premier tirage) et, si elle a un client ou
  une ligne remplie, une facture. Ces données sans propriétaire sont adoptées au premier login ;
  un login dans une autre compagnie efface tout.

## Conventions et pièges

- C# : commentaires et identifiants en français **sans accents** ; textes visibles **avec**.
- Front : pas de framework, pas de bundler, pas de `package.json`. Une modif de l'état = muter
  `facture` puis `rendre(champ)`. Le texte saisi passe par `textContent`/`value`, jamais
  `innerHTML`.
- `sw.js` : n'intercepte ni les non-GET ni les autres origines (Auth, API), sauf les deux
  bibliothèques du CDN ; `config.js` en réseau d'abord. **Changer `CACHE`** quand la liste des
  fichiers ou leur contenu change.
- Un seul rafraîchissement de jeton à la fois (promesse partagée + Web Locks entre onglets) :
  deux rafraîchissements avec le même jeton révoquent l'appareil chez Auth.
- `localStorage` est propre à l'origine : un appareil qui passe de GitHub Pages à Vercel doit
  d'abord se connecter et synchroniser depuis l'ancienne adresse.
- Ne jamais modifier un script de migration appliqué : ajouter un `V2__…sql`.
