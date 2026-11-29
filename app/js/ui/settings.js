import { exportDb, hevyToDb, parseDb } from '../io.js';
import { DEFAULT_REPO } from '../sync.js';
import {
  BODY_STEP, displayWeight, formatNumber, fromUnit, parseNumber,
} from '../units.js';
import {
  confirmSheet, field, h, localDate, toast,
} from './dom.js';

const segmented = (label, options, value, pick) => h('div', { class: 'segmented', role: 'radiogroup', 'aria-label': label },
  options.map(([v, text]) => h('button', {
    type: 'button', role: 'radio', 'aria-checked': String(v === value), onclick: () => v !== value && pick(v),
  }, text)));

function fileButton(label, accept, kind, onText) {
  return h('label', { class: 'btn block file' }, label, h('input', {
    type: 'file',
    accept,
    class: 'visually-hidden',
    'data-import': kind,
    onchange: async (e) => {
      const file = e.target.files[0];
      e.target.value = '';
      if (!file) return;
      try {
        onText(await file.text());
      } catch (err) {
        toast(err.message, { tone: 'error' });
      }
    },
  }));
}

function download(name, text) {
  const url = URL.createObjectURL(new Blob([text], { type: 'application/json' }));
  const a = h('a', { href: url, download: name });
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function renderSettings(app) {
  const { db } = app;
  const s = db.settings;
  const config = app.syncConfig();

  const bodyweight = h('input', {
    type: 'text', inputmode: 'decimal', autocomplete: 'off', 'aria-label': `Bodyweight in ${s.unit}`, placeholder: s.unit,
    value: s.bodyweightKg == null ? '' : formatNumber(displayWeight(s.bodyweightKg, s.unit, BODY_STEP)),
    onchange: () => {
      const v = parseNumber(bodyweight.value);
      app.dispatch({ type: 'updateSettings', patch: { bodyweightKg: v === null || v <= 0 ? null : fromUnit(v, s.unit) } }, { quiet: true });
      toast('Bodyweight saved');
    },
  });

  const repo = h('input', {
    type: 'text', name: 'repo', autocomplete: 'off', autocapitalize: 'off', spellcheck: 'false', 'aria-label': 'Repository', value: config?.repo ?? DEFAULT_REPO,
  });
  const token = h('input', {
    type: 'password', name: 'token', autocomplete: 'off', 'aria-label': 'GitHub token', placeholder: 'github_pat_…', value: config?.token ?? '',
  });
  const syncForm = h('form', {
    class: 'card',
    onsubmit: (e) => {
      e.preventDefault();
      const r = repo.value.trim();
      const t = token.value.trim();
      if (!/^[\w.-]+\/[\w.-]+$/.test(r) || !t) {
        toast('Enter owner/repo and a token');
        return;
      }
      app.saveSyncConfig({ repo: r, token: t });
      toast('Saved. Syncing now.');
    },
  },
  h('h2', {}, 'Sync'),
  h('p', { class: 'sync-line' }, h('span', { class: 'dot', 'data-sync-dot': '' }), h('span', { 'data-sync-status': '' }, app.syncText())),
  field('Private repo (owner/repo)', repo),
  field('Fine-grained token', token),
  h('p', { class: 'hint' }, 'Data syncs to liftlog.json in that repo. The token stays in this browser and is never part of an export.'),
  h('div', { class: 'row' },
    h('button', { class: 'btn primary', type: 'submit' }, 'Save & sync'),
    config ? h('button', { class: 'btn', type: 'button', onclick: () => app.sync.run() }, 'Sync now') : null,
    config ? h('button', { class: 'btn ghost', type: 'button', onclick: () => app.disconnect() }, 'Disconnect') : null));

  return h('div', { class: 'view' },
    h('h1', {}, 'Settings'),
    h('section', { class: 'card' },
      h('div', { class: 'field' }, h('span', {}, 'Units'),
        segmented('Units', [['kg', 'kg'], ['lb', 'lb']], s.unit, (unit) => app.dispatch({ type: 'updateSettings', patch: { unit } }))),
      h('div', { class: 'field' }, h('span', {}, 'Goal'),
        segmented('Goal', [['cut', 'Cut'], ['maintain', 'Maintain'], ['bulk', 'Bulk']], s.goal, (goal) => app.dispatch({ type: 'updateSettings', patch: { goal } }))),
      field(`Bodyweight (${s.unit})`, bodyweight)),
    syncForm,
    h('section', { class: 'card' },
      h('h2', {}, 'Data'),
      h('div', { class: 'stack' },
        h('button', { class: 'btn block', type: 'button', onclick: () => download(`liftlog-backup-${localDate()}.json`, exportDb(app.db)) }, 'Export JSON backup'),
        fileButton('Import JSON backup', '.json,application/json', 'json', (text) => {
          app.dispatch({ type: 'importData', db: parseDb(text) });
          toast('Backup merged. Newer local changes were kept.');
        }),
        fileButton('Import Hevy CSV', '.csv,text/csv', 'hevy', (text) => {
          const before = new Set(Object.keys(app.db.sessions));
          const result = hevyToDb(text, app.db);
          const fresh = Object.keys(result.db.sessions).filter((id) => !before.has(id)).length;
          app.dispatch({ type: 'importData', db: result.db });
          toast(`Imported ${result.sessions} workouts from Hevy, ${fresh} new`);
        })),
      h('p', { class: 'hint' }, 'Imports merge with what is here, so they never overwrite newer data.')),
    h('section', { class: 'card' },
      h('h2', {}, 'Danger zone'),
      h('button', {
        class: 'btn block danger',
        type: 'button',
        onclick: async () => {
          const ok = await confirmSheet('Reset all data?', 'This erases every workout, weigh-in, exercise edit and setting on this device, and disconnects sync. The copy in your GitHub repo is not touched.', 'Erase everything');
          if (ok) app.resetAll();
        },
      }, 'Reset all data')));
}
