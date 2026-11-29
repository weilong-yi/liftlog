import { parseDb } from './model.js';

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

export const SYNC_KEY = 'liftlog.sync';
export const SYNCED_AT_KEY = 'liftlog.syncedAt';
export const DEFAULT_REPO = 'weilong-yi/liftlog-data';
export const DATA_FILE = 'liftlog.json';

/** kind is one of 'auth' | 'offline' | 'conflict' | 'invalid' | 'http'. */
export class SyncError extends Error {
  name = 'SyncError';

  constructor(kind, message) {
    super(message);
    this.kind = kind;
  }
}

export function encodeBase64(text) {
  const bytes = new TextEncoder().encode(text);
  let bin = '';
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(bin);
}

export function decodeBase64(b64) {
  const bin = atob(b64.replace(/\s/g, ''));
  return new TextDecoder().decode(Uint8Array.from(bin, (c) => c.charCodeAt(0)));
}

/**
 * Merge the local Db with liftlog.json in a GitHub repo through the Contents API, then store the result locally.
 * @param {{fetch: typeof fetch, getLocal: () => Db, setLocal: (db: Db) => void, config: {repo: string, token: string}}} deps
 * @returns {Promise<{pushed: boolean}>}
 */
export async function sync({ fetch, getLocal, setLocal, config }) {
  const api = `https://api.github.com/repos/${config.repo}`;
  const url = `${api}/contents/${DATA_FILE}`;
  const call = async (input, init = {}) => {
    let res;
    try {
      res = await fetch(input, {
        cache: 'no-store',
        ...init,
        headers: { Accept: 'application/vnd.github+json', Authorization: `Bearer ${config.token}`, ...init.headers },
      });
    } catch {
      throw new SyncError('offline', 'Network unavailable');
    }
    if (res.status === 401 || res.status === 403) throw new SyncError('auth', `GitHub rejected the token (${res.status})`);
    return res;
  };

  for (let attempt = 0; attempt <= 3; attempt++) {
    const remote = await download(call, api, url);
    const merged = remote ? merge(getLocal(), remote.db) : getLocal();
    const pushed = !remote || canon(merged) !== canon(remote.db);
    if (pushed) {
      const res = await call(url, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ message: 'Liftlog sync', content: encodeBase64(JSON.stringify(merged)), ...(remote && { sha: remote.sha }) }),
      });
      if (res.status === 409 || res.status === 422) continue;
      if (res.status === 404) throw new SyncError('auth', `The token cannot write to ${config.repo}`);
      if (!res.ok) throw new SyncError('http', `Upload failed (${res.status})`);
    }
    setLocal(merged);
    return { pushed };
  }
  throw new SyncError('conflict', 'liftlog.json kept changing during sync');
}

async function download(call, api, url) {
  const res = await call(url);
  if (res.status === 404) return null;
  if (!res.ok) throw new SyncError('http', `Download failed (${res.status})`);
  const file = await res.json();
  let { content } = file;
  if (!content) {
    // The Contents API leaves out the content of files over 1 MB; the blob API returns it.
    const blob = await call(`${api}/git/blobs/${file.sha}`);
    if (!blob.ok) throw new SyncError('http', `Download failed (${blob.status})`);
    ({ content } = await blob.json());
  }
  try {
    return { db: parseDb(decodeBase64(content)), sha: file.sha };
  } catch (e) {
    throw new SyncError('invalid', `${DATA_FILE} is not a Liftlog file: ${e.message}`);
  }
}

/** @param {Storage} storage @returns {{repo: string, token: string}|null} */
export function readSyncConfig(storage) {
  try {
    const c = JSON.parse(storage.getItem(SYNC_KEY) ?? 'null');
    return c && typeof c.repo === 'string' && typeof c.token === 'string' && c.repo && c.token ? c : null;
  } catch {
    return null;
  }
}

/**
 * Runs sync in the background: one run at a time, debounced after actions, retried when offline.
 * @param {{store: {db: Db, dispatch: Function}, fetch: typeof fetch, storage: Storage, onStatus: (s: object) => void}} deps
 */
export function createSyncer({ store, fetch, storage, onStatus }) {
  let status = initial();
  let debounce = null;
  let retry = null;
  let running = false;
  let again = false;

  function initial() {
    if (!readSyncConfig(storage)) return { state: 'unset' };
    const at = storage.getItem(SYNCED_AT_KEY);
    return at ? { state: 'ok', at } : { state: 'idle' };
  }
  const set = (next) => {
    status = next;
    onStatus(status);
  };
  const setLocal = (remote) => {
    const next = merge(store.db, remote);
    if (canon(next) !== canon(store.db)) store.dispatch({ type: 'replaceDb', db: next });
  };

  async function run() {
    clearTimeout(debounce);
    clearTimeout(retry);
    const config = readSyncConfig(storage);
    if (!config) {
      set({ state: 'unset' });
      return;
    }
    if (running) {
      again = true;
      return;
    }
    running = true;
    set({ ...status, state: 'syncing' });
    try {
      await sync({ fetch, config, getLocal: () => store.db, setLocal });
      const at = new Date().toISOString();
      storage.setItem(SYNCED_AT_KEY, at);
      set({ state: 'ok', at });
    } catch (e) {
      const kind = e instanceof SyncError ? e.kind : 'http';
      set({ state: kind, at: status.at, message: e.message });
      if (kind === 'offline' || kind === 'conflict') retry = setTimeout(run, 30_000);
    } finally {
      running = false;
      if (again) {
        again = false;
        run();
      }
    }
  }

  return {
    run,
    schedule() {
      clearTimeout(debounce);
      debounce = setTimeout(run, 3000);
    },
    reset() {
      clearTimeout(debounce);
      clearTimeout(retry);
      storage.removeItem(SYNC_KEY);
      storage.removeItem(SYNCED_AT_KEY);
      set({ state: 'unset' });
    },
    get status() {
      return status;
    },
  };
}
