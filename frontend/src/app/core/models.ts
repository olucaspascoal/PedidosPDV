export type UserRole = 'Admin' | 'Atendente';
export type OrderStatus = 'Aberta' | 'Paga' | 'Cancelada' | 'Estornada';
export type PaymentMethod = 'Pix' | 'Dinheiro' | 'Credito' | 'Debito';
export type PaymentStatus = 'Pendente' | 'Aprovado' | 'Cancelado' | 'Expirado' | 'Recusado' | 'Estornado';
export type PromotionType = 'LevePorPreco' | 'LeveXPagueY';

export interface User { id: number; name: string; role: UserRole; active: boolean; }
export interface LoginUser { id: number; name: string; role: UserRole; }
export interface LoginResponse { token: string; user: User; }

export interface Category { id: number; name: string; icon: string; sortOrder: number; active: boolean; productCount: number; }

export interface Product {
  id: number; name: string; description: string | null; price: number;
  categoryId: number; categoryName: string; categoryIcon: string; imageUrl: string | null;
  trackStock: boolean; stock: number; featured: boolean; active: boolean;
}

/** Produto do cardápio ou, com productId nulo, um valor avulso (amount + description). */
export interface OrderItemInput { productId: number | null; quantity: number; notes?: string | null; amount?: number; description?: string; }

export interface OrderItem { id: number; productId: number | null; productName: string; unitPrice: number; quantity: number; notes: string | null; total: number; }

export interface Payment {
  id: number; orderId: number; method: PaymentMethod; status: PaymentStatus; amount: number;
  cashReceived: number | null; change: number | null; qrCode: string | null; qrCodeBase64: string | null;
  ticketUrl: string | null; expiresAt: string | null; createdAt: string; paidAt: string | null; simulated: boolean;
  refundedAt: string | null; refundReason: string | null;
  /** Cobrado na maquininha Point integrada. externalStatus: created | at_terminal | action_required | processed... */
  viaTerminal: boolean; externalStatus: string | null; statusDetail: string | null;
  cardBrand: string | null; cardLastDigits: string | null; installments: number | null;
  /** Conta dividida: de quem é esta parte. */
  payerLabel: string | null;
}

export interface Order {
  id: number; label: string | null; notes: string | null; status: OrderStatus; userName: string;
  createdAt: string; closedAt: string | null; subtotal: number; promoDiscount: number;
  promotions: { description: string; amount: number }[]; discount: number; total: number;
  paid: number; remaining: number; items: OrderItem[]; payments: Payment[];
}

export interface OrderSummary {
  id: number; label: string | null; status: OrderStatus; userName: string; createdAt: string;
  closedAt: string | null; itemCount: number; total: number; paid: number; methods: PaymentMethod[];
}

export interface Promotion {
  id: number; name: string; type: PromotionType; productId: number; productName: string; productPrice: number;
  quantity: number; price: number | null; payQuantity: number | null; startsOn: string | null; endsOn: string | null;
  active: boolean; rule: string; validToday: boolean;
}

export interface PaymentResult { payment: Payment; orderStatus: OrderStatus; orderRemaining: number; }

export interface SeriesPoint { label: string; amount: number; count: number; }
export interface Dashboard {
  from: string; to: string; revenue: number; orderCount: number; averageTicket: number; itemsSold: number;
  openOrders: number; openOrdersValue: number; canceledOrders: number;
  byMethod: { method: PaymentMethod; amount: number; count: number }[];
  byHour: SeriesPoint[]; byDay: SeriesPoint[];
  topProducts: { productId: number; name: string; quantity: number; revenue: number }[];
  lowStock: { id: number; name: string; stock: number }[];
  recent: OrderSummary[];
}

export interface ReceiptSettings {
  storeName: string; document: string | null; address: string | null; phone: string | null; footer: string | null; paperWidth: 58 | 80;
  autoPrintTerminal: boolean; printEnabled: boolean; terminalPrintEnabled: boolean;
}
export interface PrintResult { id: string; status: string; simulated: boolean; }
export interface PosSettings {
  terminalConfigured: boolean; simulated: boolean; autoPrintTerminal: boolean; printEnabled: boolean; terminalPrintEnabled: boolean;
}
/** Há algum jeito de imprimir ligado? (impressora/PDF ou maquininha) */
export const canPrint = (s: PosSettings | null) => !!s && (s.printEnabled || (s.terminalPrintEnabled && s.terminalConfigured));
export interface Terminal { id: string; name: string; operatingMode: string; selected: boolean; }
export type PointApi = 'orders' | 'intents';
export interface Terminals { simulated: boolean; selectedId: string | null; terminals: Terminal[]; api: PointApi; }

/** Motivos que a maquininha devolve, em linguagem de balcão. */
export const TERMINAL_DETAIL: Record<string, string> = {
  rejected_by_issuer: 'Recusado pelo banco do cliente.',
  insufficient_amount: 'Saldo ou limite insuficiente.',
  amount_limit_exceeded: 'Valor acima do limite do cartão.',
  high_risk: 'Recusado por segurança. Peça outra forma de pagamento.',
  bad_filled_card_data: 'Dados do cartão incorretos. Tente de novo.',
  card_disabled: 'Cartão bloqueado ou inativo.',
  max_attempts_exceeded: 'Limite de tentativas atingido.',
  required_call_for_authorize: 'O cliente precisa ligar para o banco e autorizar.',
  invalid_installments: 'Parcelamento não permitido para este cartão.',
  processing_error: 'Erro ao processar. Tente de novo.',
  in_review: 'Pagamento em análise.',
  canceled_on_terminal: 'Cancelado na maquininha.',
  canceled_by_api: 'Cobrança cancelada.',
  canceled: 'Cobrança cancelada.',
  expired: 'A cobrança expirou na maquininha.',
  already_queued_order_for_terminal: 'A maquininha já estava com outra cobrança.',
  no_terminal: 'Nenhuma maquininha configurada.',
  communication_error: 'Sem comunicação com o Mercado Pago.',
  // API antiga (motivos do pagamento gerado pela maquininha)
  cc_rejected_insufficient_amount: 'Saldo ou limite insuficiente.',
  cc_rejected_bad_filled_card_number: 'Dados do cartão incorretos. Tente de novo.',
  cc_rejected_bad_filled_security_code: 'Código de segurança incorreto.',
  cc_rejected_bad_filled_date: 'Data de validade incorreta.',
  cc_rejected_call_for_authorize: 'O cliente precisa ligar para o banco e autorizar.',
  cc_rejected_card_disabled: 'Cartão bloqueado ou inativo.',
  cc_rejected_high_risk: 'Recusado por segurança. Peça outra forma de pagamento.',
  cc_rejected_max_attempts: 'Limite de tentativas atingido.',
  cc_rejected_other_reason: 'Recusado pelo banco do cliente.',
  cannot_cancel_order: 'A cobrança já está na maquininha: cancele por lá.',
};

export interface PaymentSettings { pixMode: 'simulado' | 'mercadopago'; notificationUrlConfigured: boolean; webhookSecretConfigured: boolean; pixExpirationMinutes: number; }

export const METHOD_LABEL: Record<PaymentMethod, string> = { Pix: 'Pix', Dinheiro: 'Dinheiro', Credito: 'Crédito', Debito: 'Débito' };
export const METHOD_ICON: Record<PaymentMethod, string> = { Pix: 'pix', Dinheiro: 'cash', Credito: 'card', Debito: 'card' };
