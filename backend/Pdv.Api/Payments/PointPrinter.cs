using System.Collections.Concurrent;
using System.Globalization;
using System.Text;
using Pdv.Api.Contracts;
using Pdv.Api.Domain;

namespace Pdv.Api.Payments;

public record PrintResult(string Id, string Status);

/// <summary>
/// Impressão de conteúdo próprio na impressora da Point Smart (API de Terminals: POST /terminals/v1/actions, type "print").
/// Na Smart 1 e 2, o Mercado Pago só libera a impressão personalizada depois de um pedido ao suporte.
/// </summary>
public interface IPointPrinter
{
    bool IsSimulated { get; }
    Task<PrintResult> PrintAsync(string terminalId, string content, string externalReference, CancellationToken ct);
}

public class MercadoPagoPointPrinter(HttpClient http, MercadoPagoOptions options, ILogger<MercadoPagoPointPrinter> log)
    : MercadoPagoApi(http, options, log), IPointPrinter
{
    public bool IsSimulated => false;
    protected override string Token => Options.EffectivePointToken;

    public async Task<PrintResult> PrintAsync(string terminalId, string content, string externalReference, CancellationToken ct)
    {
        using var msg = Request(HttpMethod.Post, "terminals/v1/actions", new
        {
            type = "print",
            external_reference = externalReference,
            config = new { point = new { terminal_id = terminalId, subtype = "custom" } },
            content,
        });
        msg.Headers.Add("X-Idempotency-Key", Guid.NewGuid().ToString());
        using var doc = await SendAsync(msg, ct);
        var root = doc.RootElement;
        return new PrintResult(
            root.TryGetProperty("id", out var id) ? id.ToString() : "",
            root.TryGetProperty("status", out var st) ? st.GetString() ?? "created" : "created");
    }
}

/// <summary>Impressora de mentira (sem token): guarda o último conteúdo "impresso" para conferência.</summary>
public class SimulatedPointPrinter : IPointPrinter
{
    public ConcurrentQueue<string> Printed { get; } = new();
    public bool IsSimulated => true;

    public Task<PrintResult> PrintAsync(string terminalId, string content, string externalReference, CancellationToken ct)
    {
        Printed.Enqueue(content);
        while (Printed.Count > 20) Printed.TryDequeue(out _);
        return Task.FromResult(new PrintResult("SIMPRINT" + Guid.NewGuid().ToString("N")[..8], "on_terminal"));
    }
}

/// <summary>
/// Monta o comprovante no formato de texto da Point ({b}, {center}, {s}, {br}...),
/// com colunas para a bobina estreita da Smart (32 caracteres por linha).
/// </summary>
public static class TerminalReceipt
{
    public const int Columns = 32;
    private const int MaxLength = 4096; // limite da API (marcações incluídas)
    private static readonly CultureInfo PtBr = CultureInfo.GetCultureInfo("pt-BR");

    public static string Build(Order o, ReceiptSettingsDto cfg, DateTime printedAtLocal, Func<DateTime, DateTime> toLocal)
    {
        var sb = new StringBuilder();
        void Line(string text = "") => sb.Append(Clean(text)).Append("{br}");
        void Center(string text, string? style = null)
        {
            var t = Clean(text);
            sb.Append("{center}").Append(style is null ? t : $"{{{style}}}{t}{{/{style}}}").Append("{/center}{br}");
        }
        void Cols(string left, string right, bool bold = false)
        {
            var r = Clean(right);
            var l = Clean(left);
            var space = Columns - r.Length - 1;
            if (l.Length > space) l = l[..Math.Max(0, space)];
            var text = l.PadRight(Columns - r.Length) + r;
            sb.Append(bold ? $"{{b}}{text}{{/b}}" : text).Append("{br}");
        }
        void Rule(char c = '-') => sb.Append(new string(c, Columns)).Append("{br}");

        Center(cfg.StoreName, "b");
        if (cfg.Document is { } doc) Center(doc, "s");
        if (cfg.Address is { } addr) foreach (var part in Wrap(addr)) Center(part, "s");
        if (cfg.Phone is { } phone) Center(phone, "s");
        Rule('=');
        Center(o.Status switch
        {
            OrderStatus.Aberta => "CONFERENCIA DE CONTA",
            OrderStatus.Estornada => "VENDA ESTORNADA",
            OrderStatus.Cancelada => "VENDA CANCELADA",
            _ => "COMPROVANTE DE VENDA",
        }, "b");
        Center("NAO E DOCUMENTO FISCAL", "s");
        Rule('=');

        Cols("Venda", $"#{o.Id}");
        if (o.Label is { Length: > 0 } label) Cols("Mesa/cliente", label);
        Cols("Data", toLocal(o.ClosedAt ?? o.CreatedAt).ToString("dd/MM/yyyy HH:mm", PtBr));
        if (o.User?.Name is { } user) Cols("Atendente", user);
        Rule();

        var items = o.Items.OrderBy(i => i.Id).ToList();
        var itemsStart = sb.Length;
        foreach (var i in items)
        {
            foreach (var part in Wrap($"{i.Quantity}x {i.ProductName}")) Line(part);
            Cols($"  {i.Quantity} x {Money(i.UnitPrice)}", Money(i.UnitPrice * i.Quantity));
            if (i.Notes is { Length: > 0 } notes) Line($"  obs: {notes}");
        }
        Rule();

        Cols("Subtotal", Money(o.Subtotal));
        foreach (var p in o.Promotions) Cols(p.Description, "-" + Money(p.Amount));
        if (o.Discount > 0) Cols("Desconto", "-" + Money(o.Discount));
        Cols("TOTAL", Money(o.Total), bold: true);

        var payments = o.Payments.Where(p => p.Status is PaymentStatus.Aprovado or PaymentStatus.Estornado).OrderBy(p => p.Id).ToList();
        if (payments.Count > 0) Rule();
        foreach (var p in payments)
        {
            var name = p.Method switch
            {
                PaymentMethod.Credito => "Credito", PaymentMethod.Debito => "Debito",
                PaymentMethod.Dinheiro => "Dinheiro", _ => "Pix",
            } + (p.PayerLabel is { Length: > 0 } who ? $" - {who}" : "") + (p.Status == PaymentStatus.Estornado ? " (estornado)" : "");
            Cols(name, Money(p.Amount));
            if (p.CardLastDigits is { } last) Line($"  {(p.CardBrand ?? "cartao").ToUpperInvariant()} **** {last}");
            if (p.Method == PaymentMethod.Dinheiro && p.CashReceived is { } received)
            {
                Cols("  Recebido", Money(received));
                if (p.Change is { } change && change > 0) Cols("  Troco", Money(change));
            }
        }
        if (o.Status == OrderStatus.Aberta) Cols("A PAGAR", Money(o.Remaining), bold: true);

        Rule('=');
        if (cfg.Footer is { } footer) foreach (var part in Wrap(footer)) Center(part);
        Center($"Impresso em {printedAtLocal.ToString("dd/MM/yyyy HH:mm", PtBr)}", "s");
        sb.Append("{br}{br}");

        // Muitas linhas: resume os itens para caber no limite da API.
        if (sb.Length > MaxLength)
        {
            var cut = sb.ToString();
            var summary = $"{Clean($"{items.Sum(i => i.Quantity)} itens (lista completa no sistema)")}{{br}}";
            var itemsEnd = cut.IndexOf(new string('-', Columns) + "{br}", itemsStart, StringComparison.Ordinal);
            cut = cut[..itemsStart] + summary + (itemsEnd >= 0 ? cut[itemsEnd..] : "");
            return cut.Length > MaxLength ? cut[..MaxLength] : cut;
        }
        return sb.ToString();
    }

    private static string Money(decimal v) => v.ToString("C", PtBr).Replace(' ', ' ');

    /// <summary>Quebra textos longos em linhas de até 32 caracteres.</summary>
    private static IEnumerable<string> Wrap(string text)
    {
        var words = Clean(text).Trim().Split(' ', StringSplitOptions.RemoveEmptyEntries);
        var line = new StringBuilder();
        foreach (var w in words)
        {
            var word = w.Length > Columns ? w[..Columns] : w;
            if (line.Length > 0 && line.Length + 1 + word.Length > Columns) { yield return line.ToString(); line.Clear(); }
            if (line.Length > 0) line.Append(' ');
            line.Append(word);
        }
        if (line.Length > 0) yield return line.ToString();
    }

    /// <summary>
    /// Tira acentos e caracteres fora do básico (emojis, chaves das marcações), que impressoras
    /// térmicas costumam trocar por quadradinhos.
    /// </summary>
    private static string Clean(string text)
    {
        var normalized = text.Normalize(NormalizationForm.FormD);
        var sb = new StringBuilder(normalized.Length);
        foreach (var ch in normalized)
        {
            if (CharUnicodeInfo.GetUnicodeCategory(ch) == UnicodeCategory.NonSpacingMark) continue;
            if (ch is '{' or '}') continue;
            if (ch >= 32 && ch < 127) sb.Append(ch);
            else if (ch == ' ') sb.Append(' ');
        }
        return sb.ToString(); // sem Trim: o recuo das linhas de item é intencional
    }
}
