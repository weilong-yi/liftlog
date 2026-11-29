import { DataError, EPOCH, parseDb } from './model.js';
import { slug } from './seed.js';
import { KG_PER_LB } from './units.js';

/** @typedef {import('./model.js').Db} Db */

export { parseDb };

/** @param {Db} db */
export const exportDb = (db) => JSON.stringify(db, null, 2);

/** RFC 4180 CSV: quoted fields, commas and newlines inside quotes, "" escapes, LF or CRLF. @returns {string[][]} */
export function parseCsv(text) {
  const rows = [];
  let row = [];
  let field = '';
  let quoted = false;
  for (let i = text.charCodeAt(0) === 0xfeff ? 1 : 0; i < text.length; i++) {
    const c = text[i];
    if (quoted) {
      if (c !== '"') field += c;
      else if (text[i + 1] === '"') {
        field += '"';
        i++;
      } else quoted = false;
    } else if (c === '"') quoted = true;
    else if (c === ',') {
      row.push(field);
      field = '';
    } else if (c === '\n' || c === '\r') {
      if (c === '\r' && text[i + 1] === '\n') i++;
      row.push(field);
      rows.push(row);
      row = [];
      field = '';
    } else field += c;
  }
  if (field !== '' || row.length) {
    row.push(field);
    rows.push(row);
  }
  return rows;
}

const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
const SET_TYPES = { normal: 'working', warmup: 'warmup', dropset: 'drop', failure: 'failure' };

/** "26 Nov 2026, 18:02" in local time, to ISO. */
function parseHevyTime(text) {
  const m = /^(\d{1,2}) ([A-Za-z]{3})[A-Za-z]* (\d{4}),? (\d{1,2}):(\d{2})/.exec(text.trim());
  const month = m ? MONTHS.indexOf(m[2].toLowerCase()) : -1;
  if (month >= 0) return new Date(Number(m[3]), month, Number(m[1]), Number(m[4]), Number(m[5])).toISOString();
  const t = Date.parse(text);
  return Number.isNaN(t) ? null : new Date(t).toISOString();
}

/** cyrb53: a fast, deterministic 64-bit string hash, as hex. */
function hash(str) {
  let h1 = 0xdeadbeef;
  let h2 = 0x41c6ce57;
  for (let i = 0; i < str.length; i++) {
    const ch = str.charCodeAt(i);
    h1 = Math.imul(h1 ^ ch, 2654435761);
    h2 = Math.imul(h2 ^ ch, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return (h2 >>> 0).toString(16).padStart(8, '0') + (h1 >>> 0).toString(16).padStart(8, '0');
}

const number = (text, line, column) => {
  const n = Number(text);
  if (!Number.isFinite(n)) throw new DataError(`Row ${line}: ${column} "${text}" is not a number`);
  return n;
};

/**
 * Turn a Hevy workout CSV export into a Db fragment for importData. Session ids hash startedAt + title,
 * and records are stamped with the workout's own times, so importing the same file again changes nothing.
 * @param {string} text @param {Db} db the current Db, for matching exercise names
 * @returns {{db: Db, sessions: number, sets: number, newExercises: number}}
 */
export function hevyToDb(text, db) {
  const [header, ...rows] = parseCsv(text).filter((r) => r.some((f) => f.trim() !== ''));
  if (!header) throw new DataError('The file is empty');
  const col = Object.fromEntries(header.map((h, i) => [h.trim().toLowerCase(), i]));
  const weightCol = ['weight_kg', 'weight_lbs'].find((c) => c in col);
  const missing = ['title', 'start_time', 'exercise_title', 'set_type', 'reps'].filter((c) => !(c in col));
  if (!weightCol) missing.push('weight_kg');
  if (missing.length) throw new DataError(`Not a Hevy workout export: missing column ${missing.join(', ')}`);
  const toKg = weightCol === 'weight_lbs' ? KG_PER_LB : 1;
  const get = (row, c) => (c in col ? (row[col[c]] ?? '').trim() : '');

  const byName = new Map();
  for (const ex of Object.values(db.exercises)) {
    for (const name of [ex.name, ...ex.aliases]) byName.set(name.toLowerCase(), ex.id);
  }
  const exercises = {};
  const sessions = {};
  let sets = 0;
  let prev = null;

  rows.forEach((row, i) => {
    const line = i + 2;
    const repsText = get(row, 'reps');
    if (repsText === '') return;
    const title = get(row, 'title');
    const startedAt = parseHevyTime(get(row, 'start_time'));
    if (!startedAt) throw new DataError(`Row ${line}: cannot read start_time "${get(row, 'start_time')}"`);
    const id = `hevy-${hash(startedAt + title)}`;
    if (!sessions[id]) {
      const endedAt = parseHevyTime(get(row, 'end_time')) ?? startedAt;
      sessions[id] = { id, startedAt, endedAt, title, entries: [], updatedAt: endedAt, deleted: false };
    }
    const name = get(row, 'exercise_title');
    let exerciseId = byName.get(name.toLowerCase());
    if (!exerciseId) {
      exerciseId = `hevy-${slug(name)}`;
      byName.set(name.toLowerCase(), exerciseId);
      exercises[exerciseId] = {
        id: exerciseId, name, aliases: [], equipment: 'other', primary: [], secondary: [], incrementKg: 2.5,
        progression: { kind: 'double', sets: 3, repMin: 8, repMax: 12 }, updatedAt: EPOCH, deleted: false,
      };
    }
    const indexText = get(row, 'set_index');
    const setIndex = indexText === '' ? null : number(indexText, line, 'set_index');
    const restarted = setIndex !== null && prev?.setIndex != null && setIndex <= prev.setIndex;
    const s = sessions[id];
    if (!prev || prev.sessionId !== id || prev.exerciseId !== exerciseId || restarted) {
      s.entries.push({ exerciseId, sets: [], note: get(row, 'exercise_notes') });
    }
    prev = { sessionId: id, exerciseId, setIndex };
    const weight = get(row, weightCol);
    const rpe = get(row, 'rpe');
    s.entries.at(-1).sets.push({
      kind: SET_TYPES[get(row, 'set_type').toLowerCase()] ?? 'working',
      kg: weight === '' ? 0 : number(weight, line, weightCol) * toKg,
      reps: number(repsText, line, 'reps'),
      rir: rpe === '' ? null : 10 - number(rpe, line, 'rpe'),
      done: true,
    });
    sets += 1;
  });

  return {
    db: { version: 1, exercises, sessions, weighIns: {}, settings: db.settings },
    sessions: Object.keys(sessions).length,
    sets,
    newExercises: Object.keys(exercises).length,
  };
}
