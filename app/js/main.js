import { emptyDb } from './model.js';
import { SEED } from './seed.js';
import { createStore, DB_KEY } from './store.js';
import {
  createSyncer, readSyncConfig, SYNC_KEY,
} from './sync.js';
import { h, syncText, toast } from './ui/dom.js';
import { renderLift, renderLifts } from './ui/lifts.js';
import { renderSettings } from './ui/settings.js';
import { mountTimer } from './ui/timer.js';
import { renderSession, renderToday } from './ui/today.js';
import { renderWeight } from './ui/weight.js';
import { renderWorkout } from './ui/workout.js';

// route name -> [render function, highlighted tab]
const ROUTES = {
  today: [renderToday, 'today'],
  session: [renderSession, 'today'],
  workout: [renderWorkout, 'workout'],
  weight: [renderWeight, 'weight'],
  lifts: [renderLifts, 'lifts'],
  lift: [renderLift, 'lifts'],
  settings: [renderSettings, 'settings'],
};

const view = document.getElementById('view');
const dot = document.getElementById('sync-dot');

const store = createStore(localStorage, () => toast('Could not save: browser storage is full. Export a backup.', { tone: 'error' }));
const syncer = createSyncer({ store, fetch: (input, init) => fetch(input, init), storage: localStorage, onStatus: paintSync });

const workoutTitle = (d) => {
  const hour = d.getHours();
  return hour < 12 ? 'Morning workout' : hour < 17 ? 'Afternoon workout' : 'Evening workout';
};

const app = {
  get db() {
    return store.db;
  },
  dispatch: (action, opts) => store.dispatch(action, opts),
  go: (path) => {
    location.hash = `#/${path}`;
  },
  startWorkout() {
    store.dispatch({ type: 'startSession', id: crypto.randomUUID(), title: workoutTitle(new Date()) });
    app.go('workout');
  },
  sync: syncer,
  syncText: () => syncText(syncer.status),
  syncConfig: () => readSyncConfig(localStorage),
  saveSyncConfig(config) {
    localStorage.setItem(SYNC_KEY, JSON.stringify(config));
    syncer.run();
    render();
  },
  disconnect() {
    syncer.reset();
    render();
  },
  resetAll() {
    syncer.reset();
    store.dispatch({ type: 'replaceDb', db: emptyDb(SEED) });
    toast('All data on this device was erased');
    app.go('today');
  },
};

function render() {
  const [name, arg] = location.hash.replace(/^#\/?/, '').split('/');
  const [fn, tab] = ROUTES[name] ?? ROUTES.today;
  view.replaceChildren(
    fn(app, arg && decodeURIComponent(arg)),
    h('footer', { class: 'disclaimer' }, 'Suggestions are rule-based heuristics, not medical advice.'),
  );
  for (const a of document.querySelectorAll('#tabs a')) {
    if (a.dataset.tab === tab) a.setAttribute('aria-current', 'page');
    else a.removeAttribute('aria-current');
  }
  paintSync();
}

// Background changes (sync, other tabs) wait until the user leaves the field they are typing in.
let deferred = false;
function renderSoon() {
  const active = document.activeElement;
  if (!active || !view.contains(active) || !active.matches('input, select, textarea')) {
    render();
    return;
  }
  if (deferred) return;
  deferred = true;
  active.addEventListener('blur', () => setTimeout(() => {
    deferred = false;
    renderSoon();
  }, 400), { once: true });
}

function paintSync() {
  const status = syncer.status;
  const text = syncText(status);
  dot.dataset.state = status.state;
  dot.title = text;
  dot.setAttribute('aria-label', `Sync: ${text}`);
  for (const el of document.querySelectorAll('[data-sync-status]')) el.textContent = text;
  for (const el of document.querySelectorAll('[data-sync-dot]')) el.dataset.state = status.state;
}

store.subscribe((_db, action, opts) => {
  if (action.type !== 'replaceDb') syncer.schedule();
  if (opts.quiet) return;
  if (action.type === 'replaceDb') renderSoon();
  else render();
});

dot.addEventListener('click', () => app.go('settings'));
window.addEventListener('hashchange', () => {
  render();
  window.scrollTo(0, 0);
});
window.addEventListener('storage', (e) => {
  if (e.key === DB_KEY) store.reload();
  if (e.key === SYNC_KEY) paintSync();
});
document.addEventListener('visibilitychange', () => document.visibilityState === 'visible' && syncer.run());
window.addEventListener('online', () => syncer.run());
setInterval(paintSync, 30_000);

mountTimer(document.getElementById('timer'));
render();
syncer.run();

if ('serviceWorker' in navigator) {
  navigator.serviceWorker.register('./sw.js').catch((e) => console.warn('Offline mode is unavailable:', e));
}
