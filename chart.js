// The history chart: one SVG, training load on the left axis, recovery (optional) on the right axis.
// Data comes from model.chartSeries(); this file only draws it and shows the touch read-out.
import { fmt1, fmtDayLong } from './model.js';

// Colours: blue = training, orange = recovery (CSS vars --s1/--s2). Solid = short period, dashed = long period.
const LINE_KEYS = [
  { key: 'acute', side: 'left', color: '--s1', dashed: false, label: '7-day load' },
  { key: 'chronic', side: 'left', color: '--s1', dashed: true, label: '28-day weekly avg' },
  { key: 'rec7', side: 'right', color: '--s2', dashed: false, label: 'Recovery 7-day avg' },
  { key: 'rec30', side: 'right', color: '--s2', dashed: true, label: 'Recovery 30-day avg' },
];

const lineIcon = (color, dashed) =>
  `<svg width="24" height="10"><path d="M1 7 C 8 1, 15 9, 23 3" fill="none" stroke="var(${color})" stroke-width="2.5"${dashed ? ' stroke-dasharray="5 3"' : ''}/></svg>`;

export function legendHtml(showRecovery) {
  const lines = LINE_KEYS.filter(l => showRecovery || l.side === 'left').map(l => `<span>${lineIcon(l.color, l.dashed)}${l.label}</span>`);
  lines.splice(2, 0,
    `<span><svg width="10" height="12"><line x1="5" y1="0" x2="5" y2="12" stroke="var(--red)" stroke-width="2"/></svg>Injury</span>`,
    `<span><svg width="22" height="8"><rect x="0" y="2" width="8" height="5" fill="var(--red)" opacity=".9"/><rect x="9" y="2" width="13" height="5" fill="var(--red)" opacity=".28"/></svg>Spike, then risk window</span>`);
  return lines.join('');
}

/** Top of the left axis, so its quarters are round numbers (they share gridlines with recovery 0 / 2.5 / 5 / 7.5 / 10). */
function niceTop(max) {
  if (!(max > 0)) return 10;
  const q = max / 4, p = 10 ** Math.floor(Math.log10(q));
  for (const m of [1, 1.25, 1.5, 2, 2.5, 3, 4, 5, 6, 7.5, 10]) if (m * p >= q) return 4 * m * p;
  return 40 * p;
}

/** Smooth path through points that never overshoots the data (monotone cubic). */
function smoothPath(pts) {
  const n = pts.length, dx = [], m = [], t = [];
  for (let i = 0; i < n - 1; i++) { dx[i] = pts[i + 1][0] - pts[i][0]; m[i] = (pts[i + 1][1] - pts[i][1]) / dx[i]; }
  t[0] = m[0]; t[n - 1] = m[n - 2];
  for (let i = 1; i < n - 1; i++) t[i] = m[i - 1] * m[i] <= 0 ? 0 : (m[i - 1] + m[i]) / 2;
  for (let i = 0; i < n - 1; i++) {
    if (m[i] === 0) { t[i] = t[i + 1] = 0; continue; }
    const a = t[i] / m[i], b = t[i + 1] / m[i], h = a * a + b * b;
    if (h > 9) { const k = 3 / Math.sqrt(h); t[i] = k * a * m[i]; t[i + 1] = k * b * m[i]; }
  }
  const p = (x, y) => `${x.toFixed(1)},${y.toFixed(1)}`;
  let d = 'M' + p(...pts[0]);
  for (let i = 0; i < n - 1; i++) {
    const h = dx[i] / 3;
    d += `C${p(pts[i][0] + h, pts[i][1] + t[i] * h)} ${p(pts[i + 1][0] - h, pts[i + 1][1] - t[i + 1] * h)} ${p(...pts[i + 1])}`;
  }
  return d;
}

function xLabels(days, x, maxX, height) {
  const n = days.length, monthly = n > 75;
  let out = '', lastX = -99;
  days.forEach((d, i) => {
    const [y, m, day] = d.split('-').map(Number);
    if (!(monthly ? day === 1 : n <= 35 ? i % 7 === 0 : day === 1 || day === 15)) return;
    const xi = x(i);
    if (xi - lastX < 34 || xi > maxX - 12) return; // keep labels apart and inside
    lastX = xi;
    const label = monthly
      ? new Date(y, m - 1, 1).toLocaleDateString('en-GB', { month: 'short' }) + (m === 1 ? ` ’${String(y).slice(2)}` : '')
      : new Date(y, m - 1, day).toLocaleDateString('en-GB', { day: 'numeric', month: 'short' });
    out += `<text x="${xi}" y="${height - 5}" font-size="10" text-anchor="middle" fill="var(--muted)">${label}</text>`;
  });
  return out;
}

/** Draw `series` into `svg`. Keeps the geometry on the svg for the touch read-out. */
export function drawChart(svg, series, { showRecovery, settings }) {
  const W = svg.clientWidth || 340, H = svg.clientHeight || 220;
  const P = { l: 34, r: showRecovery ? 30 : 10, t: 10, b: 20 };
  const n = series.days.length, iw = W - P.l - P.r, ih = H - P.t - P.b;
  const x = i => P.l + (n > 1 ? i * iw / (n - 1) : iw / 2);
  const top = niceTop(Math.max(0, ...series.acute.filter(v => v != null), ...series.chronic.filter(v => v != null)));
  const yOf = { left: v => P.t + ih * (1 - v / top), right: v => P.t + ih * (1 - v / 10) };
  const text = (tx, ty, s, attrs = '') => `<text x="${tx}" y="${ty}" font-size="10" fill="var(--muted)" ${attrs}>${s}</text>`;
  const halo = 'stroke="var(--card)" stroke-width="3" paint-order="stroke"';
  let g = '', above = ''; // `above` is drawn last, on top of the lines

  // gridlines at quarters: left labels = load, right labels = recovery
  for (let k = 0; k <= 4; k++) {
    const y = P.t + ih * (1 - k / 4);
    g += `<line x1="${P.l}" x2="${W - P.r}" y1="${y}" y2="${y}" stroke="var(--grid)"/>`;
    g += text(P.l - 6, y + 3.5, +(top * k / 4).toFixed(2), 'text-anchor="end"');
    if (showRecovery) g += text(W - P.r + 6, y + 3.5, k * 2.5);
  }
  if (showRecovery) for (const [v, name] of [[settings.green, 'green'], [settings.redMax, 'red']]) {
    g += `<line x1="${P.l}" x2="${W - P.r}" y1="${yOf.right(v)}" y2="${yOf.right(v)}" stroke="var(--muted)" stroke-dasharray="3 4" opacity=".6"/>`;
    above += text(W - P.r - 2, yOf.right(v) - 3, `${name} ${v}`, `font-size="9" text-anchor="end" ${halo}`);
  }
  g += xLabels(series.days, x, W - P.r, H);

  // lines: recovery underneath, training on top; a gap wherever a value is missing
  for (const l of [...LINE_KEYS.slice(2), ...LINE_KEYS.slice(0, 2)]) {
    if (l.side === 'right' && !showRecovery) continue;
    let seg = [];
    const flush = () => {
      if (seg.length > 1) g += `<path d="${smoothPath(seg)}" fill="none" stroke="var(${l.color})" stroke-width="2.5" stroke-linecap="round"${l.dashed ? ' stroke-dasharray="6 4"' : ''}/>`;
      seg = [];
    };
    series[l.key].forEach((v, i) => { if (v == null) flush(); else seg.push([x(i), yOf[l.side](v)]); });
    flush();
  }

  // risk strip along the bottom: one rectangle per run of equal state
  const dayW = iw / Math.max(1, n - 1);
  for (let i = 0; i < n;) {
    let j = i; while (j + 1 < n && series.risk[j + 1] === series.risk[i]) j++;
    if (series.risk[i]) {
      const x0 = Math.max(P.l, x(i) - dayW / 2), x1 = Math.min(W - P.r, x(j) + dayW / 2);
      g += `<rect x="${x0.toFixed(1)}" y="${H - P.b - 5}" width="${Math.max(1.5, x1 - x0).toFixed(1)}" height="5" fill="var(--red)" opacity="${series.risk[i] === 'spike' ? 0.9 : 0.28}"/>`;
    }
    i = j + 1;
  }

  // injuries: red vertical lines
  for (const inj of series.injuries) {
    const xi = x(series.days.indexOf(inj.date));
    g += `<line x1="${xi}" x2="${xi}" y1="${P.t}" y2="${H - P.b}" stroke="var(--red)" stroke-width="2"/>`;
    above += `<text x="${xi + 3}" y="${P.t + 9}" font-size="9" fill="var(--red)" ${halo}>injury</text>`;
  }

  // touch read-out: crosshair + one dot per line (hidden until touched)
  above += `<line class="xh" y1="${P.t}" y2="${H - P.b}" stroke="var(--text)" opacity="0"/>`;
  above += LINE_KEYS.map(l => `<circle class="xd" data-key="${l.key}" r="5" fill="var(${l.color})" stroke="var(--text)" stroke-width="1.5" opacity="0"/>`).join('');

  svg.setAttribute('viewBox', `0 0 ${W} ${H}`);
  svg.innerHTML = g + above;
  svg._chart = { series, showRecovery, x, n, iw, W, P, yOf };
}

export function hideTip(svg, tip) {
  tip.classList.add('hidden');
  svg.querySelectorAll('.xh, .xd').forEach(el => el.setAttribute('opacity', 0));
}

/** Show the values for the day under clientX. `card` is the positioned parent of `tip`. */
export function showTip(svg, tip, card, clientX) {
  const c = svg._chart; if (!c) return;
  const rect = svg.getBoundingClientRect();
  const px = (clientX - rect.left) * (c.W / rect.width);
  const i = Math.max(0, Math.min(c.n - 1, Math.round((px - c.P.l) / (c.iw / Math.max(1, c.n - 1)))));
  const s = c.series, xi = c.x(i);

  const xh = svg.querySelector('.xh'); xh.setAttribute('x1', xi); xh.setAttribute('x2', xi); xh.setAttribute('opacity', 0.5);
  for (const dot of svg.querySelectorAll('.xd')) {
    const l = LINE_KEYS.find(k => k.key === dot.dataset.key), v = s[l.key][i];
    const visible = v != null && (l.side === 'left' || c.showRecovery);
    dot.setAttribute('opacity', visible ? 1 : 0);
    if (visible) { dot.setAttribute('cx', xi); dot.setAttribute('cy', c.yOf[l.side](v)); }
  }

  // tooltip content: user text goes in with textContent only
  tip.textContent = '';
  const add = (cls, txt) => { const el = document.createElement('div'); el.className = cls; el.textContent = txt; tip.appendChild(el); return el; };
  const row = l => {
    const r = add('t-row', '');
    r.innerHTML = `<svg width="14" height="4"><line x1="0" y1="2" x2="14" y2="2" stroke="var(${l.color})" stroke-width="3"${l.dashed ? ' stroke-dasharray="4 2"' : ''}/></svg>`;
    const b = document.createElement('b'); b.textContent = fmt1(s[l.key][i]); r.appendChild(b);
    const lab = document.createElement('span'); lab.textContent = l.label.replace('Recovery ', ''); r.appendChild(lab);
  };
  add('t-date', `${fmtDayLong(s.days[i])} ${s.days[i].slice(0, 4)}`);
  add('t-sec', 'Training load (RPE × h)');
  row(LINE_KEYS[0]); row(LINE_KEYS[1]);
  const sp = s.spike[i];
  if (sp && sp.ratio != null) add('t-row', `${sp.ratio.toFixed(2)}× usual week${sp.spike ? ' · SPIKE' : ''}`);
  for (const inj of s.injuries.filter(x => x.date === s.days[i])) add('t-row', 'Injury' + (inj.note ? ': ' + inj.note : ''));
  if (c.showRecovery) { add('t-sec', 'Recovery (1–10)'); row(LINE_KEYS[2]); row(LINE_KEYS[3]); }

  tip.classList.remove('hidden');
  const box = card.getBoundingClientRect(), cx = clientX - box.left, tw = tip.offsetWidth;
  tip.style.left = Math.max(8, Math.min(box.width - tw - 8, cx < box.width / 2 ? cx + 14 : cx - tw - 14)) + 'px';
  tip.style.top = (rect.top - box.top + 4) + 'px';
}
