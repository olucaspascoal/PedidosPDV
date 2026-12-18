import { CurrencyPipe } from '@angular/common';
import { Component, DestroyRef, computed, effect, inject, input, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { Router, RouterLink } from '@angular/router';
import { ApiService, errorMessage } from '../../core/api.service';
import { CatalogStore } from '../../core/catalog.store';
import { METHOD_ICON, METHOD_LABEL, Order, Payment, PaymentMethod, PosSettings, TERMINAL_DETAIL } from '../../core/models';
import { money, parseMoney } from '../../core/storage';
import { ToastService } from '../../core/toast';
import { Icon } from '../../shared/icon';
import { QrCodeView } from '../../shared/ui';
import { SplitPanel } from './split-panel';
import { SplitPlan, SplitShare, chargeAmount, computeShares, createPlan, planIsValid, splitStore } from '../../core/split';

type Step = 'choose' | 'split' | 'pix' | 'terminal' | 'done';

@Component({
  selector: 'app-checkout',
  imports: [CurrencyPipe, FormsModule, RouterLink, Icon, QrCodeView, SplitPanel],
  template: `
    <div class="page">
      <header class="bar">
        @if (step() === 'pix' || step() === 'terminal') {
          <button class="icon-btn" (click)="leavePending()" aria-label="Voltar"><app-icon name="back" /></button>
        } @else if (step() === 'split' || (step() === 'choose' && activeShare())) {
          <button class="icon-btn" (click)="backFromShare()" aria-label="Voltar"><app-icon name="back" /></button>
        } @else if (step() === 'choose') {
          <a class="icon-btn" [routerLink]="['/pdv/comandas', id()]" aria-label="Voltar"><app-icon name="back" /></a>
        } @else { <span class="spacer"></span> }
        <span>{{ step() === 'done' ? 'Venda concluída' : step() === 'split' ? 'Dividir conta' : 'Pagamento' }}</span>
        <span class="spacer"></span>
      </header>

      @if (!order()) {
        @if (error()) { <div class="empty"><app-icon name="alert" [size]="28" /><span>{{ error() }}</span></div> }
        @else { <div class="skeleton" style="height: 360px"></div> }
      } @else {
        @let o = order()!;

        @switch (step()) {
          @case ('split') {
            <app-split-panel [order]="o" [plan]="plan()!" (planChange)="setPlan($event)" (pay)="payShare($event)" />
          }

          @case ('choose') {
            <section class="due card">
              <span class="muted">Venda #{{ o.id }}{{ o.label ? ' · ' + o.label : '' }}</span>
              @if (activeShare(); as share) {
                <span class="share-tag">Parte de {{ share.person.name }}</span>
                <div class="due-value num">{{ amount() | currency }}</div>
                <span class="paid-note">saldo da venda {{ o.remaining | currency }}</span>
              } @else {
                <div class="due-value num">{{ o.remaining | currency }}</div>
                @if (o.paid > 0) { <span class="paid-note">{{ o.paid | currency }} já pago de {{ o.total | currency }}</span> }
              }
              <details class="items">
                <summary>{{ itemCount() === 1 ? '1 item' : itemCount() + ' itens' }}</summary>
                @for (i of o.items; track i.id) {
                  <div class="it"><span>{{ i.quantity }}x {{ i.productName }}</span><span class="num">{{ i.total | currency }}</span></div>
                }
                @for (pr of o.promotions; track $index) {
                  <div class="it"><span>🏷️ {{ pr.description }}</span><span class="num">- {{ pr.amount | currency }}</span></div>
                }
                @if (o.discount > 0) {
                  <div class="it"><span>Desconto</span><span class="num">- {{ o.discount | currency }}</span></div>
                }
              </details>
            </section>

            @if (!activeShare() && o.remaining > 0) {
              <button class="split-btn" (click)="openSplit()">
                <app-icon name="users" [size]="18" />
                <span>{{ plan() ? 'Voltar à divisão da conta' : 'Dividir conta' }}</span>
                <small class="muted">{{ plan() ? splitSummary() : 'Igualmente ou por consumo' }}</small>
                <app-icon name="next" [size]="16" />
              </button>
            }

            <h3 class="section">Forma de pagamento</h3>
            <div class="methods">
              @for (m of methods; track m) {
                <button class="method" [class.on]="method() === m" (click)="method.set(m)">
                  <span class="m-ico"><app-icon [name]="methodIcon[m]" [size]="22" /></span>
                  <span>{{ methodLabel[m] }}</span>
                </button>
              }
            </div>

            <section class="card form">
              <!-- Valor travado no saldo da venda: não é editável na cobrança, para evitar cobrar a mais ou a menos. -->
              <div class="due-row"><span class="lbl">Valor a cobrar</span><b class="num">{{ amount() | currency }}</b></div>

              @if (method() === 'Dinheiro') {
                <label class="field">
                  <span class="lbl">Valor recebido</span>
                  <div class="money">
                    <span>R$</span>
                    <input class="input num" inputmode="decimal" [ngModel]="receivedText()" (ngModelChange)="receivedText.set($event)" placeholder="0,00" (focus)="$any($event.target).select()" />
                  </div>
                </label>
                <div class="chips">
                  <button class="chip" (click)="receivedText.set(fmt(amount()))">Exato</button>
                  @for (b of bills(); track b) { <button class="chip" (click)="receivedText.set(fmt(b))">{{ b | currency: 'BRL' : 'symbol' : '1.0-0' }}</button> }
                </div>
                <div class="change" [class.neg]="change() < 0">
                  <span>{{ change() < 0 ? 'Falta receber' : 'Troco' }}</span>
                  <span class="num">{{ abs(change()) | currency }}</span>
                </div>
              }
              @if (method() === 'Credito' || method() === 'Debito') {
                @if (pos()?.terminalConfigured) {
                  <div class="seg" role="radiogroup" aria-label="Como cobrar o cartão">
                    <button role="radio" [attr.aria-checked]="useTerminal()" [class.on]="useTerminal()" (click)="useTerminal.set(true)">
                      <app-icon name="card" [size]="16" />Na maquininha
                    </button>
                    <button role="radio" [attr.aria-checked]="!useTerminal()" [class.on]="!useTerminal()" (click)="useTerminal.set(false)">Só registrar</button>
                  </div>
                  <p class="hint">{{ useTerminal()
                    ? 'O valor vai direto para a maquininha: o cliente só aproxima, insere ou passa o cartão.'
                    : 'Use se o cartão foi passado em outra maquininha. Confirme depois que for aprovado.' }}</p>
                } @else {
                  <p class="hint">Passe o cartão na maquininha e confirme aqui quando for aprovado.</p>
                }
              }
            </section>

            <div class="footer">
              <button class="btn primary lg block" [disabled]="!canPay() || busy()" (click)="pay()">
                @if (busy()) { <span class="spinner light"></span> }
                @else if (method() === 'Pix') { <app-icon name="qr" /> Gerar QR Code Pix }
                @else if (terminalMode()) { <app-icon name="card" /> Enviar {{ amount() | currency }} para a maquininha }
                @else { Confirmar {{ amount() | currency }} }
              </button>
            </div>
          }

          @case ('pix') {
            @let p = pending()!;
            <section class="pix card">
              <div class="pix-head">
                <span class="pix-logo"><app-icon name="pix" [size]="18" /></span>
                <span>Pague com Pix</span>
              </div>
              <div class="pix-value num">{{ p.amount | currency }}</div>

              @if (p.status === 'Pendente') {
                <div class="qr-box">
                  @if (p.qrCode) { <app-qr [code]="p.qrCode" /> }
                  @else if (p.qrCodeBase64) { <img [src]="'data:image/png;base64,' + p.qrCodeBase64" alt="QR Code Pix" /> }
                </div>
                <div class="waiting"><span class="pulse"></span>Aguardando pagamento · expira em {{ countdown() }}</div>
                <button class="btn outline block" (click)="copy(p.qrCode)"><app-icon name="copy" [size]="18" />Copiar código Pix</button>
                @if (p.simulated) {
                  <div class="sim">
                    <p><b>Modo simulado.</b> Configure o access token do Mercado Pago para gerar cobranças reais.</p>
                    <button class="btn dark sm" (click)="simulate(p)" [disabled]="busy()">Simular pagamento aprovado</button>
                  </div>
                }
              } @else {
                <div class="pix-end">
                  <app-icon name="alert" [size]="32" />
                  <p>Este Pix foi {{ p.status === 'Expirado' ? 'expirado' : p.status === 'Recusado' ? 'recusado' : 'cancelado' }}.</p>
                  <button class="btn primary" (click)="pay()" [disabled]="busy()">Gerar novo QR Code</button>
                </div>
              }
            </section>
            @if (p.status === 'Pendente') {
              <button class="btn ghost block" (click)="cancelPending(p)" [disabled]="busy()">Cancelar Pix e escolher outra forma</button>
            }
          }

          @case ('terminal') {
            @let t = pending()!;
            <section class="pix card">
              <div class="pix-head">
                <span class="pix-logo card-logo"><app-icon name="card" [size]="18" /></span>
                <span>{{ methodLabel[t.method] }} na maquininha</span>
              </div>
              <div class="pix-value num">{{ t.amount | currency }}</div>

              @if (t.status === 'Pendente') {
                <div class="device" aria-hidden="true">
                  <div class="screen"><app-icon name="card" [size]="34" /><span class="num">{{ t.amount | currency }}</span></div>
                </div>
                <div class="waiting" aria-live="polite"><span class="pulse"></span>{{ terminalStep(t) }}</div>
                @if (t.simulated) {
                  <div class="sim">
                    <p><b>Maquininha simulada.</b> Configure o access token do Mercado Pago para cobrar na Point de verdade.</p>
                    <div class="sim-actions">
                      <button class="btn dark sm" (click)="simulate(t, true)" [disabled]="busy()">Simular aprovação</button>
                      <button class="btn outline sm" (click)="simulate(t, false)" [disabled]="busy()">Simular recusa</button>
                    </div>
                  </div>
                }
              } @else {
                <div class="pix-end">
                  <app-icon name="alert" [size]="32" />
                  <p>{{ terminalFailure(t) }}</p>
                  <button class="btn primary" (click)="pay()" [disabled]="busy()">Enviar de novo</button>
                  <button class="btn ghost" (click)="leavePending()">Escolher outra forma</button>
                </div>
              }
            </section>
            @if (t.status === 'Pendente') {
              <button class="btn ghost block" (click)="cancelPending(t)" [disabled]="busy() || t.statusDetail === 'cancellation_requested'">
                {{ t.statusDetail === 'cancellation_requested' ? 'Cancelamento pedido. Confirme na maquininha.' : 'Cancelar cobrança na maquininha' }}
              </button>
            }
          }

          @case ('done') {
            <section class="done">
              <div class="ok-ring"><app-icon name="check" [size]="44" [stroke]="2.5" /></div>
              <h1>Pagamento aprovado!</h1>
              <p class="muted">Venda #{{ o.id }}{{ o.label ? ' · ' + o.label : '' }}</p>
              <div class="done-total num">{{ o.total | currency }}</div>
              @if (lastChange() > 0) {
                <div class="change big"><span>Troco</span><span class="num">{{ lastChange() | currency }}</span></div>
              }
              <div class="paid-list">
                @for (pm of approved(); track pm.id) {
                  <div class="it"><span><app-icon [name]="methodIcon[pm.method]" [size]="16" /> {{ methodLabel[pm.method] }}@if (pm.payerLabel) { <small class="muted">{{ pm.payerLabel }}</small> }
                    @if (pm.cardLastDigits) { <small class="muted">{{ pm.cardBrand }} •••• {{ pm.cardLastDigits }}</small> }</span><span class="num">{{ pm.amount | currency }}</span></div>
                }
              </div>
            </section>
            <div class="footer">
              @if (pos()?.terminalConfigured && pos()?.terminalPrintEnabled && pos()?.printEnabled) {
                <div class="print-row">
                  <button class="btn outline" (click)="printOnTerminal(o.id)" [disabled]="printing()">
                    <app-icon name="card" [size]="18" />{{ printing() ? 'Enviando…' : 'Na maquininha' }}
                  </button>
                  <a class="btn outline" [routerLink]="['/imprimir/venda', o.id]" [queryParams]="{ auto: 1 }">
                    <app-icon name="receipt" [size]="18" />Na impressora
                  </a>
                </div>
              } @else if (pos()?.terminalConfigured && pos()?.terminalPrintEnabled) {
                <button class="btn outline block" (click)="printOnTerminal(o.id)" [disabled]="printing()">
                  <app-icon name="card" [size]="18" />{{ printing() ? 'Enviando…' : 'Imprimir na maquininha' }}
                </button>
              } @else if (pos()?.printEnabled) {
                <a class="btn outline block" [routerLink]="['/imprimir/venda', o.id]" [queryParams]="{ auto: 1 }">
                  <app-icon name="receipt" [size]="18" />Imprimir comprovante
                </a>
              }
              <a class="btn primary lg block" routerLink="/pdv">Nova venda</a>
              <a class="btn ghost block" routerLink="/pdv/comandas">Ver comandas</a>
            </div>
          }
        }
      }
    </div>
  `,
  styles: `
    .page { max-width: 560px; margin: 0 auto; padding: calc(12px + env(safe-area-inset-top)) 16px calc(110px + env(safe-area-inset-bottom)); }
    .bar { display: flex; align-items: center; justify-content: space-between; margin-bottom: 16px; font-weight: 500; }
    .spacer { width: 42px; }
    .due { padding: 20px; text-align: center; display: flex; flex-direction: column; align-items: center; gap: 4px;
      background: linear-gradient(160deg, var(--brand) 0%, #ff7a4d 100%); color: #fff; }
    .due .muted { color: rgba(255,255,255,.85); font-size: 13px; }
    .due-value { font-size: 40px; font-weight: 600; letter-spacing: -0.02em; }
    .paid-note { font-size: 12px; background: rgba(255,255,255,.2); padding: 3px 10px; border-radius: 999px; }
    .items { width: 100%; margin-top: 8px; text-align: left; font-size: 13px; }
    .items summary { cursor: pointer; text-align: center; color: rgba(255,255,255,.9); list-style: none; }
    .items summary::after { content: ' ▾'; }
    .it { display: flex; justify-content: space-between; gap: 12px; padding: 6px 0; border-bottom: 1px solid rgba(255,255,255,.18); }
    .section { margin: 22px 0 10px; }
    .share-tag { font-size: 13px; font-weight: 600; background: rgba(255,255,255,.22); padding: 3px 12px; border-radius: 999px; margin-top: 2px; }
    .split-btn { margin-top: 12px; width: 100%; display: grid; grid-template-columns: auto 1fr auto; grid-template-rows: auto auto; column-gap: 12px;
      align-items: center; text-align: left; padding: 12px 16px; border: 0; border-radius: var(--radius-sm); background: #fff;
      box-shadow: inset 0 0 0 1px var(--line); cursor: pointer; font: inherit; }
    .split-btn > app-icon:first-child { grid-row: 1 / 3; color: var(--brand); }
    .split-btn > span { font-weight: 500; font-size: 14px; }
    .split-btn > small { grid-column: 2; font-size: 12px; }
    .split-btn > app-icon:last-child { grid-row: 1 / 3; grid-column: 3; color: var(--muted); }
    .methods { display: grid; grid-template-columns: repeat(4, 1fr); gap: 8px; }
    .method { display: flex; flex-direction: column; align-items: center; gap: 6px; padding: 14px 4px; border-radius: var(--radius-sm); border: 0;
      background: #fff; box-shadow: inset 0 0 0 1px var(--line); cursor: pointer; font-size: 13px; color: var(--ink-2); }
    .method.on { box-shadow: inset 0 0 0 2px var(--brand); color: var(--brand); background: var(--brand-50); font-weight: 500; }
    .m-ico { width: 40px; height: 40px; border-radius: 12px; display: grid; place-items: center; background: var(--bg); }
    .method.on .m-ico { background: #fff; }
    .form { margin-top: 14px; padding: 18px; display: flex; flex-direction: column; gap: 12px; }
    .lbl { font-size: 13px; color: var(--muted); }
    .money { position: relative; display: flex; align-items: center; }
    .money span { position: absolute; left: 16px; color: var(--muted); font-weight: 500; }
    .money .input { padding-left: 46px; font-size: 20px; font-weight: 600; height: 54px; }
    .err { color: var(--danger); font-size: 12px; }
    .hint { color: var(--muted); font-size: 13px; }
    .due-row { display: flex; justify-content: space-between; align-items: baseline; gap: 12px; }
    .due-row b { font-size: 20px; font-weight: 600; }
    .change { display: flex; justify-content: space-between; align-items: center; padding: 14px 16px; border-radius: var(--radius-sm); background: var(--ok-50); color: var(--ok); font-weight: 600; }
    .change.neg { background: var(--warn-50); color: var(--warn); }
    .change.big { font-size: 20px; width: 100%; }
    .footer { position: fixed; left: 0; right: 0; bottom: 0; padding: 12px 16px calc(12px + env(safe-area-inset-bottom)); background: linear-gradient(transparent, var(--bg) 30%);
      display: flex; flex-direction: column; gap: 4px; max-width: 560px; margin: 0 auto; }
    .spinner.light { border-color: rgba(255,255,255,.35); border-top-color: #fff; }
    .pix { padding: 22px; display: flex; flex-direction: column; align-items: center; gap: 12px; text-align: center; }
    .pix-head { display: flex; align-items: center; gap: 8px; font-weight: 500; }
    .pix-logo { width: 32px; height: 32px; border-radius: 10px; background: #e6f7f4; color: #0f8f7c; display: grid; place-items: center; }
    .pix-value { font-size: 34px; font-weight: 600; }
    .qr-box { width: min(280px, 78vw); padding: 12px; border-radius: 20px; background: #fff; box-shadow: inset 0 0 0 1px var(--line); }
    .qr-box img { width: 100%; display: block; }
    .waiting { display: flex; align-items: center; gap: 8px; font-size: 13px; color: var(--muted); }
    .pulse { width: 10px; height: 10px; border-radius: 50%; background: var(--brand); animation: pulse 1.2s infinite; }
    @keyframes pulse { 0% { box-shadow: 0 0 0 0 rgba(255, 79, 31, .5); } 100% { box-shadow: 0 0 0 10px rgba(255, 79, 31, 0); } }
    .sim { width: 100%; padding: 14px; border-radius: var(--radius-sm); border: 1.5px dashed var(--line); font-size: 12px; color: var(--muted); display: flex; flex-direction: column; gap: 10px; align-items: center; }
    .card-logo { background: #e8f0fe; color: #1a56db; }
    .seg { display: grid; grid-template-columns: 1fr 1fr; gap: 4px; padding: 4px; border-radius: 999px; background: var(--bg); }
    .seg button { display: inline-flex; align-items: center; justify-content: center; gap: 6px; height: 38px; border: 0; border-radius: 999px;
      background: transparent; color: var(--muted); font-size: 13px; cursor: pointer; }
    .seg button.on { background: #fff; color: var(--ink); font-weight: 500; box-shadow: 0 1px 3px rgba(0,0,0,.1); }
    .device { width: 170px; padding: 14px 14px 34px; border-radius: 26px; background: #1d1d1f; box-shadow: 0 12px 30px rgba(0,0,0,.18); }
    .screen { aspect-ratio: 3 / 4; border-radius: 14px; background: linear-gradient(160deg, #fff, #f1f4ff); color: #1a56db;
      display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 10px; font-weight: 600; color: var(--ink); }
    .screen app-icon { color: #1a56db; animation: tap 1.6s ease-in-out infinite; }
    @keyframes tap { 50% { transform: translateY(-6px); } }
    .sim-actions { display: flex; gap: 8px; flex-wrap: wrap; justify-content: center; }
    .pix-end { display: flex; flex-direction: column; align-items: center; gap: 12px; color: var(--muted); padding: 20px 0; }
    .done { display: flex; flex-direction: column; align-items: center; gap: 8px; text-align: center; padding: 24px 0; }
    .ok-ring { width: 96px; height: 96px; border-radius: 50%; background: var(--ok); color: #fff; display: grid; place-items: center;
      box-shadow: 0 0 0 12px var(--ok-50); margin-bottom: 16px; animation: pop .35s ease-out; }
    @keyframes pop { from { transform: scale(.6); opacity: 0; } }
    .done-total { font-size: 36px; font-weight: 600; margin: 4px 0 12px; }
    .paid-list { width: 100%; }
    .print-row { display: grid; grid-template-columns: 1fr 1fr; gap: 8px; }
    .paid-list .it { border-color: var(--line); font-size: 14px; }
    .paid-list .it span { display: inline-flex; gap: 6px; align-items: center; }
  `,
})
export class CheckoutPage {
  private api = inject(ApiService);
  private router = inject(Router);
  private toast = inject(ToastService);
  private catalog = inject(CatalogStore);

  readonly id = input.required<string>();
  protected order = signal<Order | null>(null);
  protected error = signal('');
  protected step = signal<Step>('choose');
  protected method = signal<PaymentMethod>('Pix');
  protected receivedText = signal('');
  protected pending = signal<Payment | null>(null);
  protected busy = signal(false);
  protected lastChange = signal(0);
  protected printing = signal(false);
  private autoPrinted = false;
  private now = signal(Date.now());
  private poll?: ReturnType<typeof setInterval>;
  private tick?: ReturnType<typeof setInterval>;

  protected pos = signal<PosSettings | null>(null);
  /** Cartão: true = envia para a maquininha integrada; false = só registra (maquininha avulsa). */
  protected useTerminal = signal(true);
  protected terminalMode = computed(() =>
    (this.method() === 'Credito' || this.method() === 'Debito') && !!this.pos()?.terminalConfigured && this.useTerminal());

  protected methods: PaymentMethod[] = ['Pix', 'Dinheiro', 'Credito', 'Debito'];
  protected methodLabel = METHOD_LABEL;
  protected methodIcon = METHOD_ICON;

  /** Conta dividida: plano (guardado no aparelho) e a parte que está sendo cobrada. */
  protected plan = signal<SplitPlan | null>(null);
  protected activeShareId = signal<string | null>(null);
  protected shares = computed(() => {
    const o = this.order(); const p = this.plan();
    return o && p ? computeShares(o, p) : [];
  });
  protected activeShare = computed(() => this.shares().find(s => s.person.id === this.activeShareId()) ?? null);
  protected splitSummary = computed(() => {
    const sh = this.shares();
    return `${sh.filter(s => s.paid).length} de ${sh.length} partes pagas`;
  });

  /** O saldo da venda, ou o valor da parte que está sendo cobrada; não é editável na cobrança. */
  protected amount = computed(() => {
    const o = this.order();
    if (!o) return 0;
    const share = this.activeShare();
    return share ? chargeAmount(o, this.shares(), share) : o.remaining;
  });
  protected change = computed(() => Math.round((parseMoney(this.receivedText()) - this.amount()) * 100) / 100);
  protected itemCount = computed(() => this.order()?.items.reduce((s, i) => s + i.quantity, 0) ?? 0);
  protected approved = computed(() => this.order()?.payments.filter(p => p.status === 'Aprovado') ?? []);
  protected bills = computed(() => {
    const a = this.amount();
    const opts = [10, 20, 50, 100, 200].filter(b => b > a);
    const roundUp = Math.ceil(a / 10) * 10;
    return [...new Set([roundUp > a ? roundUp : null, ...opts].filter((x): x is number => !!x))].slice(0, 4);
  });
  protected canPay = computed(() => {
    const o = this.order();
    if (!o || o.status !== 'Aberta') return false;
    const a = this.amount();
    if (a <= 0 || a > o.remaining + 0.001) return false;
    return this.method() !== 'Dinheiro' || this.change() >= 0;
  });
  protected countdown = computed(() => {
    const exp = this.pending()?.expiresAt;
    if (!exp) return '--:--';
    const s = Math.max(0, Math.floor((new Date(exp).getTime() - this.now()) / 1000));
    return `${String(Math.floor(s / 60)).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`;
  });

  constructor() {
    effect(() => { this.load(Number(this.id())); });
    // Guarda o plano de divisão no aparelho a cada mudança.
    effect(() => {
      const p = this.plan();
      if (p) splitStore.save(p);
    });
    this.api.posSettings().then(s => this.pos.set(s)).catch(() => this.pos.set(null));
    inject(DestroyRef).onDestroy(() => this.stopPolling());
  }

  async load(id: number) {
    try {
      const o = await this.api.order(id);
      this.setOrder(o);
      if (o.status === 'Paga') { splitStore.clear(id); this.step.set('done'); return; }
      // Retoma a divisão da conta, se ainda bate com a venda (itens não mudaram).
      const saved = splitStore.load(id);
      if (planIsValid(o, saved)) {
        this.plan.set(saved);
        this.step.set('split');
      } else if (saved) {
        splitStore.clear(id);
        this.toast.show('A venda mudou desde a divisão da conta. Divida de novo.');
      }
      if (o.status === 'Cancelada') { this.error.set('Esta venda foi cancelada.'); this.order.set(null); return; }
      // Retoma um Pix ou cobrança na maquininha pendente (ex.: a página foi recarregada).
      const pending = o.payments.find(p => p.status === 'Pendente' && (p.method === 'Pix' || p.viaTerminal));
      if (pending) {
        // Se o pagamento pendente é de uma parte da divisão, volta a cobrar essa parte.
        const owner = this.plan()?.people.find(x => x.paymentId === pending.id);
        if (owner) this.activeShareId.set(owner.id);
        this.showPending(pending);
      }
    } catch (e) {
      this.error.set(errorMessage(e));
    }
  }

  private setOrder(o: Order) {
    this.order.set(o);
    this.receivedText.set('');
  }

  fmt(v: number) { return v.toFixed(2).replace('.', ','); }

  // ---------- Conta dividida ----------
  openSplit() {
    const o = this.order();
    if (!o) return;
    if (!this.plan()) this.plan.set(createPlan(o, 'equal', 2));
    this.activeShareId.set(null);
    this.step.set('split');
  }

  setPlan(plan: SplitPlan | null) {
    const o = this.order();
    if (!plan) {
      if (o) splitStore.clear(o.id);
      this.plan.set(null);
      this.activeShareId.set(null);
      this.step.set('choose');
      return;
    }
    this.plan.set(plan);
  }

  payShare(share: SplitShare) {
    this.activeShareId.set(share.person.id);
    this.receivedText.set('');
    this.step.set('choose');
  }

  /** Voltar da cobrança de uma parte (ou da divisão) sem pagar. */
  backFromShare() {
    if (this.step() === 'split') { this.step.set('choose'); return; }
    this.activeShareId.set(null);
    this.step.set(this.plan() ? 'split' : 'choose');
  }

  private linkPayment(personId: string, paymentId: number) {
    const p = this.plan();
    if (!p) return;
    this.plan.set({ ...p, people: p.people.map(x => (x.id === personId ? { ...x, paymentId } : x)) });
  }
  abs(v: number) { return Math.abs(v); }

  async pay() {
    const o = this.order();
    if (!o || this.busy()) return;
    // "Gerar de novo"/"Enviar de novo" repete a cobrança que estava na tela.
    const retry = this.step() === 'pix' || this.step() === 'terminal' ? this.pending() : null;
    const method = retry?.method ?? this.method();
    const useTerminal = retry ? retry.viaTerminal : this.terminalMode();
    const amount = this.amount();
    this.busy.set(true);
    try {
      const share = this.activeShare();
      const res = await this.api.pay(o.id, {
        method, amount, useTerminal, payerLabel: share?.person.name,
        cashReceived: method === 'Dinheiro' ? parseMoney(this.receivedText()) || amount : undefined,
      });
      // Liga o pagamento à parte da divisão (mesmo pendente: Pix/maquininha confirmam depois).
      if (share) this.linkPayment(share.person.id, res.payment.id);
      if (res.payment.status === 'Pendente') {
        this.showPending(res.payment);
      } else {
        this.lastChange.set(res.payment.change ?? 0);
        await this.afterApproval(res.orderStatus);
      }
    } catch (e) {
      this.toast.error(errorMessage(e));
    } finally {
      this.busy.set(false);
    }
  }

  private showPending(p: Payment) {
    this.pending.set(p);
    this.step.set(p.viaTerminal ? 'terminal' : 'pix');
    this.stopPolling();
    this.now.set(Date.now());
    this.tick = setInterval(() => this.now.set(Date.now()), 1000);
    this.poll = setInterval(() => this.checkPending(), 3000);
  }

  private async checkPending() {
    const p = this.pending();
    if (!p || p.status !== 'Pendente') return;
    try {
      const res = await this.api.payment(p.id);
      this.pending.set(res.payment);
      if (res.payment.status === 'Aprovado') {
        this.toast.ok(p.viaTerminal ? 'Pagamento aprovado na maquininha!' : 'Pix recebido!');
        await this.afterApproval(res.orderStatus);
      } else if (res.payment.status !== 'Pendente') {
        this.stopPolling();
      }
    } catch { /* tenta de novo no próximo ciclo */ }
  }

  private async afterApproval(orderStatus: string) {
    this.stopPolling();
    navigator.vibrate?.([30, 40, 30]);
    const o = await this.api.order(this.order()!.id);
    this.setOrder(o);
    this.catalog.invalidate();
    if (orderStatus === 'Paga' || o.status === 'Paga') {
      splitStore.clear(o.id);
      this.plan.set(null);
      this.activeShareId.set(null);
      this.step.set('done');
      // Impressão automática na maquininha (Configurações → Comprovante), uma vez por venda.
      if (this.pos()?.autoPrintTerminal && this.pos()?.terminalPrintEnabled && this.pos()?.terminalConfigured && !this.autoPrinted) {
        this.autoPrinted = true;
        this.printOnTerminal(o.id, true);
      }
    } else {
      const who = this.activeShare()?.person.name;
      this.toast.ok(who ? `Parte de ${who} paga. Faltam ${money(o.remaining)}.` : `Pagamento registrado. Faltam ${money(o.remaining)}.`);
      this.pending.set(null);
      this.activeShareId.set(null);
      this.step.set(this.plan() ? 'split' : 'choose');
    }
  }

  async simulate(p: Payment, approve = true) {
    this.busy.set(true);
    try {
      const res = approve ? await this.api.simulateApproval(p.id) : await this.api.simulateDecline(p.id);
      this.pending.set(res.payment);
      if (res.payment.status === 'Aprovado') await this.afterApproval(res.orderStatus);
      else this.stopPolling();
    } catch (e) { this.toast.error(errorMessage(e)); }
    finally { this.busy.set(false); }
  }

  async cancelPending(p: Payment) {
    this.busy.set(true);
    try {
      const res = await this.api.cancelPayment(p.id);
      if (res.payment.status === 'Aprovado') { await this.afterApproval(res.orderStatus); return; }
      if (res.payment.status === 'Pendente') {
        // A maquininha já estava com a cobrança na tela: o cancelamento é confirmado por ela.
        this.pending.set(res.payment);
        this.toast.show('Cancelamento pedido. Se o cliente não pagou, cancele também na maquininha.');
        return;
      }
      this.stopPolling();
      this.pending.set(null);
      this.step.set('choose');
      if (!p.viaTerminal) this.method.set('Dinheiro');
    } catch (e) { this.toast.error(errorMessage(e)); }
    finally { this.busy.set(false); }
  }

  leavePending() {
    const p = this.pending();
    if (p?.status === 'Pendente') { this.cancelPending(p); return; }
    this.pending.set(null);
    this.step.set('choose');
  }

  async printOnTerminal(orderId: number, auto = false) {
    if (this.printing()) return;
    this.printing.set(true);
    try {
      const r = await this.api.printOnTerminal(orderId);
      this.toast.ok(r.simulated ? 'Comprovante enviado (maquininha simulada)' : 'Comprovante enviado para a maquininha');
    } catch (e) {
      this.toast.error(auto ? `Impressão automática: ${errorMessage(e)}` : errorMessage(e));
    } finally {
      this.printing.set(false);
    }
  }

  /** Mensagem do andamento da cobrança na maquininha. */
  terminalStep(p: Payment) {
    switch (p.externalStatus) {
      case 'created': return 'Enviando para a maquininha…';
      case 'action_required': return 'Confirme a operação na maquininha.';
      default: return p.statusDetail === 'cancellation_requested'
        ? 'Cancelando na maquininha…'
        : 'Na tela da maquininha. Peça para o cliente aproximar, inserir ou passar o cartão.';
    }
  }

  terminalFailure(p: Payment) {
    const detail = p.statusDetail ? TERMINAL_DETAIL[p.statusDetail] : null;
    if (detail) return detail;
    return p.status === 'Expirado' ? 'A cobrança expirou na maquininha.'
      : p.status === 'Cancelado' ? 'Cobrança cancelada.' : 'Pagamento não aprovado na maquininha.';
  }

  async copy(code: string | null) {
    if (!code) return;
    try { await navigator.clipboard.writeText(code); this.toast.ok('Código Pix copiado'); }
    catch { this.toast.error('Não foi possível copiar.'); }
  }

  private stopPolling() {
    clearInterval(this.poll);
    clearInterval(this.tick);
  }
}
