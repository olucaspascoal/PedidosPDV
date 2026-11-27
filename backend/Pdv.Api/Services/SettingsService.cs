using Microsoft.EntityFrameworkCore;
using Pdv.Api.Contracts;
using Pdv.Api.Data;
using Pdv.Api.Domain;

namespace Pdv.Api.Services;

/// <summary>Configurações guardadas no banco (tabela Settings).</summary>
public class SettingsService(AppDbContext db)
{
    public const string PointTerminalKey = "point.terminal_id";
    /// <summary>API da Point usada nas cobranças novas: "orders" (nova, padrão) ou "intents" (antiga, Payment Intents).</summary>
    public const string PointApiKey = "point.api";
    public const string PointApiOrders = "orders";
    public const string PointApiLegacy = "intents";

    public async Task<string?> GetAsync(string key, CancellationToken ct = default) =>
        (await db.Settings.FindAsync([key], ct))?.Value is { Length: > 0 } v ? v : null;

    public async Task SetAsync(string key, string? value, CancellationToken ct = default)
    {
        var row = await db.Settings.FindAsync([key], ct);
        if (string.IsNullOrWhiteSpace(value))
        {
            if (row is not null) db.Settings.Remove(row);
        }
        else if (row is null) db.Settings.Add(new AppSetting { Key = key, Value = value.Trim() });
        else row.Value = value.Trim();
        await db.SaveChangesAsync(ct);
    }

    public Task<string?> PointTerminalAsync(CancellationToken ct = default) => GetAsync(PointTerminalKey, ct);

    // ---------- Comprovante não fiscal (cabeçalho e rodapé) ----------
    private const string ReceiptPrefix = "receipt.";

    public async Task<ReceiptSettingsDto> ReceiptAsync(CancellationToken ct = default)
    {
        var rows = await db.Settings.Where(s => s.Key.StartsWith(ReceiptPrefix)).ToDictionaryAsync(s => s.Key, s => s.Value, ct);
        string? V(string k) => rows.TryGetValue(ReceiptPrefix + k, out var v) && v.Length > 0 ? v : null;
        return new ReceiptSettingsDto(
            V("name") ?? "Brinde PDV", V("document"), V("address"), V("phone"),
            V("footer") ?? "Obrigado pela preferência!",
            V("paper") == "58" ? 58 : 80,
            V("autoterminal") == "1" && V("terminal") == "1",
            PrintEnabled: V("printing") != "off",
            TerminalPrintEnabled: V("terminal") == "1");
    }

    public async Task SaveReceiptAsync(ReceiptSettingsDto r, CancellationToken ct = default)
    {
        static string? Clip(string? v, int max) => v?.Trim() is { Length: > 0 } t ? (t.Length > max ? t[..max] : t) : null;
        await SetAsync(ReceiptPrefix + "name", Clip(r.StoreName, 80), ct);
        await SetAsync(ReceiptPrefix + "document", Clip(r.Document, 40), ct);
        await SetAsync(ReceiptPrefix + "address", Clip(r.Address, 200), ct);
        await SetAsync(ReceiptPrefix + "phone", Clip(r.Phone, 40), ct);
        await SetAsync(ReceiptPrefix + "footer", Clip(r.Footer, 200), ct);
        await SetAsync(ReceiptPrefix + "paper", r.PaperWidth == 58 ? "58" : "80", ct);
        await SetAsync(ReceiptPrefix + "autoterminal", r.AutoPrintTerminal && r.TerminalPrintEnabled ? "1" : null, ct);
        await SetAsync(ReceiptPrefix + "printing", r.PrintEnabled ? null : "off", ct);
        await SetAsync(ReceiptPrefix + "terminal", r.TerminalPrintEnabled ? "1" : null, ct);
    }

    public async Task<string> PointApiAsync(CancellationToken ct = default) =>
        await GetAsync(PointApiKey, ct) == PointApiLegacy ? PointApiLegacy : PointApiOrders;
}
