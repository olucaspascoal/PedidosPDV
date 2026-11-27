using System.Collections.Concurrent;
using System.Globalization;
using System.Text.Json;
using Pdv.Api.Domain;

namespace Pdv.Api.Payments;

public record PointTerminal(string Id, string OperatingMode, string? StoreId, long? PosId);

/// <param name="DefaultType">"credit_card" ou "debit_card": a maquininha já abre nessa opção.</param>
public record PointOrderRequest(string TerminalId, decimal Amount, string DefaultType, string ExternalReference,
    string IdempotencyKey, string Description);

/// <summary>Estado de uma cobrança ("order") na maquininha.</summary>
public record PointOrder(string Id, string Status, string? StatusDetail, string? PaymentType, string? Brand,
    string? LastDigits, int? Installments);

/// <summary>Maquininha Point (Smart 2 etc.) pela API de Orders do Mercado Pago.</summary>
public interface IPointGateway
{
    bool IsSimulated { get; }
    Task<IReadOnlyList<PointTerminal>> ListTerminalsAsync(CancellationToken ct);
    /// <summary>Coloca o terminal no modo PDV (integrado), necessário para receber cobranças pela API.</summary>
    Task SetPdvModeAsync(string terminalId, CancellationToken ct);
    Task<PointOrder> CreateOrderAsync(PointOrderRequest request, CancellationToken ct);
    Task<PointOrder> GetOrderAsync(string orderId, CancellationToken ct);
    /// <param name="atTerminal">true quando a maquininha já pegou a cobrança (status at_terminal).</param>
    Task<PointOrder?> CancelOrderAsync(string orderId, bool atTerminal, CancellationToken ct);
    Task RefundOrderAsync(string orderId, string idempotencyKey, CancellationToken ct);
}

public static class PointStatus
{
    public static PaymentStatus Map(PointOrder order) => order.Status switch
    {
        "processed" => PaymentStatus.Aprovado,
        "canceled" => PaymentStatus.Cancelado,
        "expired" => PaymentStatus.Expirado,
        "failed" => PaymentStatus.Recusado,
        "refunded" => PaymentStatus.Estornado,
        _ => PaymentStatus.Pendente, // created, at_terminal, action_required
    };

    /// <summary>Forma de pagamento que o cliente realmente usou na maquininha.</summary>
    public static PaymentMethod? Method(string? paymentType) => paymentType switch
    {
        "credit_card" => PaymentMethod.Credito,
        "debit_card" or "prepaid_card" => PaymentMethod.Debito,
        _ => null,
    };

    /// <summary>Mensagem para o caixa a partir do código de erro da API.</summary>
    public static string FriendlyError(MercadoPagoException ex) => ex.Code switch
    {
        "already_queued_order_for_terminal" =>
            "A maquininha já tem uma cobrança esperando. Cancele na maquininha ou aguarde ela expirar.",
        "forbidden_checking_terminal_owner" => "Esta maquininha não pertence à conta do Mercado Pago configurada.",
        "terminal_not_allowed_action" => "Este modelo de maquininha não permite essa ação pela API.",
        "store_pos_not_found" => "A maquininha não está vinculada a uma loja e caixa no Mercado Pago.",
        _ => ex.Message,
    };
}

/// <summary>Integração real: https://www.mercadopago.com.br/developers/pt/docs/mp-point/overview</summary>
public class MercadoPagoPointGateway(HttpClient http, MercadoPagoOptions options, ILogger<MercadoPagoPointGateway> log)
    : MercadoPagoApi(http, options, log), IPointGateway
{
    public bool IsSimulated => false;
    protected override string Token => Options.EffectivePointToken;

    public async Task<IReadOnlyList<PointTerminal>> ListTerminalsAsync(CancellationToken ct)
    {
        using var msg = Request(HttpMethod.Get, "terminals/v1/list?limit=50");
        using var doc = await SendAsync(msg, ct);
        var list = new List<PointTerminal>();
        if (doc.RootElement.TryGetProperty("data", out var data) && data.TryGetProperty("terminals", out var terminals))
            foreach (var t in terminals.EnumerateArray())
                list.Add(new PointTerminal(
                    Str(t, "id") ?? "",
                    Str(t, "operating_mode") ?? "UNDEFINED",
                    Str(t, "store_id"),
                    t.TryGetProperty("pos_id", out var pos) && pos.TryGetInt64(out var p) ? p : null));
        return list;
    }

    public async Task SetPdvModeAsync(string terminalId, CancellationToken ct)
    {
        using var msg = Request(HttpMethod.Patch, "terminals/v1/setup",
            new { terminals = new[] { new { id = terminalId, operating_mode = "PDV" } } });
        using var _ = await SendAsync(msg, ct);
    }

    public async Task<PointOrder> CreateOrderAsync(PointOrderRequest r, CancellationToken ct)
    {
        var body = new Dictionary<string, object?>
        {
            ["type"] = "point",
            ["external_reference"] = r.ExternalReference,
            ["description"] = r.Description,
            // A API de Orders recebe o valor como texto, com duas casas.
            ["transactions"] = new { payments = new[] { new { amount = r.Amount.ToString("0.00", CultureInfo.InvariantCulture) } } },
            ["config"] = new
            {
                point = new { terminal_id = r.TerminalId, print_on_terminal = Options.PointPrintOnTerminal },
                payment_method = new { default_type = r.DefaultType },
            },
        };
        if (Options.PointExpirationMinutes > 0) body["expiration_time"] = $"PT{Options.PointExpirationMinutes}M";

        using var msg = Request(HttpMethod.Post, "v1/orders", body);
        msg.Headers.Add("X-Idempotency-Key", r.IdempotencyKey);
        using var doc = await SendAsync(msg, ct);
        return Parse(doc.RootElement);
    }

    public async Task<PointOrder> GetOrderAsync(string orderId, CancellationToken ct)
    {
        using var msg = Request(HttpMethod.Get, $"v1/orders/{Uri.EscapeDataString(orderId)}");
        using var doc = await SendAsync(msg, ct);
        return Parse(doc.RootElement);
    }

    public async Task<PointOrder?> CancelOrderAsync(string orderId, bool atTerminal, CancellationToken ct)
    {
        using var msg = Request(HttpMethod.Post, $"v1/orders/{Uri.EscapeDataString(orderId)}/cancel");
        msg.Headers.Add("X-Idempotency-Key", Guid.NewGuid().ToString());
        // Com a cobrança já na tela da maquininha, o cancelamento é pedido (202) e confirmado depois.
        if (atTerminal) msg.Headers.Add("x-allow-cancelable-status", "at_terminal");
        using var doc = await SendAsync(msg, ct);
        return doc.RootElement.TryGetProperty("id", out _) ? Parse(doc.RootElement) : null;
    }

    public async Task RefundOrderAsync(string orderId, string idempotencyKey, CancellationToken ct)
    {
        // Sem corpo = estorno total (a API não aceita estorno parcial de cobranças da maquininha).
        using var msg = Request(HttpMethod.Post, $"v1/orders/{Uri.EscapeDataString(orderId)}/refund");
        msg.Headers.Add("X-Idempotency-Key", idempotencyKey);
        using var _ = await SendAsync(msg, ct);
    }

    internal static PointOrder Parse(JsonElement root)
    {
        string? detail = Str(root, "status_detail"), type = null, brand = null, last = null;
        int? installments = null;
        if (root.TryGetProperty("transactions", out var tx) && tx.TryGetProperty("payments", out var pays)
            && pays.ValueKind == JsonValueKind.Array && pays.GetArrayLength() > 0)
        {
            var p = pays[0];
            // O motivo detalhado (ex.: rejected_by_issuer) fica na transação.
            detail = Str(p, "status_detail") ?? detail;
            if (p.TryGetProperty("payment_method", out var pm))
            {
                type = Str(pm, "type");
                brand = Str(pm, "id");
                if (pm.TryGetProperty("installments", out var inst))
                    installments = inst.ValueKind == JsonValueKind.Number ? inst.GetInt32()
                        : int.TryParse(inst.GetString(), out var n) ? n : null;
            }
            if (p.TryGetProperty("card", out var card)) last = Str(card, "last_digits");
        }
        return new PointOrder(Str(root, "id") ?? "", Str(root, "status") ?? "created", detail, type, brand, last, installments);
    }

    private static string? Str(JsonElement e, string name) =>
        e.TryGetProperty(name, out var v) ? v.ValueKind switch
        {
            JsonValueKind.String => v.GetString(),
            JsonValueKind.Number => v.GetRawText(),
            _ => null,
        } : null;
}

/// <summary>
/// Maquininha de mentira para desenvolvimento (sem access token): um terminal fixo, e a cobrança
/// fica "na maquininha" até ser aprovada ou recusada pelos botões de simulação do PDV.
/// </summary>
public class SimulatedPointGateway : IPointGateway
{
    public const string TerminalId = "SIMULADA__PDV0001";
    private readonly ConcurrentDictionary<string, PointOrder> _orders = new();
    private readonly ConcurrentDictionary<string, string> _types = new();
    private string _mode = "PDV";

    public bool IsSimulated => true;

    public Task<IReadOnlyList<PointTerminal>> ListTerminalsAsync(CancellationToken ct) =>
        Task.FromResult<IReadOnlyList<PointTerminal>>([new PointTerminal(TerminalId, _mode, "SIM-LOJA", 1)]);

    public Task SetPdvModeAsync(string terminalId, CancellationToken ct)
    {
        _mode = "PDV";
        return Task.CompletedTask;
    }

    public Task<PointOrder> CreateOrderAsync(PointOrderRequest r, CancellationToken ct)
    {
        if (_orders.Values.Any(o => o.Status is "created" or "at_terminal"))
            throw new MercadoPagoException("Já existe uma cobrança na maquininha.", "already_queued_order_for_terminal", 409);
        var id = "ORDSIM" + Guid.NewGuid().ToString("N")[..20].ToUpperInvariant();
        _types[id] = r.DefaultType;
        return Task.FromResult(_orders[id] = new PointOrder(id, "at_terminal", "at_terminal", null, null, null, null));
    }

    public Task<PointOrder> GetOrderAsync(string orderId, CancellationToken ct) =>
        _orders.TryGetValue(orderId, out var o) ? Task.FromResult(o)
            : throw new MercadoPagoException("Cobrança não encontrada.", "order_not_found", 404);

    public Task<PointOrder?> CancelOrderAsync(string orderId, bool atTerminal, CancellationToken ct)
    {
        var o = _orders.GetValueOrDefault(orderId) ?? throw new MercadoPagoException("Cobrança não encontrada.", "order_not_found", 404);
        if (o.Status is not ("created" or "at_terminal"))
            throw new MercadoPagoException("A cobrança não pode mais ser cancelada.", "cannot_cancel_order", 409);
        return Task.FromResult<PointOrder?>(_orders[orderId] = o with { Status = "canceled", StatusDetail = "canceled_by_api" });
    }

    public Task RefundOrderAsync(string orderId, string idempotencyKey, CancellationToken ct)
    {
        var o = _orders.GetValueOrDefault(orderId);
        if (o?.Status != "processed")
            throw new MercadoPagoException("Só é possível estornar uma cobrança aprovada.", "cannot_refund_order", 409);
        _orders[orderId] = o with { Status = "refunded", StatusDetail = "refunded" };
        return Task.CompletedTask;
    }

    public void Approve(string orderId)
    {
        if (_orders.TryGetValue(orderId, out var o) && o.Status is "created" or "at_terminal")
            _orders[orderId] = o with
            {
                Status = "processed", StatusDetail = "accredited", PaymentType = _types.GetValueOrDefault(orderId, "credit_card"),
                Brand = "visa", LastDigits = "4242", Installments = 1,
            };
    }

    public void Decline(string orderId)
    {
        if (_orders.TryGetValue(orderId, out var o) && o.Status is "created" or "at_terminal")
            _orders[orderId] = o with { Status = "failed", StatusDetail = "rejected_by_issuer" };
    }
}
