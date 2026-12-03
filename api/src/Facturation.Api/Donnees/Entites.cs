namespace Facturation.Api.Donnees;

/// <summary>Profil emetteur de la compagnie (une ligne par compagnie). Table <c>facturation.emetteur</c>.</summary>
public sealed class Emetteur
{
    public Guid TenantId { get; set; }

    /// <summary>Data URL de l'image, ou vide. 1 Mo decode au plus.</summary>
    public string Logo { get; set; } = string.Empty;

    public string Nom { get; set; } = string.Empty;
    public string Infos { get; set; } = string.Empty;
    public string NoTps { get; set; } = string.Empty;
    public string NoTvq { get; set; } = string.Empty;

    /// <summary>Taux proposes a une nouvelle facture, en pourcentage.</summary>
    public decimal Tps { get; set; }

    public decimal Tvq { get; set; }
    public string Notes { get; set; } = string.Empty;

    public long Revision { get; set; }
    public DateTimeOffset ModifieLe { get; set; }
    public Guid ModifiePar { get; set; }
}

/// <summary>Une facture de la compagnie. Table <c>facturation.facture</c>, cle (tenant_id, id).</summary>
public sealed class Facture
{
    public Guid TenantId { get; set; }

    /// <summary>Identifiant choisi par le client : la facture peut naitre hors ligne.</summary>
    public Guid Id { get; set; }

    public string Numero { get; set; } = string.Empty;
    public DateOnly Date { get; set; }
    public string ClientNom { get; set; } = string.Empty;
    public string ClientInfos { get; set; } = string.Empty;

    // Instantane de l'emetteur au moment de l'ecriture, sans le logo.
    public string EmetteurNom { get; set; } = string.Empty;
    public string EmetteurInfos { get; set; } = string.Empty;
    public string EmetteurNoTps { get; set; } = string.Empty;
    public string EmetteurNoTvq { get; set; } = string.Empty;

    public decimal Tps { get; set; }
    public decimal Tvq { get; set; }
    public string Notes { get; set; } = string.Empty;

    /// <summary>Lignes serialisees en JSON (colonne <c>jsonb</c>), voir <see cref="LigneFacture"/>.</summary>
    public string Lignes { get; set; } = "[]";

    public decimal SousTotal { get; set; }
    public decimal Total { get; set; }

    public long Revision { get; set; }
    public DateTimeOffset CreeLe { get; set; }
    public Guid CreePar { get; set; }
    public DateTimeOffset ModifieLe { get; set; }
    public Guid ModifiePar { get; set; }

    /// <summary>Pierre tombale : non nul, la facture est supprimee mais reste visible a la synchro.</summary>
    public DateTimeOffset? SupprimeLe { get; set; }
}

/// <summary>Une ligne d'article, telle que stockee dans <c>facture.lignes</c>.</summary>
public sealed record LigneFacture(string Description, decimal Quantite, decimal Prix);
