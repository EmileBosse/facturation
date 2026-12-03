using Facturation.Api.Models;
using Facturation.Api.Services;

namespace Facturation.UnitTests;

/// <summary>
/// Chaque ligne appartient a la compagnie du jeton. Une autre compagnie ne la voit pas, ne la
/// modifie pas, ne la supprime pas — meme en connaissant son identifiant.
/// </summary>
public class IsolationTests
{
    [Fact]
    public async Task Une_autre_compagnie_ne_voit_pas_les_factures()
    {
        using var banc = new BancEssai();
        await banc.FacturesA.EnregistrerAsync(Guid.NewGuid(), BancEssai.Requete());

        var pageB = await banc.FacturesB.TirerAsync(0);

        Assert.Empty(pageB.Elements);
        Assert.Single((await banc.FacturesA.TirerAsync(0)).Elements);
    }

    [Fact]
    public async Task Le_meme_identifiant_dans_deux_compagnies_fait_deux_lignes()
    {
        using var banc = new BancEssai();
        var id = Guid.NewGuid();

        await banc.FacturesA.EnregistrerAsync(id, BancEssai.Requete(client: "Client de A"));
        await banc.FacturesB.EnregistrerAsync(id, BancEssai.Requete(client: "Client de B"));

        var lignes = banc.ToutesLesFactures().Where(f => f.Id == id).ToList();
        Assert.Equal(2, lignes.Count);
        Assert.Equal("Client de A", lignes.Single(f => f.TenantId == banc.TenantA).ClientNom);
        Assert.Equal("Client de B", lignes.Single(f => f.TenantId == banc.TenantB).ClientNom);
    }

    [Fact]
    public async Task Une_autre_compagnie_ne_supprime_pas_une_facture_qu_elle_ne_possede_pas()
    {
        using var banc = new BancEssai();
        var id = Guid.NewGuid();
        await banc.FacturesA.EnregistrerAsync(id, BancEssai.Requete());

        await banc.FacturesB.SupprimerAsync(id);

        var facture = banc.ToutesLesFactures().Single();
        Assert.Equal(banc.TenantA, facture.TenantId);
        Assert.Null(facture.SupprimeLe);
    }

    [Fact]
    public async Task Un_meme_numero_est_libre_dans_une_autre_compagnie()
    {
        using var banc = new BancEssai();
        await banc.FacturesA.EnregistrerAsync(Guid.NewGuid(), BancEssai.Requete("F-0001"));

        var b = await banc.FacturesB.EnregistrerAsync(Guid.NewGuid(), BancEssai.Requete("F-0001"));

        Assert.Equal("F-0001", b.Numero);
        Assert.Equal("F-0002", await banc.FacturesB.ProchainNumeroAsync());
    }

    [Fact]
    public async Task Le_profil_emetteur_est_propre_a_chaque_compagnie()
    {
        using var banc = new BancEssai();
        await banc.Emetteur(banc.TenantA).EnregistrerAsync(
            new EmetteurRequete("", "Compagnie A", "Adresse A", "", "", 5m, 9.975m, ""));

        await Assert.ThrowsAsync<IntrouvableException>(() => banc.Emetteur(banc.TenantB).LireAsync());

        await banc.Emetteur(banc.TenantB).EnregistrerAsync(
            new EmetteurRequete("", "Compagnie B", "", "", "", 5m, 9.975m, ""));

        Assert.Equal("Compagnie A", (await banc.Emetteur(banc.TenantA).LireAsync()).Nom);
        Assert.Equal("Compagnie B", (await banc.Emetteur(banc.TenantB).LireAsync()).Nom);
    }
}
