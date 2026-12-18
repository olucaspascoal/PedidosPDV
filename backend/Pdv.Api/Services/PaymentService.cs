using Microsoft.EntityFrameworkCore;
using Pdv.Api.Contracts;
using Pdv.Api.Data;
using Pdv.Api.Domain;
using Pdv.Api.Payments;

namespace Pdv.Api.Services;

/// <summary>
/// Pagamentos da venda. Dois fluxos ficam "pendentes" até o Mercado Pago confirmar:
/// Pix (QR Code) e cartão cobrado na maquininha Point. Dinheiro e cartão registrado à mão são aprovados na hora.
/// </summary>
public class PaymentService(
    AppDbContext db, OrderService orders, IPixGateway pix, IPointGateway point, SettingsService settings,
    MercadoPagoOptions mp, ILogger<PaymentService> log)
{
    // Serializa mudanças de status (webhook, polling e caixa podem chegar ao mesmo tempo).
    // Suficiente para uma única instância da API; com várias instâncias use um lock distribuído.
    private static readonly SemaphoreSlim Gate = new(1, 1);

    public async Task<Payment> CreateAsync(int orderId, CreatePaymentRequest req, int userId, CancellationToken ct)
    {
        await Gate.WaitAsync(ct);
        try
        {
            var order = await orders.GetOpenAsync(orderId, ct);
            if (order.Items.Count == 0) throw new DomainException("A venda não tem itens.");

            var remaining = order.Remaining;
            if (remaining <= 0) throw new DomainException("Esta venda já está paga.");
            var amount = Math.Round(req.Amount ?? remaining, 2);
            if (amount <= 0 || amount > remaining)
                throw new DomainException($"O valor deve ficar entre R$ 0,01 e R$ {remaining:N2}.");

            var payment = new Payment
            {
                Method = req.Method, Amount = amount, UserId = userId,
                PayerLabel = req.PayerLabel?.Trim() is { Length: > 0 } who ? (who.Length > 60 ? who[..60] : who) : null,
            };
            var viaTerminal = req.UseTerminal && req.Method is PaymentMethod.Credito or PaymentMethod.Debito;

            switch (req.Method)
            {
                case PaymentMethod.Dinheiro:
                    var received = Math.Round(req.CashReceived ?? amount, 2);
                    if (received < amount) throw new DomainException("Valor recebido menor que o valor a pagar.");
                    payment.CashReceived = received;
                    payment.Change = received - amount;
                    Approve(payment);
                    break;

                case PaymentMethod.Credito or PaymentMethod.Debito when !viaTerminal:
                    // Cartão passado numa maquininha não integrada; o PDV só registra.
                    Approve(payment);
                    break;

                default: // Pix ou cartão na maquininha integrada: fica pendente até o Mercado Pago confirmar.
                    // Só uma cobrança pendente por venda (e a maquininha aceita uma por vez).
                    if (!await CancelPendingAsync(order, ct))
                        throw new DomainException("Há uma cobrança em andamento na maquininha. Cancele-a na maquininha ou aguarde.", 409);
                    order.Payments.Add(payment);
                    await db.SaveChangesAsync(ct); // garante o Id para a referência externa
                    if (viaTerminal) await CreateTerminalChargeAsync(order, payment, ct);
                    else await CreatePixChargeAsync(order, payment, req.PayerEmail, ct);
                    break;
            }

            if (!order.Payments.Contains(payment)) order.Payments.Add(payment);
            await orders.TryCloseAsync(order, ct);
            await db.SaveChangesAsync(ct);
            return payment;
        }
        finally { Gate.Release(); }
    }

    private static string Description(Order order) =>
        order.Label is { Length: > 0 } label ? $"Venda #{order.Id} - {label}" : $"Venda #{order.Id}";

    private async Task CreatePixChargeAsync(Order order, Payment payment, string? payerEmail, CancellationToken ct)
    {
        var expires = DateTimeOffset.UtcNow.AddMinutes(mp.PixExpirationMinutes);
        try
        {
            var charge = await pix.CreateAsync(new PixRequest(
                payment.Amount,
                Description(order),
                $"pdv-order-{order.Id}-payment-{payment.Id}",
                Guid.NewGuid().ToString(),
                expires,
                string.IsNullOrWhiteSpace(payerEmail) ? mp.DefaultPayerEmail : payerEmail.Trim()), ct);

            payment.ExternalId = charge.ExternalId;
            payment.ExternalStatus = charge.Status;
            payment.QrCode = charge.QrCode;
            payment.QrCodeBase64 = charge.QrCodeBase64;
            payment.TicketUrl = charge.TicketUrl;
            payment.ExpiresAt = charge.ExpiresAt;
            var status = PixStatus.Map(charge.Status, charge.ExpiresAt);
            if (status == PaymentStatus.Aprovado) Approve(payment);
            else payment.Status = status;
        }
        catch (Exception ex) when (ex is MercadoPagoException or HttpRequestException or TaskCanceledException)
        {
            log.LogError(ex, "Falha ao gerar Pix da venda {OrderId}", order.Id);
            payment.Status = PaymentStatus.Recusado;
            await db.SaveChangesAsync(CancellationToken.None);
            throw new DomainException($"Não foi possível gerar o Pix. {ex.Message}", 502);
        }
    }

    /// <summary>Envia o valor para a maquininha Point: o cliente passa o cartão e o Mercado Pago avisa o resultado.</summary>
    private async Task CreateTerminalChargeAsync(Order order, Payment payment, CancellationToken ct)
    {
        var terminalId = await settings.PointTerminalAsync(ct);
        if (terminalId is null)
        {
            payment.Status = PaymentStatus.Recusado;
            payment.StatusDetail = "no_terminal";
            await db.SaveChangesAsync(CancellationToken.None);
            throw new DomainException("Nenhuma maquininha configurada. Escolha uma em Gestão → Configurações.", 409);
        }

        payment.TerminalId = terminalId;
        try
        {
            var o = await point.CreateOrderAsync(new PointOrderRequest(
                terminalId,
                payment.Amount,
                payment.Method == PaymentMethod.Debito ? "debit_card" : "credit_card",
                $"pdv-order-{order.Id}-payment-{payment.Id}",
                Guid.NewGuid().ToString(),
                Description(order)), ct);
            payment.ExternalId = o.Id;
            ApplyPointFields(payment, o);
            var status = PointStatus.Map(o);
            if (status == PaymentStatus.Aprovado) Approve(payment);
            else payment.Status = status;
        }
        catch (Exception ex) when (ex is MercadoPagoException or HttpRequestException or TaskCanceledException)
        {
            log.LogError(ex, "Falha ao enviar a venda {OrderId} para a maquininha {TerminalId}", order.Id, terminalId);
            payment.Status = PaymentStatus.Recusado;
            payment.StatusDetail = (ex as MercadoPagoException)?.Code ?? "communication_error";
            await db.SaveChangesAsync(CancellationToken.None);
            var message = ex is MercadoPagoException mpe ? PointStatus.FriendlyError(mpe) : ex.Message;
            throw new DomainException($"Não foi possível enviar para a maquininha. {message}", 502);
        }
    }

    /// <summary>Consulta o Mercado Pago se o pagamento ainda estiver pendente e atualiza a venda.</summary>
    public async Task<Payment> SyncAsync(int paymentId, CancellationToken ct)
    {
        await Gate.WaitAsync(ct);
        try
        {
            var payment = await LoadAsync(p => p.Id == paymentId, ct) ?? throw new DomainException("Pagamento não encontrado.", 404);
            await RefreshAsync(payment, ct);
            return payment;
        }
        finally { Gate.Release(); }
    }

    /// <summary>Webhook: o id é do pagamento Pix ou da order da maquininha ("ORD...").</summary>
    public async Task SyncByExternalIdAsync(string externalId, CancellationToken ct)
    {
        await Gate.WaitAsync(ct);
        try
        {
            var payment = await LoadAsync(p => p.ExternalId == externalId, ct);
            if (payment is null)
            {
                log.LogInformation("Webhook para pagamento desconhecido {ExternalId}", externalId);
                return;
            }
            await RefreshAsync(payment, ct);
        }
        finally { Gate.Release(); }
    }

    public async Task<Payment> CancelAsync(int paymentId, CancellationToken ct)
    {
        await Gate.WaitAsync(ct);
        try
        {
            var payment = await LoadAsync(p => p.Id == paymentId, ct) ?? throw new DomainException("Pagamento não encontrado.", 404);
            await RefreshAsync(payment, ct);
            if (payment.Status != PaymentStatus.Pendente) return payment;
            await CancelOneAsync(payment, ct);
            await db.SaveChangesAsync(ct);
            return payment;
        }
        finally { Gate.Release(); }
    }

    /// <summary>
    /// Estorna a venda inteira: devolve todos os pagamentos aprovados, cancela cobranças pendentes,
    /// marca a venda como Estornada e devolve o estoque se ela já tinha sido fechada.
    /// Pix e cartão da maquininha integrada são devolvidos pelo Mercado Pago;
    /// dinheiro e cartão registrado à mão só são marcados (devolva no caixa ou na maquininha).
    /// </summary>
    public async Task<Order> RefundOrderAsync(int orderId, string? reason, int userId, CancellationToken ct)
    {
        await Gate.WaitAsync(ct);
        try
        {
            var order = await orders.LoadAsync(orderId, ct) ?? throw new DomainException("Venda não encontrada.", 404);
            if (order.Status is OrderStatus.Cancelada or OrderStatus.Estornada)
                throw new DomainException("Esta venda já foi cancelada ou estornada.", 409);

            // Uma cobrança pendente pode ter sido paga agora há pouco: atualiza antes de decidir.
            foreach (var pending in order.Payments.Where(p => p.Status == PaymentStatus.Pendente).ToList())
            {
                pending.Order = order;
                await RefreshAsync(pending, ct);
            }

            var approved = order.Payments.Where(p => p.Status == PaymentStatus.Aprovado).ToList();
            if (approved.Count == 0)
                throw new DomainException(order.Status == OrderStatus.Aberta
                    ? "Esta venda não tem pagamentos aprovados. Use \"Cancelar venda\"."
                    : "Esta venda não tem pagamentos aprovados para estornar.");

            var cleanReason = reason?.Trim() is { Length: > 0 } r ? (r.Length > 200 ? r[..200] : r) : null;
            var wasPaid = order.Status == OrderStatus.Paga;

            // Primeiro o que passa pelo Mercado Pago: se ele recusar, nada do que é manual fica marcado como devolvido.
            foreach (var payment in approved.OrderBy(p => p.ExternalId is not null ? 0 : 1))
            {
                if (payment.ExternalId is { } externalId && (payment.Method == PaymentMethod.Pix || payment.ViaTerminal))
                {
                    try
                    {
                        if (payment.ViaTerminal) await point.RefundOrderAsync(externalId, $"pdv-refund-payment-{payment.Id}", ct);
                        else await pix.RefundAsync(externalId, $"pdv-refund-payment-{payment.Id}", ct);
                    }
                    catch (Exception ex) when (ex is MercadoPagoException or HttpRequestException or TaskCanceledException)
                    {
                        log.LogError(ex, "Falha ao estornar {ExternalId} da venda {OrderId}", externalId, order.Id);
                        await db.SaveChangesAsync(CancellationToken.None); // guarda os estornos que já deram certo
                        var what = payment.ViaTerminal ? "o pagamento da maquininha" : "o Pix";
                        throw new DomainException($"Não foi possível estornar {what}. {ex.Message}", 502);
                    }
                }
                payment.Status = PaymentStatus.Estornado;
                payment.RefundedAt = DateTime.UtcNow;
                payment.RefundedByUserId = userId;
                payment.RefundReason = cleanReason;
                await db.SaveChangesAsync(ct);
            }

            await CancelPendingAsync(order, ct);

            if (wasPaid)
            {
                var ids = OrderService.ProductIds(order);
                var tracked = await db.Products.Where(p => ids.Contains(p.Id) && p.TrackStock).ToListAsync(ct);
                foreach (var product in tracked)
                    product.Stock += order.Items.Where(i => i.ProductId == product.Id).Sum(i => i.Quantity);
            }

            order.Status = OrderStatus.Estornada;
            order.ClosedAt ??= DateTime.UtcNow;
            await db.SaveChangesAsync(ct);
            log.LogInformation("Venda {OrderId} estornada por {UserId}: {Amount:N2}", order.Id, userId, approved.Sum(p => p.Amount));
            return order;
        }
        finally { Gate.Release(); }
    }

    /// <summary>
    /// Cancela as cobranças pendentes de uma venda (Pix e maquininha).
    /// Devolve false se alguma continuar pendente (a maquininha ainda vai confirmar o cancelamento).
    /// </summary>
    public async Task<bool> CancelPendingAsync(Order order, CancellationToken ct)
    {
        foreach (var pending in order.Payments.Where(p => p.Status == PaymentStatus.Pendente).ToList())
        {
            pending.Order ??= order;
            await CancelOneAsync(pending, ct);
        }
        return order.Payments.All(p => p.Status != PaymentStatus.Pendente);
    }

    private Task CancelOneAsync(Payment payment, CancellationToken ct) =>
        payment.ViaTerminal ? CancelTerminalAsync(payment, ct) : CancelPixAsync(payment, ct);

    private async Task CancelPixAsync(Payment payment, CancellationToken ct)
    {
        if (payment.ExternalId is { } id)
        {
            try { await pix.CancelAsync(id, ct); }
            catch (Exception ex) when (ex is MercadoPagoException or HttpRequestException)
            {
                // Se o Mercado Pago já aprovou, não podemos marcar como cancelado.
                var status = await TryGetPixStatusAsync(id, payment.ExpiresAt, ct);
                if (status == PaymentStatus.Aprovado) { await ApplyAsync(payment, PaymentStatus.Aprovado, ct); return; }
                log.LogWarning(ex, "Não foi possível cancelar o Pix {ExternalId} no Mercado Pago", id);
            }
        }
        payment.Status = PaymentStatus.Cancelado;
    }

    private async Task CancelTerminalAsync(Payment payment, CancellationToken ct)
    {
        if (payment.ExternalId is not { } id) { payment.Status = PaymentStatus.Cancelado; return; }
        try
        {
            var o = await point.CancelOrderAsync(id, payment.ExternalStatus == "at_terminal", ct);
            // 200 devolve a order já cancelada; 202 (cobrança na tela da maquininha) confirma depois.
            o ??= await point.GetOrderAsync(id, ct);
            ApplyPointFields(payment, o);
            await ApplyAsync(payment, PointStatus.Map(o), ct);
        }
        catch (Exception ex) when (ex is MercadoPagoException or HttpRequestException or TaskCanceledException)
        {
            // Pode ter sido paga ou cancelada na própria maquininha: o status atual decide.
            var o = await TryGetPointAsync(id, ct);
            if (o is not null)
            {
                ApplyPointFields(payment, o);
                await ApplyAsync(payment, PointStatus.Map(o), ct);
            }
            if (payment.Status == PaymentStatus.Pendente)
                log.LogWarning(ex, "Não foi possível cancelar a cobrança {ExternalId} na maquininha", id);
        }
    }

    private async Task RefreshAsync(Payment payment, CancellationToken ct)
    {
        if (payment.Status != PaymentStatus.Pendente || payment.ExternalId is null) return;

        if (payment.ViaTerminal)
        {
            var o = await TryGetPointAsync(payment.ExternalId, ct);
            if (o is null) return;
            ApplyPointFields(payment, o);
            await ApplyAsync(payment, PointStatus.Map(o), ct);
            return;
        }

        if (payment.Method != PaymentMethod.Pix) return;
        var status = await TryGetPixStatusAsync(payment.ExternalId, payment.ExpiresAt, ct);
        if (status is null) return;
        // O simulador não expira sozinho; o Mercado Pago muda para "cancelled" após o vencimento.
        if (status == PaymentStatus.Pendente && pix.IsSimulated && payment.ExpiresAt < DateTime.UtcNow)
            status = PaymentStatus.Expirado;
        await ApplyAsync(payment, status.Value, ct);
    }

    private async Task<PaymentStatus?> TryGetPixStatusAsync(string externalId, DateTime? expiresAt, CancellationToken ct)
    {
        try { return PixStatus.Map(await pix.GetStatusAsync(externalId, ct), expiresAt); }
        catch (Exception ex) when (ex is MercadoPagoException or HttpRequestException or TaskCanceledException)
        {
            log.LogWarning(ex, "Falha ao consultar o Pix {ExternalId}", externalId);
            return null;
        }
    }

    private async Task<PointOrder?> TryGetPointAsync(string orderId, CancellationToken ct)
    {
        try { return await point.GetOrderAsync(orderId, ct); }
        catch (Exception ex) when (ex is MercadoPagoException or HttpRequestException or TaskCanceledException)
        {
            log.LogWarning(ex, "Falha ao consultar a cobrança {OrderId} da maquininha", orderId);
            return null;
        }
    }

    private static void ApplyPointFields(Payment payment, PointOrder o)
    {
        payment.ExternalStatus = o.Status;
        payment.StatusDetail = o.StatusDetail;
        payment.CardBrand = o.Brand ?? payment.CardBrand;
        payment.CardLastDigits = o.LastDigits ?? payment.CardLastDigits;
        payment.Installments = o.Installments ?? payment.Installments;
        // O cliente pode escolher crédito ou débito na maquininha: o relatório usa o que foi de fato pago.
        if (o.Status == "processed" && PointStatus.Method(o.PaymentType) is { } method) payment.Method = method;
    }

    private async Task ApplyAsync(Payment payment, PaymentStatus status, CancellationToken ct)
    {
        if (status != payment.Status)
        {
            var order = payment.Order!;
            if (status == PaymentStatus.Aprovado)
            {
                Approve(payment);
                if (order.Status == OrderStatus.Aberta) await orders.TryCloseAsync(order, ct);
                else log.LogWarning("Pagamento {ExternalId} aprovado para a venda {OrderId} que está {Status}; verifique estorno.",
                    payment.ExternalId, order.Id, order.Status);
            }
            else payment.Status = status;
        }
        await db.SaveChangesAsync(ct); // também grava status intermediários (ex.: created → at_terminal)
    }

    private static void Approve(Payment payment)
    {
        payment.Status = PaymentStatus.Aprovado;
        payment.PaidAt = DateTime.UtcNow;
    }

    private Task<Payment?> LoadAsync(System.Linq.Expressions.Expression<Func<Payment, bool>> predicate, CancellationToken ct) =>
        db.Payments
            .Include(p => p.Order!).ThenInclude(o => o.Items)
            .Include(p => p.Order!).ThenInclude(o => o.Payments)
            .AsSplitQuery()
            .FirstOrDefaultAsync(predicate, ct);
}
