// Pure calculations: no screen, no storage, no network. Everything comes in as arguments,
// so this file can be tested on its own (tests/model.test.mjs).
//
// Dates are local calendar days written 'YYYY-MM-DD'. Strings in that form sort and compare
// correctly with < and >, so no Date objects are needed for day logic.
// A window "(end - days, end]" means the `days` days ending on `end`, including `end`.

export const DEFAULT_SETTINGS = {
  weights: { sleep: 0.4, stress: 0.2, body: 0.2, motivation: 0.2 },
  green: 7.5,      // readiness green at or above
  redMax: 6,       // readiness red at or below (amber in between)
  spikeRatio: 1.5, // 7-day load / average week of the 4 weeks before
  spikeBase: 15,   // ...only counts when that average week is at least this
  riskWeeks: 6,    // keep warning this long after a spike
};

// ---------------------------------------------------------------- dates

const pad = n => String(n).padStart(2, '0');
export const todayISO = (now = new Date()) => `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
export const dayNum = iso => { const [y, m, d] = iso.split('-').map(Number); return Date.UTC(y, m - 1, d) / 864e5; };
export const fromDayNum = n => new Date(n * 864e5).toISOString().slice(0, 10);
export const addDays = (iso, n) => fromDayNum(dayNum(iso) + n);
export function daysBetween(from, to) { // inclusive list
  const out = [];
  for (let n = dayNum(from), end = dayNum(to); n <= end; n++) out.push(fromDayNum(n));
  return out;
}

// ---------------------------------------------------------------- recovery check-ins

export const QUESTIONS = [
  { key: 'sleep', max: 10, title: 'Sleep', hint: 'Quality and duration of last night’s sleep', lo: 'awful', hi: 'perfect' },
  { key: 'stress', max: 5, title: 'Stress', hint: 'Stress level during the day', lo: 'very stressed', hi: 'rested' },
  { key: 'body', max: 5, title: 'Body feel', hint: 'Soreness, fingers, skin, niggles', lo: 'wrecked', hi: 'fresh' },
  { key: 'motivation', max: 5, title: 'Motivation and energy', hint: 'Psyche and general energy', lo: 'none', hi: 'psyched' },
];

/** Day score 1-10. 1-5 ratings are stretched to 1-10 first (1 -> 1, 3 -> 5.5, 5 -> 10). Same formula as the sheet. */
export function scoreOf(entry, settings) {
  if (entry.status !== 'logged') return null;
  const w = settings.weights, to10 = v => 1 + (v - 1) * 2.25;
  return w.sleep * entry.sleep + w.stress * to10(entry.stress) + w.body * to10(entry.body) + w.motivation * to10(entry.motivation);
}

/** 'green' | 'amber' | 'red' | null. Judged on the value as shown (1 decimal). */
export function bandOf(value, settings) {
  if (value == null) return null;
  const v = Math.round(value * 10) / 10;
  return v >= settings.green ? 'green' : v <= settings.redMax ? 'red' : 'amber';
}

/** Average score of logged days in (end - days, end]. Missed days are left out. */
export function rollingAvg(entries, endIso, days) {
  const start = addDays(endIso, -days);
  const xs = entries.filter(e => e.status === 'logged' && e.score != null && e.date > start && e.date <= endIso);
  return { avg: xs.length ? xs.reduce((s, e) => s + e.score, 0) / xs.length : null, n: xs.length };
}

/** Days still to log, oldest first. Check-ins are kept in order: day after the last entry up to today. */
export function daysToLog(entries, today) {
  if (!entries.length) return [today];
  const next = addDays(entries[entries.length - 1].date, 1);
  return next <= today ? daysBetween(next, today) : [];
}

// ---------------------------------------------------------------- training load

export const sessionLoad = (rpe, minutes) => rpe * minutes / 60; // RPE x hours

/**
 * Daily training load for fast window sums.
 * - Weekly history (RPE.xlsx) is spread evenly over its Mon-Sun, so a window that covers part of a
 *   week counts only that part. On Sundays the 7-day load equals that week's value exactly.
 * - App sessions count only after the last history week, so nothing is counted twice.
 * - A history week with no value makes any window touching it unknown (null).
 */
export function buildLoadIndex(history, sessions, today) {
  const perDay = new Map(), missing = new Set();
  const add = (iso, v) => perDay.set(iso, (perDay.get(iso) || 0) + v);
  const historyEnd = history.length ? history[history.length - 1].sunday : '';
  for (const w of history) for (let k = 0; k < 7; k++) {
    const d = addDays(w.sunday, -k);
    if (w.load == null) missing.add(d); else add(d, w.load / 7);
  }
  for (const s of sessions) if (s.date > historyEnd) add(s.date, s.load);

  const dates = [...perDay.keys(), ...missing].sort();
  const first = dates[0] || '';
  const base = dayNum(first || today);
  const len = Math.max(dayNum(today), dates.length ? dayNum(dates[dates.length - 1]) : 0) - base + 1;
  const cumLoad = new Float64Array(len), cumMissing = new Int32Array(len); // running totals per day
  for (let i = 0; i < len; i++) {
    const iso = fromDayNum(base + i);
    cumLoad[i] = (i ? cumLoad[i - 1] : 0) + (perDay.get(iso) || 0);
    cumMissing[i] = (i ? cumMissing[i - 1] : 0) + (missing.has(iso) ? 1 : 0);
  }
  const upTo = (arr, iso) => { const i = dayNum(iso) - base; return i < 0 ? 0 : arr[Math.min(i, len - 1)]; };

  return {
    first, historyEnd, perDay,
    /** Total load in (end - days, end], or null if the window touches a history week with no value. */
    window(endIso, days) {
      const start = addDays(endIso, -days);
      if (upTo(cumMissing, endIso) - upTo(cumMissing, start) > 0) return null;
      return upTo(cumLoad, endIso) - upTo(cumLoad, start);
    },
  };
}

export const acuteLoad = (idx, d) => idx.window(d, 7);                                        // 7-day load
export const chronicLoad = (idx, d) => { const s = idx.window(d, 28); return s == null ? null : s / 4; }; // 28-day weekly average

/** Last 7 days vs the average week of the 4 weeks before them. Rule fitted to the 3 past injuries. */
export function spikeAt(idx, d, settings) {
  const acute = idx.window(d, 7), before = idx.window(addDays(d, -7), 28);
  if (acute == null || before == null) return null;
  const base = before / 4, ratio = base > 0 ? acute / base : null;
  return { acute, base, ratio, spike: ratio != null && ratio >= settings.spikeRatio && base >= settings.spikeBase };
}

/** Most recent spike within the risk window up to `today`, or null. */
export function lastSpike(idx, today, settings) {
  for (let k = 0; k <= settings.riskWeeks * 7; k++) {
    const d = addDays(today, -k), sp = spikeAt(idx, d, settings);
    if (sp && sp.spike) return { date: d, daysAgo: k, ...sp };
  }
  return null;
}

/** Everything the history chart draws for the days from..to. */
export function chartSeries({ idx, entries, injuries, settings, from, to }) {
  const days = daysBetween(from, to);
  const hasLoad = d => idx.first && d >= idx.first;
  const spike = days.map(d => spikeAt(idx, d, settings));
  // risk strip: 'spike' on spike days, 'risk' in the weeks after one (a spike just before `from` counts too)
  const win = settings.riskWeeks * 7;
  let lastSpikeAt = -Infinity;
  for (let k = 1; k <= win; k++) { const sp = spikeAt(idx, addDays(from, -k), settings); if (sp && sp.spike) { lastSpikeAt = -k; break; } }
  const risk = spike.map((sp, i) => {
    if (sp && sp.spike) { lastSpikeAt = i; return 'spike'; }
    return i - lastSpikeAt <= win ? 'risk' : null;
  });
  return {
    from, to, days, spike, risk,
    acute: days.map(d => hasLoad(d) ? acuteLoad(idx, d) : null),
    chronic: days.map(d => hasLoad(d) ? chronicLoad(idx, d) : null),
    rec7: days.map(d => rollingAvg(entries, d, 7).avg),
    rec30: days.map(d => rollingAvg(entries, d, 30).avg),
    injuries: injuries.filter(x => x.date >= from && x.date <= to),
  };
}

// ---------------------------------------------------------------- formatting

export const fmt1 = v => v == null ? '–' : (Math.round(v * 10) / 10).toFixed(1);
/** Minutes as hours: 75 -> '1¼', 90 -> '1½', 100 -> '1.67'. */
export function fmtHours(minutes) {
  const h = Math.round(minutes / 60 * 100) / 100, whole = Math.floor(h);
  const frac = { 0.25: '¼', 0.5: '½', 0.75: '¾' }[+(h - whole).toFixed(2)];
  return frac ? (whole ? whole + frac : frac) : String(h);
}
const localDate = iso => { const [y, m, d] = iso.split('-').map(Number); return new Date(y, m - 1, d); };
export const fmtDay = iso => localDate(iso).toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short' });
export const fmtDayLong = iso => localDate(iso).toLocaleDateString('en-GB', { weekday: 'long', day: 'numeric', month: 'long' });
export const fmtDate = iso => localDate(iso).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' });
export const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;
