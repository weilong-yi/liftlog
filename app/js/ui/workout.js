import {
  bestE1rm, e1rm, history, isCounted, isE1rmPr, prs, sessionVolume, suggestNext,
} from '../engine.js';
import { activeSession, live } from '../model.js';
import {
  displayWeight, formatNumber, formatVolume, formatWeight, fromUnit, parseNumber,
} from '../units.js';
import {
  confirmSheet, describeSets, fmtDuration, fmtTime, h, openSheet, stat,
} from './dom.js';
import { startRest, stopRest } from './timer.js';

const KIND_NEXT = { working: 'warmup', warmup: 'drop', drop: 'failure', failure: 'working' };
const KIND_SHORT = { warmup: 'W', drop: 'D', failure: 'F' };
const SUGGESTION_LABEL = { increase: 'Increase', hold: 'Hold', deload: 'Deload', first: 'First time' };

export function renderWorkout(app) {
  const { db } = app;
  const session = activeSession(db);
  if (!session) {
    return h('div', { class: 'view' }, h('div', { class: 'card empty' },
      h('h2', {}, 'No workout in progress'),
      h('p', { class: 'muted' }, 'Start one to log sets with suggested weights and reps.'),
      h('button', { class: 'btn primary block big', type: 'button', onclick: () => app.startWorkout() }, 'Start workout')));
  }
  const others = Object.values(db.sessions).filter((s) => s.id !== session.id && !s.deleted);
  return h('div', { class: 'view workout' },
    h('div', { class: 'workout-head' },
      h('div', {}, h('h1', {}, session.title), h('p', { class: 'muted' }, `Started ${fmtTime(session.startedAt)}`)),
      h('button', { class: 'btn primary', type: 'button', onclick: () => finish(app, session, others) }, 'Finish')),
    session.entries.map((entry, ei) => entryCard(app, session, entry, ei, others)),
    h('button', { class: 'btn block big add-exercise', type: 'button', onclick: () => addExercise(app, session, others) }, '+ Add exercise'),
    h('button', { class: 'btn block ghost danger', type: 'button', onclick: () => discard(app, session) }, 'Discard workout'));
}

function entryCard(app, session, entry, ei, others) {
  const { db } = app;
  const unit = db.settings.unit;
  const ex = db.exercises[entry.exerciseId];
  const bodyweight = ex.equipment === 'bodyweight';
  const next = suggestNext(ex, others, db.settings);
  const last = history(ex.id, others).at(-1);
  let working = 0;
  return h('section', { class: 'card entry', 'data-exercise': ex.id },
    h('div', { class: 'entry-head' },
      h('h2', {}, ex.name),
      h('button', {
        class: 'icon-btn',
        type: 'button',
        'aria-label': `Remove ${ex.name}`,
        onclick: async () => {
          if (entry.sets.some((s) => s.done) && !(await confirmSheet(`Remove ${ex.name}?`, 'Its logged sets are removed from this workout.', 'Remove'))) return;
          app.dispatch({ type: 'removeEntry', sessionId: session.id, entryIndex: ei });
        },
      }, '×')),
    h('div', { class: `suggestion ${next.kind}` },
      h('span', { class: 'pill' }, SUGGESTION_LABEL[next.kind]),
      h('span', { class: 'target' }, describeSets(next.sets, unit, bodyweight)),
      h('p', { class: 'reason' }, next.reason)),
    last ? h('p', { class: 'last-time' }, `Last time: ${describeSets(last.sets, unit, bodyweight)}`) : null,
    h('div', { class: 'set-head', 'aria-hidden': 'true' },
      h('span', {}, 'Set'), h('span', {}, bodyweight ? `+${unit}` : unit), h('span', {}, 'Reps'), h('span', {}, 'RIR'), h('span', {}, 'Done'), h('span', {})),
    entry.sets.map((set, si) => setRow(app, { sessionId: session.id, entryIndex: ei, setIndex: si }, set, ex, others,
      set.kind === 'working' ? (working += 1) : 0)),
    h('button', { class: 'btn block subtle', type: 'button', onclick: () => app.dispatch({ type: 'addSet', sessionId: session.id, entryIndex: ei }) }, '+ Add set'));
}

function setRow(app, where, set, ex, others, number) {
  const unit = app.db.settings.unit;
  const n = where.setIndex + 1;
  const input = (value, label, mode, placeholder = '') => h('input', {
    class: 'num', type: 'text', inputmode: mode, autocomplete: 'off', enterkeyhint: 'done', placeholder, value, 'aria-label': label,
    onfocus: (e) => e.target.select(),
  });
  const kg = input(formatNumber(displayWeight(set.kg, unit)), `Set ${n} weight in ${unit}`, 'decimal', '0');
  const reps = input(String(set.reps), `Set ${n} reps`, 'numeric', '0');
  const rir = input(set.rir === null ? '' : formatNumber(set.rir, 1), `Set ${n} reps in reserve`, 'decimal', '–');
  const read = () => {
    const k = parseNumber(kg.value);
    const r = parseNumber(reps.value);
    const i = parseNumber(rir.value);
    return {
      kg: k !== null && k >= 0 ? fromUnit(k, unit) : set.kg,
      reps: r !== null && r >= 0 ? Math.round(r) : set.reps,
      rir: i !== null && i >= 0 ? i : null,
    };
  };
  for (const el of [kg, reps, rir]) {
    el.addEventListener('change', () => app.dispatch({ type: 'updateSet', ...where, patch: read() }, { quiet: true }));
  }
  const pr = set.done && isE1rmPr(set, ex.id, others);

  return h('div', { class: `set-row${set.done ? ' done' : ''}`, 'data-set': where.setIndex },
    h('button', {
      class: `kind ${set.kind}`,
      type: 'button',
      'aria-label': `Set ${n} is ${set.kind}. Tap to change.`,
      onclick: () => app.dispatch({ type: 'updateSet', ...where, patch: { ...read(), kind: KIND_NEXT[set.kind] } }),
    }, KIND_SHORT[set.kind] ?? String(number)),
    kg, reps, rir,
    h('button', {
      class: 'done-btn',
      type: 'button',
      'aria-label': `Set ${n} done`,
      'aria-pressed': String(set.done),
      onclick: () => {
        const patch = { ...read(), done: !set.done };
        app.dispatch({ type: 'updateSet', ...where, patch });
        if (patch.done) startRest();
      },
    }, '✓'),
    h('button', { class: 'icon-btn small', type: 'button', 'aria-label': `Remove set ${n}`, onclick: () => app.dispatch({ type: 'removeSet', ...where }) }, '×'),
    pr ? h('span', { class: 'pr-badge' }, `PR · e1RM ${formatWeight(e1rm(set.kg, set.reps), unit)}`) : null);
}

async function addExercise(app, session, others) {
  const ex = await pickExercise(app, others);
  if (!ex) return;
  const next = suggestNext(ex, others, app.db.settings);
  app.dispatch({
    type: 'addEntry',
    sessionId: session.id,
    exerciseId: ex.id,
    sets: next.sets.map((s) => ({ kind: 'working', kg: s.kg, reps: s.reps, rir: null, done: false })),
  });
}

function pickExercise(app, others) {
  const lastUsed = new Map();
  for (const s of others) {
    for (const e of s.entries) lastUsed.set(e.exerciseId, Math.max(lastUsed.get(e.exerciseId) ?? 0, Date.parse(s.startedAt)));
  }
  const all = live(app.db.exercises)
    .sort((a, b) => (lastUsed.get(b.id) ?? 0) - (lastUsed.get(a.id) ?? 0) || a.name.localeCompare(b.name));

  return openSheet((close) => {
    const list = h('ul', { class: 'pick-list' });
    const search = h('input', {
      type: 'search', class: 'search', placeholder: 'Search exercises', 'aria-label': 'Search exercises', autocomplete: 'off', oninput: paint,
    });
    function create(name) {
      const exercise = {
        id: crypto.randomUUID(), name, aliases: [], equipment: 'other', primary: [], secondary: [], incrementKg: 2.5,
        progression: { kind: 'double', sets: 3, repMin: 8, repMax: 12 }, updatedAt: new Date().toISOString(), deleted: false,
      };
      app.dispatch({ type: 'upsertExercise', exercise });
      close(app.db.exercises[exercise.id]);
    }
    function paint() {
      const q = search.value.trim();
      const words = q.toLowerCase().split(/\s+/).filter(Boolean);
      const hits = all.filter((ex) => {
        const text = [ex.name, ...ex.aliases].join(' ').toLowerCase();
        return words.every((w) => text.includes(w));
      });
      const exact = all.some((ex) => ex.name.toLowerCase() === q.toLowerCase());
      list.replaceChildren(
        ...hits.slice(0, 80).map((ex) => h('li', {}, h('button', { class: 'pick', type: 'button', onclick: () => close(ex) },
          h('span', { class: 'pick-name' }, ex.name),
          h('span', { class: 'muted' }, ex.primary.join(', ') || ex.equipment)))),
        q && !exact ? h('li', {}, h('button', { class: 'pick create', type: 'button', onclick: () => create(q) }, `Create “${q}”`)) : '',
      );
    }
    paint();
    requestAnimationFrame(() => search.focus());
    return [
      h('div', { class: 'sheet-head' }, h('h2', {}, 'Add exercise'), h('button', { class: 'btn subtle', type: 'button', onclick: () => close(null) }, 'Close')),
      search,
      list,
    ];
  }, { full: true });
}

async function finish(app, session, others) {
  const sets = session.entries.flatMap((e) => e.sets);
  const done = sets.filter((s) => s.done).length;
  if (!done) {
    if (await confirmSheet('No sets marked done', 'Tap ✓ on each set you finish. Discard this workout instead?', 'Discard workout')) {
      app.dispatch({ type: 'discardSession', sessionId: session.id });
      stopRest();
      app.go('today');
    }
    return;
  }
  const undone = sets.length - done;
  if (undone && !(await confirmSheet('Finish workout?', `${undone} set${undone > 1 ? 's' : ''} not marked done will be dropped.`, 'Finish', 'primary'))) return;
  app.dispatch({ type: 'finishSession', sessionId: session.id });
  stopRest();
  await summary(app, app.db.sessions[session.id], others);
  app.go('today');
}

function summary(app, s, others) {
  const { db } = app;
  const unit = db.settings.unit;
  const newPrs = [...new Set(s.entries.map((e) => e.exerciseId))].flatMap((id) => {
    const best = bestE1rm(s.entries.filter((e) => e.exerciseId === id).flatMap((e) => e.sets.filter(isCounted)));
    const before = prs(id, others).e1rm;
    return best !== null && before && best > before.value ? [{ name: db.exercises[id].name, best, before: before.value }] : [];
  });
  const workSets = s.entries.flatMap((e) => e.sets.filter(isCounted)).length;
  return openSheet((close) => [
    h('h2', {}, 'Workout complete'),
    h('dl', { class: 'stats summary' },
      stat('Duration', fmtDuration(Date.parse(s.endedAt) - Date.parse(s.startedAt))),
      stat('Volume', formatVolume(sessionVolume(s), unit)),
      stat('Work sets', workSets),
      stat('PRs', newPrs.length)),
    newPrs.length
      ? h('ul', { class: 'pr-list' }, newPrs.map((p) => h('li', {}, h('strong', {}, p.name), ` e1RM ${formatWeight(p.best, unit)} (was ${formatWeight(p.before, unit)})`)))
      : h('p', { class: 'muted' }, 'No new e1RM PRs this time. Consistency is what moves them.'),
    h('button', { class: 'btn primary block big', type: 'button', onclick: () => close(true) }, 'Done'),
  ]);
}

async function discard(app, session) {
  if (!(await confirmSheet('Discard workout?', 'Every set in this workout is deleted.', 'Discard'))) return;
  app.dispatch({ type: 'discardSession', sessionId: session.id });
  stopRest();
  app.go('today');
}
