/** @typedef {import('./model.js').Db} Db */

/** JSON with sorted keys, so equal values always print the same. */
export function canon(value) {
  if (Array.isArray(value)) return `[${value.map(canon).join(',')}]`;
  if (value !== null && typeof value === 'object') {
    const keys = Object.keys(value).filter((k) => value[k] !== undefined).sort();
    return `{${keys.map((k) => `${JSON.stringify(k)}:${canon(value[k])}`).join(',')}}`;
  }
  return JSON.stringify(value);
}

const newer = (x, y) => {
  const dx = Date.parse(x.updatedAt);
  const dy = Date.parse(y.updatedAt);
  if (dx !== dy) return dx > dy ? x : y;
  return canon(x) >= canon(y) ? x : y;
};

function mergeRecords(a, b) {
  const out = {};
  for (const k of [...new Set([...Object.keys(a), ...Object.keys(b)])].sort()) {
    out[k] = !Object.hasOwn(a, k) ? b[k] : !Object.hasOwn(b, k) ? a[k] : newer(a[k], b[k]);
  }
  return out;
}

// Only the newest session (by startedAt, tombstones included) may stay open. Deciding from the set
// of ids alone keeps merge associative: the outcome cannot depend on which device merged first.
function closeStaleSessions(sessions) {
  const all = Object.values(sessions);
  if (!all.length) return sessions;
  const key = (s) => [Date.parse(s.startedAt), s.id];
  const newest = all.reduce((m, s) => {
    const [ts, id] = key(s);
    const [tm, idm] = key(m);
    return ts > tm || (ts === tm && id > idm) ? s : m;
  });
  const out = {};
  for (const [id, s] of Object.entries(sessions)) {
    out[id] = s !== newest && !s.deleted && s.endedAt === null ? { ...s, endedAt: s.updatedAt } : s;
  }
  return out;
}

/** Per-record last-writer-wins merge. Commutative, associative and idempotent. @param {Db} a @param {Db} b @returns {Db} */
export function merge(a, b) {
  return {
    version: 1,
    exercises: mergeRecords(a.exercises, b.exercises),
    sessions: closeStaleSessions(mergeRecords(a.sessions, b.sessions)),
    weighIns: mergeRecords(a.weighIns, b.weighIns),
    settings: newer(a.settings, b.settings),
  };
}
