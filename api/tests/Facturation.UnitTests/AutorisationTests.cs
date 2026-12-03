using System.Security.Claims;
using System.Security.Cryptography;
using Commun.Authentification;
using Facturation.Api.Autorisation;
using Microsoft.AspNetCore.Authentication.JwtBearer;
using Microsoft.AspNetCore.Authorization;
using Microsoft.Extensions.Configuration;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Options;
using Microsoft.IdentityModel.JsonWebTokens;
using Microsoft.IdentityModel.Tokens;

namespace Facturation.UnitTests;

/// <summary>
/// Premier verrou : JwtBearer tel que Program.cs le configure (audience <c>facturation</c>)
/// refuse un jeton emis pour une autre application.
/// </summary>
public class AudienceTests
{
    private static readonly RSA Cle = RSA.Create(2048);

    private static TokenValidationParameters Parametres()
    {
        var configuration = new ConfigurationBuilder()
            .AddInMemoryCollection(new Dictionary<string, string?>
            {
                ["Auth:Issuer"] = "auth",
                ["Auth:PublicKeyPem"] = Cle.ExportSubjectPublicKeyInfoPem()
            })
            .Build();

        var services = new ServiceCollection().AddLogging();
        services.AddAuthentificationCommune(configuration, ApplicationKeys.Facturation);

        return services.BuildServiceProvider()
            .GetRequiredService<IOptionsMonitor<JwtBearerOptions>>()
            .Get(JwtBearerDefaults.AuthenticationScheme)
            .TokenValidationParameters;
    }

    private static string Signer(params Claim[] claims) => new JsonWebTokenHandler().CreateToken(new SecurityTokenDescriptor
    {
        Issuer = "auth",
        Subject = new ClaimsIdentity(claims),
        Expires = DateTime.UtcNow.AddMinutes(15),
        SigningCredentials = new SigningCredentials(
            new RsaSecurityKey(Cle) { KeyId = CleRsa.Identifiant(Cle) }, SecurityAlgorithms.RsaSha256)
    });

    private static Claim[] JetonDeCompagnie(string audience) =>
    [
        new(AppClaims.Subject, Guid.NewGuid().ToString()),
        new(AppClaims.TenantId, Guid.NewGuid().ToString()),
        new(AppClaims.Scope, TokenScopes.Tenant),
        new(AppClaims.Audience, audience)
    ];

    [Theory]
    [InlineData(ApplicationKeys.Chantier)]
    [InlineData(ApplicationKeys.Plan)]
    [InlineData(ApplicationKeys.Vendeur)]
    public async Task Un_jeton_emis_pour_une_autre_application_ne_passe_pas(string audience)
    {
        var resultat = await new JsonWebTokenHandler().ValidateTokenAsync(Signer(JetonDeCompagnie(audience)), Parametres());

        Assert.False(resultat.IsValid);
        Assert.IsType<SecurityTokenInvalidAudienceException>(resultat.Exception);
    }

    [Fact]
    public async Task Un_jeton_facturation_passe_et_garde_ses_noms_courts()
    {
        var claims = JetonDeCompagnie(ApplicationKeys.Facturation);

        var resultat = await new JsonWebTokenHandler().ValidateTokenAsync(Signer(claims), Parametres());

        Assert.True(resultat.IsValid, resultat.Exception?.Message);
        Assert.Equal(claims[1].Value, resultat.ClaimsIdentity.FindFirst(AppClaims.TenantId)?.Value);
        Assert.Equal(TokenScopes.Tenant, resultat.ClaimsIdentity.FindFirst(AppClaims.Scope)?.Value);
    }

    [Fact]
    public async Task Un_jeton_signe_par_une_autre_cle_ne_passe_pas()
    {
        using var autre = RSA.Create(2048);
        var jeton = new JsonWebTokenHandler().CreateToken(new SecurityTokenDescriptor
        {
            Issuer = "auth",
            Subject = new ClaimsIdentity(JetonDeCompagnie(ApplicationKeys.Facturation)),
            Expires = DateTime.UtcNow.AddMinutes(15),
            SigningCredentials = new SigningCredentials(new RsaSecurityKey(autre), SecurityAlgorithms.RsaSha256)
        });

        var resultat = await new JsonWebTokenHandler().ValidateTokenAsync(jeton, Parametres());

        Assert.False(resultat.IsValid);
    }
}

/// <summary>
/// Second verrou : la politique (nommee, par defaut et de repli) exige un jeton de compagnie
/// avec <c>tid</c>. Un jeton plateforme, qui porte pourtant l'audience <c>facturation</c>, est
/// refuse : il n'a pas de compagnie.
/// </summary>
public class PolitiqueCompagnieTests
{
    private static readonly IServiceProvider Services = new ServiceCollection()
        .AddLogging()
        .AjouterAutorisationCompagnie()
        .BuildServiceProvider();

    private static ClaimsPrincipal Jeton(params Claim[] claims) =>
        new(new ClaimsIdentity(claims, authenticationType: "Bearer", AppClaims.Subject, AppClaims.Role));

    public static TheoryData<string> Politiques => ["nommee", "defaut", "repli"];

    private static async Task<bool> AutoriseAsync(ClaimsPrincipal utilisateur, string nom)
    {
        var options = Services.GetRequiredService<IOptions<AuthorizationOptions>>().Value;
        var politique = nom switch
        {
            "nommee" => options.GetPolicy(PolitiqueCompagnie.Nom),
            "defaut" => options.DefaultPolicy,
            _ => options.FallbackPolicy
        };
        return (await Services.GetRequiredService<IAuthorizationService>().AuthorizeAsync(utilisateur, null, politique!)).Succeeded;
    }

    [Theory]
    [MemberData(nameof(Politiques))]
    public async Task Un_jeton_de_compagnie_sans_role_est_accepte(string politique)
    {
        var utilisateur = Jeton(
            new Claim(AppClaims.Subject, Guid.NewGuid().ToString()),
            new Claim(AppClaims.TenantId, Guid.NewGuid().ToString()),
            new Claim(AppClaims.Scope, TokenScopes.Tenant));

        Assert.True(await AutoriseAsync(utilisateur, politique));
    }

    [Theory]
    [MemberData(nameof(Politiques))]
    public async Task Un_jeton_plateforme_est_refuse(string politique)
    {
        var vendeur = Jeton(
            [
                new Claim(AppClaims.Subject, Guid.NewGuid().ToString()),
                new Claim(AppClaims.Scope, TokenScopes.Platform),
                .. ApplicationKeys.Plateforme.Select(a => new Claim(AppClaims.Audience, a))
            ]);

        Assert.False(await AutoriseAsync(vendeur, politique));
    }

    [Theory]
    [MemberData(nameof(Politiques))]
    public async Task Un_jeton_de_compagnie_sans_tid_est_refuse(string politique)
    {
        var utilisateur = Jeton(
            new Claim(AppClaims.Subject, Guid.NewGuid().ToString()),
            new Claim(AppClaims.Scope, TokenScopes.Tenant));

        Assert.False(await AutoriseAsync(utilisateur, politique));
    }

    [Fact]
    public async Task Un_anonyme_est_refuse()
    {
        Assert.False(await AutoriseAsync(new ClaimsPrincipal(new ClaimsIdentity()), "repli"));
    }
}
