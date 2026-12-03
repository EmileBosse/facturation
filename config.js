/* Adresses des services. Versionné avec les adresses locales (docker compose / dotnet run).
   Sur Vercel, outils/config.mjs réécrit ce fichier depuis AUTH_BASE et API_BASE. */
window.CONFIG = {
  authBase: 'http://localhost:5201/api/v1',
  apiBase: 'http://localhost:5203/api/v1'
};
