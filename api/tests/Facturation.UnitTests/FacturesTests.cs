using Facturation.Api.Models;
using Facturation.Api.Services;

namespace Facturation.UnitTests;

/// <summary>Numero unique par compagnie (409), totaux calcules par l'API, numero suivant, logo.</summary>
public class NumeroTests
{
    [Fact]
    public async Task Un_numero_pris_par_une_autre_facture_vivante_donne_409_sur_numero()
    {
        using var banc = new BancEssai();
        await banc.FacturesA.EnregistrerAsync(Guid.NewGuid(), BancEssai.Requete("F-0007"));

        var conflit = await Assert.ThrowsAsync<ConflitException>(
            () => banc.FacturesA.EnregistrerAsync(Guid.NewGuid(), BancEssai.Requete("f-0007")));

        Assert.Equal(409, conflit.CodeStatut);
        Assert.NotNull(conflit.Erreurs);
        Assert.True(conflit.Erreurs!.ContainsKey("numero"));
        Assert.Single(banc.ToutesLesFactures());
    }

    [Fact]
    public async Task Reenregistrer_une_facture_avec_son_propre_numero_passe()
    {
        using var banc = new BancEssai();
        var id = Guid.NewGuid();
        await banc.FacturesA.EnregistrerAsync(id, BancEssai.Requete("F-0007"));

        var encore = await banc.FacturesA.EnregistrerAsync(id, BancEssai.Requete("F-0007", client: "Modifié"));

        Assert.Equal("Modifié", encore.ClientNom);
    }

    [Fact]
    public async Task Supprimer_une_facture_libere_son_numero()
    {
        using var banc = new BancEssai();
        var premiere = Guid.NewGuid();
        await banc.FacturesA.EnregistrerAsync(premiere, BancEssai.Requete("F-0007"));
        await banc.FacturesA.SupprimerAsync(premiere);

        var seconde = await banc.FacturesA.EnregistrerAsync(Guid.NewGuid(), BancEssai.Requete("F-0007"));

        Assert.Equal("F-0007", seconde.Numero);
    }

    [Fact]
    public async Task Ressusciter_une_facture_dont_le_numero_a_ete_repris_donne_409()
    {
        using var banc = new BancEssai();
        var premiere = Guid.NewGuid();
        await banc.FacturesA.EnregistrerAsync(premiere, BancEssai.Requete("F-0007"));
        await banc.FacturesA.SupprimerAsync(premiere);
        await banc.FacturesA.EnregistrerAsync(Guid.NewGuid(), BancEssai.Requete("F-0007"));

        await Assert.ThrowsAsync<ConflitException>(
            () => banc.FacturesA.EnregistrerAsync(premiere, BancEssai.Requete("F-0007")));
    }

    [Theory]
    [InlineData(new string[0], "F-0001")]
    [InlineData(new[] { "F-0009", "F-0010", "F-0002" }, "F-0011")]
    [InlineData(new[] { "2026-099" }, "2026-100")]
    [InlineData(new[] { "A-0008", "F-0008", "F-0009" }, "F-0010")]
    [InlineData(new[] { "Sans chiffre" }, "F-0001")]
    public async Task Le_prochain_numero_suit_le_plus_grand_numero_vivant(string[] numeros, string attendu)
    {
        using var banc = new BancEssai();
        foreach (var numero in numeros)
        {
            await banc.FacturesA.EnregistrerAsync(Guid.NewGuid(), BancEssai.Requete(numero));
        }

        Assert.Equal(attendu, await banc.FacturesA.ProchainNumeroAsync());
    }

    [Fact]
    public async Task Entre_deux_numeros_de_meme_valeur_le_plus_recent_sert_de_modele()
    {
        using var banc = new BancEssai();
        await banc.FacturesA.EnregistrerAsync(Guid.NewGuid(), BancEssai.Requete("F-0011"));
        banc.Horloge.Avancer(TimeSpan.FromSeconds(1));
        await banc.FacturesA.EnregistrerAsync(Guid.NewGuid(), BancEssai.Requete("X-11"));

        Assert.Equal("X-12", await banc.FacturesA.ProchainNumeroAsync());
    }

    [Theory]
    [InlineData("F-0007", "F-0008")]
    [InlineData("F-0099", "F-0100")]
    [InlineData("9", "10")]
    [InlineData("2026-12-001", "2026-12-002")]
    [InlineData("Sans chiffre", "Sans chiffre")]
    public void NumeroSuivant_garde_les_zeros_de_tete(string numero, string attendu)
    {
        Assert.Equal(attendu, Calculs.NumeroSuivant(numero));
    }

    [Fact]
    public async Task Un_numero_vide_est_refuse()
    {
        using var banc = new BancEssai();

        var erreur = await Assert.ThrowsAsync<ValidationException>(
            () => banc.FacturesA.EnregistrerAsync(Guid.NewGuid(), BancEssai.Requete("   ")));

        Assert.True(erreur.Erreurs!.ContainsKey("numero"));
    }
}

public class TotauxTests
{
    [Fact]
    public async Task Les_totaux_sont_calcules_par_l_API()
    {
        using var banc = new BancEssai();

        var facture = await banc.FacturesA.EnregistrerAsync(Guid.NewGuid(), BancEssai.Requete(
            lignes: [new LigneDto("Main-d'œuvre", 2m, 100m), new LigneDto("Pièces", 1m, 50.5m)]));

        // 250,50 ; TPS 5 % = 12,525 -> 12,53 ; TVQ 9,975 % = 24,987375 -> 24,99.
        Assert.Equal(250.50m, facture.SousTotal);
        Assert.Equal(288.02m, facture.Total);

        var stockee = Assert.Single(banc.ToutesLesFactures());
        Assert.Equal(250.50m, stockee.SousTotal);
        Assert.Equal(288.02m, stockee.Total);
    }

    [Fact]
    public async Task Des_lignes_absentes_ou_vides_valent_zero()
    {
        using var banc = new BancEssai();

        var facture = await banc.FacturesA.EnregistrerAsync(Guid.NewGuid(), BancEssai.Requete(
            lignes: [new LigneDto(null, null, null)]));

        Assert.Equal(0m, facture.Total);
        var ligne = Assert.Single(facture.Lignes);
        Assert.Equal(string.Empty, ligne.Description);
        Assert.Single((await banc.FacturesA.TirerAsync(0)).Elements);
    }

    [Fact]
    public void Chaque_taxe_est_arrondie_au_cent()
    {
        var totaux = Calculs.CalculerTotaux([new("x", 1m, 0.10m)], 5m, 9.975m);

        Assert.Equal(0.10m, totaux.SousTotal);
        Assert.Equal(0.01m, totaux.MontantTps);  // 0,005 -> 0,01
        Assert.Equal(0.01m, totaux.MontantTvq);  // 0,009975 -> 0,01
        Assert.Equal(0.12m, totaux.Total);
    }

    [Fact]
    public async Task Un_taux_hors_bornes_est_refuse()
    {
        using var banc = new BancEssai();

        var erreur = await Assert.ThrowsAsync<ValidationException>(
            () => banc.FacturesA.EnregistrerAsync(Guid.NewGuid(), BancEssai.Requete(tps: 150m)));

        Assert.True(erreur.Erreurs!.ContainsKey("tps"));
    }
}

public class EmetteurTests
{
    private static EmetteurRequete Profil(string logo = "") =>
        new(logo, "Ma Compagnie", "Adresse", "123 RT0001", "456 TQ0001", 5m, 9.975m, "Merci.");

    [Fact]
    public async Task Le_profil_n_existe_pas_avant_le_premier_PUT()
    {
        using var banc = new BancEssai();

        await Assert.ThrowsAsync<IntrouvableException>(() => banc.Emetteur(banc.TenantA).LireAsync());
    }

    [Fact]
    public async Task Le_PUT_cree_puis_remplace_le_profil_avec_une_nouvelle_revision()
    {
        using var banc = new BancEssai();

        var premier = await banc.Emetteur(banc.TenantA).EnregistrerAsync(Profil());
        var second = await banc.Emetteur(banc.TenantA).EnregistrerAsync(Profil() with { Nom = "Nouveau nom" });

        Assert.True(second.Revision > premier.Revision);
        Assert.Equal("Nouveau nom", (await banc.Emetteur(banc.TenantA).LireAsync()).Nom);
    }

    [Fact]
    public async Task Un_logo_de_plus_de_1_Mo_donne_413()
    {
        using var banc = new BancEssai();
        var octets = new byte[EmetteurService.LogoOctetsMax + 1];
        var logo = "data:image/png;base64," + Convert.ToBase64String(octets);

        var erreur = await Assert.ThrowsAsync<TropVolumineuxException>(
            () => banc.Emetteur(banc.TenantA).EnregistrerAsync(Profil(logo)));

        Assert.Equal(413, erreur.CodeStatut);
    }

    [Fact]
    public async Task Un_logo_de_1_Mo_exactement_passe()
    {
        using var banc = new BancEssai();
        var logo = "data:image/png;base64," + Convert.ToBase64String(new byte[EmetteurService.LogoOctetsMax]);

        var profil = await banc.Emetteur(banc.TenantA).EnregistrerAsync(Profil(logo));

        Assert.Equal(logo, profil.Logo);
    }

    [Fact]
    public async Task Un_logo_qui_n_est_pas_une_image_est_refuse()
    {
        using var banc = new BancEssai();

        await Assert.ThrowsAsync<ValidationException>(
            () => banc.Emetteur(banc.TenantA).EnregistrerAsync(Profil("javascript:alert(1)")));
    }
}
