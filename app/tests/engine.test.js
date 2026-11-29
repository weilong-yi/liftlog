import {
  e1rm, insights, isE1rmPr, prs, suggestNext, trend, weeklyRate, weeklySets,
} from '../js/engine.js';
import { exportDb, hevyToDb, parseCsv, parseDb } from '../js/io.js';
import { activeSession, DataError, emptyDb, EPOCH, live } from '../js/model.js';
import { SEED } from '../js/seed.js';
import { reduce } from '../js/store.js';
import { merge, sync, SyncError } from '../js/sync.js';

export const tests = [];
const test = (name, fn) => tests.push({ name, fn });

const stable = (v) => {
  if (Array.isArray(v)) return `[${v.map(stable).join(',')}]`;
  if (v && typeof v === 'object') {
    return `{${Object.keys(v).filter((k) => v[k] !== undefined).sort().map((k) => `${JSON.stringify(k)}:${stable(v[k])}`).join(',')}}`;
  }
  return JSON.stringify(v);
};
const assert = {
  equal(actual, expected, msg = 'equal') {
    if (!Object.is(actual, expected)) throw new Error(`${msg}: expected ${stable(expected)}, got ${stable(actual)}`);
  },
  deepEqual(actual, expected, msg = 'deepEqual') {
    if (stable(actual) !== stable(expected)) throw new Error(`${msg}:\n expected ${stable(expected)}\n got      ${stable(actual)}`);
  },
  close(actual, expected, msg = 'close', eps = 1e-9) {
    if (typeof actual !== 'number' || Math.abs(actual - expected) > eps) throw new Error(`${msg}: expected ${expected}, got ${actual}`);
  },
  ok(value, msg = 'ok') {
    if (!value) throw new Error(`${msg}: got ${stable(value)}`);
  },
  throws(fn, ErrorType, msg = 'throws') {
    try {
      fn();
    } catch (e) {
      if (e instanceof ErrorType) return e;
      throw new Error(`${msg}: expected ${ErrorType.name}, got ${e}`);
    }
    throw new Error(`${msg}: did not throw`);
  },
  async rejects(promise, check, msg = 'rejects') {
    try {
      await promise;
    } catch (e) {
      if (check(e)) return e;
      throw new Error(`${msg}: unexpected error ${e}`);
    }
    throw new Error(`${msg}: did not reject`);
  },
};

const deepFreeze = (v) => {
  if (v && typeof v === 'object') {
    Object.values(v).forEach(deepFreeze);
    Object.freeze(v);
  }
  return v;
};

/** ISO time `days` after 2026-11-01T10:00Z, plus optional minutes. */
const at = (days, minutes = 0) => new Date(Date.UTC(2026, 10, 1, 10, minutes) + days * 86_400_000).toISOString();

const run = (db, ...actions) => actions.reduce((d, a) => reduce(d, a), db);

// ---------------------------------------------------------------- store

test('store: startSession opens one session; a second start returns the same db', () => {
  const db1 = reduce(emptyDb(), { type: 'startSession', now: at(0), id: 's1', title: 'Push' });
  assert.equal(activeSession(db1).id, 's1');
  const db2 = reduce(db1, { type: 'startSession', now: at(0, 5), id: 's2', title: 'Again' });
  assert.equal(db2, db1, 'same db object');
  assert.equal(Object.keys(db2.sessions).length, 1);
});

test('store: after finishing, a new session can start and becomes the active one', () => {
  const db = run(emptyDb(),
    { type: 'startSession', now: at(0), id: 's1', title: 'A' },
    { type: 'finishSession', now: at(0, 60), sessionId: 's1' },
    { type: 'startSession', now: at(1), id: 's2', title: 'B' });
  assert.equal(db.sessions.s1.endedAt, at(0, 60));
  assert.equal(activeSession(db).id, 's2');
  assert.equal(live(db.sessions).filter((s) => s.endedAt === null).length, 1);
});

test('store: discard leaves a tombstone, frees the active slot, and views filter it out', () => {
  const db = run(emptyDb(),
    { type: 'startSession', now: at(0), id: 's1', title: 'A' },
    { type: 'discardSession', now: at(0, 3), sessionId: 's1' });
  assert.equal(db.sessions.s1.deleted, true, 'record kept as tombstone');
  assert.equal(db.sessions.s1.updatedAt, at(0, 3));
  assert.equal(activeSession(db), null);
  assert.equal(live(db.sessions).length, 0);
  const next = reduce(db, { type: 'startSession', now: at(0, 4), id: 's2', title: 'B' });
  assert.equal(activeSession(next).id, 's2');
});

test('store: discardSession ignores a finished session; deleteSession tombstones it', () => {
  const done = run(emptyDb(),
    { type: 'startSession', now: at(0), id: 's1', title: 'A' },
    { type: 'finishSession', now: at(0, 50), sessionId: 's1' });
  assert.equal(reduce(done, { type: 'discardSession', now: at(1), sessionId: 's1' }), done);
  const del = reduce(done, { type: 'deleteSession', now: at(1), sessionId: 's1' });
  assert.equal(del.sessions.s1.deleted, true);
  assert.equal(del.sessions.s1.updatedAt, at(1));
});

test('store: set edits stamp the session, and finishing drops sets not marked done', () => {
  const set = { kind: 'working', kg: 60, reps: 10, rir: null, done: false };
  let db = run(emptyDb(),
    { type: 'startSession', now: at(0), id: 's1', title: 'A' },
    { type: 'addEntry', now: at(0, 1), sessionId: 's1', exerciseId: 'bench', sets: [set, set, set] },
    { type: 'addEntry', now: at(0, 2), sessionId: 's1', exerciseId: 'curl', sets: [set] },
    { type: 'updateSet', now: at(0, 3), sessionId: 's1', entryIndex: 0, setIndex: 0, patch: { done: true, reps: 12 } },
    { type: 'addSet', now: at(0, 4), sessionId: 's1', entryIndex: 0 });
  assert.equal(db.sessions.s1.updatedAt, at(0, 4));
  assert.equal(db.sessions.s1.entries[0].sets.length, 4);
  assert.deepEqual(db.sessions.s1.entries[0].sets[3], set, 'added set copies the last set, not done');
  db = run(db,
    { type: 'removeSet', now: at(0, 5), sessionId: 's1', entryIndex: 0, setIndex: 1 },
    { type: 'finishSession', now: at(0, 6), sessionId: 's1' });
  const s = db.sessions.s1;
  assert.equal(s.endedAt, at(0, 6));
  assert.equal(s.entries.length, 1, 'entry with no done sets is dropped');
  assert.deepEqual(s.entries[0].sets, [{ ...set, done: true, reps: 12 }]);
});

test('store: logWeight on an existing date overwrites it; removeWeight leaves a tombstone', () => {
  const db = run(emptyDb(),
    { type: 'logWeight', now: at(0), date: '2026-11-01', kg: 80 },
    { type: 'logWeight', now: at(0, 1), date: '2026-11-01', kg: 79.6 });
  assert.deepEqual(db.weighIns, { '2026-11-01': { kg: 79.6, updatedAt: at(0, 1), deleted: false } });
  const gone = reduce(db, { type: 'removeWeight', now: at(1), date: '2026-11-01' });
  assert.deepEqual(gone.weighIns['2026-11-01'], { kg: 79.6, updatedAt: at(1), deleted: true });
});

test('store: upsertExercise and updateSettings stamp updatedAt', () => {
  const ex = { id: 'x', name: 'X', aliases: [], equipment: 'other', primary: [], secondary: [], incrementKg: 2.5,
    progression: { kind: 'linear', sets: 3, reps: 5 }, updatedAt: at(0), deleted: false };
  const db = run(emptyDb(),
    { type: 'upsertExercise', now: at(2), exercise: ex },
    { type: 'updateSettings', now: at(3), patch: { unit: 'lb', goal: 'cut' } });
  assert.equal(db.exercises.x.updatedAt, at(2));
  assert.deepEqual(db.settings, { unit: 'lb', goal: 'cut', bodyweightKg: null, updatedAt: at(3) });
});

test('store: reduce never mutates its input', () => {
  const set = { kind: 'working', kg: 60, reps: 10, rir: null, done: false };
  let db = run(emptyDb(),
    { type: 'startSession', now: at(0), id: 's1', title: 'A' },
    { type: 'addEntry', now: at(0, 1), sessionId: 's1', exerciseId: 'bench', sets: [set] },
    { type: 'logWeight', now: at(0), date: '2026-11-01', kg: 80 });
  deepFreeze(db);
  db = run(db,
    { type: 'updateSet', now: at(0, 2), sessionId: 's1', entryIndex: 0, setIndex: 0, patch: { done: true } },
    { type: 'addSet', now: at(0, 3), sessionId: 's1', entryIndex: 0 },
    { type: 'removeSet', now: at(0, 4), sessionId: 's1', entryIndex: 0, setIndex: 1 },
    { type: 'removeEntry', now: at(0, 4), sessionId: 's1', entryIndex: 0 },
    { type: 'finishSession', now: at(0, 5), sessionId: 's1' },
    { type: 'deleteSession', now: at(0, 6), sessionId: 's1' },
    { type: 'removeWeight', now: at(0, 7), date: '2026-11-01' },
    { type: 'updateSettings', now: at(0, 8), patch: { goal: 'bulk' } });
  assert.equal(db.settings.goal, 'bulk');
});

// ---------------------------------------------------------------- engine

const exercise = (id, over = {}) => ({
  id, name: id, aliases: [], equipment: 'barbell', primary: ['chest'], secondary: ['triceps', 'shoulders'],
  incrementKg: 2.5, progression: { kind: 'double', sets: 3, repMin: 8, repMax: 12 }, updatedAt: EPOCH, deleted: false, ...over,
});
const BIG = { kind: 'double', sets: 3, repMin: 5, repMax: 8 };
const LINEAR = { kind: 'linear', sets: 3, reps: 5 };
const W = (kg, reps, rir = null) => ({ kind: 'working', kg, reps, rir, done: true });
const set = (kind, kg, reps, done = true) => ({ kind, kg, reps, rir: null, done });
/** A finished session on day `day` with entries given as [exerciseId, sets]. */
const session = (id, day, entries, over = {}) => ({
  id, startedAt: at(day), endedAt: at(day, 60), title: id, updatedAt: at(day, 60), deleted: false,
  entries: entries.map(([exerciseId, sets]) => ({ exerciseId, sets, note: '' })), ...over,
});
const settings = (over = {}) => ({ unit: 'kg', goal: 'maintain', bodyweightKg: null, updatedAt: EPOCH, ...over });
const reps = (n, kg, r) => Array.from({ length: n }, () => W(kg, r));

test('e1rm: Epley kg*(1+reps/30), kg itself for a single, null above 12 reps', () => {
  assert.close(e1rm(100, 5), 100 * (1 + 5 / 30));
  assert.close(e1rm(60, 12), 84);
  assert.equal(e1rm(100, 1), 100);
  assert.equal(e1rm(100, 13), null);
  assert.equal(e1rm(100, 0), null);
});

test('suggestNext double: every set at repMax adds one increment and targets repMin', () => {
  const bench = exercise('bench');
  const sessions = [
    session('old', 0, [['bench', reps(3, 50, 8)]]),
    session('last', 3, [['bench', [set('warmup', 40, 5), ...reps(3, 60, 12)]]]),
    session('open', 5, [['bench', reps(3, 60, 4)]], { endedAt: null }),
    session('gone', 6, [['bench', reps(3, 60, 4)]], { deleted: true }),
  ];
  const s = suggestNext(bench, sessions, settings());
  assert.equal(s.kind, 'increase');
  assert.deepEqual(s.sets, [{ kg: 62.5, reps: 8 }, { kg: 62.5, reps: 8 }, { kg: 62.5, reps: 8 }]);
  assert.ok(s.reason.length > 0, 'has a reason');
});

test('suggestNext double: average RIR of 3 or more adds two increments', () => {
  const bench = exercise('bench');
  const easy = suggestNext(bench, [session('a', 0, [['bench', [W(60, 12, 3), W(60, 12, 3), W(60, 12, 4)]]])], settings());
  assert.equal(easy.kind, 'increase');
  assert.equal(easy.sets[0].kg, 65);
  const exactly = suggestNext(bench, [session('a', 0, [['bench', [W(60, 12, 3), W(60, 12, 3), W(60, 12, 3)]]])], settings());
  assert.equal(exactly.sets[0].kg, 65, 'an average of exactly 3 counts');
  const hard = suggestNext(bench, [session('a', 0, [['bench', [W(60, 12, 3), W(60, 12, 2), W(60, 12, 3)]]])], settings());
  assert.equal(hard.sets[0].kg, 62.5, 'average 2.67 stays at one increment');
});

test('suggestNext double: all sets at or above repMin hold the load and add a rep, capped at repMax', () => {
  const bench = exercise('bench');
  const s = suggestNext(bench, [session('a', 0, [['bench', [W(60, 10), W(60, 9), W(60, 8)]]])], settings());
  assert.equal(s.kind, 'hold');
  assert.deepEqual(s.sets, [{ kg: 60, reps: 11 }, { kg: 60, reps: 10 }, { kg: 60, reps: 9 }]);
  const capped = suggestNext(bench, [session('a', 0, [['bench', [W(60, 12), W(60, 12), W(60, 10)]]])], settings());
  assert.deepEqual(capped.sets.map((x) => x.reps), [12, 12, 11]);
});

test('suggestNext double: a set below repMin holds the load and targets repMin', () => {
  const s = suggestNext(exercise('bench'), [session('a', 0, [['bench', [W(60, 9), W(60, 8), W(60, 7)]]])], settings());
  assert.equal(s.kind, 'hold');
  assert.deepEqual(s.sets, [{ kg: 60, reps: 8 }, { kg: 60, reps: 8 }, { kg: 60, reps: 8 }]);
});

test('suggestNext linear: all target reps adds one increment, otherwise holds', () => {
  const squat = exercise('squat', { progression: LINEAR });
  const up = suggestNext(squat, [session('a', 0, [['squat', reps(3, 100, 5)]])], settings());
  assert.equal(up.kind, 'increase');
  assert.deepEqual(up.sets, [{ kg: 102.5, reps: 5 }, { kg: 102.5, reps: 5 }, { kg: 102.5, reps: 5 }]);
  const hold = suggestNext(squat, [session('a', 0, [['squat', [W(100, 5), W(100, 5), W(100, 4)]]])], settings());
  assert.equal(hold.kind, 'hold');
  assert.deepEqual(hold.sets, [{ kg: 100, reps: 5 }, { kg: 100, reps: 5 }, { kg: 100, reps: 5 }]);
});

test('suggestNext: no e1RM gain over 3 sessions deloads to 90% rounded to the increment', () => {
  const squat = exercise('squat', { progression: LINEAR });
  const missed = [W(100, 5), W(100, 5), W(100, 4)];
  const sessions = [session('a', 0, [['squat', missed]]), session('b', 3, [['squat', missed]]), session('c', 6, [['squat', missed]])];
  const s = suggestNext(squat, sessions, settings());
  assert.equal(s.kind, 'deload');
  assert.deepEqual(s.sets, [{ kg: 90, reps: 5 }, { kg: 90, reps: 5 }, { kg: 90, reps: 5 }]);
  assert.ok(/stall/i.test(s.reason), 'reason names the stall');
  assert.ok(!/calorie deficit/.test(s.reason), 'no cut wording on maintain');

  const bench = exercise('bench', { progression: BIG });
  const flat = [W(80, 8), W(80, 8), W(80, 7)];
  const b = suggestNext(bench, [session('a', 0, [['bench', flat]]), session('b', 3, [['bench', flat]]), session('c', 6, [['bench', flat]])], settings());
  assert.equal(b.kind, 'deload');
  assert.equal(b.sets[0].kg, 72.5, '72 kg rounds to the 2.5 kg increment');
  assert.equal(b.sets[0].reps, 5);
});

test('suggestNext: on a cut the stall reason says stalls are expected in a calorie deficit', () => {
  const squat = exercise('squat', { progression: LINEAR });
  const missed = [W(100, 5), W(100, 5), W(100, 4)];
  const s = suggestNext(squat, [0, 3, 6].map((d) => session(`s${d}`, d, [['squat', missed]])), settings({ goal: 'cut' }));
  assert.equal(s.kind, 'deload');
  assert.ok(/calorie deficit/.test(s.reason));
});

test('suggestNext: rising e1RM, a load jump, or a deload is not a stall', () => {
  const bench = exercise('bench');
  const rising = [session('a', 0, [['bench', reps(3, 60, 8)]]), session('b', 3, [['bench', reps(3, 60, 9)]]), session('c', 6, [['bench', reps(3, 60, 10)]])];
  assert.equal(suggestNext(bench, rising, settings()).kind, 'hold');
  const jumped = [session('a', 0, [['bench', reps(3, 60, 12)]]), session('b', 3, [['bench', reps(3, 62.5, 8)]]), session('c', 6, [['bench', reps(3, 62.5, 8)]])];
  const j = suggestNext(bench, jumped, settings());
  assert.equal(j.kind, 'hold');
  assert.deepEqual(j.sets.map((x) => x.reps), [9, 9, 9]);
  const big = exercise('big', { progression: BIG });
  const flat = [W(80, 8), W(80, 8), W(80, 7)];
  const deloaded = [session('a', 0, [['big', flat]]), session('b', 3, [['big', flat]]), session('c', 6, [['big', [W(72.5, 8), W(72.5, 8), W(72.5, 7)]]])];
  assert.equal(suggestNext(big, deloaded, settings()).kind, 'hold');
});

test('suggestNext: no history returns first with a reason asking for a working weight', () => {
  const s = suggestNext(exercise('bench'), [session('a', 0, [['other', reps(3, 60, 10)]])], settings());
  assert.equal(s.kind, 'first');
  assert.equal(s.sets.length, 3);
  assert.ok(/working weight/.test(s.reason));
});

test('suggestNext bodyweight: the load is added weight', () => {
  const pull = exercise('pull', { equipment: 'bodyweight', primary: ['back'], secondary: ['biceps'] });
  const up = suggestNext(pull, [session('a', 0, [['pull', reps(3, 0, 12)]])], settings());
  assert.equal(up.kind, 'increase');
  assert.equal(up.sets[0].kg, 2.5);
  const flat = [0, 3, 6].map((d) => session(`s${d}`, d, [['pull', reps(3, 0, 10)]]));
  assert.equal(suggestNext(pull, flat, settings()).kind, 'hold', 'no deload from zero added weight');
});

test('trend: Hacker\'s Diet smoothing seeded with the first weigh-in, skipping tombstones', () => {
  const w = (kg, deleted = false) => ({ kg, updatedAt: EPOCH, deleted });
  const pts = trend({ '2026-11-04': w(79), '2026-11-01': w(80), '2026-11-03': w(90, true), '2026-11-02': w(81) });
  assert.deepEqual(pts.map((p) => p.date), ['2026-11-01', '2026-11-02', '2026-11-04']);
  assert.close(pts[0].trend, 80);
  assert.close(pts[1].trend, 80 + 0.1 * (81 - 80));
  assert.close(pts[2].trend, 80.1 + 0.1 * (79 - 80.1));
});

test('weeklyRate: least-squares slope of the last 14 days of trend, per week', () => {
  // x = days [0, 7, 10], y = [80, 79, 79.2]: Sxy = -4.8, Sxx = 474/9, slope*7 = -4.8*9*7/474.
  const pts = [
    { date: '2026-10-01', kg: 95, trend: 95 },
    { date: '2026-11-01', kg: 80, trend: 80 },
    { date: '2026-11-08', kg: 79, trend: 79 },
    { date: '2026-11-11', kg: 79.2, trend: 79.2 },
  ];
  assert.close(weeklyRate(pts), (-4.8 * 9 * 7) / 474, 'old point ignored', 1e-9);
  assert.equal(weeklyRate(pts.slice(-1)), null, 'one point');
  assert.equal(weeklyRate([{ date: '2026-11-01', kg: 80, trend: 80 }, { date: '2026-11-07', kg: 79, trend: 79 }]), null, 'span of 6 days');
  assert.close(weeklyRate([{ date: '2026-11-01', kg: 80, trend: 80 }, { date: '2026-11-08', kg: 79.3, trend: 79.3 }]), -0.7);
});

test('weeklySets: counted sets give 1 per primary muscle and 0.5 per secondary, inside the window', () => {
  const db = {
    ...emptyDb({ bench: exercise('bench') }),
    sessions: {
      in: session('in', 2, [['bench', [set('warmup', 40, 10), W(60, 10), W(60, 10), W(60, 9), set('failure', 60, 6), set('drop', 40, 12)]]]),
      open: session('open', 3, [['bench', [W(60, 10), set('working', 60, 10, false)]]], { endedAt: null }),
      out: session('out', 9, [['bench', reps(5, 60, 10)]]),
      gone: session('gone', 4, [['bench', reps(5, 60, 10)]], { deleted: true }),
    },
  };
  const sets = weeklySets(db, at(0), at(7));
  assert.equal(sets.chest, 5, '3 working + 1 failure + 1 done in the open session');
  assert.equal(sets.triceps, 2.5);
  assert.equal(sets.shoulders, 2.5);
  assert.equal(sets.back, 0);
  assert.equal(Object.keys(sets).length, 10, 'every muscle present');
});

const dbOf = ({ exercises = {}, sessions = [], weighIns = {}, settings: s = {} }) => ({
  ...emptyDb(exercises), sessions: Object.fromEntries(sessions.map((x) => [x.id, x])), weighIns, settings: settings(s),
});
const titles = (list) => list.map((i) => i.title);
const TODAY = at(30);

test('insights: a stalled lift warns, an improving one does not', () => {
  const ex = { bench: exercise('Bench', { id: 'bench', progression: BIG }) };
  const flat = [W(80, 8), W(80, 8), W(80, 7)];
  const stalled = insights(dbOf({ exercises: ex, sessions: [20, 24, 28].map((d) => session(`s${d}`, d, [['bench', flat]])) }), TODAY);
  const card = stalled.find((i) => i.title === 'Bench has stalled');
  assert.ok(card, 'stall insight present');
  assert.equal(card.severity, 'warn');
  const rising = [20, 24, 28].map((d, i) => session(`s${d}`, d, [['bench', reps(3, 80, 5 + i)]]));
  assert.ok(!titles(insights(dbOf({ exercises: ex, sessions: rising }), TODAY)).includes('Bench has stalled'));
  const old = [0, 1, 2].map((d) => session(`s${d}`, d - 10, [['bench', flat]]));
  assert.ok(!titles(insights(dbOf({ exercises: ex, sessions: old }), TODAY)).includes('Bench has stalled'), 'not trained in 28 days');
});

test('insights: muscles under 10 or over 20 sets need 2+ sessions in the last 7 days', () => {
  const ex = { bench: exercise('bench') };
  const two = dbOf({ exercises: ex, sessions: [session('a', 26, [['bench', reps(2, 60, 10)]]), session('b', 28, [['bench', reps(2, 60, 10)]])] });
  const low = insights(two, TODAY).find((i) => i.title === 'Low weekly volume');
  assert.ok(low && /chest 4/.test(low.reason), 'chest has 4 sets');
  const one = dbOf({ exercises: ex, sessions: [session('a', 28, [['bench', reps(2, 60, 10)]])] });
  assert.ok(!titles(insights(one, TODAY)).some((t) => /weekly volume/.test(t)), 'one session is not enough');
  const lots = dbOf({ exercises: ex, sessions: [session('a', 26, [['bench', reps(11, 60, 10)]]), session('b', 28, [['bench', reps(11, 60, 10)]])] });
  const list = insights(lots, TODAY);
  const high = list.find((i) => i.title === 'High weekly volume');
  assert.ok(high && /chest 22/.test(high.reason), 'chest 22 is over 20');
  assert.ok(!/chest/.test(list.find((i) => i.title === 'Low weekly volume').reason), 'chest is not low');
});

/** 40 daily weigh-ins ending on TODAY's date, changing by `perDay` kg. */
const weighIns = (perDay) => Object.fromEntries(Array.from({ length: 40 }, (_, i) => [
  at(30 - 39 + i).slice(0, 10), { kg: 80 + perDay * i, updatedAt: EPOCH, deleted: false },
]));

test('insights: weight rate that does not match the goal', () => {
  const has = (goal, perDay, title) => titles(insights(dbOf({ weighIns: weighIns(perDay), settings: { goal } }), TODAY)).includes(title);
  assert.ok(has('cut', 0.03, 'Weight is trending up on a cut'));
  assert.ok(!has('maintain', 0.03, 'Weight is trending up on a cut'));
  assert.ok(has('cut', -0.15, 'Losing weight fast'), '-1.05 kg/week is about -1.4%');
  assert.ok(!has('cut', -0.05, 'Losing weight fast'), '-0.35 kg/week is about -0.45%');
  assert.ok(has('bulk', 0.15, 'Gaining weight fast'), '+1.05 kg/week is about +1.2%');
  assert.ok(!has('bulk', 0.03, 'Gaining weight fast'), '+0.21 kg/week is about +0.25%');
});

test('insights: deload week when 3 or more lifts stall', () => {
  const flat = [W(80, 8), W(80, 8), W(80, 7)];
  const lifts = ['a', 'b', 'c'];
  const exercises = Object.fromEntries(lifts.map((id) => [id, exercise(id, { progression: BIG })]));
  const sessions = (ids) => [0, 4, 8, 12, 16, 20, 24, 28].map((d) => session(`s${d}`, d, ids.map((id) => [id, flat])));
  assert.ok(titles(insights(dbOf({ exercises, sessions: sessions(lifts) }), TODAY)).includes('Consider a deload week'));
  assert.ok(!titles(insights(dbOf({ exercises, sessions: sessions(['a', 'b']) }), TODAY)).includes('Consider a deload week'));
});

test('insights: deload week when last 7 days of volume load exceed 1.5x the prior 28-day weekly average', () => {
  const exercises = { bench: exercise('bench') };
  const prior = [2, 9, 16, 22].map((d, i) => session(`p${d}`, d, [['bench', reps(3, 60 + i * 2.5, 10)]]));
  const spike = dbOf({ exercises, sessions: [...prior, session('now', 28, [['bench', reps(8, 70, 10)]])] });
  assert.ok(titles(insights(spike, TODAY)).includes('Consider a deload week'), '5600 vs about 1980 a week');
  const steady = dbOf({ exercises, sessions: [...prior, session('now', 28, [['bench', reps(3, 70, 10)]])] });
  assert.ok(!titles(insights(steady, TODAY)).includes('Consider a deload week'), '2100 vs about 1980 a week');
});

test('insights: no session in 7 or more days', () => {
  const exercises = { bench: exercise('bench') };
  const eight = insights(dbOf({ exercises, sessions: [session('a', 22, [['bench', reps(3, 60, 10)]])] }), TODAY);
  assert.ok(titles(eight).includes('No workout in 8 days'));
  const six = insights(dbOf({ exercises, sessions: [session('a', 24, [['bench', reps(3, 60, 10)]])] }), TODAY);
  assert.ok(!titles(six).some((t) => t.startsWith('No workout')));
});

test('prs: best e1RM and heaviest counted set; isE1rmPr compares against that best', () => {
  const sessions = [
    session('a', 0, [['bench', [W(100, 5), W(110, 1), set('warmup', 120, 1)]]]),
    session('b', 3, [['bench', [W(90, 10)]]]),
    session('c', 6, [['bench', [W(130, 1)]]], { deleted: true }),
  ];
  const p = prs('bench', sessions);
  assert.close(p.e1rm.value, 120, '90 x 10 = 120');
  assert.equal(p.e1rm.date, at(3));
  assert.equal(p.heaviest.kg, 110, 'warmups and deleted sessions do not count');
  assert.ok(isE1rmPr(W(95, 10), 'bench', sessions), '126.7 beats 120');
  assert.ok(!isE1rmPr(W(90, 10), 'bench', sessions), 'a tie is not a PR');
  assert.ok(!isE1rmPr(set('warmup', 200, 5), 'bench', sessions), 'warmups never PR');
  assert.ok(!isE1rmPr(W(50, 5), 'squat', sessions), 'no earlier best');
});

// ---------------------------------------------------------------- merge

const wi = (kg, updatedAt, deleted = false) => ({ kg, updatedAt, deleted });
const withRecords = ({ sessions = {}, weighIns = {}, exercises = {}, settings: s } = {}) => ({
  ...emptyDb(exercises), sessions, weighIns, ...(s && { settings: s }),
});

test('merge: last writer wins per record, in either order', () => {
  const a = withRecords({ weighIns: { '2026-11-01': wi(80, at(1)), '2026-11-02': wi(70, at(1)) }, settings: settings({ unit: 'lb', updatedAt: at(5) }) });
  const b = withRecords({ weighIns: { '2026-11-01': wi(81, at(2)), '2026-11-03': wi(60, at(1)) }, settings: settings({ goal: 'cut', updatedAt: at(4) }) });
  const expected = withRecords({ weighIns: { '2026-11-01': wi(81, at(2)), '2026-11-02': wi(70, at(1)), '2026-11-03': wi(60, at(1)) }, settings: settings({ unit: 'lb', updatedAt: at(5) }) });
  assert.deepEqual(merge(a, b), expected);
  assert.deepEqual(merge(b, a), expected);
});

test('merge: a tombstone beats an older edit, and a later edit revives the record', () => {
  const edit = withRecords({ weighIns: { '2026-11-01': wi(80, at(1)) } });
  const del = withRecords({ weighIns: { '2026-11-01': wi(80, at(2), true) } });
  assert.equal(merge(edit, del).weighIns['2026-11-01'].deleted, true);
  assert.equal(merge(del, edit).weighIns['2026-11-01'].deleted, true);
  const revive = withRecords({ weighIns: { '2026-11-01': wi(79, at(3)) } });
  assert.deepEqual(merge(del, revive).weighIns['2026-11-01'], wi(79, at(3)));
  assert.deepEqual(merge(revive, del).weighIns['2026-11-01'], wi(79, at(3)));
});

test('merge: two open sessions keep the newest open and close the other at its updatedAt', () => {
  const s1 = session('s1', 0, [], { endedAt: null, updatedAt: at(0, 30) });
  const s2 = session('s2', 0, [], { startedAt: at(0, 5), endedAt: null, updatedAt: at(0, 20) });
  for (const m of [merge(withRecords({ sessions: { s1 } }), withRecords({ sessions: { s2 } })), merge(withRecords({ sessions: { s2 } }), withRecords({ sessions: { s1 } }))]) {
    assert.equal(m.sessions.s2.endedAt, null, 'newest stays open');
    assert.equal(m.sessions.s1.endedAt, at(0, 30), 'older closes at its updatedAt');
    assert.equal(activeSession(m).id, 's2');
  }
});

test('merge: equal updatedAt with different content breaks the tie the same way in both orders', () => {
  const a = withRecords({ weighIns: { '2026-11-01': wi(80, at(1)) } });
  const b = withRecords({ weighIns: { '2026-11-01': wi(81, at(1)) } });
  assert.deepEqual(merge(a, b), merge(b, a));
});

test('merge: stays associative when a newer session closes before it meets an older open one', () => {
  const r = session('r', 0, [], { endedAt: null, updatedAt: at(0) });
  const sOpen = session('s', 1, [], { endedAt: null, updatedAt: at(1) });
  const sDone = { ...sOpen, endedAt: at(1, 30), updatedAt: at(1, 30) };
  const a = withRecords({ sessions: { r } });
  const b = withRecords({ sessions: { s: sOpen } });
  const c = withRecords({ sessions: { s: sDone } });
  assert.deepEqual(merge(merge(a, b), c), merge(a, merge(b, c)));
});

/** Small seeded PRNG so the property test is reproducible. */
const rng = (seed) => () => {
  seed = (seed + 0x6d2b79f5) | 0;
  let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
};

test('merge: commutative, associative and idempotent over 300 random triples', () => {
  const rand = rng(42);
  const pick = (xs) => xs[Math.floor(rand() * xs.length)];
  // Each version of a record gets its own timestamp, as real writes do.
  const versions = (n, make) => Array.from({ length: n }, (_, v) => make(v, at(v + 1, Math.floor(rand() * 50))));
  const pool = {
    sessions: ['s1', 's2', 's3', 's4'].map((id, i) => versions(4, (v, t) => session(id, i, [['bench', reps(1 + v, 60, 10)]], {
      startedAt: at(i), updatedAt: t, endedAt: pick([null, t]), deleted: rand() < 0.25,
    }))),
    weighIns: ['2026-11-01', '2026-11-02', '2026-11-03'].map((d) => versions(3, (v, t) => [d, wi(80 + v, t, rand() < 0.3)])),
    settings: versions(4, (v, t) => settings({ goal: pick(['cut', 'bulk', 'maintain']), updatedAt: t })),
  };
  const randomDb = () => withRecords({
    sessions: Object.fromEntries(pool.sessions.filter(() => rand() < 0.7).map((vs) => { const s = pick(vs); return [s.id, s]; })),
    weighIns: Object.fromEntries(pool.weighIns.filter(() => rand() < 0.7).map((vs) => pick(vs))),
    settings: pick(pool.settings),
  });
  for (let i = 0; i < 300; i++) {
    const [a, b, c] = [randomDb(), randomDb(), randomDb()];
    assert.deepEqual(merge(a, b), merge(b, a), `commutative #${i}`);
    assert.deepEqual(merge(merge(a, b), c), merge(a, merge(b, c)), `associative #${i}`);
    const ab = merge(a, b);
    assert.deepEqual(merge(ab, ab), ab, `idempotent #${i}`);
    assert.deepEqual(merge(ab, b), ab, `absorbs a repeat #${i}`);
  }
});

test('merge: a reducer-built db merged with itself is unchanged', () => {
  const db = run(emptyDb({ bench: exercise('bench') }),
    { type: 'startSession', now: at(0), id: 's1', title: 'A' },
    { type: 'finishSession', now: at(0, 50), sessionId: 's1' },
    { type: 'startSession', now: at(1), id: 's2', title: 'B' },
    { type: 'logWeight', now: at(1), date: '2026-11-02', kg: 80 });
  assert.deepEqual(merge(db, db), db);
});

// ---------------------------------------------------------------- sync transport

/** A stand-in for the GitHub Contents API holding one file. `beforePut` simulates another device writing first. */
function fakeGitHub({ token = 'tok', db = null, large = false } = {}) {
  const enc = (text) => {
    const bytes = new TextEncoder().encode(text);
    return btoa(Array.from(bytes, (b) => String.fromCharCode(b)).join('')).replace(/.{60}/g, '$&\n');
  };
  const dec = (b64) => new TextDecoder().decode(Uint8Array.from(atob(b64.replace(/\s/g, '')), (c) => c.charCodeAt(0)));
  const state = { text: db && JSON.stringify(db), sha: db ? 'sha0' : null, n: 0, puts: [], calls: [], beforePut: null };
  const json = (status, body) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
  const base = 'https://api.github.com/repos/me/data';
  async function fetch(url, init = {}) {
    const method = init.method ?? 'GET';
    state.calls.push({ method, url, headers: init.headers });
    if (init.headers?.Authorization !== `Bearer ${token}`) return json(401, { message: 'Bad credentials' });
    if (method === 'GET' && url === `${base}/git/blobs/${state.sha}`) return json(200, { content: enc(state.text), encoding: 'base64' });
    if (url !== `${base}/contents/liftlog.json`) return json(404, { message: 'Not Found' });
    if (method === 'GET') {
      if (state.text === null) return json(404, { message: 'Not Found' });
      return json(200, large ? { content: '', encoding: 'none', sha: state.sha } : { content: enc(state.text), encoding: 'base64', sha: state.sha });
    }
    const body = JSON.parse(init.body);
    state.puts.push(body);
    if (state.beforePut) state.beforePut(state);
    if ((body.sha ?? null) !== state.sha) return json(state.text === null ? 422 : 409, { message: 'sha does not match' });
    state.text = dec(body.content);
    state.sha = `sha${++state.n}`;
    return json(200, { content: { sha: state.sha } });
  }
  return { fetch, state, remote: () => JSON.parse(state.text), write: (d) => { state.text = JSON.stringify(d); state.sha = `sha${++state.n}`; } };
}
const config = { repo: 'me/data', token: 'tok' };
const device = (db) => {
  const box = { db, sets: 0 };
  return { box, getLocal: () => box.db, setLocal: (d) => { box.db = d; box.sets += 1; } };
};

test('sync: first upload when the file does not exist (404), with GitHub headers and UTF-8 content', async () => {
  const gh = fakeGitHub();
  const local = withRecords({ weighIns: { '2026-11-01': wi(80, at(1)) }, sessions: { s1: session('s1', 0, [], { title: 'Bänkdrücken 💪' }) } });
  const d = device(local);
  const result = await sync({ fetch: gh.fetch, ...d, config });
  assert.equal(result.pushed, true);
  assert.equal(gh.state.puts.length, 1);
  assert.equal(gh.state.puts[0].sha, undefined, 'no sha for a new file');
  assert.deepEqual(gh.remote(), local);
  assert.equal(gh.remote().sessions.s1.title, 'Bänkdrücken 💪');
  assert.deepEqual(d.box.db, local);
  const h = gh.state.calls[0].headers;
  assert.equal(h.Accept, 'application/vnd.github+json');
  assert.equal(h.Authorization, 'Bearer tok');
});

test('sync: merges remote changes into local and uploads the union', async () => {
  const gh = fakeGitHub({ db: withRecords({ weighIns: { '2026-11-01': wi(80, at(1)) } }) });
  const d = device(withRecords({ weighIns: { '2026-11-02': wi(79, at(2)) } }));
  await sync({ fetch: gh.fetch, ...d, config });
  const both = withRecords({ weighIns: { '2026-11-01': wi(80, at(1)), '2026-11-02': wi(79, at(2)) } });
  assert.deepEqual(d.box.db, both);
  assert.deepEqual(gh.remote(), both);
  assert.equal(gh.state.puts[0].sha, 'sha0');
  const again = await sync({ fetch: gh.fetch, ...d, config });
  assert.equal(again.pushed, false, 'nothing new to upload');
  assert.equal(gh.state.puts.length, 1);
});

test('sync: on a sha conflict it refetches, merges the other write, and retries', async () => {
  const gh = fakeGitHub({ db: withRecords({ weighIns: { '2026-11-01': wi(80, at(1)) } }) });
  gh.state.beforePut = () => {
    gh.state.beforePut = null;
    gh.write(withRecords({ weighIns: { '2026-11-01': wi(80, at(1)), '2026-11-03': wi(78, at(3)) } }));
  };
  const d = device(withRecords({ weighIns: { '2026-11-02': wi(79, at(2)) } }));
  await sync({ fetch: gh.fetch, ...d, config });
  const all = withRecords({ weighIns: { '2026-11-01': wi(80, at(1)), '2026-11-02': wi(79, at(2)), '2026-11-03': wi(78, at(3)) } });
  assert.equal(gh.state.puts.length, 2, 'one 409, one retry');
  assert.deepEqual(gh.remote(), all);
  assert.deepEqual(d.box.db, all);
});

test('sync: gives up with a conflict error after 3 retries', async () => {
  const gh = fakeGitHub({ db: withRecords() });
  let n = 0;
  gh.state.beforePut = () => gh.write(withRecords({ weighIns: { [at(10 + n).slice(0, 10)]: wi(70, at(n++)) } }));
  const d = device(withRecords({ weighIns: { '2026-11-02': wi(79, at(2)) } }));
  await assert.rejects(sync({ fetch: gh.fetch, ...d, config }), (e) => e instanceof SyncError && e.kind === 'conflict');
  assert.equal(gh.state.puts.length, 4);
  assert.equal(d.box.sets, 0);
});

test('sync: a 401 fails as an auth error and leaves local data alone', async () => {
  const gh = fakeGitHub({ token: 'right' });
  const d = device(withRecords());
  await assert.rejects(sync({ fetch: gh.fetch, ...d, config }), (e) => e instanceof SyncError && e.kind === 'auth');
  assert.equal(d.box.sets, 0);
  assert.equal(gh.state.puts.length, 0);
});

test('sync: a network failure is an offline error', async () => {
  const d = device(withRecords());
  const down = () => Promise.reject(new TypeError('Failed to fetch'));
  await assert.rejects(sync({ fetch: down, ...d, config }), (e) => e instanceof SyncError && e.kind === 'offline');
});

test('sync: a remote file that is not a Liftlog db is never overwritten', async () => {
  const gh = fakeGitHub({ db: { version: 2 } });
  const d = device(withRecords());
  await assert.rejects(sync({ fetch: gh.fetch, ...d, config }), (e) => e instanceof SyncError && e.kind === 'invalid');
  assert.equal(gh.state.puts.length, 0);
});

test('sync: files over 1 MB are read through the blob API', async () => {
  const gh = fakeGitHub({ db: withRecords({ weighIns: { '2026-11-01': wi(80, at(1)) } }), large: true });
  const d = device(withRecords());
  await sync({ fetch: gh.fetch, ...d, config });
  assert.deepEqual(d.box.db.weighIns, { '2026-11-01': wi(80, at(1)) });
});

// ---------------------------------------------------------------- io

test('parseCsv: quoted commas, escaped quotes, newlines in quotes, CRLF, BOM, empty fields', () => {
  const text = '﻿a,"b,c","say ""hi"""\r\n1,,"line\nbreak"\n"",x,\r\n';
  assert.deepEqual(parseCsv(text), [['a', 'b,c', 'say "hi"'], ['1', '', 'line\nbreak'], ['', 'x', '']]);
  assert.deepEqual(parseCsv('a,b'), [['a', 'b']], 'no trailing newline');
});

const fixture = async (name) => (await fetch(`./fixtures/${name}`)).text();
const local = (y, mo, d, h, mi) => new Date(y, mo - 1, d, h, mi).toISOString();
const findSession = (db, title, startedAt) => Object.values(db.sessions).find((s) => s.title === title && s.startedAt === startedAt);

test('hevyToDb: maps sessions, set types, rpe to rir, notes, and creates unknown exercises', async () => {
  const base = emptyDb(SEED);
  const out = hevyToDb(await fixture('hevy_sample.csv'), base);
  assert.equal(out.sessions, 7);
  assert.equal(out.sets, 53, 'the duration-only Plank row is skipped');
  assert.equal(out.newExercises, 1);

  const push = findSession(out.db, 'Push, Heavy', local(2026, 11, 25, 18, 2));
  assert.ok(push, 'start_time read as local time');
  assert.equal(push.endedAt, local(2026, 11, 25, 19, 0));
  assert.equal(push.entries[0].exerciseId, 'bench-press-barbell');
  assert.deepEqual(push.entries[0].sets, [
    { kind: 'warmup', kg: 40, reps: 10, rir: null, done: true },
    { kind: 'working', kg: 80, reps: 8, rir: 2, done: true },
    { kind: 'working', kg: 80, reps: 8, rir: 2, done: true },
    { kind: 'working', kg: 80, reps: 8, rir: 2, done: true },
  ]);
  const first = findSession(out.db, 'Push, Heavy', local(2026, 11, 7, 18, 2));
  assert.equal(first.entries[2].sets[2].kind, 'drop', 'dropset');
  assert.close(first.entries[0].sets[2].rir, 1.5, 'rpe 8.5');
  const pull = findSession(out.db, 'Pull', local(2026, 11, 10, 18, 15));
  assert.deepEqual(pull.entries[2].sets[2], { kind: 'failure', kg: 14, reps: 9, rir: 0, done: true });
  const pullUps = findSession(out.db, 'Pull', local(2026, 11, 21, 10, 30)).entries[1];
  assert.equal(pullUps.exerciseId, 'pull-up');
  assert.equal(pullUps.sets[0].kg, 0, 'empty weight is bodyweight');

  const zercher = out.db.exercises['hevy-zercher-squat'];
  assert.ok(zercher, 'unknown exercise created');
  assert.equal(zercher.name, 'Zercher Squat');
  assert.equal(zercher.equipment, 'other');
  assert.deepEqual([zercher.primary, zercher.secondary], [[], []]);
  const legs = findSession(out.db, 'Legs', local(2026, 11, 13, 17, 40));
  assert.equal(legs.entries.find((e) => e.exerciseId === zercher.id).note, 'Felt awkward, "new" lift\nkeep elbows in');
  assert.ok(!Object.values(out.db.exercises).some((e) => e.name === 'Plank'));
});

test('hevyToDb: weight_lbs is converted to kg', async () => {
  const out = hevyToDb(await fixture('hevy_sample_lbs.csv'), emptyDb(SEED));
  const upper = findSession(out.db, 'Upper', local(2026, 11, 3, 7, 15));
  assert.close(upper.entries[0].sets[1].kg, 135 * 0.45359237);
  assert.equal(upper.entries[1].sets[0].kg, 0);
  assert.close(upper.entries[1].sets[1].kg, 25 * 0.45359237);
  const lower = findSession(out.db, 'Lower', local(2026, 11, 5, 7, 10));
  assert.equal(lower.entries[0].exerciseId, 'deadlift-barbell');
  assert.close(lower.entries[0].sets[0].rir, 2.5);
});

test('hevyToDb: matches names and aliases case-insensitively', () => {
  const csv = [
    'title,start_time,end_time,exercise_title,set_index,set_type,weight_kg,reps,rpe',
    'A,"1 Nov 2026, 10:00","1 Nov 2026, 11:00",bench press (BARBELL),0,normal,60,8,',
    'A,"1 Nov 2026, 10:00","1 Nov 2026, 11:00",ohp,0,normal,40,8,',
  ].join('\n');
  const s = Object.values(hevyToDb(csv, emptyDb(SEED)).db.sessions)[0];
  assert.deepEqual(s.entries.map((e) => e.exerciseId), ['bench-press-barbell', 'overhead-press-barbell']);
});

test('hevyToDb: importing the same file again does not duplicate or revive sessions', async () => {
  const text = await fixture('hevy_sample.csv');
  const once = reduce(emptyDb(SEED), { type: 'importData', now: at(40), db: hevyToDb(text, emptyDb(SEED)).db });
  assert.equal(live(once.sessions).length, 7);
  const twice = reduce(once, { type: 'importData', now: at(41), db: hevyToDb(text, once).db });
  assert.deepEqual(twice, once);
  const id = Object.keys(once.sessions)[0];
  const deleted = reduce(once, { type: 'deleteSession', now: at(42), sessionId: id });
  const again = reduce(deleted, { type: 'importData', now: at(43), db: hevyToDb(text, deleted).db });
  assert.equal(again.sessions[id].deleted, true, 'a deleted import stays deleted');
});

test('hevyToDb: rejects files that are not Hevy exports', () => {
  assert.throws(() => hevyToDb('name,weight\nx,1', emptyDb(SEED)), DataError);
  const badTime = 'title,start_time,exercise_title,set_type,weight_kg,reps\nA,yesterday-ish,Squat,normal,60,5';
  assert.throws(() => hevyToDb(badTime, emptyDb(SEED)), DataError);
});

test('JSON backup: export then parse round-trips the Db', () => {
  const db = run(emptyDb(SEED),
    { type: 'startSession', now: at(0), id: 's1', title: 'Push' },
    { type: 'addEntry', now: at(0, 1), sessionId: 's1', exerciseId: 'bench-press-barbell', sets: [W(60, 10, 2)] },
    { type: 'finishSession', now: at(0, 40), sessionId: 's1' },
    { type: 'logWeight', now: at(0), date: '2026-11-01', kg: 80.4 });
  assert.deepEqual(parseDb(exportDb(db)), db);
});

test('JSON backup: bad input is rejected at the boundary with a DataError', () => {
  const good = JSON.parse(exportDb(emptyDb(SEED)));
  const bad = (mutate) => {
    const copy = structuredClone(good);
    mutate(copy);
    return JSON.stringify(copy);
  };
  assert.throws(() => parseDb('{not json'), DataError, 'not JSON');
  assert.throws(() => parseDb('[]'), DataError, 'not an object');
  assert.throws(() => parseDb(bad((d) => { d.version = 2; })), DataError, 'version');
  assert.throws(() => parseDb(bad((d) => { delete d.sessions; })), DataError, 'missing sessions');
  assert.throws(() => parseDb(bad((d) => { d.weighIns['last week'] = { kg: 80, updatedAt: at(0), deleted: false }; })), DataError, 'date key');
  assert.throws(() => parseDb(bad((d) => {
    d.sessions.s1 = { ...session('s1', 0, [['x', [W(60, 5)]]]) };
    d.sessions.s1.entries[0].sets[0].kg = 'heavy';
  })), DataError, 'set weight');
  assert.throws(() => parseDb(bad((d) => { d.exercises['bench-press-barbell'].progression = { kind: 'double', sets: 3 }; })), DataError, 'progression');
  assert.throws(() => parseDb(bad((d) => { d.sessions.s1 = session('s1', 0, [['no-such-lift', [W(60, 5)]]]); })), DataError, 'unknown exercise');
  const e = assert.throws(() => parseDb(bad((d) => { d.settings.unit = 'stone'; })), DataError);
  assert.ok(/settings\.unit/.test(e.message), 'message names the field');
});

test('JSON backup: importing goes through merge and keeps newer local data', () => {
  const localDb = run(emptyDb(SEED),
    { type: 'logWeight', now: at(5), date: '2026-11-01', kg: 79 });
  const backup = run(emptyDb(SEED),
    { type: 'logWeight', now: at(1), date: '2026-11-01', kg: 82 },
    { type: 'logWeight', now: at(1), date: '2026-10-30', kg: 82.5 });
  const after = reduce(localDb, { type: 'importData', now: at(6), db: parseDb(exportDb(backup)) });
  assert.equal(after.weighIns['2026-11-01'].kg, 79, 'newer local value kept');
  assert.equal(after.weighIns['2026-10-30'].kg, 82.5, 'missing record added');
});
