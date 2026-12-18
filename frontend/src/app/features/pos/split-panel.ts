import { CurrencyPipe } from '@angular/common';
import { Component, computed, input, output, signal } from '@angular/core';
import { METHOD_LABEL, Order } from '../../core/models';
import {
  SplitMode, SplitPerson, SplitPlan, SplitShare, assignedUnits, chargeAmount, computeShares, newPerson, unassignedValue,
} from '../../core/split';
import { Icon } from '../../shared/icon';

/** Divisão da conta: igualmente entre N pessoas ou pelo consumo de cada uma. */
@Component({
  selector: 'app-split-panel',
  imports: [CurrencyPipe, Icon],
  template: `
    @let o = order();
    @let p = plan();

    <section class="card head">
      <div class="row">
        <div>
          <span class="muted small">Venda #{{ o.id }}{{ o.label ? ' · ' + o.label : '' }}</span>
          <div class="big num">{{ o.remaining | currency }}</div>
          <span class="muted small">{{ paidCount() }} de {{ shares().length }} partes pagas</span>
        </div>
        <div class="progress" [style.--pct]="progressPct()"><span>{{ progressPct() }}%</span></div>
      </div>

      <div class="seg" role="radiogroup" aria-label="Como dividir">
        <button role="radio" [attr.aria-checked]="p.mode === 'equal'" [class.on]="p.mode === 'equal'" [disabled]="locked()" (click)="setMode('equal')">
          Igualmente
        </button>
        <button role="radio" [attr.aria-checked]="p.mode === 'items'" [class.on]="p.mode === 'items'" [disabled]="locked() || o.paid > 0" (click)="setMode('items')">
          Por consumo
        </button>
      </div>
      @if (locked()) {
        <p class="note">Já há parte paga: a divisão ficou travada. Dá para trocar só os nomes.</p>
      } @else if (o.paid > 0 && p.mode === 'equal') {
        <p class="note">Esta venda já tinha {{ o.paid | currency }} pago: dividindo o saldo de {{ p.base | currency }}.</p>
      }

      @if (p.mode === 'equal') {
        <div class="count">
          <span>Dividir entre</span>
          <div class="stepper">
            <button class="b" (click)="setCount(p.people.length - 1)" [disabled]="locked() || p.people.length <= 2" aria-label="Menos uma pessoa"><app-icon name="minus" [size]="16" /></button>
            <b class="num">{{ p.people.length }}</b>
            <button class="b dark" (click)="setCount(p.people.length + 1)" [disabled]="locked() || p.people.length >= 30" aria-label="Mais uma pessoa"><app-icon name="plus" [size]="16" /></button>
          </div>
          <span>pessoas</span>
        </div>
      }
    </section>

    @if (p.mode === 'items') {
      <section class="card items">
        <div class="items-head">
          <h3>Quem consumiu o quê</h3>
          <span class="muted small">Escolha a pessoa e toque nos itens</span>
        </div>
        <div class="people">
          @for (person of p.people; track person.id; let i = $index) {
            <button class="person" [class.on]="activeId() === person.id" (click)="activeId.set(person.id)">
              <span class="dot" [style.background]="color(i)"></span>{{ person.name }}
            </button>
          }
          @if (!locked() && p.people.length < 30) {
            <button class="person add" (click)="addPerson()"><app-icon name="plus" [size]="14" />Pessoa</button>
          }
        </div>

        @for (item of o.items; track item.id) {
          @let left = item.quantity - usedOf(item.id);
          <div class="item">
            <div class="i-info">
              <div class="i-name">{{ item.quantity }}x {{ item.productName }}</div>
              <div class="muted small num">{{ item.unitPrice | currency }} cada{{ left > 0 ? ' · ' + left + ' sem dono' : '' }}</div>
              <div class="owners">
                @for (person of p.people; track person.id; let i = $index) {
                  @if (person.items[item.id]) {
                    <button class="owner" (click)="unassign(person.id, item.id)" [disabled]="locked()" [attr.aria-label]="'Tirar uma unidade de ' + person.name">
                      <span class="dot" [style.background]="color(i)"></span>{{ person.name }} × {{ person.items[item.id] }}
                      @if (!locked()) { <app-icon name="x" [size]="12" /> }
                    </button>
                  }
                }
              </div>
            </div>
            <button class="add-btn" (click)="assign(item.id)" [disabled]="locked() || left <= 0 || !active()">
              <app-icon name="plus" [size]="14" [stroke]="2.5" />{{ activeName() }}
            </button>
          </div>
        }
        @if (unassigned() > 0) {
          <p class="note">Sem dono: {{ unassigned() | currency }}, dividido igualmente entre todos.</p>
        }
        @if (o.promotions.length || o.discount > 0) {
          <p class="note">Promoções e desconto da venda entram proporcionalmente em cada parte.</p>
        }
      </section>
    }

    <section class="shares">
      @for (s of shares(); track s.person.id; let i = $index) {
        <div class="share card" [class.paid]="s.paid">
          <span class="dot big-dot" [style.background]="color(i)"></span>
          <div class="s-info">
            <input class="name" [value]="s.person.name" maxlength="40" (change)="rename(s.person.id, $any($event.target).value)"
              [attr.aria-label]="'Nome da parte ' + (i + 1)" />
            @if (s.paid) {
              <span class="small paid-txt"><app-icon name="check" [size]="13" />Pago no {{ methodLabel[s.payment!.method] }}</span>
            } @else if (p.mode === 'items') {
              <span class="muted small">Itens {{ s.itemsValue | currency }}@if (s.sharedValue > 0) { + {{ s.sharedValue | currency }} dividido }</span>
            }
          </div>
          <div class="s-right">
            <b class="num">{{ (s.paid ? s.amount : charge(s)) | currency }}</b>
            @if (!s.paid) {
              <button class="btn primary sm" (click)="pay.emit(s)" [disabled]="charge(s) <= 0">Cobrar</button>
            }
          </div>
        </div>
      }
    </section>

    @if (!locked()) {
      <button class="btn ghost block cancel" (click)="planChange.emit(null)">Cancelar divisão</button>
    }
  `,
  styles: `
    :host { display: flex; flex-direction: column; gap: 12px; }
    .small { font-size: 12px; }
    .head { padding: 18px; display: flex; flex-direction: column; gap: 14px; }
    .row { display: flex; justify-content: space-between; align-items: center; gap: 12px; }
    .big { font-size: 32px; font-weight: 600; letter-spacing: -0.02em; }
    .progress { --pct: 0; width: 64px; height: 64px; border-radius: 50%; display: grid; place-items: center; flex: none;
      background: conic-gradient(var(--ok) calc(var(--pct) * 1%), var(--bg) 0); }
    .progress span { width: 50px; height: 50px; border-radius: 50%; background: #fff; display: grid; place-items: center; font-size: 12px; font-weight: 600; }
    .seg { display: grid; grid-template-columns: 1fr 1fr; gap: 4px; padding: 4px; border-radius: 999px; background: var(--bg); }
    .seg button { height: 38px; border: 0; border-radius: 999px; background: transparent; color: var(--muted); font-size: 13px; cursor: pointer; }
    .seg button.on { background: #fff; color: var(--ink); font-weight: 500; box-shadow: 0 1px 3px rgba(0,0,0,.1); }
    .seg button:disabled:not(.on) { opacity: .5; cursor: not-allowed; }
    .note { font-size: 12px; color: var(--muted); }
    .count { display: flex; align-items: center; justify-content: center; gap: 12px; font-size: 14px; }
    .stepper { display: inline-flex; align-items: center; gap: 10px; background: var(--bg); border-radius: 999px; padding: 4px; }
    .stepper b { min-width: 28px; text-align: center; font-size: 18px; }
    .b { width: 36px; height: 36px; border-radius: 50%; border: 0; background: #fff; display: grid; place-items: center; cursor: pointer; box-shadow: 0 1px 2px rgba(0,0,0,.08); }
    .b.dark { background: var(--ink); color: #fff; }
    .b:disabled { opacity: .4; cursor: not-allowed; }
    .items { padding: 16px; display: flex; flex-direction: column; gap: 4px; }
    .items-head { display: flex; justify-content: space-between; align-items: baseline; gap: 8px; flex-wrap: wrap; margin-bottom: 8px; }
    .people { display: flex; gap: 6px; overflow-x: auto; padding-bottom: 8px; scrollbar-width: none; }
    .person { flex: none; display: inline-flex; align-items: center; gap: 6px; height: 34px; padding: 0 12px; border-radius: 999px; border: 0;
      background: var(--bg); font-size: 13px; cursor: pointer; color: var(--ink-2); }
    .person.on { background: var(--ink); color: #fff; }
    .person.add { background: #fff; box-shadow: inset 0 0 0 1.5px var(--line); color: var(--brand-600); }
    .dot { width: 10px; height: 10px; border-radius: 50%; flex: none; }
    .item { display: flex; align-items: center; gap: 10px; padding: 10px 0; border-top: 1px solid var(--line); }
    .i-info { flex: 1; min-width: 0; }
    .i-name { font-size: 14px; font-weight: 500; }
    .owners { display: flex; flex-wrap: wrap; gap: 4px; margin-top: 4px; }
    .owner { display: inline-flex; align-items: center; gap: 4px; height: 24px; padding: 0 8px; border-radius: 999px; border: 0;
      background: var(--bg); font-size: 11px; cursor: pointer; color: var(--ink-2); }
    .owner:disabled { cursor: default; }
    .add-btn { max-width: 120px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .shares { display: flex; flex-direction: column; gap: 8px; }
    .share { display: flex; align-items: center; gap: 12px; padding: 12px 14px; }
    .share.paid { background: var(--ok-50); box-shadow: none; }
    .big-dot { width: 12px; height: 12px; }
    .s-info { flex: 1; min-width: 0; display: flex; flex-direction: column; gap: 2px; }
    .name { border: 0; background: transparent; font: inherit; font-weight: 500; font-size: 15px; padding: 2px 0; width: 100%; outline: none;
      border-bottom: 1px dashed transparent; }
    .name:focus { border-bottom-color: var(--brand); }
    .paid-txt { color: var(--ok); display: inline-flex; gap: 4px; align-items: center; font-weight: 500; }
    .s-right { display: flex; align-items: center; gap: 10px; }
    .s-right b { font-size: 16px; }
    .cancel { color: var(--danger); }
  `,
})
export class SplitPanel {
  readonly order = input.required<Order>();
  readonly plan = input.required<SplitPlan>();
  readonly planChange = output<SplitPlan | null>();
  readonly pay = output<SplitShare>();

  protected methodLabel = METHOD_LABEL;
  protected activeId = signal<string | null>(null);

  protected shares = computed(() => computeShares(this.order(), this.plan()));
  protected locked = computed(() => this.shares().some(s => s.paid || (s.payment && s.payment.status === 'Pendente')));
  protected paidCount = computed(() => this.shares().filter(s => s.paid).length);
  protected progressPct = computed(() => {
    const total = this.order().total || 1;
    return Math.round((this.order().paid / total) * 100);
  });
  protected used = computed(() => assignedUnits(this.plan()));
  protected unassigned = computed(() => unassignedValue(this.order(), this.plan()));
  protected active = computed((): SplitPerson | null => {
    const p = this.plan().people;
    return p.find(x => x.id === this.activeId()) ?? (p.length ? p[0] : null);
  });
  protected activeName = computed(() => this.active()?.name ?? '');

  /** Unidades do item já com dono (o registro não tem chave para itens sem dono). */
  usedOf(itemId: number): number { return this.used()[itemId] || 0; }

  private static readonly COLORS = ['#ff4f1f', '#1a56db', '#16a34a', '#9333ea', '#d97706', '#0891b2', '#db2777', '#4b5563'];
  color(i: number) { return SplitPanel.COLORS[i % SplitPanel.COLORS.length]; }

  charge(s: SplitShare) { return chargeAmount(this.order(), this.shares(), s); }

  private emit(change: (p: SplitPlan) => SplitPlan) {
    const current = structuredClone(this.plan());
    this.planChange.emit(change(current));
  }

  setMode(mode: SplitMode) {
    if (this.locked() || this.plan().mode === mode) return;
    const o = this.order();
    this.emit(p => ({ ...p, mode, base: mode === 'equal' ? o.remaining : o.total, people: p.people.map(x => ({ ...x, items: {} })) }));
  }

  setCount(n: number) {
    if (this.locked() || n < 2 || n > 30) return;
    this.emit(p => {
      const people = p.people.slice(0, n);
      while (people.length < n) people.push(newPerson(people.length + 1));
      return { ...p, people };
    });
  }

  addPerson() {
    this.emit(p => {
      const person = newPerson(p.people.length + 1);
      this.activeId.set(person.id);
      return { ...p, people: [...p.people, person] };
    });
  }

  assign(itemId: number) {
    const target = this.active();
    if (!target || this.locked()) return;
    this.emit(p => {
      const person = p.people.find(x => x.id === target.id)!;
      person.items[itemId] = (person.items[itemId] ?? 0) + 1;
      return p;
    });
  }

  unassign(personId: string, itemId: number) {
    if (this.locked()) return;
    this.emit(p => {
      const person = p.people.find(x => x.id === personId)!;
      const q = (person.items[itemId] ?? 0) - 1;
      if (q <= 0) delete person.items[itemId];
      else person.items[itemId] = q;
      return p;
    });
  }

  rename(personId: string, name: string) {
    const clean = name.trim().slice(0, 40);
    if (!clean) return;
    this.emit(p => {
      p.people.find(x => x.id === personId)!.name = clean;
      return p;
    });
  }
}
