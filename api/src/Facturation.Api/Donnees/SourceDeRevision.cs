using Microsoft.EntityFrameworkCore;

namespace Facturation.Api.Donnees;

/// <summary>
/// Donne la revision de la prochaine ecriture. En production, la sequence du schema ; dans les
/// tests, un compteur (EF InMemory n'execute pas de SQL).
/// </summary>
public interface ISourceDeRevision
{
    Task<long> SuivanteAsync(CancellationToken ct = default);
}

/// <summary><c>nextval('facturation.revision')</c>, pris juste avant l'ecriture.</summary>
public sealed class RevisionPostgres(FacturationDbContext db) : ISourceDeRevision
{
    public async Task<long> SuivanteAsync(CancellationToken ct = default)
    {
        // Schema ecrit en dur : c'est celui des scripts (qualifies) et de HasDefaultSchema.
        var valeurs = await db.Database
            .SqlQueryRaw<long>("SELECT nextval('facturation.revision') AS \"Value\"")
            .ToListAsync(ct);
        return valeurs[0];
    }
}
