using Commun.Authentification;
using Commun.Donnees;
using Facturation.Api.Autorisation;
using Facturation.Api.Donnees;
using Facturation.Api.Services;
using Microsoft.AspNetCore.HttpOverrides;
using Microsoft.EntityFrameworkCore;

var builder = WebApplication.CreateBuilder(args);

// ------------------------------------------------------------------ base apps, schema facturation

var chaine = builder.Configuration.GetConnectionString("Apps");
if (string.IsNullOrWhiteSpace(chaine))
{
    throw new InvalidOperationException(
        "ConnectionStrings:Apps est obligatoire (base « apps », role facturation_api). Voir api/.env.example.");
}

chaine = ChaineDeConnexion.Normaliser(chaine);

builder.Services.AddDbContext<FacturationDbContext>(options =>
    options.UseNpgsql(chaine, npgsql => npgsql.EnableRetryOnFailure(3, TimeSpan.FromSeconds(5), null)));

var migrations = builder.Configuration.GetSection(MigrationOptions.SectionName).Get<MigrationOptions>()
                 ?? new MigrationOptions();
if (string.IsNullOrWhiteSpace(migrations.Schema)) migrations.Schema = FacturationDbContext.Schema;
if (migrations.Schema != FacturationDbContext.Schema)
{
    // Les scripts qualifient leurs objets « facturation.* » et le modele EF aussi : un autre
    // schema placerait le changelog d'un cote et les tables de l'autre.
    throw new InvalidOperationException(
        $"Database:Schema doit valoir « {FacturationDbContext.Schema} » (recu « {migrations.Schema} »).");
}

builder.Services.AddSingleton(provider => new DatabaseMigrator(
    chaine, migrations, provider.GetRequiredService<ILogger<DatabaseMigrator>>()));

builder.Services.AddSingleton(TimeProvider.System);
builder.Services.AddHttpContextAccessor();
builder.Services.AddScoped<ICompagnieCourante, CompagnieDuJeton>();
builder.Services.AddScoped<ISourceDeRevision, RevisionPostgres>();
builder.Services.AddScoped<EmetteurService>();
builder.Services.AddScoped<FacturesService>();

// ------------------------------------------------------------------ jetons

// Jetons RS256 emis par Auth, verifies avec sa cle publique (JWKS). Audience « facturation » :
// un jeton Chantier ou Plan ne passe pas. Politique : jeton de compagnie, partout.
builder.Services.AddAuthentificationCommune(builder.Configuration, ApplicationKeys.Facturation);
builder.Services.AjouterAutorisationCompagnie();

// ------------------------------------------------------------------ garde-fous

// Derriere le proxy de l'hebergeur : schema et IP reels du client dans les journaux.
builder.Services.Configure<ForwardedHeadersOptions>(options =>
{
    options.ForwardedHeaders = ForwardedHeaders.XForwardedFor | ForwardedHeaders.XForwardedProto;
    options.KnownIPNetworks.Clear();
    options.KnownProxies.Clear();
});

var origines = builder.Configuration.GetSection("Cors:Origins").Get<string[]>() ?? [];
builder.Services.AddCors(options => options.AddDefaultPolicy(politique =>
{
    if (origines.Length == 0) politique.SetIsOriginAllowed(_ => false);
    else politique.WithOrigins(origines).AllowAnyHeader().AllowAnyMethod();
}));

builder.Services.AddControllers();

// Les erreurs se lisent en francais. Une ErreurMetier porte deja son titre ; les reponses
// produites par ASP.NET lui-meme (401, 403, corps illisible, panne) recoivent le leur.
builder.Services.AddProblemDetails(options => options.CustomizeProblemDetails = contexte =>
{
    if (contexte.Exception is ErreurMetier) return;

    var statut = contexte.ProblemDetails.Status ?? contexte.HttpContext.Response.StatusCode;
    contexte.ProblemDetails.Title = statut switch
    {
        400 => "Demande invalide",
        401 => "Non authentifié",
        403 => "Accès refusé",
        404 => "Introuvable",
        405 => "Méthode non permise",
        413 => "Contenu trop volumineux",
        415 => "Type de contenu non pris en charge",
        >= 500 => "Erreur du serveur",
        _ => contexte.ProblemDetails.Title
    };

    if (statut >= 500)
    {
        contexte.ProblemDetails.Detail ??=
            "L'opération n'a pas été enregistrée. L'incident est tracé : transmettez "
            + "l'identifiant ci-dessous si le problème persiste.";
    }
});
builder.Services.AddExceptionHandler<ErreurMetierHandler>();

var app = builder.Build();

app.UseForwardedHeaders();
app.UseExceptionHandler();
app.UseStatusCodePages();
app.UseCors();
app.UseAuthentication();
app.UseAuthorization();
app.MapControllers();

// ------------------------------------------------------------------ demarrage

var migrerSeulement = args.Contains("--migrate-only");
if (migrerSeulement || app.Configuration.GetValue("Database:MigrateOnStartup", false))
{
    app.Services.GetRequiredService<DatabaseMigrator>().Migrate();
}

if (migrerSeulement) return;

app.Run();

public partial class Program;
