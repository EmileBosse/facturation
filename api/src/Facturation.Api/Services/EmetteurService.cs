using Facturation.Api.Autorisation;
using Facturation.Api.Donnees;
using Facturation.Api.Models;
using Microsoft.EntityFrameworkCore;

namespace Facturation.Api.Services;

/// <summary>Profil emetteur de la compagnie : une ligne, partagee par tous ses utilisateurs.</summary>
public sealed class EmetteurService(
    FacturationDbContext db,
    ICompagnieCourante compagnie,
    ISourceDeRevision revisions,
    TimeProvider horloge)
{
    /// <summary>Taille maximale du logo, decode (meme limite que le choix de fichier du front).</summary>
    public const int LogoOctetsMax = 1_000_000;

    public const decimal TpsParDefaut = 5m;
    public const decimal TvqParDefaut = 9.975m;

    public async Task<EmetteurReponse> LireAsync(CancellationToken ct = default)
    {
        var emetteur = await db.Emetteurs.AsNoTracking().FirstOrDefaultAsync(ct)
                       ?? throw new IntrouvableException("Aucun profil émetteur pour cette compagnie.");
        return VersReponse(emetteur);
    }

    /// <summary>Cree ou remplace le profil (le dernier enregistrement gagne).</summary>
    public async Task<EmetteurReponse> EnregistrerAsync(EmetteurRequete requete, CancellationToken ct = default)
    {
        var logo = (requete.Logo ?? string.Empty).Trim();
        VerifierLogo(logo);

        var erreurs = new Dictionary<string, string[]>();
        var nom = Validation.Texte(requete.Nom, "nom", 200, erreurs);
        var infos = Validation.Texte(requete.Infos, "infos", 2000, erreurs);
        var noTps = Validation.Texte(requete.NoTps, "noTps", 60, erreurs);
        var noTvq = Validation.Texte(requete.NoTvq, "noTvq", 60, erreurs);
        var notes = Validation.Texte(requete.Notes, "notes", 4000, erreurs);
        var tps = Validation.Taux(requete.Tps ?? TpsParDefaut, "tps", erreurs);
        var tvq = Validation.Taux(requete.Tvq ?? TvqParDefaut, "tvq", erreurs);
        if (erreurs.Count > 0) throw new ValidationException(erreurs);

        var emetteur = await db.Emetteurs.FirstOrDefaultAsync(ct);
        if (emetteur is null)
        {
            emetteur = new Emetteur { TenantId = compagnie.TenantId };
            db.Emetteurs.Add(emetteur);
        }

        emetteur.Logo = logo;
        emetteur.Nom = nom;
        emetteur.Infos = infos;
        emetteur.NoTps = noTps;
        emetteur.NoTvq = noTvq;
        emetteur.Tps = tps;
        emetteur.Tvq = tvq;
        emetteur.Notes = notes;
        emetteur.Revision = await revisions.SuivanteAsync(ct);
        emetteur.ModifieLe = horloge.GetUtcNow();
        emetteur.ModifiePar = compagnie.UtilisateurId;

        await db.SaveChangesAsync(ct);
        return VersReponse(emetteur);
    }

    /// <summary>Data URL d'image, 1 Mo decode au plus (413 au-dela, 400 si ce n'est pas une image).</summary>
    internal static void VerifierLogo(string logo)
    {
        if (logo.Length == 0) return;

        if (!logo.StartsWith("data:image/", StringComparison.OrdinalIgnoreCase))
        {
            throw new ValidationException("logo", "Le logo doit être une image (data URL).");
        }

        var virgule = logo.IndexOf(',');
        if (virgule < 0) throw new ValidationException("logo", "Le logo doit être une image (data URL).");

        var entete = logo[..virgule];
        var contenu = logo.Length - virgule - 1;
        long octets = entete.EndsWith(";base64", StringComparison.OrdinalIgnoreCase)
            ? contenu / 4L * 3L - (logo.EndsWith("==") ? 2 : logo.EndsWith('=') ? 1 : 0)
            : contenu;

        if (octets > LogoOctetsMax)
        {
            throw new TropVolumineuxException("logo", "Le logo dépasse 1 Mo. Choisissez une image plus légère.");
        }
    }

    private static EmetteurReponse VersReponse(Emetteur e) => new(
        e.Logo, e.Nom, e.Infos, e.NoTps, e.NoTvq, e.Tps, e.Tvq, e.Notes, e.Revision, e.ModifieLe);
}

/// <summary>Petites regles de validation communes aux deux services.</summary>
internal static class Validation
{
    public static string Texte(string? valeur, string champ, int max, Dictionary<string, string[]> erreurs)
    {
        var texte = valeur ?? string.Empty;
        if (texte.Length > max) erreurs[champ] = [$"{max} caractères au plus."];
        return texte;
    }

    public static decimal Taux(decimal taux, string champ, Dictionary<string, string[]> erreurs)
    {
        if (taux is < 0m or > 100m) erreurs[champ] = ["Le taux doit être entre 0 et 100 %."];
        else if (decimal.Round(taux, 3) != taux) erreurs[champ] = ["Trois décimales au plus."];
        return taux;
    }
}
