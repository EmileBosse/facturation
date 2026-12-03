using System.Numerics;
using System.Text.RegularExpressions;
using Facturation.Api.Donnees;

namespace Facturation.Api.Services;

public sealed record Totaux(decimal SousTotal, decimal MontantTps, decimal MontantTvq, decimal Total);

/// <summary>Regles de calcul partagees avec le front (app.js : calculer, numeroSuivant).</summary>
public static partial class Calculs
{
    /// <summary>
    /// Sous-total arrondi au cent, chaque taxe arrondie au cent sur ce sous-total, total = somme.
    /// Meme regle que calculer() dans app.js : l'apercu et le serveur tombent sur le meme cent.
    /// </summary>
    public static Totaux CalculerTotaux(IEnumerable<LigneFacture> lignes, decimal tps, decimal tvq)
    {
        var sousTotal = Arrondir(lignes.Sum(l => l.Quantite * l.Prix));
        var montantTps = Arrondir(sousTotal * tps / 100m);
        var montantTvq = Arrondir(sousTotal * tvq / 100m);
        return new Totaux(sousTotal, montantTps, montantTvq, sousTotal + montantTps + montantTvq);
    }

    public static decimal Arrondir(decimal montant) => Math.Round(montant, 2, MidpointRounding.AwayFromZero);

    /// <summary>
    /// Incremente le dernier nombre du numero en gardant les zeros de tete :
    /// « F-0007 » donne « F-0008 », « 2026-099 » donne « 2026-100 ». Sans chiffre : inchange.
    /// </summary>
    public static string NumeroSuivant(string numero) =>
        DernierNombre().Replace(numero ?? string.Empty, m =>
        {
            var suivant = (BigInteger.Parse(m.Value) + 1).ToString();
            return suivant.PadLeft(m.Value.Length, '0');
        }, 1);

    /// <summary>Valeur du dernier nombre d'un numero, ou null s'il n'en a pas.</summary>
    public static BigInteger? ValeurDuNumero(string numero)
    {
        var m = DernierNombre().Match(numero ?? string.Empty);
        return m.Success ? BigInteger.Parse(m.Value) : null;
    }

    // Dernier groupe de chiffres : aucun chiffre ne le suit. Meme expression que app.js.
    [GeneratedRegex(@"(\d+)(?!.*\d)", RegexOptions.Singleline)]
    private static partial Regex DernierNombre();
}
