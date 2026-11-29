import { MUSCLES, live } from './model.js';
import { formatNumber, formatRate, formatVolume, formatWeight } from './units.js';

/**
 * @typedef {import('./model.js').Db} Db @typedef {import('./model.js').Session} Session
 * @typedef {import('./model.js').Exercise} Exercise @typedef {import('./model.js').LoggedSet} LoggedSet
 * @typedef {import('./model.js').Settings} Settings @typedef {import('./model.js').WeighIn} WeighIn
 * @typedef {{sets: {kg: number, reps: number}[], reason: string, kind: 'increase'|'hold'|'deload'|'first'}} Suggestion
 * @typedef {{severity: 'info'|'warn', title: string, reason: string}} Insight
 * @typedef {{date: string, kg: number, trend: number}} TrendPoint
 */

const DAY = 86_400_000;

// RP Strength's estimate of the productive range of hard sets per muscle per week.
export const WEEKLY_SET_BAND = { min: 10, max: 20 };

const time = Date.parse;
const mean = (xs) => xs.reduce((a, b) => a + b, 0) / xs.length;
const roundTo = (x, step) => Math.round(x / step) * step;
const inRange = (iso, from, to) => {
  const t = time(iso);
  return t >= from && t <= to;
};

/** Working and failure sets are the ones that count toward e1RM, volume and progression. */
export const isWorkKind = (set) => set.kind === 'working' || set.kind === 'failure';
export const isCounted = (set) => set.done && isWorkKind(set);

/** Epley estimate of a one-rep max. Null above 12 reps, where it stops being useful. */
export function e1rm(kg, reps) {
  if (reps < 1 || reps > 12) return null;
  return reps === 1 ? kg : kg * (1 + reps / 30);
}

/** @param {LoggedSet[]} sets */
export function bestE1rm(sets) {
  let best = null;
  for (const s of sets) {
    const v = e1rm(s.kg, s.reps);
    if (v !== null && (best === null || v > best)) best = v;
  }
  return best;
}

const topKg = (sets) => Math.max(...sets.map((s) => s.kg));

/** Finished sessions with counted sets of this exercise, oldest first. @param {string} exerciseId @param {Session[]} sessions */
export function history(exerciseId, sessions) {
  return sessions
    .filter((s) => !s.deleted && s.endedAt !== null)
    .map((session) => ({
      session,
      sets: session.entries.filter((e) => e.exerciseId === exerciseId).flatMap((e) => e.sets.filter(isCounted)),
    }))
    .filter((h) => h.sets.length)
    .sort((a, b) => time(a.session.startedAt) - time(b.session.startedAt));
}

// A stall: three sessions at the same top load where no session beat the first one's best e1RM.
// Requiring the same load keeps the e1RM dip after a weight jump, or after a deload, from reading as a stall.
function findStall(hist) {
  if (hist.length < 3) return null;
  const window = hist.slice(-3).map((h) => ({ best: bestE1rm(h.sets), load: topKg(h.sets) }));
  const [first] = window;
  const stalled = window.every((w) => w.best !== null && w.best > 0 && w.load === first.load && w.best <= first.best);
  return stalled ? first : null;
}

/**
 * Next session's target for one exercise, from the last finished session that contains it.
 * @param {Exercise} exercise @param {Session[]} sessions @param {Settings} settings @returns {Suggestion}
 */
export function suggestNext(exercise, sessions, settings) {
  const p = exercise.progression;
  const w = (kg) => formatWeight(kg, settings.unit);
  const plan = (kg, reps) => Array.from({ length: p.sets }, (_, i) => ({ kg, reps: typeof reps === 'function' ? reps(i) : reps }));
  const baseReps = p.kind === 'double' ? p.repMin : p.reps;
  const hist = history(exercise.id, sessions);

  if (!hist.length) {
    const target = p.kind === 'double' ? `${p.repMin}-${p.repMax} reps` : `${p.reps} reps`;
    return {
      kind: 'first',
      sets: plan(0, baseReps),
      reason: exercise.equipment === 'bodyweight'
        ? `No history yet. Start with bodyweight only and aim for ${target} per set.`
        : `No history yet. Pick a working weight you can lift for ${target} with 2-3 reps to spare.`,
    };
  }

  const last = hist.at(-1).sets;
  const load = topKg(last);
  const inc = exercise.incrementKg;
  const allReached = (reps) => last.every((s) => s.reps >= reps);

  if (p.kind === 'double' && allReached(p.repMax)) {
    const rirs = last.map((s) => s.rir).filter((r) => r !== null);
    const avgRir = rirs.length ? mean(rirs) : null;
    const steps = avgRir !== null && avgRir >= 3 ? 2 : 1;
    const kg = load + steps * inc;
    return {
      kind: 'increase',
      sets: plan(kg, p.repMin),
      reason: steps === 2
        ? `All ${last.length} sets reached ${p.repMax} reps at ${w(load)} with ${formatNumber(avgRir, 1)} reps in reserve on average. Jump two increments to ${w(kg)} and aim for ${p.repMin} reps.`
        : `All ${last.length} sets reached ${p.repMax} reps at ${w(load)}. Move up to ${w(kg)} and aim for ${p.repMin} reps.`,
    };
  }
  if (p.kind === 'linear' && allReached(p.reps)) {
    return {
      kind: 'increase',
      sets: plan(load + inc, p.reps),
      reason: `All ${last.length} sets hit ${p.reps} reps at ${w(load)}. Add ${w(inc)}: ${w(load + inc)} for ${p.sets}×${p.reps}.`,
    };
  }

  const stall = findStall(hist);
  if (stall) {
    const kg = roundTo(0.9 * stall.load, inc);
    const cut = settings.goal === 'cut' ? ' Stalls are expected in a calorie deficit.' : '';
    return {
      kind: 'deload',
      sets: plan(kg, baseReps),
      reason: `Stalled: your best e1RM (${w(stall.best)}) has not improved in 3 sessions at ${w(stall.load)}. Deload to ${w(kg)} (90%) for ${p.sets}×${baseReps} and build back up.${cut}`,
    };
  }

  if (p.kind === 'linear') {
    return { kind: 'hold', sets: plan(load, p.reps), reason: `Not every set hit ${p.reps} reps at ${w(load)}. Stay at ${w(load)} for ${p.sets}×${p.reps}.` };
  }
  if (allReached(p.repMin)) {
    return {
      kind: 'hold',
      sets: plan(load, (i) => Math.min((last[i] ?? last.at(-1)).reps + 1, p.repMax)),
      reason: `Every set reached at least ${p.repMin} reps at ${w(load)}. Stay at ${w(load)} and add a rep to each set, up to ${p.repMax}.`,
    };
  }
  return {
    kind: 'hold',
    sets: plan(load, p.repMin),
    reason: `Some sets fell short of ${p.repMin} reps at ${w(load)}. Stay at ${w(load)} and aim for ${p.repMin} reps on every set.`,
  };
}

/** Hacker's Diet smoothing: T = T_prev + 0.1 * (W - T_prev), seeded with the first weigh-in. @param {Record<string, WeighIn>} weighIns @returns {TrendPoint[]} */
export function trend(weighIns) {
  let t = null;
  return Object.entries(weighIns)
    .filter(([, w]) => !w.deleted)
    .sort(([a], [b]) => (a < b ? -1 : 1))
    .map(([date, w]) => {
      t = t === null ? w.kg : t + 0.1 * (w.kg - t);
      return { date, kg: w.kg, trend: t };
    });
}

const dayNumber = (date) => time(`${date}T00:00:00Z`) / DAY;

/** Least-squares slope of the trend over the last 14 days, in kg/week. @param {TrendPoint[]} points */
export function weeklyRate(points) {
  if (points.length < 2) return null;
  const end = dayNumber(points.at(-1).date);
  const window = points.filter((p) => end - dayNumber(p.date) < 14);
  const xs = window.map((p) => dayNumber(p.date));
  if (window.length < 2 || end - xs[0] < 7) return null;
  const ys = window.map((p) => p.trend);
  const mx = mean(xs);
  const my = mean(ys);
  let num = 0;
  let den = 0;
  xs.forEach((x, i) => {
    num += (x - mx) * (ys[i] - my);
    den += (x - mx) ** 2;
  });
  return (num / den) * 7;
}

/** Counted sets per muscle for sessions started in [from, to]: 1 per primary muscle, 0.5 per secondary. @param {Db} db */
export function weeklySets(db, fromISO, toISO) {
  const from = time(fromISO);
  const to = time(toISO);
  const out = Object.fromEntries(MUSCLES.map((m) => [m, 0]));
  for (const s of live(db.sessions)) {
    if (!inRange(s.startedAt, from, to)) continue;
    for (const e of s.entries) {
      const ex = db.exercises[e.exerciseId];
      if (!ex) continue;
      const n = e.sets.filter(isCounted).length;
      for (const m of ex.primary) out[m] += n;
      for (const m of ex.secondary) out[m] += n / 2;
    }
  }
  return out;
}

/** Σ kg·reps over counted sets. @param {Session} session */
export const sessionVolume = (session) => session.entries
  .flatMap((e) => e.sets.filter(isCounted))
  .reduce((sum, s) => sum + s.kg * s.reps, 0);

const volumeBetween = (sessions, from, to) => sessions
  .filter((s) => inRange(s.startedAt, from, to))
  .reduce((sum, s) => sum + sessionVolume(s), 0);

/** @param {Db} db @param {string} todayISO @returns {Insight[]} */
export function insights(db, todayISO) {
  const now = time(todayISO);
  const sessions = live(db.sessions);
  const { unit, goal } = db.settings;
  const out = [];

  const recent = new Set(sessions
    .filter((s) => inRange(s.startedAt, now - 28 * DAY, now))
    .flatMap((s) => s.entries.map((e) => e.exerciseId)));
  const stalled = [...recent]
    .map((id) => db.exercises[id])
    .filter((ex) => ex && !ex.deleted)
    .map((ex) => ({ ex, next: suggestNext(ex, sessions, db.settings) }))
    .filter(({ next }) => next.kind === 'deload')
    .sort((a, b) => a.ex.name.localeCompare(b.ex.name));
  for (const { ex, next } of stalled) out.push({ severity: 'warn', title: `${ex.name} has stalled`, reason: next.reason });

  if (sessions.filter((s) => inRange(s.startedAt, now - 7 * DAY, now)).length >= 2) {
    const sets = weeklySets(db, new Date(now - 7 * DAY).toISOString(), todayISO);
    const list = (muscles) => muscles.map((m) => `${m} ${formatNumber(sets[m], 1)}`).join(', ');
    const low = MUSCLES.filter((m) => sets[m] < WEEKLY_SET_BAND.min);
    const high = MUSCLES.filter((m) => sets[m] > WEEKLY_SET_BAND.max);
    if (low.length) {
      out.push({ severity: 'info', title: 'Low weekly volume', reason: `Under ${WEEKLY_SET_BAND.min} sets in the last 7 days: ${list(low)}. Add sets for the muscles you want to grow.` });
    }
    if (high.length) {
      out.push({ severity: 'warn', title: 'High weekly volume', reason: `Over ${WEEKLY_SET_BAND.max} sets in the last 7 days: ${list(high)}. Extra sets past this point mostly add fatigue.` });
    }
  }

  const points = trend(db.weighIns);
  const rate = weeklyRate(points);
  if (rate !== null) {
    const pct = (rate / points.at(-1).trend) * 100;
    const r = `${formatRate(rate, unit)} (${pct > 0 ? '+' : ''}${formatNumber(pct)}% of bodyweight)`;
    if (goal === 'cut' && rate > 0) {
      out.push({ severity: 'warn', title: 'Weight is trending up on a cut', reason: `Your trend is rising ${r}. Eat a little less or move a little more to get it falling.` });
    } else if (goal === 'cut' && pct < -1) {
      out.push({ severity: 'warn', title: 'Losing weight fast', reason: `Your trend is falling ${r}, faster than 1% of bodyweight per week. A slower cut protects muscle and strength.` });
    } else if (goal === 'bulk' && pct > 0.5) {
      out.push({ severity: 'warn', title: 'Gaining weight fast', reason: `Your trend is rising ${r}, faster than 0.5% of bodyweight per week. Past that rate, most of the extra gain is fat.` });
    }
  }

  const lastWeek = volumeBetween(sessions, now - 7 * DAY, now);
  const priorWeekly = volumeBetween(sessions, now - 35 * DAY, now - 7 * DAY - 1) / 4;
  if (stalled.length >= 3) {
    out.push({ severity: 'warn', title: 'Consider a deload week', reason: `${stalled.length} lifts have stalled (${stalled.map((s) => s.ex.name).join(', ')}). A lighter week with fewer sets at about 90% of your usual loads often restarts progress.` });
  } else if (priorWeekly > 0 && lastWeek > 1.5 * priorWeekly) {
    out.push({ severity: 'warn', title: 'Consider a deload week', reason: `Volume load in the last 7 days (${formatVolume(lastWeek, unit)}) is more than 1.5× your weekly average over the 28 days before (${formatVolume(priorWeekly, unit)}). Plan a lighter week soon.` });
  }

  if (sessions.length) {
    const days = Math.floor((now - Math.max(...sessions.map((s) => time(s.startedAt)))) / DAY);
    if (days >= 7) {
      out.push({ severity: 'info', title: `No workout in ${days} days`, reason: `Your last session was ${days} days ago. A short session today keeps the habit going.` });
    }
  }
  return out;
}

/**
 * Best e1RM and heaviest counted set for an exercise.
 * @param {string} exerciseId @param {Session[]} sessions
 * @returns {{e1rm: {value: number, kg: number, reps: number, date: string}|null, heaviest: {kg: number, reps: number, date: string}|null}}
 */
export function prs(exerciseId, sessions) {
  let best = null;
  let heaviest = null;
  for (const s of sessions) {
    if (s.deleted) continue;
    for (const e of s.entries) {
      if (e.exerciseId !== exerciseId) continue;
      for (const set of e.sets.filter(isCounted)) {
        const value = e1rm(set.kg, set.reps);
        if (value !== null && (!best || value > best.value)) best = { value, kg: set.kg, reps: set.reps, date: s.startedAt };
        if (!heaviest || set.kg > heaviest.kg) heaviest = { kg: set.kg, reps: set.reps, date: s.startedAt };
      }
    }
  }
  return { e1rm: best, heaviest };
}

/** Would this set beat the best e1RM in `sessions`? False when there is no earlier best to beat. */
export function isE1rmPr(set, exerciseId, sessions) {
  if (!isWorkKind(set)) return false;
  const value = e1rm(set.kg, set.reps);
  const best = prs(exerciseId, sessions).e1rm;
  return value !== null && best !== null && value > best.value;
}
