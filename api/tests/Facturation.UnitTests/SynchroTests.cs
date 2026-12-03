using Facturation.Api.Services;

namespace Facturation.UnitTests;

/// <summary>Tirage par curseur, pagination, pierres tombales et resurrection (§8.2).</summary>
public class SynchroTests
{
    /// <summary>Ecrit n factures, puis laisse passer le delai de stabilite.</summary>
    private static async Task<List<Guid>> CreerAsync(BancEssai banc, int n)
    {
        var service = banc.FacturesA;
        var ids = new List<Guid>();
        for (var i = 1; i <= n; i++)
        {
            var id = Guid.NewGuid();
            await service.EnregistrerAsync(id, BancEssai.Requete($"F-{i:0000}"));
            ids.Add(id);
        }

        banc.Horloge.Avancer(TimeSpan.FromMinutes(1));
        return ids;
    }

    [Fact]
    public async Task Le_tirage_pagine_par_200_en_revision_croissante()
    {
        using var banc = new BancEssai();
        await CreerAsync(banc, 450);

        var p1 = await banc.FacturesA.TirerAsync(0);
        var p2 = await banc.FacturesA.TirerAsync(p1.Curseur);
        var p3 = await banc.FacturesA.TirerAsync(p2.Curseur);

        Assert.Equal([200, 200, 50], new[] { p1.Elements.Count, p2.Elements.Count, p3.Elements.Count });
        Assert.Equal([true, true, false], new[] { p1.Suite, p2.Suite, p3.Suite });
        Assert.Equal(p1.Elements[^1].Revision, p1.Curseur);
        Assert.Equal(banc.Revisions.Derniere, p3.Curseur);

        var revisions = p1.Elements.Concat(p2.Elements).Concat(p3.Elements).Select(e => e.Revision).ToList();
        Assert.Equal(revisions.Order(), revisions);
        Assert.Equal(450, revisions.Distinct().Count());
    }

    [Fact]
    public async Task Un_tirage_a_jour_ne_rend_rien_et_garde_le_curseur()
    {
        using var banc = new BancEssai();
        await CreerAsync(banc, 3);
        var page = await banc.FacturesA.TirerAsync(0);

        var vide = await banc.FacturesA.TirerAsync(page.Curseur);

        Assert.Empty(vide.Elements);
        Assert.Equal(page.Curseur, vide.Curseur);
        Assert.False(vide.Suite);
    }

    [Fact]
    public async Task Une_suppression_rend_une_pierre_tombale_au_tirage_suivant()
    {
        using var banc = new BancEssai();
        var ids = await CreerAsync(banc, 2);
        var curseur = (await banc.FacturesA.TirerAsync(0)).Curseur;

        await banc.FacturesA.SupprimerAsync(ids[0]);
        banc.Horloge.Avancer(TimeSpan.FromSeconds(10));

        var page = await banc.FacturesA.TirerAsync(curseur);
        var tombe = Assert.Single(page.Elements);
        Assert.Equal(ids[0], tombe.Id);
        Assert.True(tombe.Supprime);
        Assert.True(tombe.Revision > curseur);
    }

    [Fact]
    public async Task Supprimer_est_idempotent()
    {
        using var banc = new BancEssai();
        var ids = await CreerAsync(banc, 1);

        await banc.FacturesA.SupprimerAsync(ids[0]);
        var revision = banc.Revisions.Derniere;
        await banc.FacturesA.SupprimerAsync(ids[0]);
        await banc.FacturesA.SupprimerAsync(Guid.NewGuid());

        Assert.Equal(revision, banc.Revisions.Derniere);
        Assert.Single(banc.ToutesLesFactures());
    }

    [Fact]
    public async Task Un_PUT_ressuscite_une_pierre_tombale()
    {
        using var banc = new BancEssai();
        var ids = await CreerAsync(banc, 1);
        await banc.FacturesA.SupprimerAsync(ids[0]);

        var revenue = await banc.FacturesA.EnregistrerAsync(ids[0], BancEssai.Requete("F-0001", client: "Revenu"));

        Assert.False(revenue.Supprime);
        Assert.Equal("Revenu", revenue.ClientNom);
        Assert.Equal(banc.Revisions.Derniere, revenue.Revision);
        Assert.Null(Assert.Single(banc.ToutesLesFactures()).SupprimeLe);
    }

    [Fact]
    public async Task Le_dernier_enregistrement_gagne_et_garde_le_createur()
    {
        using var banc = new BancEssai();
        var id = Guid.NewGuid();
        var auteur = Guid.NewGuid();
        var autre = Guid.NewGuid();

        var premiere = await banc.Factures(banc.TenantA, auteur).EnregistrerAsync(id, BancEssai.Requete(client: "Avant"));
        var seconde = await banc.Factures(banc.TenantA, autre).EnregistrerAsync(id, BancEssai.Requete(client: "Après"));

        Assert.Equal("Après", seconde.ClientNom);
        Assert.True(seconde.Revision > premiere.Revision);
        Assert.Equal(auteur, seconde.CreePar);
        Assert.Equal(autre, seconde.ModifiePar);
    }

    [Fact]
    public async Task Un_curseur_negatif_vaut_zero()
    {
        using var banc = new BancEssai();
        await CreerAsync(banc, 2);

        var page = await banc.FacturesA.TirerAsync(-5);

        Assert.Equal(2, page.Elements.Count);
    }
}

/// <summary>
/// Le curseur n'avance pas sur une ligne de moins de 5 secondes : une transaction concurrente
/// qui validerait en retard une revision plus basse serait sinon sautee pour toujours.
/// </summary>
public class CurseurCinqSecondesTests
{
    [Fact]
    public async Task Le_curseur_s_arrete_au_premier_element_recent_mais_rend_tout()
    {
        using var banc = new BancEssai();
        var service = banc.FacturesA;
        for (var i = 1; i <= 3; i++) await service.EnregistrerAsync(Guid.NewGuid(), BancEssai.Requete($"F-{i:0000}"));
        var derniereAncienne = banc.Revisions.Derniere;

        banc.Horloge.Avancer(TimeSpan.FromSeconds(10));
        for (var i = 4; i <= 5; i++) await service.EnregistrerAsync(Guid.NewGuid(), BancEssai.Requete($"F-{i:0000}"));
        banc.Horloge.Avancer(TimeSpan.FromSeconds(2));

        var page = await service.TirerAsync(0);

        Assert.Equal(5, page.Elements.Count);
        Assert.Equal(derniereAncienne, page.Curseur);
        Assert.False(page.Suite);

        // Plus tard, le meme tirage rejoue les deux recentes (sans effet chez le client) et avance.
        banc.Horloge.Avancer(TimeSpan.FromSeconds(10));
        var suivante = await service.TirerAsync(page.Curseur);
        Assert.Equal(2, suivante.Elements.Count);
        Assert.Equal(banc.Revisions.Derniere, suivante.Curseur);
    }

    [Fact]
    public async Task Une_ligne_d_exactement_5_secondes_retient_encore_le_curseur()
    {
        using var banc = new BancEssai();
        await banc.FacturesA.EnregistrerAsync(Guid.NewGuid(), BancEssai.Requete());

        banc.Horloge.Avancer(TimeSpan.FromSeconds(5));
        Assert.Equal(0, (await banc.FacturesA.TirerAsync(0)).Curseur);

        banc.Horloge.Avancer(TimeSpan.FromMilliseconds(1));
        Assert.Equal(banc.Revisions.Derniere, (await banc.FacturesA.TirerAsync(0)).Curseur);
    }

    [Fact]
    public async Task Une_page_pleine_retenue_par_un_element_recent_ne_demande_pas_de_suite()
    {
        using var banc = new BancEssai();
        var service = banc.FacturesA;
        for (var i = 1; i <= FacturesService.TaillePage + 20; i++)
        {
            await service.EnregistrerAsync(Guid.NewGuid(), BancEssai.Requete($"F-{i:0000}"));
        }

        // Tout est recent : le client ne doit pas tirer la meme page en boucle.
        var page = await service.TirerAsync(0);

        Assert.Equal(FacturesService.TaillePage, page.Elements.Count);
        Assert.Equal(0, page.Curseur);
        Assert.False(page.Suite);
    }
}
