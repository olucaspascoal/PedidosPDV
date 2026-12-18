using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using Microsoft.EntityFrameworkCore;
using Pdv.Api.Contracts;
using Pdv.Api.Data;
using Pdv.Api.Domain;
using Pdv.Api.Payments;
using Pdv.Api.Services;

namespace Pdv.Api.Endpoints;

public static class AdminEndpoints
{
    public static void MapAdmin(this IEndpointRouteBuilder app)
    {
        // fromTime/toTime (HH:mm, opcionais) restringem o período por horário — veja Clock.Period.
        app.MapGet("/api/dashboard", async (DateOnly? from, DateOnly? to, TimeOnly? fromTime, TimeOnly? toTime,
            AppDbContext db, CancellationToken ct) =>
        {
            var period = Clock.Period(from, to, fromTime, toTime);
            var (f, t) = (period.FirstDay, period.LastDay);
            var fromUtc = period.StartUtc;
            var toUtc = period.EndUtc;

            var paid = await db.Orders.Include(o => o.Items).Include(o => o.Payments).Include(o => o.User).AsSplitQuery()
                .Where(o => o.Status == OrderStatus.Paga && o.ClosedAt >= fromUtc && o.ClosedAt < toUtc)
                .ToListAsync(ct);
            var open = await db.Orders.Include(o => o.Items).Include(o => o.Payments).AsSplitQuery()
                .Where(o => o.Status == OrderStatus.Aberta).ToListAsync(ct);
            var canceled = await db.Orders.CountAsync(o => o.Status == OrderStatus.Cancelada && o.ClosedAt >= fromUtc && o.ClosedAt < toUtc, ct);
            var lowStock = await db.Products.Where(p => p.Active && p.TrackStock && p.Stock <= 10)
                .OrderBy(p => p.Stock).Take(8).Select(p => new LowStockProduct(p.Id, p.Name, p.Stock)).ToListAsync(ct);

            var revenue = paid.Sum(o => o.Total);
            var approved = paid.SelectMany(o => o.Payments).Where(p => p.Status == PaymentStatus.Aprovado).ToList();

            var byMethod = Enum.GetValues<PaymentMethod>()
                .Select(m => new MethodTotal(m, approved.Where(p => p.Method == m).Sum(p => p.Amount), approved.Count(p => p.Method == m)))
                .ToList();

            var byHour = Enumerable.Range(0, 24).Select(h =>
            {
                var orders = paid.Where(o => Clock.ToLocal(o.ClosedAt!.Value).Hour == h).ToList();
                return new SeriesPoint($"{h:00}h", orders.Sum(o => o.Total), orders.Count);
            }).ToList();

            var days = t.DayNumber - f.DayNumber + 1;
            var byDay = Enumerable.Range(0, Math.Min(days, 92)).Select(i =>
            {
                var day = f.AddDays(i);
                var orders = paid.Where(o => DateOnly.FromDateTime(Clock.ToLocal(o.ClosedAt!.Value)) == day).ToList();
                return new SeriesPoint(day.ToString("dd/MM"), orders.Sum(o => o.Total), orders.Count);
            }).ToList();

            var top = paid.SelectMany(o => o.Items)
                .GroupBy(i => i.ProductId ?? 0)
                .Select(g => new TopProduct(g.Key, g.Key == 0 ? "Valores avulsos" : g.Last().ProductName,
                    g.Sum(i => i.Quantity), g.Sum(i => i.Quantity * i.UnitPrice)))
                .OrderByDescending(x => x.Quantity).ThenByDescending(x => x.Revenue)
                .Take(8).ToList();

            return new DashboardDto(f, t, revenue, paid.Count, paid.Count == 0 ? 0 : Math.Round(revenue / paid.Count, 2),
                paid.Sum(o => o.Items.Sum(i => i.Quantity)), open.Count, open.Sum(o => o.Remaining), canceled,
                byMethod, byHour, byDay, top, lowStock,
                paid.OrderByDescending(o => o.ClosedAt).Take(8).Select(OrderSummaryDto.From).ToList());
        }).RequireAuthorization("Admin");

        app.MapGet("/api/settings/payments", (IPixGateway pix, MercadoPagoOptions mp) =>
            new PaymentSettingsDto(pix.IsSimulated ? "simulado" : "mercadopago",
                !string.IsNullOrWhiteSpace(mp.NotificationUrl), !string.IsNullOrWhiteSpace(mp.WebhookSecret), mp.PixExpirationMinutes))
            .RequireAuthorization("Admin");

        // ---------- Maquininha Point ----------
        app.MapGet("/api/settings/pos", async (SettingsService settings, IPointGateway point, CancellationToken ct) =>
        {
            var receipt = await settings.ReceiptAsync(ct);
            return new PosSettingsDto(await settings.PointTerminalAsync(ct) is not null, point.IsSimulated,
                receipt.AutoPrintTerminal, receipt.PrintEnabled, receipt.TerminalPrintEnabled);
        }).RequireAuthorization();

        // Imprime o comprovante (ou a conferência da comanda) na impressora da Point.
        app.MapPost("/api/orders/{id:int}/print-terminal", async (int id, OrderService orders, SettingsService settings,
            IPointPrinter printer, CancellationToken ct) =>
        {
            var receipt = await settings.ReceiptAsync(ct);
            if (!receipt.TerminalPrintEnabled)
                throw new DomainException("A impressão na maquininha está desligada em Gestão → Configurações → Comprovante.", 409);
            var terminal = await settings.PointTerminalAsync(ct)
                ?? throw new DomainException("Nenhuma maquininha configurada. Escolha uma em Gestão → Configurações.", 409);
            var order = await orders.LoadAsync(id, ct) ?? throw new DomainException("Venda não encontrada.", 404);
            if (order.Items.Count == 0) throw new DomainException("A venda não tem itens.");
            var content = TerminalReceipt.Build(order, receipt, Clock.ToLocal(DateTime.UtcNow), Clock.ToLocal);
            try
            {
                var result = await printer.PrintAsync(terminal, content, $"pdv-print-{order.Id}-{DateTime.UtcNow:HHmmss}", ct);
                return Results.Ok(new PrintResultDto(result.Id, result.Status, printer.IsSimulated));
            }
            catch (MercadoPagoException ex)
            {
                var message = ex.Code switch
                {
                    "already_queued_order_for_terminal" => "A maquininha está com uma cobrança na tela. Termine ou cancele a cobrança e imprima de novo.",
                    "forbidden_checking_terminal_owner" => "Esta maquininha não pertence à conta do Mercado Pago configurada.",
                    _ => $"{ex.Message}. Se a impressão personalizada ainda não foi liberada na sua Point, peça ao suporte do Mercado Pago.",
                };
                throw new DomainException($"Não foi possível imprimir na maquininha. {message}", 502);
            }
        }).RequireAuthorization();

        // Comprovante não fiscal: qualquer usuário logado lê (para imprimir); só o admin altera.
        app.MapGet("/api/settings/receipt", (SettingsService settings, CancellationToken ct) => settings.ReceiptAsync(ct))
            .RequireAuthorization();
        app.MapPut("/api/settings/receipt", async (ReceiptSettingsDto req, SettingsService settings, CancellationToken ct) =>
        {
            if (string.IsNullOrWhiteSpace(req.StoreName)) throw new DomainException("Informe o nome que aparece no comprovante.");
            await settings.SaveReceiptAsync(req, ct);
            return Results.Ok(await settings.ReceiptAsync(ct));
        }).RequireAuthorization("Admin");

        var terminals = app.MapGroup("/api/terminals").RequireAuthorization("Admin");

        terminals.MapGet("/", async (IPointGateway point, SettingsService settings, CancellationToken ct) =>
        {
            var selected = await settings.PointTerminalAsync(ct);
            IReadOnlyList<PointTerminal> list;
            try { list = await point.ListTerminalsAsync(ct); }
            catch (MercadoPagoException ex) { throw new DomainException($"Não foi possível listar as maquininhas. {PointStatus.FriendlyError(ex)}", 502); }
            return new TerminalsDto(point.IsSimulated, selected,
                list.Select(t => new TerminalDto(t.Id, TerminalName(t.Id), t.OperatingMode, t.Id == selected)).ToList(),
                await settings.PointApiAsync(ct));
        });

        // Troca a API usada nas próximas cobranças; as que já existem continuam na API em que foram criadas.
        terminals.MapPut("/api", async (SelectPointApiRequest req, SettingsService settings, CancellationToken ct) =>
        {
            if (req.Api is not (SettingsService.PointApiOrders or SettingsService.PointApiLegacy))
                throw new DomainException("API inválida. Use \"orders\" ou \"intents\".");
            await settings.SetAsync(SettingsService.PointApiKey, req.Api, ct);
            return Results.NoContent();
        });

        terminals.MapPut("/selected", async (SelectTerminalRequest req, SettingsService settings, CancellationToken ct) =>
        {
            await settings.SetAsync(SettingsService.PointTerminalKey, req.TerminalId, ct);
            return Results.NoContent();
        });

        terminals.MapPost("/{id}/pdv-mode", async (string id, IPointGateway point, CancellationToken ct) =>
        {
            try { await point.SetPdvModeAsync(id, ct); }
            catch (MercadoPagoException ex) { throw new DomainException($"Não foi possível ativar o modo PDV. {PointStatus.FriendlyError(ex)}", 502); }
            return Results.NoContent();
        });

        // Webhook do Mercado Pago. Não confia no corpo: só usa o id e consulta o status na API.
        app.MapPost("/api/webhooks/mercadopago", async (HttpRequest request, MercadoPagoOptions mp, PaymentService payments,
            ILoggerFactory loggers, CancellationToken ct) =>
        {
            var log = loggers.CreateLogger("MercadoPagoWebhook");
            string? type = request.Query["type"].FirstOrDefault() ?? request.Query["topic"].FirstOrDefault();
            string? dataId = request.Query["data.id"].FirstOrDefault() ?? request.Query["id"].FirstOrDefault();

            if (request.ContentLength is > 0 and < 64_000)
            {
                try
                {
                    using var doc = await JsonDocument.ParseAsync(request.Body, cancellationToken: ct);
                    var root = doc.RootElement;
                    if (root.TryGetProperty("type", out var tp) && tp.ValueKind == JsonValueKind.String) type ??= tp.GetString();
                    if (root.TryGetProperty("data", out var data) && data.TryGetProperty("id", out var idEl))
                        dataId ??= idEl.ToString();
                    if (root.TryGetProperty("topic", out var tpc) && tpc.ValueKind == JsonValueKind.String) type ??= tpc.GetString();
                    // API antiga da Point: o aviso traz o id da intenção na raiz.
                    if (type == "point_integration_wh" && root.TryGetProperty("id", out var rootId)) dataId ??= rootId.ToString();
                }
                catch (JsonException) { }
            }

            // "payment" = Pix; "order" = cobrança na maquininha Point.
            // "payment" = Pix; "order" = maquininha (API nova); "point_integration_wh" = maquininha (API antiga).
            if (type is not ("payment" or "order" or "point_integration_wh" or null) || string.IsNullOrWhiteSpace(dataId)) return Results.Ok();

            // Pix e maquininha podem vir de aplicações diferentes, cada uma com sua assinatura.
            var secrets = new[] { mp.WebhookSecret, mp.PointWebhookSecret }.Where(s => !string.IsNullOrWhiteSpace(s)).ToList();
            if (secrets.Count > 0 && !secrets.Any(secret => ValidSignature(request, dataId, secret)))
            {
                log.LogWarning("Webhook do Mercado Pago com assinatura inválida para {DataId}", dataId);
                return Results.Unauthorized();
            }

            await payments.SyncByExternalIdAsync(dataId, ct);
            return Results.Ok();
        });
    }

    /// <summary>"NEWLAND_N950__N950NCB801293324" → "NEWLAND N950 · 801293324" (o fim do id é o número de série da etiqueta).</summary>
    private static string TerminalName(string id)
    {
        var parts = id.Split("__", 2);
        var model = parts[0].Replace('_', ' ');
        var serial = parts.Length > 1 ? parts[1] : "";
        return serial.Length > 0 ? $"{model} · {(serial.Length > 9 ? serial[^9..] : serial)}" : model;
    }

    /// <summary>Valida o cabeçalho x-signature (HMAC-SHA256) enviado pelo Mercado Pago.</summary>
    private static bool ValidSignature(HttpRequest request, string dataId, string secret)
    {
        string? ts = null, v1 = null;
        foreach (var part in request.Headers["x-signature"].ToString().Split(','))
        {
            var kv = part.Split('=', 2);
            if (kv.Length != 2) continue;
            switch (kv[0].Trim())
            {
                case "ts": ts = kv[1].Trim(); break;
                case "v1": v1 = kv[1].Trim(); break;
            }
        }
        if (ts is null || v1 is null) return false;

        var requestId = request.Headers["x-request-id"].ToString();
        var manifest = new StringBuilder($"id:{dataId.ToLowerInvariant()};");
        if (!string.IsNullOrEmpty(requestId)) manifest.Append($"request-id:{requestId};");
        manifest.Append($"ts:{ts};");

        var expected = Convert.ToHexStringLower(HMACSHA256.HashData(Encoding.UTF8.GetBytes(secret), Encoding.UTF8.GetBytes(manifest.ToString())));
        return CryptographicOperations.FixedTimeEquals(Encoding.ASCII.GetBytes(expected), Encoding.ASCII.GetBytes(v1.ToLowerInvariant()));
    }
}
