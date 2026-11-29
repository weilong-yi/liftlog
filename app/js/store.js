import { activeSession, emptyDb, parseDb } from './model.js';
import { SEED } from './seed.js';
import { merge } from './sync.js';

/** @typedef {import('./model.js').Db} Db @typedef {import('./model.js').Action} Action */

export const DB_KEY = 'liftlog.v1';

const BLANK_SET = { kind: 'working', kg: 0, reps: 0, rir: null, done: false };

const putSession = (db, s) => ({ ...db, sessions: { ...db.sessions, [s.id]: s } });

function editSession(db, id, now, edit) {
  const s = db.sessions[id];
  return s && !s.deleted ? putSession(db, { ...edit(s), updatedAt: now }) : db;
}

const editSets = (db, a, edit) => editSession(db, a.sessionId, a.now, (s) => ({
  ...s,
  entries: s.entries.map((e, i) => (i === a.entryIndex ? { ...e, sets: edit(e.sets) } : e)),
}));

const tombstone = (records, key, now) => (records[key] && !records[key].deleted
  ? { ...records, [key]: { ...records[key], deleted: true, updatedAt: now } }
  : records);

const isOpen = (db, id) => {
  const s = db.sessions[id];
  return Boolean(s && !s.deleted && s.endedAt === null);
};

/** @type {{[K in Action['type']]: (db: Db, a: Extract<Action, {type: K}>) => Db}} */
const handlers = {
  startSession: (db, a) => (activeSession(db) ? db : putSession(db, {
    id: a.id, startedAt: a.now, endedAt: null, title: a.title, entries: [], updatedAt: a.now, deleted: false,
  })),
  addEntry: (db, a) => editSession(db, a.sessionId, a.now, (s) => ({
    ...s, entries: [...s.entries, { exerciseId: a.exerciseId, sets: a.sets, note: '' }],
  })),
  removeEntry: (db, a) => editSession(db, a.sessionId, a.now, (s) => ({
    ...s, entries: s.entries.filter((_, i) => i !== a.entryIndex),
  })),
  addSet: (db, a) => editSets(db, a, (sets) => [...sets, a.set ?? { ...(sets.at(-1) ?? BLANK_SET), done: false }]),
  updateSet: (db, a) => editSets(db, a, (sets) => sets.map((s, i) => (i === a.setIndex ? { ...s, ...a.patch } : s))),
  removeSet: (db, a) => editSets(db, a, (sets) => sets.filter((_, i) => i !== a.setIndex)),
  finishSession: (db, a) => (isOpen(db, a.sessionId) ? editSession(db, a.sessionId, a.now, (s) => ({
    ...s,
    endedAt: a.now,
    entries: s.entries.map((e) => ({ ...e, sets: e.sets.filter((set) => set.done) })).filter((e) => e.sets.length),
  })) : db),
  discardSession: (db, a) => (isOpen(db, a.sessionId)
    ? { ...db, sessions: tombstone(db.sessions, a.sessionId, a.now) } : db),
  deleteSession: (db, a) => ({ ...db, sessions: tombstone(db.sessions, a.sessionId, a.now) }),
  logWeight: (db, a) => ({ ...db, weighIns: { ...db.weighIns, [a.date]: { kg: a.kg, updatedAt: a.now, deleted: false } } }),
  removeWeight: (db, a) => ({ ...db, weighIns: tombstone(db.weighIns, a.date, a.now) }),
  upsertExercise: (db, a) => ({
    ...db, exercises: { ...db.exercises, [a.exercise.id]: { ...a.exercise, updatedAt: a.now, deleted: false } },
  }),
  updateSettings: (db, a) => ({ ...db, settings: { ...db.settings, ...a.patch, updatedAt: a.now } }),
  importData: (db, a) => merge(db, a.db),
  replaceDb: (_db, a) => a.db,
};

/** The only way the Db changes. Pure: the caller supplies `now` and any new ids. @param {Db} db @param {Action} action @returns {Db} */
export function reduce(db, action) {
  const handler = handlers[action.type];
  if (!handler) throw new Error(`Unknown action: ${action.type}`);
  return handler(db, action);
}

/**
 * Holds the Db, persists it to `storage` after each action and notifies subscribers.
 * @param {Storage} storage @param {(error: Error) => void} onSaveError
 */
export function createStore(storage, onSaveError = () => {}) {
  const listeners = new Set();
  let db = load();

  function load() {
    const base = emptyDb(SEED);
    const raw = storage.getItem(DB_KEY);
    if (raw === null) return base;
    try {
      return merge(base, parseDb(raw));
    } catch {
      storage.setItem(`${DB_KEY}.unreadable`, raw);
      return base;
    }
  }

  function notify(action, opts) {
    for (const fn of listeners) fn(db, action, opts);
  }

  return {
    get db() {
      return db;
    },
    /** @param {Omit<Action, 'now'> & {now?: string}} action @param {{quiet?: boolean}} opts */
    dispatch(action, opts = {}) {
      const next = reduce(db, { now: new Date().toISOString(), ...action });
      if (next === db) return false;
      db = next;
      try {
        storage.setItem(DB_KEY, JSON.stringify(db));
      } catch (e) {
        onSaveError(e);
      }
      notify(action, opts);
      return true;
    },
    reload() {
      db = load();
      notify({ type: 'replaceDb', db }, {});
    },
    subscribe(fn) {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
  };
}
