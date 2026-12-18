using Pdv.Api.Domain;

namespace Pdv.Api.Contracts;

// ---------- Auth / usuários ----------
public record LoginRequest(int UserId, string Pin);
public record UserDto(int Id, string Name, UserRole Role, bool Active)
{
    public static UserDto From(User u) => new(u.Id, u.Name, u.Role, u.Active);
}
public record LoginResponse(string Token, UserDto User);
public record SaveUserRequest(string Name, UserRole Role, bool Active, string? Pin);

// ---------- Catálogo ----------
public record CategoryDto(int Id, string Name, string Icon, int SortOrder, bool Active, int ProductCount);
public record SaveCategoryRequest(string Name, string? Icon, int SortOrder, bool Active);

public record ProductDto(int Id, string Name, string? Description, decimal Price, int CategoryId, string CategoryName,
    string CategoryIcon, string? ImageUrl, bool TrackStock, int Stock, bool Featured, bool Active)
{
    public static ProductDto From(Product p) => new(p.Id, p.Name, p.Description, p.Price, p.CategoryId,
        p.Category?.Name ?? "", p.Category?.Icon ?? "", p.ImageUrl, p.TrackStock, p.Stock, p.Featured, p.Active);
}
public record SaveProductRequest(string Name, string? Description, decimal Price, int CategoryId, string? ImageUrl,
    bool TrackStock, int Stock, bool Featured, bool Active);

// ---------- Vendas / comandas ----------
/// <summary>Item do pedido: um produto do cardápio ou, sem ProductId, um valor avulso (Amount + Description).</summary>
public record OrderItemInput(int? ProductId, int Quantity, string? Notes, decimal? Amount = null, string? Description = null);
public record CreateOrderRequest(string? Label, string? Notes, List<OrderItemInput> Items);
public record AddItemsRequest(List<OrderItemInput> Items);
public record UpdateItemRequest(int Quantity);
public record UpdateOrderRequest(string? Label, string? Notes, decimal? Discount);
public record RefundOrderRequest(string? Reason);

public record OrderItemDto(int Id, int? ProductId, string ProductName, decimal UnitPrice, int Quantity, string? Notes, decimal Total);

public record PaymentDto(int Id, int OrderId, PaymentMethod Method, PaymentStatus Status, decimal Amount,
    decimal? CashReceived, decimal? Change, string? QrCode, string? QrCodeBase64, string? TicketUrl,
    DateTime? ExpiresAt, DateTime CreatedAt, DateTime? PaidAt, bool Simulated, DateTime? RefundedAt, string? RefundReason,
    bool ViaTerminal, string? ExternalStatus, string? StatusDetail, string? CardBrand, string? CardLastDigits, int? Installments,
    string? PayerLabel)
{
    /// <summary>Simulado = criado pelos simuladores de desenvolvimento (ids "SIM..." do Pix e "ORDSIM..." da maquininha).</summary>
    public static PaymentDto From(Payment p) => new(p.Id, p.OrderId, p.Method, p.Status, p.Amount,
        p.CashReceived, p.Change, p.QrCode, p.QrCodeBase64, p.TicketUrl, p.ExpiresAt, p.CreatedAt, p.PaidAt,
        p.ExternalId is { } ext && (ext.StartsWith("SIM", StringComparison.Ordinal) || ext.StartsWith("ORDSIM", StringComparison.Ordinal)),
        p.RefundedAt, p.RefundReason,
        p.ViaTerminal, p.ExternalStatus, p.StatusDetail, p.CardBrand, p.CardLastDigits, p.Installments, p.PayerLabel);
}

public record OrderPromotionDto(string Description, decimal Amount);

public record OrderDto(int Id, string? Label, string? Notes, OrderStatus Status, string UserName, DateTime CreatedAt,
    DateTime? ClosedAt, decimal Subtotal, decimal PromoDiscount, List<OrderPromotionDto> Promotions, decimal Discount,
    decimal Total, decimal Paid, decimal Remaining, List<OrderItemDto> Items, List<PaymentDto> Payments)
{
    public static OrderDto From(Order o) => new(o.Id, o.Label, o.Notes, o.Status, o.User?.Name ?? "",
        o.CreatedAt, o.ClosedAt, o.Subtotal, o.PromoDiscount,
        o.Promotions.OrderBy(p => p.Id).Select(p => new OrderPromotionDto(p.Description, p.Amount)).ToList(),
        o.Discount, o.Total, o.Paid, o.Remaining,
        o.Items.OrderBy(i => i.Id).Select(i => new OrderItemDto(i.Id, i.ProductId, i.ProductName, i.UnitPrice, i.Quantity, i.Notes, i.UnitPrice * i.Quantity)).ToList(),
        o.Payments.OrderBy(p => p.Id).Select(p => PaymentDto.From(p)).ToList());
}

public record OrderSummaryDto(int Id, string? Label, OrderStatus Status, string UserName, DateTime CreatedAt,
    DateTime? ClosedAt, int ItemCount, decimal Total, decimal Paid, List<PaymentMethod> Methods)
{
    public static OrderSummaryDto From(Order o) => new(o.Id, o.Label, o.Status, o.User?.Name ?? "", o.CreatedAt, o.ClosedAt,
        o.Items.Sum(i => i.Quantity), o.Total, o.Paid,
        o.Payments.Where(p => p.Status == PaymentStatus.Aprovado).Select(p => p.Method).Distinct().ToList());
}

// ---------- Promoções ----------
public record PromotionDto(int Id, string Name, PromotionType Type, int ProductId, string ProductName, decimal ProductPrice,
    int Quantity, decimal? Price, int? PayQuantity, DateOnly? StartsOn, DateOnly? EndsOn, bool Active, string Rule, bool ValidToday);
public record SavePromotionRequest(string? Name, PromotionType Type, int ProductId, int Quantity, decimal? Price, int? PayQuantity,
    DateOnly? StartsOn, DateOnly? EndsOn, bool Active);

// ---------- Pagamentos ----------
/// <param name="UseTerminal">Crédito/débito: true envia o valor para a maquininha Point integrada.</param>
/// <param name="PayerLabel">Conta dividida: nome de quem paga esta parte.</param>
public record CreatePaymentRequest(PaymentMethod Method, decimal? Amount, decimal? CashReceived, string? PayerEmail, bool UseTerminal = false,
    string? PayerLabel = null);
public record PaymentStatusDto(PaymentDto Payment, OrderStatus OrderStatus, decimal OrderRemaining);

// ---------- Dashboard ----------
public record DashboardDto(
    DateOnly From, DateOnly To,
    decimal Revenue, int OrderCount, decimal AverageTicket, int ItemsSold,
    int OpenOrders, decimal OpenOrdersValue, int CanceledOrders,
    List<MethodTotal> ByMethod, List<SeriesPoint> ByHour, List<SeriesPoint> ByDay,
    List<TopProduct> TopProducts, List<LowStockProduct> LowStock, List<OrderSummaryDto> Recent);
public record MethodTotal(PaymentMethod Method, decimal Amount, int Count);
public record SeriesPoint(string Label, decimal Amount, int Count);
/// <param name="ProductId">0 = soma dos valores avulsos.</param>
public record TopProduct(int ProductId, string Name, int Quantity, decimal Revenue);
public record LowStockProduct(int Id, string Name, int Stock);

public record TerminalDto(string Id, string Name, string OperatingMode, bool Selected);
/// <param name="Api">"orders" (API nova) ou "intents" (API antiga, Payment Intents).</param>
public record TerminalsDto(bool Simulated, string? SelectedId, List<TerminalDto> Terminals, string Api);
public record SelectPointApiRequest(string Api);
public record SelectTerminalRequest(string? TerminalId);
/// <summary>O que o PDV precisa saber para mostrar a opção de cobrar na maquininha.</summary>
/// <summary>Cabeçalho e rodapé do comprovante não fiscal. PaperWidth: 58 ou 80 (mm).</summary>
/// <param name="AutoPrintTerminal">Imprimir o comprovante na maquininha assim que o pagamento for aprovado.</param>
/// <param name="PrintEnabled">Mostra os botões de imprimir na impressora/PDF.</param>
/// <param name="TerminalPrintEnabled">Mostra o botão de imprimir na maquininha (depende de o Mercado Pago liberar a Point).</param>
public record ReceiptSettingsDto(string StoreName, string? Document, string? Address, string? Phone, string? Footer, int PaperWidth,
    bool AutoPrintTerminal = false, bool PrintEnabled = true, bool TerminalPrintEnabled = false);

public record PosSettingsDto(bool TerminalConfigured, bool Simulated, bool AutoPrintTerminal = false,
    bool PrintEnabled = true, bool TerminalPrintEnabled = false);
public record PrintResultDto(string Id, string Status, bool Simulated);

public record PaymentSettingsDto(string PixMode, bool NotificationUrlConfigured, bool WebhookSecretConfigured, int PixExpirationMinutes);
