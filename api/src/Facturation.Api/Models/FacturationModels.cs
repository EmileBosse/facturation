namespace Facturation.Api.Models;

// Formes JSON de l'API (camelCase par defaut d'ASP.NET). Contrat : doc/architecture.md §8.3.

/// <summary>Corps de <c>PUT /emetteur</c>. Un champ absent vaut vide (ou le taux par defaut).</summary>
public sealed record EmetteurRequete(
    string? Logo,
    string? Nom,
    string? Infos,
    string? NoTps,
    string? NoTvq,
    decimal? Tps,
    decimal? Tvq,
    string? Notes);

public sealed record EmetteurReponse(
    string Logo,
    string Nom,
    string Infos,
    string NoTps,
    string NoTvq,
    decimal Tps,
    decimal Tvq,
    string Notes,
    long Revision,
    DateTimeOffset ModifieLe);

public sealed record LigneDto(string? Description, decimal? Quantite, decimal? Prix);

/// <summary>Instantane texte de l'emetteur porte par une facture (sans logo).</summary>
public sealed record EmetteurInstantane(string? Nom, string? Infos, string? NoTps, string? NoTvq);

/// <summary>Corps de <c>PUT /factures/{id}</c>. Les totaux ne sont jamais recus : l'API les calcule.</summary>
public sealed record FactureRequete(
    string? Numero,
    DateOnly? Date,
    string? ClientNom,
    string? ClientInfos,
    decimal? Tps,
    decimal? Tvq,
    string? Notes,
    IReadOnlyList<LigneDto>? Lignes,
    EmetteurInstantane? Emetteur);

public sealed record FactureReponse(
    Guid Id,
    string Numero,
    DateOnly Date,
    string ClientNom,
    string ClientInfos,
    decimal Tps,
    decimal Tvq,
    string Notes,
    IReadOnlyList<LigneDto> Lignes,
    EmetteurInstantane Emetteur,
    decimal SousTotal,
    decimal Total,
    long Revision,
    DateTimeOffset CreeLe,
    Guid CreePar,
    DateTimeOffset ModifieLe,
    Guid ModifiePar,
    bool Supprime);

/// <summary>
/// Une page de synchro. <c>Curseur</c> : la valeur a renvoyer en <c>depuis</c> au prochain
/// tirage. <c>Suite</c> : vrai s'il faut tirer encore tout de suite.
/// </summary>
public sealed record PageSynchro<T>(IReadOnlyList<T> Elements, long Curseur, bool Suite);

public sealed record ProchainNumeroReponse(string Numero);
