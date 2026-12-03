// Réécrit config.js depuis les variables d'environnement AUTH_BASE et API_BASE.
// Lancé par Vercel (vercel.json : buildCommand). Node seul, aucune dépendance.
//
//   AUTH_BASE=https://auth.exemple.ca API_BASE=https://facturation.exemple.ca node outils/config.mjs
//
// Chaque adresse peut être donnée avec ou sans « /api/v1 » : le suffixe est ajouté au besoin.

import { writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const racine = join(dirname(fileURLToPath(import.meta.url)), '..');

function adresse(nom) {
  const brute = (process.env[nom] || '').trim();
  if (!brute) {
    console.error(`${nom} est obligatoire (ex. https://${nom === 'AUTH_BASE' ? 'auth' : 'facturation'}.exemple.ca).`);
    process.exit(1);
  }

  let url;
  try {
    url = new URL(brute);
  } catch {
    console.error(`${nom} n'est pas une adresse valide : ${brute}`);
    process.exit(1);
  }

  if (url.protocol !== 'https:' && url.hostname !== 'localhost' && url.hostname !== '127.0.0.1') {
    console.error(`${nom} doit être en https (le service worker et les jetons l'exigent) : ${brute}`);
    process.exit(1);
  }

  const chemin = url.pathname.replace(/\/+$/, '');
  url.pathname = chemin.endsWith('/api/v1') ? chemin : `${chemin}/api/v1`;
  url.search = '';
  url.hash = '';
  return url.toString().replace(/\/+$/, '');
}

const config = { authBase: adresse('AUTH_BASE'), apiBase: adresse('API_BASE') };

const contenu = `/* Généré par outils/config.mjs au déploiement : ne pas modifier à la main. */
window.CONFIG = ${JSON.stringify(config, null, 2)};
`;

writeFileSync(join(racine, 'config.js'), contenu, 'utf8');
console.log(`config.js : authBase=${config.authBase} apiBase=${config.apiBase}`);
