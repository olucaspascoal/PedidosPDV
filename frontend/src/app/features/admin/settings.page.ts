import { Component, OnInit, inject, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { ApiService, errorMessage } from '../../core/api.service';
import { PaymentSettings, PointApi, ReceiptSettings, Terminals } from '../../core/models';
import { ToastService } from '../../core/toast';
import { Icon } from '../../shared/icon';

@Component({
  selector: 'app-settings',
  imports: [Icon, FormsModule],
  template: `
    <header class="head"><h1>Configurações</h1><p class="muted">Integração de pagamentos e informações do sistema.</p></header>

    <section class="card panel">
      <div class="p-head">
        <span class="mp"><app-icon name="pix" [size]="22" /></span>
        <div class="grow"><h2>Pix pelo Mercado Pago</h2><p class="muted small">QR Code dinâmico com confirmação automática do pagamento.</p></div>
        @if (s(); as st) {
          <span class="badge" [class.Paga]="st.pixMode === 'mercadopago'" [class.Pendente]="st.pixMode === 'simulado'">
            {{ st.pixMode === 'mercadopago' ? 'Conectado' : 'Modo simulado' }}</span>
        }
      </div>

      @if (error()) { <p class="err">{{ error() }}</p> }
      @if (s(); as st) {
        <ul class="checks">
          <li [class.ok]="st.pixMode === 'mercadopago'"><app-icon [name]="st.pixMode === 'mercadopago' ? 'check' : 'alert'" [size]="16" />Access token configurado</li>
          <li [class.ok]="st.notificationUrlConfigured"><app-icon [name]="st.notificationUrlConfigured ? 'check' : 'alert'" [size]="16" />URL de notificação (webhook)</li>
          <li [class.ok]="st.webhookSecretConfigured"><app-icon [name]="st.webhookSecretConfigured ? 'check' : 'alert'" [size]="16" />Assinatura secreta do webhook</li>
          <li class="ok"><app-icon name="clock" [size]="16" />QR Code expira em {{ st.pixExpirationMinutes }} minutos</li>
        </ul>
      }

      <div class="how">
        <h3>Como ativar o Pix</h3>
        <ol>
          <li>No painel do Mercado Pago, crie uma aplicação em <b>Suas integrações</b> e copie o <b>Access Token</b> de produção.</li>
          <li>No servidor, configure as variáveis de ambiente (os segredos ficam só no backend):
            <pre>MercadoPago__AccessToken=APP_USR-...
MercadoPago__NotificationUrl=https://seu-dominio/api/webhooks/mercadopago
MercadoPago__WebhookSecret=assinatura-secreta-do-webhook</pre>
          </li>
          <li>Reinicie a API. Mesmo sem webhook, o PDV confirma o Pix consultando o Mercado Pago a cada 3 segundos.</li>
        </ol>
      </div>
    </section>

    <section class="card panel">
      <div class="p-head">
        <span class="mp point"><app-icon name="card" [size]="22" /></span>
        <div class="grow"><h2>Maquininha Point</h2><p class="muted small">Crédito e débito enviados direto para a Point Smart, com confirmação automática.</p></div>
        <button class="icon-btn" (click)="loadTerminals()" [disabled]="tLoading()" aria-label="Atualizar lista de maquininhas"><app-icon name="refresh" [size]="18" /></button>
      </div>

      @if (tError()) { <p class="err">{{ tError() }}</p> }
      @if (tLoading() && !t()) { <div class="skeleton" style="height: 72px; margin-top: 16px"></div> }
      @if (t(); as tt) {
        @if (tt.simulated) {
          <p class="note">Modo simulado: a maquininha abaixo é de teste. Com o access token configurado, aparecem as maquininhas da sua conta.</p>
        }
        <div class="api-choice">
          <span class="lbl">API do Mercado Pago</span>
          <div class="seg" role="radiogroup" aria-label="API da maquininha">
            <button role="radio" [attr.aria-checked]="tt.api === 'orders'" [class.on]="tt.api === 'orders'" (click)="setApi('orders')" [disabled]="tBusy()">Nova (Orders)</button>
            <button role="radio" [attr.aria-checked]="tt.api === 'intents'" [class.on]="tt.api === 'intents'" (click)="setApi('intents')" [disabled]="tBusy()">Antiga (Intents)</button>
          </div>
          <p class="muted small">{{ tt.api === 'orders'
            ? 'Recomendada pelo Mercado Pago. Se a maquininha não receber as cobranças, teste a antiga.'
            : 'O Mercado Pago marca esta API como descontinuada. Use enquanto a nova não funcionar na sua maquininha.' }}
            Vale para as próximas cobranças; as que já existem continuam na API em que foram criadas.</p>
        </div>
        <div class="terminals">
          @for (term of tt.terminals; track term.id) {
            <div class="terminal" [class.on]="term.selected">
              <div class="t-info">
                <b>{{ term.name }}</b>
                <span class="muted mono">{{ term.id }}</span>
                <span class="badge" [class.Paga]="term.operatingMode === 'PDV'" [class.Pendente]="term.operatingMode !== 'PDV'">
                  {{ term.operatingMode === 'PDV' ? 'Modo PDV (integrada)' : term.operatingMode === 'STANDALONE' ? 'Modo avulso' : 'Modo indefinido' }}</span>
              </div>
              <div class="t-actions">
                @if (term.operatingMode !== 'PDV') {
                  <button class="btn outline sm" (click)="pdvMode(term.id)" [disabled]="tBusy()">Ativar modo PDV</button>
                }
                @if (term.selected) {
                  <button class="btn ghost sm" (click)="select(null)" [disabled]="tBusy()">Parar de usar</button>
                } @else {
                  <button class="btn dark sm" (click)="select(term.id)" [disabled]="tBusy()">Usar no PDV</button>
                }
              </div>
            </div>
          } @empty {
            <p class="muted small empty-t">Nenhuma maquininha encontrada nesta conta do Mercado Pago.</p>
          }
        </div>
      }

      <div class="how">
        <h3>Como ligar a Point Smart 2</h3>
        <ol>
          <li>Ligue a maquininha e entre com a <b>mesma conta do Mercado Pago</b> do access token. Ela precisa estar vinculada a uma loja e a um caixa (o app do Mercado Pago faz isso no primeiro acesso).</li>
          <li>Clique em <b>Atualizar</b> acima, depois em <b>Ativar modo PDV</b> e em <b>Usar no PDV</b>. Se a ativação pela API não for aceita para o seu modelo, ative o modo integrado nas configurações da própria maquininha.</li>
          <li>Reinicie a maquininha se ela não mostrar a tela de espera de cobranças.</li>
          <li>No painel do Mercado Pago, em <b>Webhooks</b>, marque também o evento <b>Order (Mercado Pago)</b> na mesma URL do Pix.</li>
        </ol>
      </div>
    </section>

    <section class="card panel">
      <div class="p-head">
        <span class="mp receipt"><app-icon name="receipt" [size]="22" /></span>
        <div class="grow"><h2>Comprovante</h2><p class="muted small">Cabeçalho e rodapé do comprovante não fiscal impresso no PDV.</p></div>
      </div>
      @if (r(); as rc) {
        <form class="grid-form receipt-form" (ngSubmit)="saveReceipt(rc)">
          <label class="field full">Nome do estabelecimento
            <input class="input" name="storeName" [(ngModel)]="rc.storeName" maxlength="80" required />
          </label>
          <label class="field">CNPJ ou CPF (opcional)
            <input class="input" name="document" [(ngModel)]="rc.document" maxlength="40" placeholder="00.000.000/0001-00" />
          </label>
          <label class="field">Telefone (opcional)
            <input class="input" name="phone" [(ngModel)]="rc.phone" maxlength="40" inputmode="tel" />
          </label>
          <label class="field full">Endereço (opcional)
            <input class="input" name="address" [(ngModel)]="rc.address" maxlength="200" />
          </label>
          <label class="field full">Mensagem no rodapé
            <input class="input" name="footer" [(ngModel)]="rc.footer" maxlength="200" />
          </label>
          <div class="field full">Largura da bobina
            <div class="seg" role="radiogroup" aria-label="Largura da bobina">
              <button type="button" role="radio" [attr.aria-checked]="rc.paperWidth === 80" [class.on]="rc.paperWidth === 80" (click)="rc.paperWidth = 80">80 mm</button>
              <button type="button" role="radio" [attr.aria-checked]="rc.paperWidth === 58" [class.on]="rc.paperWidth === 58" (click)="rc.paperWidth = 58">58 mm</button>
            </div>
          </div>
          <div class="full toggles-col">
            <label class="switch"><input type="checkbox" name="printEnabled" [(ngModel)]="rc.printEnabled" />
              Mostrar a opção de imprimir comprovante (impressora ou PDF)</label>
            <label class="switch"><input type="checkbox" name="terminalPrintEnabled" [(ngModel)]="rc.terminalPrintEnabled"
              (ngModelChange)="!$event && (rc.autoPrintTerminal = false)" />
              Imprimir na maquininha (Point Smart)</label>
            @if (rc.terminalPrintEnabled) {
              <label class="switch sub"><input type="checkbox" name="autoPrintTerminal" [(ngModel)]="rc.autoPrintTerminal" />
                Imprimir na maquininha automaticamente quando o pagamento for aprovado</label>
            }
          </div>
          <p class="muted small full">Para imprimir na Point Smart, o Mercado Pago precisa liberar a impressão personalizada no aparelho: peça ao suporte do Mercado Pago. Na maquininha o texto sai sem acentos, em 32 colunas.</p>
          <p class="muted small full">O comprovante sai pela janela de impressão do aparelho: escolha a impressora térmica (USB, Bluetooth ou rede) ou "Salvar como PDF". Não é documento fiscal.</p>
          <div class="full receipt-actions">
            <button class="btn primary" [disabled]="rBusy()">Salvar</button>
          </div>
        </form>
      } @else if (rError()) { <p class="err">{{ rError() }}</p> }
    </section>
  `,
  styles: `
    .head { margin-bottom: 20px; } .head p { font-size: 14px; margin-top: 4px; }
    .panel { padding: 24px; max-width: 760px; min-width: 0; }
    /* No celular o selo/botão desce para baixo do título em vez de espremer o texto. */
    .p-head { display: flex; align-items: center; gap: 14px; flex-wrap: wrap; }
    .p-head .grow { flex: 1 1 200px; min-width: 0; }
    /* Um botão pequeno (atualizar) cabe ao lado do título; só o selo, que é largo, desce de linha. */
    .p-head:has(> .icon-btn) .grow { flex-basis: 0; }
    .panel + .panel { margin-top: 16px; }
    .point { background: #e8f0fe !important; color: #1a56db !important; }
    .receipt { background: var(--brand-50) !important; color: var(--brand) !important; }
    .receipt-form { margin-top: 18px; }
    .receipt-actions { display: flex; justify-content: flex-end; }
    .toggles-col { display: grid; gap: 12px; }
    .switch.sub { padding-left: 52px; color: var(--ink-2); }
    @media (max-width: 640px) { .receipt-form { grid-template-columns: 1fr; } }
    .note { margin-top: 14px; padding: 10px 12px; border-radius: 12px; background: var(--warn-50); color: var(--warn); font-size: 13px; }
    .api-choice { display: grid; gap: 8px; margin-top: 16px; }
    .api-choice .lbl { font-size: 13px; color: var(--muted); }
    .seg { display: grid; grid-template-columns: 1fr 1fr; gap: 4px; padding: 4px; border-radius: 999px; background: var(--bg); max-width: 460px; }
    .seg button { height: 36px; border: 0; border-radius: 999px; background: transparent; color: var(--muted); font-size: 13px; cursor: pointer; }
    .seg button.on { background: #fff; color: var(--ink); font-weight: 500; box-shadow: 0 1px 3px rgba(0,0,0,.1); }
    .terminals { display: grid; gap: 10px; margin: 16px 0 20px; }
    .terminal { display: flex; justify-content: space-between; align-items: center; gap: 12px; flex-wrap: wrap; padding: 14px 16px;
      border-radius: var(--radius-sm); box-shadow: inset 0 0 0 1px var(--line); }
    .terminal.on { box-shadow: inset 0 0 0 2px var(--brand); background: var(--brand-50); }
    .t-info { display: flex; flex-direction: column; gap: 4px; align-items: flex-start; min-width: 0; }
    .mono { font-family: ui-monospace, monospace; font-size: 11px; word-break: break-all; }
    .t-actions { display: flex; gap: 8px; flex-wrap: wrap; }
    .empty-t { padding: 8px 0; }
    .mp { width: 48px; height: 48px; border-radius: 14px; background: #e6f7f4; color: #0f8f7c; display: grid; place-items: center; }
    .grow { flex: 1; }
    .small { font-size: 13px; margin-top: 2px; }
    .err { color: var(--danger); margin-top: 12px; }
    .checks { list-style: none; padding: 0; margin: 20px 0; display: grid; gap: 10px; }
    .checks li { display: flex; align-items: center; gap: 10px; font-size: 14px; color: var(--warn); }
    .checks li.ok { color: var(--ink); }
    .checks li.ok app-icon { color: var(--ok); }
    .how { border-top: 1px solid var(--line); padding-top: 18px; font-size: 14px; color: var(--ink-2); }
    /* minmax(0, 1fr): sem isso, as linhas longas do bloco de código alargam o grid e a página toda vaza. */
    .how ol { padding-left: 20px; display: grid; grid-template-columns: minmax(0, 1fr); gap: 10px; margin: 10px 0 0; }
    .how li { min-width: 0; overflow-wrap: anywhere; }
    pre { background: var(--ink); color: #f5f5f5; padding: 14px; border-radius: 12px; font-size: 12px; overflow-x: auto; margin: 8px 0 0;
      max-width: 100%; white-space: pre; overflow-wrap: normal; }
    @media (max-width: 640px) {
      .panel { padding: 18px; }
      .terminal { flex-direction: column; align-items: stretch; }
      .t-actions .btn { flex: 1; }
      .seg { max-width: none; }
    }
  `,
})
export class SettingsPage implements OnInit {
  private api = inject(ApiService);
  private toast = inject(ToastService);
  protected s = signal<PaymentSettings | null>(null);
  protected error = signal('');
  protected t = signal<Terminals | null>(null);
  protected tError = signal('');
  protected tLoading = signal(false);
  protected tBusy = signal(false);
  protected r = signal<ReceiptSettings | null>(null);
  protected rError = signal('');
  protected rBusy = signal(false);

  async ngOnInit() {
    this.loadTerminals();
    this.api.receiptSettings().then(r => this.r.set(r)).catch(e => this.rError.set(errorMessage(e)));
    try { this.s.set(await this.api.paymentSettings()); }
    catch (e) { this.error.set(errorMessage(e)); }
  }

  async loadTerminals() {
    this.tLoading.set(true);
    this.tError.set('');
    try { this.t.set(await this.api.terminals()); }
    catch (e) { this.tError.set(errorMessage(e)); }
    finally { this.tLoading.set(false); }
  }

  async select(id: string | null) {
    this.tBusy.set(true);
    try {
      await this.api.selectTerminal(id);
      this.toast.ok(id ? 'Maquininha escolhida para o PDV' : 'O PDV não vai mais cobrar na maquininha');
      await this.loadTerminals();
    } catch (e) { this.toast.error(errorMessage(e)); }
    finally { this.tBusy.set(false); }
  }

  async saveReceipt(rc: ReceiptSettings) {
    this.rBusy.set(true);
    try {
      this.r.set(await this.api.saveReceiptSettings(rc));
      this.toast.ok('Comprovante salvo');
    } catch (e) { this.toast.error(errorMessage(e)); }
    finally { this.rBusy.set(false); }
  }

  async setApi(api: PointApi) {
    if (this.t()?.api === api) return;
    this.tBusy.set(true);
    try {
      await this.api.selectPointApi(api);
      this.toast.ok(api === 'orders' ? 'Usando a API nova (Orders)' : 'Usando a API antiga (Payment Intents)');
      await this.loadTerminals();
    } catch (e) { this.toast.error(errorMessage(e)); }
    finally { this.tBusy.set(false); }
  }

  async pdvMode(id: string) {
    this.tBusy.set(true);
    try {
      await this.api.setPdvMode(id);
      this.toast.ok('Modo PDV ativado. Reinicie a maquininha se ela não atualizar sozinha.');
      await this.loadTerminals();
    } catch (e) { this.toast.error(errorMessage(e)); }
    finally { this.tBusy.set(false); }
  }
}
