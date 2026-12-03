using Commun.Donnees;
using Facturation.Api.Autorisation;
using Microsoft.EntityFrameworkCore;

namespace Facturation.Api.Donnees;

/// <summary>
/// Schema <c>facturation</c> de la base <c>apps</c>. Le schema SQL fait foi
/// (<c>api/db/migrations</c>) : ce modele le projette, il ne le cree pas.
/// </summary>
/// <remarks>
/// Isolation : un filtre de requete global restreint chaque table a la compagnie du jeton.
/// Il ne s'applique pas a <c>Find</c> : ne jamais l'utiliser ici, toujours une requete.
/// </remarks>
public sealed class FacturationDbContext(DbContextOptions<FacturationDbContext> options, ICompagnieCourante compagnie)
    : DbContext(options)
{
    public const string Schema = "facturation";

    public DbSet<Emetteur> Emetteurs => Set<Emetteur>();
    public DbSet<Facture> Factures => Set<Facture>();

    /// <summary>
    /// Compagnie courante, relue a chaque requete : EF parametre les membres du contexte
    /// utilises dans un filtre global (le modele, lui, est construit une seule fois).
    /// </summary>
    internal Guid TenantCourant => compagnie.TenantId;

    protected override void OnModelCreating(ModelBuilder modelBuilder)
    {
        modelBuilder.HasDefaultSchema(Schema);

        modelBuilder.Entity<Emetteur>(e =>
        {
            e.HasKey(x => x.TenantId);
            e.Property(x => x.TenantId).ValueGeneratedNever();
            e.Property(x => x.Tps).HasPrecision(6, 3);
            e.Property(x => x.Tvq).HasPrecision(6, 3);
            e.HasQueryFilter(x => x.TenantId == TenantCourant);
        });

        modelBuilder.Entity<Facture>(e =>
        {
            e.HasKey(x => new { x.TenantId, x.Id });
            e.Property(x => x.Id).ValueGeneratedNever();
            e.Property(x => x.Tps).HasPrecision(6, 3);
            e.Property(x => x.Tvq).HasPrecision(6, 3);
            e.Property(x => x.SousTotal).HasPrecision(15, 2);
            e.Property(x => x.Total).HasPrecision(15, 2);
            e.Property(x => x.Lignes).HasColumnType("jsonb");
            e.HasIndex(x => new { x.TenantId, x.Revision }).HasDatabaseName("facture_revision");
            e.HasQueryFilter(x => x.TenantId == TenantCourant);
        });

        NamingConventions.ApplySnakeCase(modelBuilder);
    }
}
