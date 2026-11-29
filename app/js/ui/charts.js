import { DAY, svg } from './dom.js';

const W = 340;
const H = 180;
const PAD = { left: 44, right: 10, top: 12, bottom: 24 };

const extent = (xs) => [Math.min(...xs), Math.max(...xs)];

/**
 * Inline SVG chart over time. Each series is drawn as dots or as a line.
 * @param {{series: {points: {x: number, y: number}[], kind: 'dots'|'line', className: string}[],
 *   yLabel: (y: number) => string, xLabel: (x: number) => string, label: string}} opts
 */
export function timeChart({ series, yLabel, xLabel, label }) {
  const all = series.flatMap((s) => s.points);
  const [dx0, dx1] = extent(all.map((p) => p.x));
  const [dy0, dy1] = extent(all.map((p) => p.y));
  const [x0, x1] = dx0 === dx1 ? [dx0 - DAY, dx1 + DAY] : [dx0, dx1];
  const pad = (dy1 - dy0) * 0.15 || 1;
  const [y0, y1] = [dy0 - pad, dy1 + pad];
  const sx = (x) => PAD.left + ((x - x0) / (x1 - x0)) * (W - PAD.left - PAD.right);
  const sy = (y) => PAD.top + (1 - (y - y0) / (y1 - y0)) * (H - PAD.top - PAD.bottom);
  const ticks = dy0 === dy1 ? [dy0] : [dy0, (dy0 + dy1) / 2, dy1];

  return svg('svg', { viewBox: `0 0 ${W} ${H}`, class: 'chart', role: 'img', 'aria-label': label },
    ticks.map((t) => [
      svg('line', { class: 'grid', x1: PAD.left, x2: W - PAD.right, y1: sy(t), y2: sy(t) }),
      svg('text', { class: 'axis', x: PAD.left - 6, y: sy(t) + 4, 'text-anchor': 'end' }, yLabel(t)),
    ]),
    svg('text', { class: 'axis', x: PAD.left, y: H - 6 }, xLabel(dx0)),
    dx1 !== dx0 ? svg('text', { class: 'axis', x: W - PAD.right, y: H - 6, 'text-anchor': 'end' }, xLabel(dx1)) : null,
    series.map((s) => (s.kind === 'line'
      ? svg('polyline', { class: s.className, points: s.points.map((p) => `${sx(p.x).toFixed(1)},${sy(p.y).toFixed(1)}`).join(' ') })
      : s.points.map((p) => svg('circle', { class: s.className, cx: sx(p.x).toFixed(1), cy: sy(p.y).toFixed(1), r: 3.2 })))));
}
