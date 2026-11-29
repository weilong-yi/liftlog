import { insights, isCounted, sessionVolume, weeklySets, WEEKLY_SET_BAND } from '../engine.js';
import { activeSession, live, MUSCLES } from '../model.js';
import { formatNumber, formatVolume, formatWeight } from '../units.js';
import {
  confirmSheet, DAY, fmtDate, fmtDuration, fmtTime, h, stat,
} from './dom.js';

const KIND_LABEL = { warmup: 'W', drop: 'D', failure: 'F' };

export function renderToday(app) {
  const { db } = app;
  const now = new Date();
  const open = activeSession(db);
  const cards = insights(db, now.toISOString());
  const sets = weeklySets(db, new Date(now - 7 * DAY).toISOString(), now.toISOString());
  const recent = live(db.sessions)
    .filter((s) => s.endedAt !== null)
    .sort((a, b) => Date.parse(b.startedAt) - Date.parse(a.startedAt))
    .slice(0, 12);

  return h('div', { class: 'view' },
    h('button', { class: 'btn primary block big start', type: 'button', onclick: () => (open ? app.go('workout') : app.startWorkout()) },
      open ? 'Resume workout' : 'Start workout'),
    cards.length ? h('section', { class: 'insights', 'aria-label': 'Insights' }, cards.map((c) => h('article', { class: `card insight ${c.severity}` },
      h('h3', {}, c.title),
      h('p', {}, c.reason)))) : null,
    h('section', { class: 'card', 'aria-label': 'Sets per muscle' },
      h('h2', {}, 'Sets per muscle ', h('span', { class: 'sub' }, 'last 7 days')),
      volumeBars(sets),
      h('p', { class: 'hint' }, `The shaded band is ${WEEKLY_SET_BAND.min}-${WEEKLY_SET_BAND.max} sets a week. Secondary muscles count half.`)),
    h('h2', { class: 'section-title' }, 'Recent workouts'),
    recent.length
      ? h('ul', { class: 'list recent' }, recent.map((s) => h('li', {}, h('button', { class: 'row-btn', type: 'button', onclick: () => app.go(`session/${s.id}`) },
        h('span', { class: 'row-main' }, h('strong', {}, s.title), h('span', { class: 'muted' }, `${fmtDate(s.startedAt)} · ${s.entries.length} exercises`)),
        h('span', { class: 'row-side' }, formatVolume(sessionVolume(s), db.settings.unit))))))
      : h('p', { class: 'muted empty-note' }, 'No workouts yet. Start one, or import your Hevy history in Settings.'));
}

function volumeBars(sets) {
  const max = Math.max(24, ...Object.values(sets));
  const pct = (v) => `${(v / max) * 100}%`;
  return h('div', { class: 'bars' }, MUSCLES.map((m) => {
    const v = sets[m];
    const zone = v < WEEKLY_SET_BAND.min ? 'under' : v > WEEKLY_SET_BAND.max ? 'over' : 'in';
    return h('div', { class: 'bar-row', 'data-muscle': m },
      h('span', { class: 'bar-label' }, m),
      h('span', { class: 'bar-track', role: 'img', 'aria-label': `${m}: ${formatNumber(v, 1)} sets` },
        h('span', { class: 'bar-band', style: `left:${pct(WEEKLY_SET_BAND.min)};width:${pct(WEEKLY_SET_BAND.max - WEEKLY_SET_BAND.min)}` }),
        h('span', { class: `bar-fill ${zone}`, style: `width:${pct(v)}` })),
      h('span', { class: 'bar-value' }, formatNumber(v, 1)));
  }));
}

export function renderSession(app, id) {
  const { db } = app;
  const unit = db.settings.unit;
  const s = db.sessions[id];
  const back = h('button', { class: 'btn subtle back', type: 'button', onclick: () => app.go('today') }, '‹ Today');
  if (!s || s.deleted) return h('div', { class: 'view' }, back, h('p', { class: 'muted' }, 'This workout was deleted.'));
  const counted = s.entries.flatMap((e) => e.sets.filter(isCounted)).length;

  return h('div', { class: 'view' },
    back,
    h('h1', {}, s.title),
    h('p', { class: 'muted' }, `${fmtDate(s.startedAt)} · ${fmtTime(s.startedAt)}${s.endedAt ? ` · ${fmtDuration(Date.parse(s.endedAt) - Date.parse(s.startedAt))}` : ''}`),
    h('dl', { class: 'card stats' }, stat('Volume', formatVolume(sessionVolume(s), unit)), stat('Work sets', counted), stat('Exercises', s.entries.length)),
    s.entries.map((e) => {
      const ex = db.exercises[e.exerciseId];
      const bodyweight = ex?.equipment === 'bodyweight';
      return h('section', { class: 'card' },
        h('h2', {}, ex?.name ?? 'Unknown exercise'),
        e.note ? h('p', { class: 'muted note' }, e.note) : null,
        h('ol', { class: 'set-list' }, e.sets.map((set) => h('li', { class: set.kind },
          h('span', { class: 'set-kind' }, KIND_LABEL[set.kind] ?? '•'),
          `${set.kg === 0 && bodyweight ? 'BW' : formatWeight(set.kg, unit)} × ${set.reps}`,
          set.rir !== null ? h('span', { class: 'muted' }, ` · RIR ${formatNumber(set.rir, 1)}`) : null))));
    }),
    h('button', {
      class: 'btn block danger',
      type: 'button',
      onclick: async () => {
        if (!(await confirmSheet('Delete this workout?', 'It disappears from history and stats on every synced device.', 'Delete'))) return;
        app.dispatch({ type: 'deleteSession', sessionId: s.id });
        app.go('today');
      },
    }, 'Delete workout'));
}
