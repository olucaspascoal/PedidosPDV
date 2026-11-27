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

    public async Task<string> PointApiAsync(CancellationToken ct = default) =>
        await GetAsync(PointApiKey, ct) == PointApiLegacy ? PointApiLegacy : PointApiOrders;
}
