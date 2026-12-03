using Facturation.Api.Autorisation;
using Facturation.Api.Donnees;
using Facturation.Api.Models;
using Facturation.Api.Services;
using Microsoft.EntityFrameworkCore;

namespace Facturation.UnitTests;

/// <summary>Compagnie fixee par le test, a la place du jeton.</summary>
public sealed class CompagnieFixe(Guid tenantId, Guid utilisateurId) : ICompagnieCourante
{
    public Guid TenantId { get; } = tenantId;
    public Guid UtilisateurId { get; } = utilisateurId;
}

/// <summary>Remplace nextval : un compteur partage par toutes les compagnies, comme la sequence.</summary>
public sealed class CompteurDeRevision : ISourceDeRevision
{
    private long _valeur;
    public long Derniere => Interlocked.Read(ref _valeur);
    public Task<long> SuivanteAsync(CancellationToken ct = default) => Task.FromResult(Interlocked.Increment(ref _valeur));
}

/// <summary>Horloge que le test fait avancer a la main.</summary>
public sealed class HorlogeReglable(DateTimeOffset depart) : TimeProvider
{
    public DateTimeOffset Maintenant { get; set; } = depart;
    public override DateTimeOffset GetUtcNow() => Maintenant;
    public void Avancer(TimeSpan duree) => Maintenant += duree;
}

/// <summary>
/// Une base en memoire partagee ; chaque compagnie y accede par son propre contexte (le filtre
/// global vient de la compagnie du contexte, comme d'un jeton par requete).
/// </summary>
public sealed class BancEssai : IDisposable
{
    private readonly string _base = $"facturation-{Guid.NewGuid()}";
    private readonly List<FacturationDbContext> _contextes = [];

    public CompteurDeRevision Revisions { get; } = new();
    public HorlogeReglable Horloge { get; } = new(new DateTimeOffset(2026, 12, 3, 12, 0, 0, TimeSpan.Zero));

    public Guid TenantA { get; } = Guid.NewGuid();
    public Guid TenantB { get; } = Guid.NewGuid();
    public Guid UtilisateurA { get; } = Guid.NewGuid();
    public Guid UtilisateurB { get; } = Guid.NewGuid();

    public FacturationDbContext Contexte(Guid tenantId, Guid utilisateurId)
    {
        var options = new DbContextOptionsBuilder<FacturationDbContext>().UseInMemoryDatabase(_base).Options;
        var db = new FacturationDbContext(options, new CompagnieFixe(tenantId, utilisateurId));
        _contextes.Add(db);
        return db;
    }

    public FacturesService Factures(Guid tenantId, Guid? utilisateurId = null)
    {
        var compagnie = new CompagnieFixe(tenantId, utilisateurId ?? Guid.NewGuid());
        return new FacturesService(Contexte(compagnie.TenantId, compagnie.UtilisateurId), compagnie, Revisions, Horloge);
    }

    public EmetteurService Emetteur(Guid tenantId, Guid? utilisateurId = null)
    {
        var compagnie = new CompagnieFixe(tenantId, utilisateurId ?? Guid.NewGuid());
        return new EmetteurService(Contexte(compagnie.TenantId, compagnie.UtilisateurId), compagnie, Revisions, Horloge);
    }

    public FacturesService FacturesA => Factures(TenantA, UtilisateurA);
    public FacturesService FacturesB => Factures(TenantB, UtilisateurB);

    /// <summary>Toutes les lignes, toutes compagnies confondues (filtre global ignore).</summary>
    public List<Facture> ToutesLesFactures() =>
        Contexte(Guid.Empty, Guid.Empty).Factures.IgnoreQueryFilters().AsNoTracking().ToList();

    public static FactureRequete Requete(
        string numero = "F-0001",
        string client = "Client inc.",
        decimal tps = 5m,
        decimal tvq = 9.975m,
        params LigneDto[] lignes) => new(
        numero,
        new DateOnly(2026, 12, 3),
        client,
        "1 rue Principale",
        tps,
        tvq,
        "Merci.",
        lignes.Length == 0 ? [new LigneDto("Travaux", 1m, 100m)] : lignes,
        new EmetteurInstantane("Ma Compagnie", "Adresse", "123 RT0001", "456 TQ0001"));

    public void Dispose()
    {
        foreach (var db in _contextes) db.Dispose();
    }
}
