import { bestE1rm, history, prs } from '../engine.js';
import { EQUIPMENT, live, MUSCLES } from '../model.js';
import {
  formatNumber, formatWeight, fromUnit, parseNumber, toUnit,
} from '../units.js';
import { timeChart } from './charts.js';
import {
  field, fmtDate, h, stat, toast,
} from './dom.js';

let query = '';

const bestText = (best, unit) => {
  if (!best) return '—';
  return best.value === 0 ? `BW × ${best.reps}` : formatWeight(best.value, unit);
};

export function renderLifts(app) {
  const { db } = app;
  const unit = db.settings.unit;
  const sessions = live(db.sessions);
  const lastUsed = new Map();
  for (const s of sessions) for (const e of s.entries) lastUsed.set(e.exerciseId, Math.max(lastUsed.get(e.exerciseId) ?? 0, Date.parse(s.startedAt)));
  const rows = live(db.exercises)
    .map((ex) => ({ ex, best: prs(ex.id, sessions).e1rm, used: lastUsed.get(ex.id) ?? 0 }))
    .sort((a, b) => b.used - a.used || a.ex.name.localeCompare(b.ex.name));

  const list = h('ul', { class: 'list lifts' });
  const search = h('input', {
    type: 'search', class: 'search', placeholder: 'Search lifts', 'aria-label': 'Search lifts', autocomplete: 'off', value: query,
    oninput: () => {
      query = search.value;
      paint();
    },
  });
  function paint() {
    const words = query.toLowerCase().split(/\s+/).filter(Boolean);
    list.replaceChildren(...rows
      .filter(({ ex }) => words.every((w) => [ex.name, ...ex.aliases].join(' ').toLowerCase().includes(w)))
      .map(({ ex, best }) => h('li', {}, h('button', { class: 'row-btn', type: 'button', onclick: () => app.go(`lift/${ex.id}`) },
        h('span', { class: 'row-main' }, h('strong', {}, ex.name), h('span', { class: 'muted' }, ex.primary.join(', ') || 'no muscles set')),
        h('span', { class: 'row-side' }, bestText(best, unit))))));
  }
  paint();

  return h('div', { class: 'view' },
    h('div', { class: 'toolbar' }, search, h('button', { class: 'btn primary', type: 'button', onclick: () => app.go('lift/new') }, '+ New')),
    h('p', { class: 'hint list-hint' }, 'Right column: best estimated one-rep max (e1RM).'),
    list);
}

const blank = () => ({
  id: '', name: '', aliases: [], equipment: 'barbell', primary: [], secondary: [], incrementKg: 2.5,
  progression: { kind: 'double', sets: 3, repMin: 8, repMax: 12 }, updatedAt: '', deleted: false,
});

export function renderLift(app, id) {
  const { db } = app;
  const unit = db.settings.unit;
  const isNew = id === 'new';
  const ex = isNew ? blank() : db.exercises[id];
  const back = h('button', { class: 'btn subtle back', type: 'button', onclick: () => app.go('lifts') }, '‹ Lifts');
  if (!ex) return h('div', { class: 'view' }, back, h('p', { class: 'muted' }, 'Exercise not found.'));

  const sessions = live(db.sessions);
  const points = history(ex.id, sessions)
    .map((x) => ({ x: Date.parse(x.session.startedAt), y: bestE1rm(x.sets) }))
    .filter((p) => p.y !== null && p.y > 0)
    .map((p) => ({ ...p, y: toUnit(p.y, unit) }));
  const best = prs(ex.id, sessions);

  return h('div', { class: 'view' },
    back,
    h('h1', {}, isNew ? 'New exercise' : ex.name),
    isNew ? null : h('section', { class: 'card' },
      h('h2', {}, 'e1RM over time'),
      points.length
        ? timeChart({
          label: `Best estimated one-rep max per session for ${ex.name}, in ${unit}`,
          series: [{ kind: 'line', className: 'trend', points }, { kind: 'dots', className: 'dot-accent', points }],
          yLabel: (y) => formatNumber(y, 0),
          xLabel: (x) => new Date(x).toLocaleDateString(undefined, { month: 'short', day: 'numeric' }),
        })
        : h('p', { class: 'muted' }, 'Log this lift with 1-12 reps to chart its e1RM.')),
    isNew ? null : h('dl', { class: 'card stats' },
      stat('Best e1RM', bestText(best.e1rm, unit)),
      stat('Heaviest', best.heaviest ? `${formatWeight(best.heaviest.kg, unit)} × ${best.heaviest.reps}` : '—'),
      stat('Sessions', points.length)),
    isNew || !best.e1rm ? null : h('p', { class: 'hint' }, `Best e1RM from ${formatWeight(best.e1rm.kg, unit)} × ${best.e1rm.reps} on ${fmtDate(best.e1rm.date)}.`),
    editor(app, ex, isNew));
}

function editor(app, ex, isNew) {
  const unit = app.db.settings.unit;
  const p = ex.progression;
  const text = (name, value, label, extra = {}) => h('input', { type: 'text', name, value: String(value), autocomplete: 'off', 'aria-label': label, ...extra });
  const name = text('name', ex.name, 'Name', { placeholder: 'e.g. Bench Press (Barbell)' });
  const equipment = h('select', { name: 'equipment', 'aria-label': 'Equipment', value: ex.equipment },
    EQUIPMENT.map((e) => h('option', { value: e }, e)));
  const chips = (group, selected) => h('div', { class: 'chips', role: 'group', 'aria-label': `${group} muscles` },
    MUSCLES.map((m) => h('label', { class: 'chip' }, h('input', { type: 'checkbox', name: group, value: m, checked: selected.includes(m) }), h('span', {}, m))));
  const incrementText = formatNumber(toUnit(ex.incrementKg, unit));
  const increment = text('increment', incrementText, `Increment in ${unit}`, { inputmode: 'decimal' });
  const kind = h('select', { name: 'progression', 'aria-label': 'Progression', value: p.kind },
    h('option', { value: 'double' }, 'Double: rep range, then add weight'),
    h('option', { value: 'linear' }, 'Linear: fixed reps, add weight'));
  const int = (fieldName, value, label) => text(fieldName, value, label, { inputmode: 'numeric' });
  const setsDouble = int('sets', p.sets, 'Sets');
  const setsLinear = int('sets', p.sets, 'Sets');
  const repMin = int('repMin', p.kind === 'double' ? p.repMin : 8, 'Minimum reps');
  const repMax = int('repMax', p.kind === 'double' ? p.repMax : 12, 'Maximum reps');
  const reps = int('reps', p.kind === 'linear' ? p.reps : 5, 'Reps');
  const doubleFields = h('div', { class: 'grid-3' }, field('Sets', setsDouble), field('Min reps', repMin), field('Max reps', repMax));
  const linearFields = h('div', { class: 'grid-3' }, field('Sets', setsLinear), field('Reps', reps));
  const showKind = () => {
    doubleFields.hidden = kind.value !== 'double';
    linearFields.hidden = kind.value !== 'linear';
  };
  kind.addEventListener('change', showKind);
  showKind();

  function save(e) {
    e.preventDefault();
    const whole = (el) => {
      const v = parseNumber(el.value);
      return v !== null && Number.isInteger(v) && v > 0 ? v : null;
    };
    const n = name.value.trim();
    const progression = kind.value === 'double'
      ? { kind: 'double', sets: whole(setsDouble), repMin: whole(repMin), repMax: whole(repMax) }
      : { kind: 'linear', sets: whole(setsLinear), reps: whole(reps) };
    const inc = parseNumber(increment.value);
    const problem = (!n && 'Give the exercise a name')
      || (Object.values(progression).includes(null) && 'Sets and reps must be whole numbers above 0')
      || (progression.kind === 'double' && progression.repMin > progression.repMax && 'Min reps must not exceed max reps')
      || ((inc === null || inc <= 0) && `Increment must be above 0 ${unit}`);
    if (problem) {
      toast(problem);
      return;
    }
    const picked = (group) => [...form.querySelectorAll(`input[name=${group}]:checked`)].map((i) => i.value);
    const exercise = {
      ...ex,
      id: isNew ? crypto.randomUUID() : ex.id,
      name: n,
      equipment: equipment.value,
      primary: picked('primary'),
      secondary: picked('secondary'),
      incrementKg: increment.value === incrementText ? ex.incrementKg : fromUnit(inc, unit),
      progression,
    };
    app.dispatch({ type: 'upsertExercise', exercise });
    toast(isNew ? `Created ${n}` : 'Saved');
    if (isNew) app.go(`lift/${exercise.id}`);
  }

  const form = h('form', { class: 'card editor', onsubmit: save },
    h('h2', {}, isNew ? 'Details' : 'Edit'),
    field('Name', name),
    field('Equipment', equipment),
    h('div', { class: 'field' }, h('span', {}, 'Primary muscles (1 set each)'), chips('primary', ex.primary)),
    h('div', { class: 'field' }, h('span', {}, 'Secondary muscles (half a set each)'), chips('secondary', ex.secondary)),
    field(`Increment (${unit})`, increment),
    field('Progression', kind),
    doubleFields,
    linearFields,
    h('button', { class: 'btn primary block', type: 'submit' }, isNew ? 'Create exercise' : 'Save changes'));
  return form;
}
