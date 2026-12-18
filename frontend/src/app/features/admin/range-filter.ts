import { Component, computed, input, output } from '@angular/core';
import { localDate } from '../../core/storage';

/** Período dos relatórios. Horários "HH:mm" opcionais: vazios = dia inteiro. */
export interface DateRange { from: string; to: string; fromTime?: string; toTime?: string; }

function shift(days: number) {
  const d = new Date();
  d.setDate(d.getDate() + days);
  return localDate(d);
}

/** Fim antes do início na mesma data (ex.: 18:00 até 03:00) = vai até a madrugada do dia seguinte. */
export function crossesMidnight(r: DateRange) {
  return !!r.fromTime && !!r.toTime && r.from === r.to && r.toTime <= r.fromTime;
}

/** Texto do período para títulos, ex.: "18/12 18:00 até 19/12 03:00". */
export function rangeText(r: DateRange, today = localDate()) {
  const f = (s: string) => s.split('-').reverse().slice(0, 2).join('/');
  const fy = (s: string) => s.split('-').reverse().join('/');
  if (!r.fromTime && !r.toTime) {
    return r.from === r.to ? (r.from === today ? `Hoje, ${fy(r.from)}` : fy(r.from)) : `${fy(r.from)} a ${fy(r.to)}`;
  }
  const endDate = crossesMidnight(r) ? nextDay(r.to) : r.to;
  return `${f(r.from)} ${r.fromTime || '00:00'} até ${f(endDate)} ${r.toTime || '23:59'}`;
}

function nextDay(iso: string) {
  const [y, m, d] = iso.split('-').map(Number);
  return localDate(new Date(y, m - 1, d + 1));
}

/** Atalhos de período + intervalo personalizado com data e horário de início e fim. */
@Component({
  selector: 'app-range-filter',
  template: `
    <div class="wrap">
      <div class="chips">
        @for (p of presets; track p.key) {
          <button class="chip" [class.active]="active() === p.key" (click)="changed.emit(p.range())">{{ p.label }}</button>
        }
      </div>
      <div class="custom">
        <div class="end">
          <span class="lbl">De</span>
          <input class="input date" type="date" [value]="value().from" [max]="value().to" (change)="set('from', $any($event.target).value)" aria-label="Data inicial" />
          <input class="input time" type="time" [value]="value().fromTime ?? ''" (change)="setTime('fromTime', $any($event.target).value)" aria-label="Horário inicial" />
        </div>
        <div class="end">
          <span class="lbl">até</span>
          <input class="input date" type="date" [value]="value().to" [min]="value().from" (change)="set('to', $any($event.target).value)" aria-label="Data final" />
          <input class="input time" type="time" [value]="value().toTime ?? ''" (change)="setTime('toTime', $any($event.target).value)" aria-label="Horário final" />
        </div>
        @if (value().fromTime || value().toTime) {
          <button class="clear" type="button" (click)="clearTimes()">Dia inteiro</button>
        }
      </div>
      @if (overnight()) {
        <p class="hint">Vai até as {{ value().toTime }} do dia seguinte.</p>
      }
    </div>
  `,
  styles: `
    :host { display: block; min-width: 0; max-width: 100%; }
    .wrap { display: flex; gap: 10px; flex-wrap: wrap; align-items: center; min-width: 0; }
    .wrap .chips { max-width: 100%; }
    .custom { display: flex; align-items: center; gap: 8px 12px; min-width: 0; flex-wrap: wrap; }
    .end { display: flex; align-items: center; gap: 6px; min-width: 0; }
    .lbl { font-size: 13px; color: var(--muted); }
    .input { height: 36px; min-width: 0; font-size: 13px; padding: 0 10px; border-radius: 999px; }
    .input.date { width: 140px; }
    .input.time { width: 100px; }
    .clear { border: 0; background: none; color: var(--brand); font-size: 13px; cursor: pointer; padding: 4px 2px; }
    .hint { width: 100%; font-size: 12px; color: var(--muted); margin: -2px 0 0; }
    @media (max-width: 640px) {
      .custom, .end { width: 100%; }
      .lbl { width: 26px; }
      .input.date { flex: 1.4; width: auto; }
      .input.time { flex: 1; width: auto; }
    }
  `,
})
export class RangeFilter {
  readonly value = input.required<DateRange>();
  readonly changed = output<DateRange>();

  protected presets = [
    { key: 'today', label: 'Hoje', range: (): DateRange => ({ from: localDate(), to: localDate() }) },
    { key: 'yesterday', label: 'Ontem', range: (): DateRange => ({ from: shift(-1), to: shift(-1) }) },
    { key: '7d', label: '7 dias', range: (): DateRange => ({ from: shift(-6), to: localDate() }) },
    { key: '30d', label: '30 dias', range: (): DateRange => ({ from: shift(-29), to: localDate() }) },
  ];

  /** Atalho ativo só quando não há horário escolhido. */
  protected active = computed(() => {
    const v = this.value();
    if (v.fromTime || v.toTime) return null;
    return this.presets.find(p => { const r = p.range(); return r.from === v.from && r.to === v.to; })?.key ?? null;
  });
  protected overnight = computed(() => crossesMidnight(this.value()));

  set(which: 'from' | 'to', val: string) {
    if (!val) return;
    const next = { ...this.value(), [which]: val };
    if (next.from > next.to) next[which === 'from' ? 'to' : 'from'] = val;
    this.changed.emit(next);
  }

  setTime(which: 'fromTime' | 'toTime', val: string) {
    this.changed.emit({ ...this.value(), [which]: val || undefined });
  }

  clearTimes() {
    const { from, to } = this.value();
    this.changed.emit({ from, to });
  }
}
