import { Order, Payment } from './models';
import { storage } from './storage';

/**
 * Conta dividida. O plano fica no aparelho (por venda); os valores são recalculados a partir da venda,
 * então nada diverge do que o servidor cobra. Cada pagamento leva o nome da pessoa (payerLabel).
 */
export type SplitMode = 'equal' | 'items';

export interface SplitPerson {
  id: string;
  name: string;
  /** Por consumo: unidades de cada item da venda (itemId → quantidade). */
  items: Record<number, number>;
  /** Pagamento que quitou esta parte. */
  paymentId?: number;
}

export interface SplitPlan {
  orderId: number;
  mode: SplitMode;
  /** Total da venda quando a divisão foi criada: se mudar (itens novos), a divisão é descartada. */
  orderTotal: number;
  /** Igualmente: valor a dividir (o saldo no momento da divisão). */
  base: number;
  people: SplitPerson[];
}

export interface SplitShare {
  person: SplitPerson;
  /** Valor da parte. */
  amount: number;
  /** Por consumo: soma dos itens da pessoa e a parte dela nos itens sem dono (antes de descontos). */
  itemsValue: number;
  sharedValue: number;
  payment: Payment | null;
  paid: boolean;
}

const key = (orderId: number) => `pdv.split.${orderId}`;

export const splitStore = {
  load(orderId: number): SplitPlan | null { return storage.get<SplitPlan>(key(orderId)); },
  save(plan: SplitPlan) { storage.set(key(plan.orderId), plan); },
  clear(orderId: number) { storage.remove(key(orderId)); },
};

let seq = 0;
export function newPerson(index: number): SplitPerson {
  return { id: `p${Date.now().toString(36)}${seq++}`, name: `Pessoa ${index}`, items: {} };
}

export function createPlan(order: Order, mode: SplitMode, people = 2): SplitPlan {
  return {
    orderId: order.id, mode, orderTotal: order.total,
    base: mode === 'equal' ? order.remaining : order.total,
    people: Array.from({ length: people }, (_, i) => newPerson(i + 1)),
  };
}

const cents = (v: number) => Math.round(v * 100);

/** Divide um valor em n partes de centavos inteiros; os centavos que sobram vão para as primeiras. */
export function splitEqually(total: number, n: number): number[] {
  const c = cents(total);
  const q = Math.floor(c / n);
  const r = c - q * n;
  return Array.from({ length: n }, (_, i) => (q + (i < r ? 1 : 0)) / 100);
}

/** Unidades de cada item já atribuídas a alguém. */
export function assignedUnits(plan: SplitPlan): Record<number, number> {
  const used: Record<number, number> = {};
  for (const p of plan.people) for (const [id, q] of Object.entries(p.items)) used[+id] = (used[+id] ?? 0) + q;
  return used;
}

/** Valor dos itens que ninguém pegou (dividido igualmente entre todos). */
export function unassignedValue(order: Order, plan: SplitPlan): number {
  const used = assignedUnits(plan);
  return order.items.reduce((s, i) => s + Math.max(0, i.quantity - (used[i.id] ?? 0)) * i.unitPrice, 0);
}

/**
 * Valores de cada parte.
 * Igualmente: o saldo dividido em partes iguais.
 * Por consumo: o que cada um pegou + a parte igual dos itens sem dono; promoções e desconto da venda
 * entram proporcionalmente, e a última parte absorve o arredondamento para a soma bater com o total.
 */
export function computeShares(order: Order, plan: SplitPlan): SplitShare[] {
  const byId = new Map(order.payments.map(p => [p.id, p]));
  const n = plan.people.length;
  let amounts: number[];
  let itemsValues: number[] = plan.people.map(() => 0);
  let sharedValues: number[] = plan.people.map(() => 0);

  if (plan.mode === 'equal') {
    amounts = splitEqually(plan.base, n);
  } else {
    const prices = new Map(order.items.map(i => [i.id, i.unitPrice]));
    itemsValues = plan.people.map(p =>
      Object.entries(p.items).reduce((s, [id, q]) => s + (prices.get(+id) ?? 0) * q, 0));
    sharedValues = splitEqually(unassignedValue(order, plan), n);
    const gross = itemsValues.map((v, i) => v + sharedValues[i]);
    const subtotal = order.subtotal || 1;
    amounts = gross.map(g => cents((order.total * g) / subtotal) / 100);
    const diff = cents(order.total) - amounts.reduce((s, a) => s + cents(a), 0);
    amounts[n - 1] = (cents(amounts[n - 1]) + diff) / 100;
  }

  return plan.people.map((person, i) => {
    const payment = person.paymentId ? byId.get(person.paymentId) ?? null : null;
    const paid = payment?.status === 'Aprovado';
    return { person, amount: paid ? payment!.amount : amounts[i], itemsValue: itemsValues[i], sharedValue: sharedValues[i], payment, paid };
  });
}

/** Valor a cobrar de uma parte: a última parte em aberto leva sempre o saldo exato da venda. */
export function chargeAmount(order: Order, shares: SplitShare[], share: SplitShare): number {
  const open = shares.filter(s => !s.paid);
  if (open.length === 1 && open[0] === share) return order.remaining;
  return Math.min(share.amount, order.remaining);
}

/** A divisão ainda vale? (a venda não mudou de total desde que foi criada) */
export function planIsValid(order: Order, plan: SplitPlan | null): plan is SplitPlan {
  return !!plan && plan.orderId === order.id && cents(plan.orderTotal) === cents(order.total);
}
