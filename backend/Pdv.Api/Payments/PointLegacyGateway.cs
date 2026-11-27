using System.Globalization;
using System.Text.Json;
using Pdv.Api.Services;

namespace Pdv.Api.Payments;

/// <summary>
/// API antiga da Point ("Payment Intents", /point/integration-api). O Mercado Pago a marca como descontinuada,
/// mas ela continua disponível e algumas maquininhas só respondem a ela. Converte tudo para o mesmo
/// <see cref="PointOrder"/> da API de Orders, para o resto do sistema não precisar saber qual API está em uso.
/// </summary>
public class MercadoPagoPointLegacyGateway(HttpClient http, MercadoPagoOptions options, ILogger<MercadoPagoPointLegacyGateway> log)
    : MercadoPagoApi(http, options, log), IPointGateway
{
    public bool IsSimulated => false;
    protected override string Token => Options.EffectivePointToken;

    public async Task<IReadOnlyList<PointTerminal>> ListTerminalsAsync(CancellationToken ct)
    {
        using var msg = Request(HttpMethod.Get, "point/integration-api/devices?limit=50");
        using var doc = await SendAsync(msg, ct);
        var list = new List<PointTerminal>();
        if (doc.RootElement.TryGetProperty("devices", out var devices))
            foreach (var d in devices.EnumerateArray())
                list.Add(new PointTerminal(
                    Str(d, "id") ?? "",
                    Str(d, "operating_mode") ?? "UNDEFINED",
                    Str(d, "store_id"),
                    d.TryGetProperty("pos_id", out var pos) && pos.TryGetInt64(out var p) ? p : null));
        return list;
    }

    public async Task SetPdvModeAsync(string terminalId, CancellationToken ct)
    {
        using var msg = Request(HttpMethod.Patch, $"point/integration-api/devices/{Uri.EscapeDataString(terminalId)}",
            new { operating_mode = "PDV" });
        using var _ = await SendAsync(msg, ct);
    }

    public async Task<PointOrder> CreateOrderAsync(PointOrderRequest r, CancellationToken ct)
    {
        var credit = r.DefaultType == "credit_card";
        var body = new
        {
            // A API antiga recebe o valor em centavos: 1500 = R$ 15,00.
            amount = (long)Math.Round(r.Amount * 100, MidpointRounding.AwayFromZero),
            description = r.Description,
            payment = credit
                ? (object)new { type = r.DefaultType, installments = 1, installments_cost = "seller" }
                : new { type = r.DefaultType },
            additional_info = new
            {
                external_reference = r.ExternalReference,
                print_on_terminal = Options.PointPrintOnTerminal != "no_ticket",
            },
        };
        using var msg = Request(HttpMethod.Post, $"point/integration-api/devices/{Uri.EscapeDataString(r.TerminalId)}/payment-intents", body);
        try
        {
            using var doc = await SendAsync(msg, ct);
            var id = Str(doc.RootElement, "id") ?? throw new MercadoPagoException("O Mercado Pago não devolveu o id da cobrança.");
            return new PointOrder(id, "created", "created", null, null, null, null);
        }
        catch (MercadoPagoException ex) when (ex.StatusCode == 409)
        {
            // "Device has a queued payment intent": mesma situação do already_queued_order_for_terminal da API nova.
            throw new MercadoPagoException(ex.Message, "already_queued_order_for_terminal", 409);
        }
    }

    public async Task<PointOrder> GetOrderAsync(string intentId, CancellationToken ct)
    {
        var intent = await GetIntentAsync(intentId, ct);
        var state = (Str(intent, "state") ?? "OPEN").ToUpperInvariant();
        long? paymentId = PaymentId(intent);

        // Estados da intenção → estados equivalentes da API de Orders.
        switch (state)
        {
            case "OPEN": return Order(intentId, "created", "created");
            case "ON_TERMINAL" or "PROCESSING" or "PROCESSED": return Order(intentId, "at_terminal", state.ToLowerInvariant());
            case "CONFIRMATION_REQUIRED": return Order(intentId, "action_required", "confirmation_required");
            case "CANCELED": return Order(intentId, "canceled", "canceled");
            case "ABANDONED": return Order(intentId, "expired", "expired");
            case "ERROR": return Order(intentId, "failed", "processing_error");
        }

        // FINISHED: a maquininha terminou; aprovado ou recusado está no pagamento gerado.
        if (paymentId is null) return Order(intentId, "at_terminal", "finished");
        using var msg = Request(HttpMethod.Get, $"v1/payments/{paymentId}");
        using var doc = await SendAsync(msg, ct);
        var p = doc.RootElement;
        var status = Str(p, "status");
        var orderStatus = status switch
        {
            "approved" => "processed",
            "rejected" => "failed",
            "refunded" or "charged_back" => "refunded",
            "cancelled" => "canceled",
            _ => "at_terminal", // in_process, pending, authorized
        };
        string? last = p.TryGetProperty("card", out var card) ? Str(card, "last_four_digits") : null;
        int? installments = p.TryGetProperty("installments", out var inst) && inst.TryGetInt32(out var n) ? n : null;
        return new PointOrder(intentId, orderStatus, Str(p, "status_detail") ?? status,
            Str(p, "payment_type_id"), Str(p, "payment_method_id"), last, installments);
    }

    public async Task<PointOrder?> CancelOrderAsync(string intentId, bool atTerminal, CancellationToken ct)
    {
        // O DELETE precisa do aparelho; a intenção informa qual é.
        var intent = await GetIntentAsync(intentId, ct);
        var device = Str(intent, "device_id") ?? throw new MercadoPagoException("Cobrança sem maquininha associada.");
        using var msg = Request(HttpMethod.Delete,
            $"point/integration-api/devices/{Uri.EscapeDataString(device)}/payment-intents/{Uri.EscapeDataString(intentId)}");
        try { using var _ = await SendAsync(msg, ct); }
        catch (MercadoPagoException ex) when (ex.StatusCode == 409)
        {
            // Só dá para cancelar pela API antes de a cobrança chegar na tela da maquininha.
            throw new MercadoPagoException("A cobrança já está na maquininha: cancele por lá.", "cannot_cancel_order", 409);
        }
        return await GetOrderAsync(intentId, ct);
    }

    public async Task RefundOrderAsync(string intentId, string idempotencyKey, CancellationToken ct)
    {
        var paymentId = PaymentId(await GetIntentAsync(intentId, ct))
            ?? throw new MercadoPagoException("A cobrança não gerou pagamento para estornar.", "cannot_refund_order", 409);
        using var msg = Request(HttpMethod.Post, $"v1/payments/{paymentId}/refunds", new { });
        msg.Headers.Add("X-Idempotency-Key", idempotencyKey);
        using var _ = await SendAsync(msg, ct);
    }

    private async Task<JsonElement> GetIntentAsync(string intentId, CancellationToken ct)
    {
        using var msg = Request(HttpMethod.Get, $"point/integration-api/payment-intents/{Uri.EscapeDataString(intentId)}");
        using var doc = await SendAsync(msg, ct);
        return doc.RootElement.Clone();
    }

    private static long? PaymentId(JsonElement intent) =>
        intent.TryGetProperty("payment", out var pay) && pay.ValueKind == JsonValueKind.Object && pay.TryGetProperty("id", out var id)
            ? id.ValueKind == JsonValueKind.Number ? id.GetInt64()
              : long.TryParse(id.GetString(), NumberStyles.None, CultureInfo.InvariantCulture, out var v) ? v : null
            : null;

    private static PointOrder Order(string id, string status, string detail) => new(id, status, detail, null, null, null, null);

    private static string? Str(JsonElement e, string name) =>
        e.TryGetProperty(name, out var v) ? v.ValueKind switch
        {
            JsonValueKind.String => v.GetString(),
            JsonValueKind.Number => v.GetRawText(),
            _ => null,
        } : null;
}

/// <summary>
/// Escolhe a API da Point. Cobranças novas usam a API configurada em Gestão → Configurações;
/// as já existentes continuam na API em que foram criadas (ids "ORD..." são da API de Orders).
/// </summary>
public class PointGatewayRouter(MercadoPagoPointGateway orders, MercadoPagoPointLegacyGateway legacy, SettingsService settings) : IPointGateway
{
    public bool IsSimulated => false;

    private async Task<IPointGateway> CurrentAsync(CancellationToken ct) =>
        await settings.PointApiAsync(ct) == SettingsService.PointApiLegacy ? legacy : orders;

    private IPointGateway For(string id) => id.StartsWith("ORD", StringComparison.Ordinal) ? orders : legacy;

    public async Task<IReadOnlyList<PointTerminal>> ListTerminalsAsync(CancellationToken ct) => await (await CurrentAsync(ct)).ListTerminalsAsync(ct);
    public async Task SetPdvModeAsync(string terminalId, CancellationToken ct) => await (await CurrentAsync(ct)).SetPdvModeAsync(terminalId, ct);
    public async Task<PointOrder> CreateOrderAsync(PointOrderRequest request, CancellationToken ct) => await (await CurrentAsync(ct)).CreateOrderAsync(request, ct);
    public Task<PointOrder> GetOrderAsync(string orderId, CancellationToken ct) => For(orderId).GetOrderAsync(orderId, ct);
    public Task<PointOrder?> CancelOrderAsync(string orderId, bool atTerminal, CancellationToken ct) => For(orderId).CancelOrderAsync(orderId, atTerminal, ct);
    public Task RefundOrderAsync(string orderId, string idempotencyKey, CancellationToken ct) => For(orderId).RefundOrderAsync(orderId, idempotencyKey, ct);
}
