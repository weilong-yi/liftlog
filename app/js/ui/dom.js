import { formatWeight } from '../units.js';

const SVG_NS = 'http://www.w3.org/2000/svg';
export const DAY = 86_400_000;

function build(el, props, children) {
  for (const c of children.flat(Infinity)) if (c != null && c !== false) el.append(c);
  for (const [k, v] of Object.entries(props ?? {})) {
    if (v == null || v === false) continue;
    if (k.startsWith('on') && typeof v === 'function') el.addEventListener(k.slice(2), v);
    else if (k === 'value' || k === 'checked') el[k] = v;
    else el.setAttribute(k, v === true ? '' : String(v));
  }
  return el;
}

/** Create an HTML element. Props starting with "on" become listeners; `value` and `checked` are set as properties. */
export const h = (tag, props, ...children) => build(document.createElement(tag), props, children);
export const svg = (tag, props, ...children) => build(document.createElementNS(SVG_NS, tag), props, children);

/** Show a modal sheet built by `content(close)`. Resolves with the value passed to close, or undefined when dismissed. */
export function openSheet(content, { full = false } = {}) {
  return new Promise((resolve) => {
    const dialog = h('dialog', { class: full ? 'sheet full' : 'sheet' });
    let settled = false;
    const close = (value) => {
      if (settled) return;
      settled = true;
      dialog.close();
      dialog.remove();
      resolve(value);
    };
    dialog.addEventListener('cancel', (e) => {
      e.preventDefault();
      close(undefined);
    });
    dialog.addEventListener('click', (e) => e.target === dialog && close(undefined));
    dialog.append(...[content(close)].flat());
    document.body.append(dialog);
    dialog.showModal();
  });
}

export const confirmSheet = (title, body, confirmLabel, tone = 'danger') => openSheet((close) => [
  h('h2', {}, title),
  h('p', { class: 'muted' }, body),
  h('div', { class: 'sheet-actions' },
    h('button', { class: 'btn', type: 'button', onclick: () => close(false) }, 'Cancel'),
    h('button', { class: `btn solid ${tone}`, type: 'button', onclick: () => close(true) }, confirmLabel)),
]).then(Boolean);

export function toast(message, { tone = 'info', action, onAction } = {}) {
  const el = h('div', { class: `toast ${tone}`, role: tone === 'error' ? 'alert' : 'status' },
    h('span', {}, message),
    action ? h('button', { type: 'button', onclick: () => { onAction(); el.remove(); } }, action) : null);
  document.getElementById('toasts').replaceChildren(el);
  setTimeout(() => el.remove(), action ? 6000 : 3500);
}

export const stat = (label, value) => h('div', { class: 'stat' }, h('dt', {}, label), h('dd', {}, value));
export const field = (label, control) => h('label', { class: 'field' }, h('span', {}, label), control);

const pad = (n) => String(n).padStart(2, '0');
/** YYYY-MM-DD in local time. */
export const localDate = (d = new Date()) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
export const fmtDay = (ymd) => new Date(`${ymd}T12:00:00`).toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric' });
export const fmtDate = (iso) => new Date(iso).toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric' });
export const fmtTime = (iso) => new Date(iso).toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' });
export function fmtDuration(ms) {
  const min = Math.max(0, Math.round(ms / 60_000));
  return min < 60 ? `${min} min` : `${Math.floor(min / 60)} h ${min % 60} min`;
}
export function ago(iso, now = Date.now()) {
  const min = Math.floor((now - Date.parse(iso)) / 60_000);
  if (min < 1) return 'just now';
  if (min < 60) return `${min} min ago`;
  const hours = Math.floor(min / 60);
  return hours < 24 ? `${hours} h ago` : `${Math.floor(hours / 24)} d ago`;
}

const SYNC_TEXT = {
  unset: () => 'Not set up',
  idle: () => 'Not synced yet',
  syncing: () => 'Syncing…',
  ok: (s) => `Synced ${ago(s.at)}`,
  offline: () => 'Offline, will retry',
  auth: () => 'Auth failed, check token',
  conflict: () => 'Busy, will retry',
  invalid: (s) => `Sync stopped: ${s.message}`,
  http: (s) => `Sync error: ${s.message}`,
};
export const syncText = (status) => (SYNC_TEXT[status.state] ?? SYNC_TEXT.http)(status);

/** "3×10 @ 60 kg", "10, 9, 8 reps @ 60 kg" or "60 kg × 10, 55 kg × 10". */
export function describeSets(sets, unit, bodyweight = false) {
  const load = (kg) => {
    if (kg === 0) return bodyweight ? 'bodyweight' : null;
    return `${bodyweight ? '+' : ''}${formatWeight(kg, unit)}`;
  };
  const sameKg = sets.every((s) => s.kg === sets[0].kg);
  const at = sameKg && load(sets[0].kg) ? ` @ ${load(sets[0].kg)}` : '';
  if (sameKg && sets.every((s) => s.reps === sets[0].reps)) return `${sets.length}×${sets[0].reps}${at}`;
  if (sameKg) return `${sets.map((s) => s.reps).join(', ')} reps${at}`;
  return sets.map((s) => `${load(s.kg) ?? '0'} × ${s.reps}`).join(', ');
}
