using System.Text.RegularExpressions;
using Facturation.Api.Donnees;
using Microsoft.EntityFrameworkCore;

namespace Facturation.UnitTests;

/// <summary>
/// Le script SQL fait foi et le modele EF le projette. Sans base de donnees, on verifie au moins
/// que chaque table et chaque colonne du modele (fournisseur Npgsql) existe dans V1.
/// </summary>
public class ModeleTests
{
    private static string ScriptV1()
    {
        var dossier = new DirectoryInfo(AppContext.BaseDirectory);
        while (dossier is not null && !Directory.Exists(Path.Combine(dossier.FullName, "db", "migrations")))
        {
            dossier = dossier.Parent;
        }

        Assert.NotNull(dossier);
        return File.ReadAllText(Path.Combine(dossier!.FullName, "db", "migrations", "V1__facturation.sql"));
    }

    [Fact]
    public void Chaque_colonne_du_modele_existe_dans_le_script()
    {
        var options = new DbContextOptionsBuilder<FacturationDbContext>()
            .UseNpgsql("Host=localhost;Database=apps")
            .Options;
        using var db = new FacturationDbContext(options, new CompagnieFixe(Guid.Empty, Guid.Empty));
        var script = ScriptV1();

        foreach (var entite in db.Model.GetEntityTypes())
        {
            Assert.Equal(FacturationDbContext.Schema, entite.GetSchema());

            var table = entite.GetTableName()!;
            var bloc = Regex.Match(script, $@"CREATE TABLE facturation\.{table} \((.*?)\n\);", RegexOptions.Singleline);
            Assert.True(bloc.Success, $"Table {table} absente du script.");

            var identifiant = Microsoft.EntityFrameworkCore.Metadata.StoreObjectIdentifier.Table(table, FacturationDbContext.Schema);
            foreach (var propriete in entite.GetProperties())
            {
                var colonne = propriete.GetColumnName(identifiant)!;
                Assert.Matches(new Regex($@"\n\s+{colonne}\s"), bloc.Groups[1].Value);
            }
        }
    }

    [Fact]
    public void Les_lignes_sont_en_jsonb_et_la_sequence_est_qualifiee()
    {
        var script = ScriptV1();

        Assert.Contains("CREATE SEQUENCE facturation.revision", script);
        Assert.Contains("ON facturation.facture (tenant_id, lower(numero))", script);
        Assert.Contains("WHERE supprime_le IS NULL", script);
        Assert.Matches(new Regex(@"\n\s+lignes\s+jsonb"), script);
    }
}
