import { CurrencyPipe } from '@angular/common';
import { Component, ElementRef, computed, inject, output, signal, viewChild, AfterViewInit } from '@angular/core';
import { Router } from '@angular/router';
import { ApiService, errorMessage } from '../../core/api.service';
import { CartService } from '../../core/cart.service';
import { ToastService } from '../../core/toast';
import { Icon } from '../../shared/icon';

const MAX_CENTS = 10_000_000; // R$ 100.000,00

/**
 * Valor avulso: cobra um valor livre (couvert, taxa, diversos) como faria na maquininha,
 * mas pelo sistema — então entra no faturamento, nos relatórios e no estorno.
 */
@Component({
  selector: 'app-custom-amount',
  imports: [CurrencyPipe, Icon],
  template: `
    <div class="backdrop" (click)="closed.emit()">
      <form class="modal" (click)="$event.stopPropagation()" (submit)="$event.preventDefault(); add()">
        <div class="modal-head">
          <div><h2>Valor avulso</h2><p class="muted small">Digite o valor como na maquininha.</p></div>
          <button type="button" class="icon-btn" (click)="closed.emit()" aria-label="Fechar"><app-icon name="x" /></button>
        </div>

        <label class="amount" [class.zero]="cents() === 0">
          <span class="sr-only">Valor</span>
          <input #amountInput inputmode="numeric" autocomplete="off" [value]="display()" (input)="onAmount($any($event.target))"
            (focus)="$any($event.target).setSelectionRange(99, 99)" aria-label="Valor em reais" />
        </label>

        <label class="field">
          <span>Descrição (opcional)</span>
          <input class="input" maxlength="120" placeholder="Ex.: couvert, taxa de serviço" [value]="description()"
            (input)="description.set($any($event.target).value)" />
        </label>
        <div class="chips">
          @for (s of suggestions; track s) {
            <button type="button" class="chip" [class.active]="description() === s" (click)="description.set(s)">{{ s }}</button>
          }
        </div>

        <div class="modal-foot">
          @if (canChargeNow()) {
            <button type="button" class="btn outline lg" (click)="add()" [disabled]="cents() === 0 || busy()">
              <app-icon name="plus" [size]="18" />Ao pedido
            </button>
            <button class="btn primary lg" type="button" (click)="chargeNow()" [disabled]="cents() === 0 || busy()">
              Cobrar {{ cents() / 100 | currency }}
            </button>
          } @else {
            <button class="btn primary lg block" [disabled]="cents() === 0 || busy()">
              <app-icon name="plus" [size]="18" />Adicionar {{ cents() / 100 | currency }}
            </button>
          }
        </div>
      </form>
    </div>
  `,
  styles: `
    .small { font-size: 13px; margin-top: 2px; }
    .amount { display: block; margin: 4px 0 16px; }
    .amount input { width: 100%; border: 0; outline: none; background: var(--bg); border-radius: var(--radius-sm); padding: 18px 16px;
      font: inherit; font-size: 36px; font-weight: 600; text-align: center; font-variant-numeric: tabular-nums; color: var(--ink); }
    .amount input:focus { box-shadow: 0 0 0 2px var(--brand); background: #fff; }
    .amount.zero input { color: var(--muted); }
    .chips { margin-top: 10px; flex-wrap: wrap; }
    .modal-foot { display: grid; grid-template-columns: 1fr 1fr; }
    .modal-foot .block { grid-column: 1 / -1; }
  `,
})
export class CustomAmountDialog implements AfterViewInit {
  private cart = inject(CartService);
  private api = inject(ApiService);
  private router = inject(Router);
  private toast = inject(ToastService);

  readonly closed = output<void>();
  protected cents = signal(0);
  protected description = signal('');
  protected busy = signal(false);
  protected suggestions = ['Couvert', 'Taxa de serviço', 'Entrada', 'Diversos'];
  /** "Cobrar agora" só faz sentido numa venda nova vazia (senão o valor iria sozinho, sem os outros itens). */
  protected canChargeNow = computed(() => this.cart.isEmpty() && !this.cart.target());
  protected display = computed(() => (this.cents() / 100).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' }));
  private amountInput = viewChild<ElementRef<HTMLInputElement>>('amountInput');

  ngAfterViewInit() { setTimeout(() => this.amountInput()?.nativeElement.focus(), 50); }

  /** Cada dígito entra pela direita, como na maquininha: 1 → 0,01; 15 → 0,15; 1500 → 15,00. */
  onAmount(el: HTMLInputElement) {
    const digits = el.value.replace(/\D/g, '').replace(/^0+/, '');
    const cents = Math.min(Number(digits || '0'), MAX_CENTS);
    this.cents.set(cents);
    el.value = this.display();
    el.setSelectionRange(el.value.length, el.value.length);
  }

  add() {
    if (this.cents() === 0) return;
    this.cart.addCustom(this.cents() / 100, this.description());
    this.toast.ok(`${this.description().trim() || 'Valor avulso'} adicionado`);
    this.closed.emit();
  }

  /** Cria a venda só com este valor e vai direto para o pagamento (Pix, maquininha ou dinheiro). */
  async chargeNow() {
    if (this.cents() === 0 || this.busy()) return;
    this.busy.set(true);
    try {
      const order = await this.api.createOrder(null, [{
        productId: null, quantity: 1, amount: this.cents() / 100, description: this.description().trim() || 'Valor avulso',
      }]);
      this.closed.emit();
      this.router.navigate(['/pdv/pagar', order.id]);
    } catch (e) {
      this.toast.error(errorMessage(e));
    } finally {
      this.busy.set(false);
    }
  }
}
