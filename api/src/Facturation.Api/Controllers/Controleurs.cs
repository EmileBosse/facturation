using Facturation.Api.Models;
using Facturation.Api.Services;
using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.Mvc;
using Microsoft.Net.Http.Headers;

namespace Facturation.Api.Controllers;

/// <summary>
/// Sonde de l'hebergeur. Hors du prefixe /api/v1 : ce n'est pas une route du produit, et le
/// HEALTHCHECK du conteneur l'appelle telle quelle.
/// </summary>
[ApiController]
[AllowAnonymous]
public sealed class HealthController : ControllerBase
{
    [HttpGet("/health")]
    public IActionResult Vivant() => Ok(new { status = "ok" });
}

/// <summary>Profil emetteur de la compagnie du jeton.</summary>
[ApiController]
[Authorize]
[Route("api/v1/emetteur")]
public sealed class EmetteurController(EmetteurService emetteurs) : ControllerBase
{
    /// <summary>
    /// 404 tant que la compagnie n'a pas de profil. ETag = revision : le client qui envoie
    /// If-None-Match recoit 304 au lieu de retelecharger le logo a chaque synchro.
    /// </summary>
    [HttpGet]
    public async Task<IActionResult> Lire(CancellationToken ct)
    {
        var emetteur = await emetteurs.LireAsync(ct);
        var etag = $"\"{emetteur.Revision}\"";
        Response.Headers[HeaderNames.ETag] = etag;

        var attendu = Request.Headers[HeaderNames.IfNoneMatch].ToString();
        if (attendu.Length > 0 && attendu.Split(',').Any(v => v.Trim() == etag))
        {
            return StatusCode(StatusCodes.Status304NotModified);
        }

        return Ok(emetteur);
    }

    [HttpPut]
    public Task<EmetteurReponse> Enregistrer([FromBody] EmetteurRequete requete, CancellationToken ct) =>
        emetteurs.EnregistrerAsync(requete, ct);
}

/// <summary>Factures de la compagnie du jeton : synchro, ecriture, suppression.</summary>
[ApiController]
[Authorize]
[Route("api/v1/factures")]
public sealed class FacturesController(FacturesService factures) : ControllerBase
{
    [HttpGet]
    public Task<PageSynchro<FactureReponse>> Tirer([FromQuery] long depuis, CancellationToken ct) =>
        factures.TirerAsync(depuis, ct);

    [HttpGet("prochain-numero")]
    public async Task<ProchainNumeroReponse> ProchainNumero(CancellationToken ct) =>
        new(await factures.ProchainNumeroAsync(ct));

    [HttpPut("{id:guid}")]
    public Task<FactureReponse> Enregistrer(Guid id, [FromBody] FactureRequete requete, CancellationToken ct) =>
        factures.EnregistrerAsync(id, requete, ct);

    [HttpDelete("{id:guid}")]
    public async Task<IActionResult> Supprimer(Guid id, CancellationToken ct)
    {
        await factures.SupprimerAsync(id, ct);
        return NoContent();
    }
}
