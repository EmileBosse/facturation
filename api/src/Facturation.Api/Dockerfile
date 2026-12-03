# Image de Facturation.Api. Le contexte de construction est la RACINE DU DEPOT facturation, avec
# le sous-module Commun initialise (git submodule update --init) :
#
#   docker build -f api/src/Facturation.Api/Dockerfile .
#
# Railway lit railway.json (racine) et fait la meme chose. .dockerignore ecarte le front statique,
# les tests et les sorties de compilation.
#
# Chaque dossier garde son NuGet.config et son Directory.Packages.props : un projet Commun est
# restaure avec les fichiers de SON dossier, comme sur le poste. Les .csproj sont copies avant le
# code : la couche de restauration reste en cache tant qu'aucune dependance ne change.

FROM mcr.microsoft.com/dotnet/sdk:10.0 AS build
WORKDIR /source

# Commun.slnx sert de temoin a api/Directory.Build.props pour choisir le sous-module.
COPY Commun/NuGet.config Commun/Directory.Build.props Commun/Directory.Packages.props Commun/Commun.slnx Commun/
COPY Commun/src/Commun.Authentification/Commun.Authentification.csproj Commun/src/Commun.Authentification/
COPY Commun/src/Commun.Donnees/Commun.Donnees.csproj Commun/src/Commun.Donnees/

COPY api/NuGet.config api/Directory.Build.props api/Directory.Packages.props api/
COPY api/src/Facturation.Api/Facturation.Api.csproj api/src/Facturation.Api/
RUN dotnet restore api/src/Facturation.Api/Facturation.Api.csproj

COPY Commun/src/ Commun/src/
COPY api/src/ api/src/
RUN dotnet publish api/src/Facturation.Api/Facturation.Api.csproj \
    --configuration Release --no-restore --output /app

FROM mcr.microsoft.com/dotnet/aspnet:10.0 AS runtime
WORKDIR /app

# curl sert uniquement au HEALTHCHECK.
RUN apt-get update \
    && apt-get install --yes --no-install-recommends curl \
    && rm -rf /var/lib/apt/lists/*

COPY --from=build /app .
# Database:MigrationsPath = db/migrations, relatif au binaire.
COPY api/db/migrations ./db/migrations

ENV PORT=8080
EXPOSE 8080

# Utilisateur non privilegie fourni par l'image .NET.
USER $APP_UID

HEALTHCHECK --interval=5s --timeout=3s --start-period=30s --retries=20 \
    CMD curl --fail --silent "http://127.0.0.1:${PORT}/health" || exit 1

# Forme shell : l'hebergeur impose son PORT a l'execution. "exec" garde dotnet en PID 1 (arret
# propre) et "$@" laisse passer --migrate-only.
ENTRYPOINT ["/bin/sh", "-c", "export ASPNETCORE_URLS=\"http://+:${PORT:-8080}\"; exec dotnet Facturation.Api.dll \"$@\"", "facturation"]
