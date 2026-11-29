/**
 * @typedef {'kg'|'lb'} Unit
 * @typedef {'chest'|'back'|'shoulders'|'biceps'|'triceps'|'quads'|'hamstrings'|'glutes'|'calves'|'abs'} Muscle
 * @typedef {'barbell'|'dumbbell'|'machine'|'cable'|'bodyweight'|'other'} Equipment
 * @typedef {{updatedAt: string, deleted: boolean}} Meta
 * @typedef {{kind: 'double', sets: number, repMin: number, repMax: number} | {kind: 'linear', sets: number, reps: number}} Progression
 * @typedef {Meta & {id: string, name: string, aliases: string[], equipment: Equipment,
 *   primary: Muscle[], secondary: Muscle[], incrementKg: number, progression: Progression}} Exercise
 * @typedef {'warmup'|'working'|'drop'|'failure'} SetKind
 * @typedef {{kind: SetKind, kg: number, reps: number, rir: number|null, done: boolean}} LoggedSet
 * @typedef {{exerciseId: string, sets: LoggedSet[], note: string}} Entry
 * @typedef {Meta & {id: string, startedAt: string, endedAt: string|null, title: string, entries: Entry[]}} Session
 * @typedef {Meta & {kg: number}} WeighIn
 * @typedef {{unit: Unit, goal: 'cut'|'maintain'|'bulk', bodyweightKg: number|null, updatedAt: string}} Settings
 * @typedef {{version: 1, exercises: Record<string, Exercise>, sessions: Record<string, Session>,
 *   weighIns: Record<string, WeighIn>, settings: Settings}} Db
 *
 * @typedef {{now: string}} Stamp
 * @typedef {Stamp & (
 *   {type: 'startSession', id: string, title: string} |
 *   {type: 'addEntry', sessionId: string, exerciseId: string, sets: LoggedSet[]} |
 *   {type: 'removeEntry', sessionId: string, entryIndex: number} |
 *   {type: 'addSet', sessionId: string, entryIndex: number, set?: LoggedSet} |
 *   {type: 'updateSet', sessionId: string, entryIndex: number, setIndex: number, patch: Partial<LoggedSet>} |
 *   {type: 'removeSet', sessionId: string, entryIndex: number, setIndex: number} |
 *   {type: 'finishSession', sessionId: string} |
 *   {type: 'discardSession', sessionId: string} |
 *   {type: 'deleteSession', sessionId: string} |
 *   {type: 'logWeight', date: string, kg: number} |
 *   {type: 'removeWeight', date: string} |
 *   {type: 'upsertExercise', exercise: Exercise} |
 *   {type: 'updateSettings', patch: Partial<Settings>} |
 *   {type: 'importData', db: Db} |
 *   {type: 'replaceDb', db: Db}
 * )} Action
 */

export const MUSCLES = ['chest', 'back', 'shoulders', 'biceps', 'triceps', 'quads', 'hamstrings', 'glutes', 'calves', 'abs'];
export const EQUIPMENT = ['barbell', 'dumbbell', 'machine', 'cable', 'bodyweight', 'other'];
export const SET_KINDS = ['working', 'warmup', 'drop', 'failure'];
export const GOALS = ['cut', 'maintain', 'bulk'];
export const UNITS = ['kg', 'lb'];
export const EPOCH = '1970-01-01T00:00:00.000Z';

/** @param {Record<string, Exercise>} exercises @returns {Db} */
export function emptyDb(exercises = {}) {
  return {
    version: 1,
    exercises,
    sessions: {},
    weighIns: {},
    settings: { unit: 'kg', goal: 'maintain', bodyweightKg: null, updatedAt: EPOCH },
  };
}

/** @template {Meta} T @param {Record<string, T>} records @returns {T[]} */
export const live = (records) => Object.values(records).filter((r) => !r.deleted);

/** @param {Db} db @returns {Session|null} */
export function activeSession(db) {
  let open = null;
  for (const s of live(db.sessions)) {
    if (s.endedAt === null && (!open || Date.parse(s.startedAt) > Date.parse(open.startedAt))) open = s;
  }
  return open;
}

export class DataError extends Error {
  name = 'DataError';
}

const fail = (path, what) => {
  throw new DataError(`${path} ${what}`);
};
const isObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);

const T = {
  str: (v, p) => typeof v === 'string' || fail(p, 'must be text'),
  num: (v, p) => (typeof v === 'number' && Number.isFinite(v)) || fail(p, 'must be a number'),
  count: (v, p) => (Number.isInteger(v) && v > 0) || fail(p, 'must be a whole number above 0'),
  bool: (v, p) => typeof v === 'boolean' || fail(p, 'must be true or false'),
  time: (v, p) => (typeof v === 'string' && !Number.isNaN(Date.parse(v))) || fail(p, 'must be an ISO date-time'),
  oneOf: (values) => (v, p) => values.includes(v) || fail(p, `must be one of ${values.join(', ')}`),
  nullable: (t) => (v, p) => v === null || t(v, p),
  list: (t) => (v, p) => {
    if (!Array.isArray(v)) fail(p, 'must be a list');
    v.forEach((x, i) => t(x, `${p}[${i}]`));
  },
  obj: (fields) => (v, p) => {
    if (!isObject(v)) fail(p, 'must be an object');
    for (const [k, t] of Object.entries(fields)) t(v[k], `${p}.${k}`);
  },
  table: (t, key) => (v, p) => {
    if (!isObject(v)) fail(p, 'must be an object');
    for (const [k, x] of Object.entries(v)) {
      key(k, x, `${p}.${k}`);
      t(x, `${p}.${k}`);
    }
  },
};

const meta = { updatedAt: T.time, deleted: T.bool };
const byId = (k, x, p) => (isObject(x) && x.id === k) || fail(p, 'must have an id equal to its key');
const byDate = (k, _x, p) => /^\d{4}-\d{2}-\d{2}$/.test(k) || fail(p, 'must be keyed by a YYYY-MM-DD date');

const progression = (v, p) => {
  T.obj({ kind: T.oneOf(['double', 'linear']) })(v, p);
  T.obj(v.kind === 'double' ? { sets: T.count, repMin: T.count, repMax: T.count } : { sets: T.count, reps: T.count })(v, p);
};

const checkDb = T.obj({
  version: (v, p) => v === 1 || fail(p, `is ${JSON.stringify(v)}, but this Liftlog reads version 1`),
  exercises: T.table(T.obj({
    ...meta, id: T.str, name: T.str, aliases: T.list(T.str), equipment: T.oneOf(EQUIPMENT),
    primary: T.list(T.oneOf(MUSCLES)), secondary: T.list(T.oneOf(MUSCLES)), incrementKg: T.num, progression,
  }), byId),
  sessions: T.table(T.obj({
    ...meta, id: T.str, startedAt: T.time, endedAt: T.nullable(T.time), title: T.str,
    entries: T.list(T.obj({
      exerciseId: T.str,
      note: T.str,
      sets: T.list(T.obj({ kind: T.oneOf(SET_KINDS), kg: T.num, reps: T.num, rir: T.nullable(T.num), done: T.bool })),
    })),
  }), byId),
  weighIns: T.table(T.obj({ ...meta, kg: T.num }), byDate),
  settings: T.obj({ unit: T.oneOf(UNITS), goal: T.oneOf(GOALS), bodyweightKg: T.nullable(T.num), updatedAt: T.time }),
});

/**
 * Parse untrusted JSON text (a backup or the synced file) into a Db.
 * @param {string} text @returns {Db}
 */
export function parseDb(text) {
  let value;
  try {
    value = JSON.parse(text);
  } catch (e) {
    throw new DataError(`Not valid JSON (${e.message})`);
  }
  if (!isObject(value) || !('version' in value)) throw new DataError('Not a Liftlog backup: no version field');
  checkDb(value, 'backup');
  for (const s of Object.values(value.sessions)) {
    for (const [i, e] of s.entries.entries()) {
      if (!Object.hasOwn(value.exercises, e.exerciseId)) fail(`backup.sessions.${s.id}.entries[${i}].exerciseId`, 'names an exercise that is not in the file');
    }
  }
  return value;
}
