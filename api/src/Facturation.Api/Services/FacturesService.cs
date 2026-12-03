using System.Text.Json;
using Facturation.Api.Autorisation;
using Facturation.Api.Donnees;
using Facturation.Api.Models;
using Microsoft.EntityFrameworkCore;
using Npgsql;

namespace Facturation.Api.Services;

/// <summary>
/// Factures de la compagnie et leur synchro (doc/architecture.md §8.2). Le dernier
/// enregistrement gagne, par facture ; une suppression laisse une pierre tombale.
/// </summary>
public sealed class FacturesService(
    FacturationDbContext db,
    ICompagnieCourante compagnie,
    ISourceDeRevision revisions,
    TimeProvider horloge)
{
    public const int TaillePage = 200;

    /// <summary>
    /// Age au-dessous duquel une ligne ne fait pas avancer le curseur. Une transaction qui a pris
    /// une revision plus basse peut valider apres une plus haute : on la relira au tirage suivant.
    /// </summary>
    public static readonly TimeSpan DelaiDeStabilite = TimeSpan.FromSeconds(5);

    public const string NumeroParDefaut = "F-0001";
    public const string IndexNumero = "facture_numero_unique";

    private static readonly JsonSerializerOptions Json = new(JsonSerializerDefaults.Web);

    // ------------------------------------------------------------------ synchro

    /// <summary>
    /// Lignes de revision &gt; <paramref name="depuis"/>, par revision croissante, pierres tombales
    /// comprises. Le curseur s'arrete au premier element de moins de 5 secondes ; dans ce cas
    /// <c>suite</c> est faux, sinon le client tirerait la meme page en boucle.
    /// </summary>
    public async Task<PageSynchro<FactureReponse>> TirerAsync(long depuis, CancellationToken ct = default)
    {
        depuis = Math.Max(0, depuis);

        var lignes = await db.Factures.AsNoTracking()
            .Where(f => f.Revision > depuis)
            .OrderBy(f => f.Revision)
            .Take(TaillePage + 1)
            .ToListAsync(ct);

        var page = lignes.Take(TaillePage).ToList();
        var seuil = horloge.GetUtcNow() - DelaiDeStabilite;

        var curseur = depuis;
        var pageStable = true;
        foreach (var facture in page)
        {
            if (facture.ModifieLe >= seuil)
            {
                pageStable = false;
                break;
            }

            curseur = facture.Revision;
        }

        return new PageSynchro<FactureReponse>(
            page.Select(VersReponse).ToList(),
            curseur,
            Suite: pageStable && lignes.Count > TaillePage);
    }

    // ------------------------------------------------------------------ ecriture

    /// <summary>Cree ou remplace la facture <paramref name="id"/> ; ressuscite une pierre tombale.</summary>
    public async Task<FactureReponse> EnregistrerAsync(Guid id, FactureRequete requete, CancellationToken ct = default)
    {
        if (id == Guid.Empty) throw new ValidationException("id", "Identifiant de facture invalide.");

        var (numero, date, lignes) = Valider(requete);
        var emetteur = requete.Emetteur ?? new EmetteurInstantane(null, null, null, null);
        var tps = requete.Tps ?? EmetteurService.TpsParDefaut;
        var tvq = requete.Tvq ?? EmetteurService.TvqParDefaut;
        var totaux = Calculs.CalculerTotaux(lignes, tps, tvq);

        if (Math.Abs(totaux.Total) >= 1_000_000_000_000m)
        {
            throw new ValidationException("lignes", "Le total de la facture dépasse la limite permise.");
        }

        var numeroMinuscule = numero.ToLower();
        var pris = await db.Factures.AnyAsync(
            f => f.Id != id && f.SupprimeLe == null && f.Numero.ToLower() == numeroMinuscule, ct);
        if (pris) throw NumeroPris(numero);

        var maintenant = horloge.GetUtcNow();
        var facture = await db.Factures.FirstOrDefaultAsync(f => f.Id == id, ct);
        if (facture is null)
        {
            facture = new Facture
            {
                TenantId = compagnie.TenantId,
                Id = id,
                CreeLe = maintenant,
                CreePar = compagnie.UtilisateurId
            };
            db.Factures.Add(facture);
        }

        facture.Numero = numero;
        facture.Date = date;
        facture.ClientNom = requete.ClientNom ?? string.Empty;
        facture.ClientInfos = requete.ClientInfos ?? string.Empty;
        facture.EmetteurNom = emetteur.Nom ?? string.Empty;
        facture.EmetteurInfos = emetteur.Infos ?? string.Empty;
        facture.EmetteurNoTps = emetteur.NoTps ?? string.Empty;
        facture.EmetteurNoTvq = emetteur.NoTvq ?? string.Empty;
        facture.Tps = tps;
        facture.Tvq = tvq;
        facture.Notes = requete.Notes ?? string.Empty;
        facture.Lignes = JsonSerializer.Serialize(lignes, Json);
        facture.SousTotal = totaux.SousTotal;
        facture.Total = totaux.Total;
        facture.Revision = await revisions.SuivanteAsync(ct);
        facture.ModifieLe = maintenant;
        facture.ModifiePar = compagnie.UtilisateurId;
        facture.SupprimeLe = null;

        try
        {
            await db.SaveChangesAsync(ct);
        }
        catch (DbUpdateException ex) when (ex.InnerException is PostgresException { SqlState: PostgresErrorCodes.UniqueViolation } pg)
        {
            // Deux ecritures simultanees : l'index partiel tranche le numero, la cle primaire
            // tranche deux creations du meme id (le client renverra, et remplacera).
            if (pg.ConstraintName == IndexNumero) throw NumeroPris(numero);
            throw new ConflitException("Écriture concurrente",
                "La facture a été modifiée en même temps ailleurs. Réessayez.");
        }

        return VersReponse(facture);
    }

    /// <summary>Pierre tombale. Idempotent : une facture absente ou deja supprimee ne change pas.</summary>
    public async Task SupprimerAsync(Guid id, CancellationToken ct = default)
    {
        var facture = await db.Factures.FirstOrDefaultAsync(f => f.Id == id, ct);
        if (facture is null || facture.SupprimeLe is not null) return;

        var maintenant = horloge.GetUtcNow();
        facture.Revision = await revisions.SuivanteAsync(ct);
        facture.SupprimeLe = maintenant;
        facture.ModifieLe = maintenant;
        facture.ModifiePar = compagnie.UtilisateurId;
        await db.SaveChangesAsync(ct);
    }

    /// <summary>
    /// Le plus grand numero vivant de la compagnie (par son dernier nombre), incremente comme
    /// numeroSuivant du front, en sautant ceux qui seraient deja pris.
    /// </summary>
    public async Task<string> ProchainNumeroAsync(CancellationToken ct = default)
    {
        var vivantes = await db.Factures.AsNoTracking()
            .Where(f => f.SupprimeLe == null)
            .Select(f => new { f.Numero, f.CreeLe })
            .ToListAsync(ct);

        var plusGrand = vivantes
            .Select(f => new { f.Numero, f.CreeLe, Valeur = Calculs.ValeurDuNumero(f.Numero) })
            .Where(f => f.Valeur is not null)
            .OrderByDescending(f => f.Valeur)
            .ThenByDescending(f => f.CreeLe)
            .FirstOrDefault();

        var pris = vivantes.Select(f => f.Numero.ToLower()).ToHashSet();
        var candidat = plusGrand is null ? NumeroParDefaut : Calculs.NumeroSuivant(plusGrand.Numero);

        // Borne : un numero plus haut peut exister sous un autre prefixe (« A-0008 » et « F-0008 »).
        for (var essai = 0; essai < 1000 && pris.Contains(candidat.ToLower()); essai++)
        {
            candidat = Calculs.NumeroSuivant(candidat);
        }

        return candidat;
    }

    // ------------------------------------------------------------------ outils

    private static (string Numero, DateOnly Date, List<LigneFacture> Lignes) Valider(FactureRequete requete)
    {
        var erreurs = new Dictionary<string, string[]>();

        var numero = (requete.Numero ?? string.Empty).Trim();
        if (numero.Length == 0) erreurs["numero"] = ["Le numéro est obligatoire."];
        else if (numero.Length > 60) erreurs["numero"] = ["60 caractères au plus."];

        if (requete.Date is null) erreurs["date"] = ["La date est obligatoire."];

        Validation.Texte(requete.ClientNom, "clientNom", 200, erreurs);
        Validation.Texte(requete.ClientInfos, "clientInfos", 2000, erreurs);
        Validation.Texte(requete.Notes, "notes", 4000, erreurs);
        Validation.Texte(requete.Emetteur?.Nom, "emetteur.nom", 200, erreurs);
        Validation.Texte(requete.Emetteur?.Infos, "emetteur.infos", 2000, erreurs);
        Validation.Texte(requete.Emetteur?.NoTps, "emetteur.noTps", 60, erreurs);
        Validation.Texte(requete.Emetteur?.NoTvq, "emetteur.noTvq", 60, erreurs);
        Validation.Taux(requete.Tps ?? EmetteurService.TpsParDefaut, "tps", erreurs);
        Validation.Taux(requete.Tvq ?? EmetteurService.TvqParDefaut, "tvq", erreurs);

        var recues = requete.Lignes ?? [];
        if (recues.Count > 500) erreurs["lignes"] = ["500 lignes au plus."];

        var lignes = new List<LigneFacture>(recues.Count);
        for (var i = 0; i < recues.Count && i < 500; i++)
        {
            var l = recues[i] ?? new LigneDto(null, null, null);
            var quantite = l.Quantite ?? 0m;
            var prix = l.Prix ?? 0m;

            if ((l.Description ?? string.Empty).Length > 2000)
                erreurs[$"lignes[{i}].description"] = ["2000 caractères au plus."];
            if (Math.Abs(quantite) > 1_000_000m)
                erreurs[$"lignes[{i}].quantite"] = ["La quantité dépasse la limite permise."];
            if (Math.Abs(prix) > 1_000_000_000m)
                erreurs[$"lignes[{i}].prix"] = ["Le prix dépasse la limite permise."];

            lignes.Add(new LigneFacture(l.Description ?? string.Empty, quantite, prix));
        }

        if (erreurs.Count > 0) throw new ValidationException(erreurs);
        return (numero, requete.Date!.Value, lignes);
    }

    private static ConflitException NumeroPris(string numero) => new(
        "Numéro déjà utilisé",
        $"Le numéro {numero} est déjà utilisé par une autre facture de la compagnie.",
        new Dictionary<string, string[]> { ["numero"] = ["Ce numéro est déjà utilisé par une autre facture."] });

    internal static FactureReponse VersReponse(Facture f)
    {
        var lignes = JsonSerializer.Deserialize<List<LigneFacture>>(f.Lignes, Json) ?? [];
        return new FactureReponse(
            f.Id,
            f.Numero,
            f.Date,
            f.ClientNom,
            f.ClientInfos,
            f.Tps,
            f.Tvq,
            f.Notes,
            lignes.Select(l => new LigneDto(l.Description, l.Quantite, l.Prix)).ToList(),
            new EmetteurInstantane(f.EmetteurNom, f.EmetteurInfos, f.EmetteurNoTps, f.EmetteurNoTvq),
            f.SousTotal,
            f.Total,
            f.Revision,
            f.CreeLe,
            f.CreePar,
            f.ModifieLe,
            f.ModifiePar,
            f.SupprimeLe is not null);
    }
}
