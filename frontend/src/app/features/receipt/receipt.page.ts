import { CurrencyPipe, DatePipe, Location } from '@angular/common';
import { Component, DestroyRef, computed, effect, inject, input, signal } from '@angular/core';
import { ApiService, errorMessage } from '../../core/api.service';
import { METHOD_LABEL, Order, Payment, PosSettings, ReceiptSettings } from '../../core/models';
import { ToastService } from '../../core/toast';
import { Icon } from '../../shared/icon';

/**
 * Comprovante não fiscal, no formato de bobina térmica (58 ou 80 mm).
 * Também serve como "conferência de conta" de uma comanda aberta.
 */
@Component({
  selector: 'app-receipt',
  imports: [CurrencyPipe, DatePipe, Icon],
  template: `
    <div class="screen">
      <div class="toolbar no-print">
        <button class="btn ghost" (click)="back()"><app-icon name="back" [size]="18" />Voltar</button>
        <div class="actions">
          @if (pos()?.terminalConfigured && pos()?.terminalPrintEnabled) {
            <button class="btn outline" (click)="printOnTerminal()" [disabled]="!order() || sending()">
              <app-icon name="card" [size]="18" />{{ sending() ? 'Enviando…' : 'Na maquininha' }}
            </button>
          }
          @if (pos()?.printEnabled) {
            <button class="btn primary" (click)="print()" [disabled]="!order()"><app-icon name="receipt" [size]="18" />Imprimir</button>
          }
        </div>
      </div>

      @if (error()) {
        <div class="empty no-print"><app-icon name="alert" [size]="28" /><span>{{ error() }}</span></div>
      } @else if (order() && cfg()) {
        @let o = order()!;
        @let c = cfg()!;
        <article class="paper" [class.w58]="c.paperWidth === 58">
          <header class="center">
            <div class="store">{{ c.storeName }}</div>
            @if (c.document) { <div>{{ c.document }}</div> }
            @if (c.address) { <div>{{ c.address }}</div> }
            @if (c.phone) { <div>{{ c.phone }}</div> }
          </header>

          <div class="rule"></div>
          <div class="center strong">{{ title() }}</div>
          <div class="center small">NÃO É DOCUMENTO FISCAL</div>
          <div class="rule"></div>

          <div class="row"><span>Venda</span><span>#{{ o.id }}</span></div>
          @if (o.label) { <div class="row"><span>Cliente/mesa</span><span>{{ o.label }}</span></div> }
          <div class="row"><span>Data</span><span>{{ (o.closedAt ?? o.createdAt) | date: 'dd/MM/yyyy HH:mm' }}</span></div>
          <div class="row"><span>Atendente</span><span>{{ o.userName }}</span></div>

          <div class="rule dashed"></div>
          @for (i of o.items; track i.id) {
            <div class="item">
              <div class="name">{{ i.quantity }}x {{ i.productName }}</div>
              <div class="row small"><span>{{ i.quantity }} x {{ i.unitPrice | currency }}</span><span>{{ i.total | currency }}</span></div>
              @if (i.notes) { <div class="small note">obs: {{ i.notes }}</div> }
            </div>
          }
          <div class="rule dashed"></div>

          <div class="row"><span>Subtotal</span><span>{{ o.subtotal | currency }}</span></div>
          @for (pr of o.promotions; track $index) {
            <div class="row small"><span>{{ pr.description }}</span><span>-{{ pr.amount | currency }}</span></div>
          }
          @if (o.discount > 0) { <div class="row"><span>Desconto</span><span>-{{ o.discount | currency }}</span></div> }
          <div class="row total"><span>TOTAL</span><span>{{ o.total | currency }}</span></div>

          @if (payments().length) {
            <div class="rule dashed"></div>
            @for (p of payments(); track p.id) {
              <div class="row">
                <span>{{ methodLabel[p.method] }}{{ p.payerLabel ? ' - ' + p.payerLabel : '' }}{{ p.status === 'Estornado' ? ' (estornado)' : '' }}</span>
                <span>{{ p.amount | currency }}</span>
              </div>
              @if (cardLine(p); as card) { <div class="small indent">{{ card }}</div> }
              @if (p.method === 'Dinheiro' && p.cashReceived) {
                <div class="row small indent"><span>Recebido</span><span>{{ p.cashReceived | currency }}</span></div>
                @if (p.change) { <div class="row small indent"><span>Troco</span><span>{{ p.change | currency }}</span></div> }
              }
            }
          }
          @if (o.status === 'Aberta') {
            <div class="row strong"><span>A PAGAR</span><span>{{ o.remaining | currency }}</span></div>
          }

          <div class="rule"></div>
          @if (c.footer) { <div class="center">{{ c.footer }}</div> }
          <div class="center small muted-print">Impresso em {{ now | date: 'dd/MM/yyyy HH:mm' }}</div>
        </article>
      } @else {
        <div class="skeleton no-print" style="height: 420px; width: 300px"></div>
      }
    </div>
  `,
  styles: `
    .screen { min-height: 100dvh; background: var(--bg); display: flex; flex-direction: column; align-items: center; gap: 16px;
      padding: calc(16px + env(safe-area-inset-top)) 16px 32px; }
    .toolbar { display: flex; gap: 10px; justify-content: space-between; align-items: center; width: 100%; max-width: 420px; flex-wrap: wrap; }
    .actions { display: flex; gap: 8px; }
    .paper { width: 80mm; max-width: 100%; background: #fff; color: #000; padding: 6mm 4mm; box-shadow: var(--shadow);
      font-family: ui-monospace, 'SF Mono', Menlo, Consolas, monospace; font-size: 12px; line-height: 1.35; }
    .paper.w58 { width: 58mm; font-size: 11px; padding: 5mm 3mm; }
    .center { text-align: center; }
    .store { font-size: 1.25em; font-weight: 700; margin-bottom: 2px; }
    .strong { font-weight: 700; }
    .small { font-size: .88em; }
    .row { display: flex; justify-content: space-between; gap: 8px; }
    .row span:last-child { text-align: right; white-space: nowrap; }
    .row span:first-child { min-width: 0; overflow-wrap: anywhere; }
    .total { font-size: 1.2em; font-weight: 700; margin-top: 4px; }
    .item { margin: 3px 0; }
    .name { overflow-wrap: anywhere; }
    .note, .indent { padding-left: 1.5ch; }
    .rule { border-top: 1px solid #000; margin: 6px 0; }
    .rule.dashed { border-top-style: dashed; }
    .muted-print { margin-top: 6px; }
  `,
})
export class ReceiptPage {
  private api = inject(ApiService);
  private location = inject(Location);
  private toast = inject(ToastService);

  readonly id = input.required<string>();
  /** ?auto=1 abre a janela de impressão assim que o comprovante carrega. */
  readonly auto = input<string>();
  protected order = signal<Order | null>(null);
  protected cfg = signal<ReceiptSettings | null>(null);
  protected error = signal('');
  protected methodLabel = METHOD_LABEL;
  protected now = new Date();
  protected pos = signal<PosSettings | null>(null);
  protected sending = signal(false);

  protected payments = computed(() =>
    this.order()?.payments.filter(p => p.status === 'Aprovado' || p.status === 'Estornado') ?? []);
  protected title = computed(() => {
    switch (this.order()?.status) {
      case 'Aberta': return 'CONFERÊNCIA DE CONTA';
      case 'Estornada': return 'VENDA ESTORNADA';
      case 'Cancelada': return 'VENDA CANCELADA';
      default: return 'COMPROVANTE DE VENDA';
    }
  });

  private printStyle?: HTMLStyleElement;

  constructor() {
    effect(() => { this.load(Number(this.id())); });
    // Tamanho da bobina e esconder o resto da tela só na impressão (@page precisa ser global).
    effect(() => {
      const width = this.cfg()?.paperWidth ?? 80;
      this.printStyle ??= document.head.appendChild(document.createElement('style'));
      this.printStyle.textContent = `@media print {
        @page { size: ${width}mm auto; margin: 0; }
        html, body { background: #fff !important; }
        .no-print, app-toasts { display: none !important; }
        app-receipt .screen { padding: 0 !important; background: #fff !important; min-height: 0 !important; }
        app-receipt .paper { box-shadow: none !important; width: ${width}mm !important; }
      }`;
    });
    inject(DestroyRef).onDestroy(() => this.printStyle?.remove());
  }

  async load(id: number) {
    try {
      const [order, cfg, pos] = await Promise.all([
        this.api.order(id), this.api.receiptSettings(), this.api.posSettings().catch(() => null),
      ]);
      this.order.set(order);
      this.cfg.set(cfg);
      this.pos.set(pos);
      // Só abre a janela de impressão sozinha se a impressora/PDF estiver ligada em Configurações.
      if (this.auto() === '1' && pos?.printEnabled) setTimeout(() => this.print(), 400);
    } catch (e) {
      this.error.set(errorMessage(e));
    }
  }

  cardLine(p: Payment) {
    if (!p.cardLastDigits && !p.viaTerminal) return null;
    const brand = p.cardBrand ? p.cardBrand.toUpperCase() : 'Cartão';
    const digits = p.cardLastDigits ? ` •••• ${p.cardLastDigits}` : '';
    const inst = p.installments && p.installments > 1 ? ` em ${p.installments}x` : '';
    return `${brand}${digits}${inst}${p.viaTerminal ? ' (maquininha)' : ''}`;
  }

  print() { window.print(); }

  async printOnTerminal() {
    const o = this.order();
    if (!o || this.sending()) return;
    this.sending.set(true);
    try {
      const r = await this.api.printOnTerminal(o.id);
      this.toast.ok(r.simulated ? 'Comprovante enviado (maquininha simulada)' : 'Comprovante enviado para a maquininha');
    } catch (e) { this.toast.error(errorMessage(e)); }
    finally { this.sending.set(false); }
  }

  back() {
    if (history.length > 1) this.location.back();
    else window.close();
  }
}
