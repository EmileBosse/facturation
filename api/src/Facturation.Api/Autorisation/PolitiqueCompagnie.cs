using System.Security.Claims;
using Commun.Authentification;
using Microsoft.AspNetCore.Authorization;

namespace Facturation.Api.Autorisation;

/// <summary>
/// Toute l'API exige un jeton de compagnie (<c>scope=tenant</c>) qui designe sa compagnie
/// (<c>tid</c>) et son utilisateur (<c>sub</c>). Tout le monde dans la compagnie a acces : aucun
/// role requis. La politique est aussi la politique par defaut et de repli : une route oubliee
/// sans attribut reste fermee, et un jeton plateforme (sans <c>tid</c>) n'ouvre rien.
/// </summary>
public static class PolitiqueCompagnie
{
    public const string Nom = "compagnie";

    public static AuthorizationPolicy Construire() => new AuthorizationPolicyBuilder()
        .RequireAuthenticatedUser()
        .RequireClaim(AppClaims.Scope, TokenScopes.Tenant)
        .RequireClaim(AppClaims.TenantId)
        .RequireClaim(AppClaims.Subject)
        .Build();

    public static IServiceCollection AjouterAutorisationCompagnie(this IServiceCollection services)
    {
        var politique = Construire();

        services.AddAuthorizationBuilder()
            .SetDefaultPolicy(politique)
            .SetFallbackPolicy(politique)
            .AddPolicy(Nom, politique);

        return services;
    }
}

/// <summary>
/// La compagnie et l'utilisateur de la requete. Aucun identifiant de compagnie ne vient du
/// client : seulement du jeton.
/// </summary>
public interface ICompagnieCourante
{
    Guid TenantId { get; }
    Guid UtilisateurId { get; }
}

/// <summary>Lit <c>tid</c> et <c>sub</c> dans le jeton de la requete HTTP courante.</summary>
public sealed class CompagnieDuJeton(IHttpContextAccessor acces) : ICompagnieCourante
{
    public Guid TenantId => Lire(AppClaims.TenantId);
    public Guid UtilisateurId => Lire(AppClaims.Subject);

    private Guid Lire(string claim)
    {
        var valeur = acces.HttpContext?.User.FindFirstValue(claim);
        return Guid.TryParse(valeur, out var id)
            ? id
            : throw new InvalidOperationException($"Jeton sans « {claim} » exploitable : la politique aurait du le refuser.");
    }
}
