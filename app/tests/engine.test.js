import { activeSession, emptyDb, live } from '../js/model.js';
import { reduce } from '../js/store.js';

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
