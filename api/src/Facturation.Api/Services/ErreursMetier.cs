using Microsoft.AspNetCore.Diagnostics;
using Microsoft.AspNetCore.Mvc;

namespace Facturation.Api.Services;

/// <summary>
/// Un service ne connait pas HTTP : il leve une de ces exceptions et
/// <see cref="ErreurMetierHandler"/> la traduit en ProblemDetails. Meme motif qu'Auth et Vendeur.
/// </summary>
public abstract class ErreurMetier(string titre, string detail, IDictionary<string, string[]>? erreurs = null)
    : Exception(detail)
{
    public string Titre { get; } = titre;
    public string Detail { get; } = detail;

    /// <summary>Detail champ par champ, rendu dans <c>errors</c> (comme une ValidationProblem).</summary>
    public IDictionary<string, string[]>? Erreurs { get; } = erreurs;

    public abstract int CodeStatut { get; }
}

/// <summary>404 — la ressource demandee n'existe pas (dans cette compagnie).</summary>
public sealed class IntrouvableException(string detail = "Ressource introuvable.")
    : ErreurMetier("Introuvable", detail)
{
    public override int CodeStatut => StatusCodes.Status404NotFound;
}

/// <summary>400 — la demande est mal formee. Porte le detail champ par champ.</summary>
public sealed class ValidationException(IDictionary<string, string[]> erreurs)
    : ErreurMetier("Demande invalide", "Un ou plusieurs champs sont invalides.", erreurs)
{
    public ValidationException(string champ, string message)
        : this(new Dictionary<string, string[]> { [champ] = [message] }) { }

    public override int CodeStatut => StatusCodes.Status400BadRequest;
}

/// <summary>409 — la demande est bien formee mais l'etat courant l'interdit.</summary>
public sealed class ConflitException(string titre, string detail, IDictionary<string, string[]>? erreurs = null)
    : ErreurMetier(titre, detail, erreurs)
{
    public override int CodeStatut => StatusCodes.Status409Conflict;
}

/// <summary>413 — un contenu depasse la taille permise (le logo).</summary>
public sealed class TropVolumineuxException(string champ, string message)
    : ErreurMetier("Contenu trop volumineux", message, new Dictionary<string, string[]> { [champ] = [message] })
{
    public override int CodeStatut => StatusCodes.Status413PayloadTooLarge;
}

/// <summary>
/// Traduit les refus metier en ProblemDetails. Tout le reste remonte intact vers le
/// gestionnaire par defaut : une exception imprevue doit rester une 500 bruyante.
/// </summary>
public sealed class ErreurMetierHandler(IProblemDetailsService problemes) : IExceptionHandler
{
    public async ValueTask<bool> TryHandleAsync(HttpContext contexte, Exception exception, CancellationToken ct)
    {
        if (exception is not ErreurMetier erreur) return false;

        contexte.Response.StatusCode = erreur.CodeStatut;
        var details = new ProblemDetails { Title = erreur.Titre, Detail = erreur.Detail, Status = erreur.CodeStatut };
        if (erreur.Erreurs is not null) details.Extensions["errors"] = erreur.Erreurs;

        return await problemes.TryWriteAsync(new ProblemDetailsContext
        {
            HttpContext = contexte, ProblemDetails = details, Exception = exception
        });
    }
}
