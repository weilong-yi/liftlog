import { trend, weeklyRate } from '../engine.js';
import {
  BODY_STEP, displayWeight, formatNumber, formatRate, formatWeight, fromUnit, parseNumber, toUnit,
} from '../units.js';
import { timeChart } from './charts.js';
import {
  DAY, fmtDay, h, localDate, stat, toast,
} from './dom.js';

const dayMs = (ymd) => Date.parse(`${ymd}T00:00:00Z`);

export function renderWeight(app) {
  const { db } = app;
  const unit = db.settings.unit;
  const points = trend(db.weighIns);
  const rate = weeklyRate(points);
  const last = points.at(-1);
  const today = localDate();
  const prefill = last ? last.kg : db.settings.bodyweightKg;

  const kg = h('input', {
    class: 'num big-input', type: 'text', inputmode: 'decimal', name: 'weight', autocomplete: 'off', 'aria-label': `Weight in ${unit}`,
    placeholder: unit, value: prefill == null ? '' : formatNumber(displayWeight(prefill, unit, BODY_STEP)), onfocus: (e) => e.target.select(),
  });
  const date = h('input', { type: 'date', name: 'date', value: today, max: today, 'aria-label': 'Date' });
  const form = h('form', {
    class: 'card weigh-form',
    onsubmit: (e) => {
      e.preventDefault();
      const v = parseNumber(kg.value);
      if (v === null || v <= 0) {
        toast('Enter your weight first');
        return;
      }
      app.dispatch({ type: 'logWeight', date: date.value || today, kg: fromUnit(v, unit) });
      toast(`Logged ${formatNumber(v)} ${unit} for ${fmtDay(date.value || today)}`);
    },
  },
  h('div', { class: 'weigh-inputs' },
    h('label', { class: 'field' }, h('span', {}, `Weight (${unit})`), kg),
    h('label', { class: 'field' }, h('span', {}, 'Date'), date)),
  h('button', { class: 'btn primary block big', type: 'submit' }, 'Log weight'));

  const pct = rate === null ? null : (rate / last.trend) * 100;
  const stats = h('dl', { class: 'card stats weight-stats' },
    stat('Trend', last ? formatWeight(last.trend, unit, BODY_STEP) : '—'),
    stat('Per week', rate === null ? '—' : formatRate(rate, unit).replace('/week', '')),
    stat('% bodyweight', pct === null ? '—' : `${pct > 0 ? '+' : ''}${formatNumber(pct)}%/wk`));

  const since = dayMs(today) - 90 * DAY;
  const recent = points.filter((p) => dayMs(p.date) >= since);
  const chart = recent.length
    ? timeChart({
      label: `Weight over the last 90 days in ${unit}: dots are weigh-ins, the line is the trend`,
      series: [
        { kind: 'dots', className: 'raw', points: recent.map((p) => ({ x: dayMs(p.date), y: toUnit(p.kg, unit) })) },
        { kind: 'line', className: 'trend', points: recent.map((p) => ({ x: dayMs(p.date), y: toUnit(p.trend, unit) })) },
      ],
      yLabel: (y) => formatNumber(y, 1),
      xLabel: (x) => new Date(x).toLocaleDateString(undefined, { month: 'short', day: 'numeric', timeZone: 'UTC' }),
    })
    : h('p', { class: 'muted' }, 'Log a few days to see your trend.');

  return h('div', { class: 'view' },
    form,
    stats,
    rate === null && points.length ? h('p', { class: 'hint' }, 'The weekly rate needs weigh-ins spanning at least 7 days.') : null,
    h('section', { class: 'card' }, h('h2', {}, 'Last 90 days ', h('span', { class: 'sub' }, 'dots: weigh-ins · line: trend')), chart),
    points.length ? h('h2', { class: 'section-title' }, 'History') : null,
    h('ul', { class: 'list weigh-list' }, [...points].reverse().map((p) => h('li', { class: 'weigh-row' },
      h('span', { class: 'date' }, fmtDay(p.date)),
      h('span', { class: 'kg' }, formatWeight(p.kg, unit, BODY_STEP)),
      h('span', { class: 'muted' }, `trend ${formatWeight(p.trend, unit, BODY_STEP)}`),
      h('button', {
        class: 'icon-btn',
        type: 'button',
        'aria-label': `Delete weigh-in on ${p.date}`,
        onclick: () => {
          app.dispatch({ type: 'removeWeight', date: p.date });
          toast(`Deleted ${fmtDay(p.date)}`, { action: 'Undo', onAction: () => app.dispatch({ type: 'logWeight', date: p.date, kg: p.kg }) });
        },
      }, '×')))));
}
