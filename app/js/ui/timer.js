import { h } from './dom.js';

let banner;
let label;
let clock;
let dismiss;
let endsAt = null;
let ticker = null;
let buzzed = false;

/** Build the rest banner once. paint() only changes text, so taps on its buttons never hit a replaced node. */
export function mountTimer(container) {
  banner = container;
  label = h('span', { class: 'timer-label' }, 'Rest');
  clock = h('span', { class: 'timer-clock', role: 'timer' }, '2:00');
  dismiss = h('button', { class: 'timer-btn', type: 'button', onclick: stopRest }, 'Skip');
  banner.append(label, clock,
    h('button', { class: 'timer-btn', type: 'button', 'aria-label': 'Rest 15 seconds less', onclick: () => adjust(-15) }, '−15s'),
    h('button', { class: 'timer-btn', type: 'button', 'aria-label': 'Rest 15 seconds more', onclick: () => adjust(15) }, '+15s'),
    dismiss);
}

export function startRest(seconds = 120) {
  endsAt = Date.now() + seconds * 1000;
  buzzed = false;
  clearInterval(ticker);
  ticker = setInterval(paint, 250);
  paint();
}

export function stopRest() {
  endsAt = null;
  clearInterval(ticker);
  paint();
}

function adjust(deltaSeconds) {
  if (endsAt === null) return;
  endsAt = Math.max(Date.now(), endsAt + deltaSeconds * 1000);
  buzzed = false;
  paint();
}

function paint() {
  const resting = endsAt !== null;
  banner.hidden = !resting;
  document.body.classList.toggle('resting', resting);
  if (!resting) return;
  const left = Math.max(0, Math.ceil((endsAt - Date.now()) / 1000));
  clock.textContent = `${Math.floor(left / 60)}:${String(left % 60).padStart(2, '0')}`;
  label.textContent = left ? 'Rest' : 'Rest done';
  dismiss.textContent = left ? 'Skip' : 'Close';
  banner.classList.toggle('done', !left);
  if (!left && !buzzed) {
    buzzed = true;
    navigator.vibrate?.([200, 100, 200]);
    const due = endsAt;
    setTimeout(() => endsAt === due && stopRest(), 15_000);
  }
}
