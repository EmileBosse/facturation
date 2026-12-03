-- Facture+ : schema « facturation » de la base partagee « apps » (voir doc/architecture.md §8).
--
-- Le schema existe deja et appartient au role facturation_api (mise en place §8.7) ; en local
-- Evolve le cree au besoin. Chaque objet est QUALIFIE : le changelog vit dans ce schema, mais rien
-- ne garantit le search_path de la connexion (session pooler Supabase, postgres en local).
--
-- Ne jamais modifier ce script une fois applique : Evolve en garde l'empreinte. Ajouter un V2.

-- Revision de synchro, commune aux deux tables : l'API prend nextval juste avant chaque ecriture,
-- et le client tire « tout ce qui est plus grand que mon curseur ».
CREATE SEQUENCE facturation.revision AS bigint START WITH 1 INCREMENT BY 1;

-- Profil emetteur : une ligne par compagnie, partage par tous ses utilisateurs.
-- tps / tvq / notes sont les valeurs proposees a une nouvelle facture.
CREATE TABLE facturation.emetteur (
    tenant_id    uuid           NOT NULL,
    logo         text           NOT NULL DEFAULT '',   -- data URL, 1 Mo decode au plus (verifie par l'API)
    nom          text           NOT NULL DEFAULT '',
    infos        text           NOT NULL DEFAULT '',
    no_tps       text           NOT NULL DEFAULT '',
    no_tvq       text           NOT NULL DEFAULT '',
    tps          numeric(6, 3)  NOT NULL DEFAULT 5,
    tvq          numeric(6, 3)  NOT NULL DEFAULT 9.975,
    notes        text           NOT NULL DEFAULT '',
    revision     bigint         NOT NULL,
    modifie_le   timestamptz    NOT NULL,
    modifie_par  uuid           NOT NULL,
    CONSTRAINT emetteur_pkey PRIMARY KEY (tenant_id)
);

-- Factures de la compagnie. L'id vient du client (cree hors ligne), d'ou la cle (tenant_id, id) :
-- le meme id dans deux compagnies fait deux lignes, jamais une collision entre elles.
CREATE TABLE facturation.facture (
    tenant_id        uuid            NOT NULL,
    id               uuid            NOT NULL,
    numero           text            NOT NULL,
    date             date            NOT NULL,
    client_nom       text            NOT NULL DEFAULT '',
    client_infos     text            NOT NULL DEFAULT '',
    -- Instantane texte de l'emetteur au moment de l'ecriture (sans logo).
    emetteur_nom     text            NOT NULL DEFAULT '',
    emetteur_infos   text            NOT NULL DEFAULT '',
    emetteur_no_tps  text            NOT NULL DEFAULT '',
    emetteur_no_tvq  text            NOT NULL DEFAULT '',
    tps              numeric(6, 3)   NOT NULL,
    tvq              numeric(6, 3)   NOT NULL,
    notes            text            NOT NULL DEFAULT '',
    -- [{ "description": "...", "quantite": 1, "prix": 0 }]
    lignes           jsonb           NOT NULL DEFAULT '[]'::jsonb,
    -- Calcules par l'API, jamais recus du client.
    sous_total       numeric(15, 2)  NOT NULL,
    total            numeric(15, 2)  NOT NULL,
    revision         bigint          NOT NULL,
    cree_le          timestamptz     NOT NULL,
    cree_par         uuid            NOT NULL,
    modifie_le       timestamptz     NOT NULL,
    modifie_par      uuid            NOT NULL,
    -- Pierre tombale : la ligne reste pour que les autres appareils apprennent la suppression.
    supprime_le      timestamptz     NULL,
    CONSTRAINT facture_pkey PRIMARY KEY (tenant_id, id),
    CONSTRAINT facture_lignes_tableau CHECK (jsonb_typeof(lignes) = 'array')
);

-- Un numero n'appartient qu'a une facture vivante de la compagnie, sans egard a la casse.
-- Une facture supprimee libere son numero.
CREATE UNIQUE INDEX facture_numero_unique
    ON facturation.facture (tenant_id, lower(numero))
    WHERE supprime_le IS NULL;

-- Tirage de synchro : « revision > curseur » par compagnie, en ordre croissant.
CREATE INDEX facture_revision ON facturation.facture (tenant_id, revision);
