// What the phone remembers, and syncing it with the Google Sheet through the Apps Script.
// No screen code here: sync() reports what happened and app.js shows it.
import { DEFAULT_SETTINGS, scoreOf, sessionLoad } from './model.js';

const KEYS = { config: 'rc.cfg', sheet: 'rc.cache', pending: 'rc.pending', chart: 'rc.hist' };
const read = (key, fallback) => { try { const v = localStorage.getItem(key); return v ? JSON.parse(v) : fallback; } catch { return fallback; } };
const write = (key, value) => { try { localStorage.setItem(key, JSON.stringify(value)); } catch { /* private mode: keep in memory */ } };

/** Connection to the Apps Script: { url, token }, or null before setup. */
export let config = read(KEYS.config, null);

/** Last state received from the sheet (same shape as the Apps Script's JSON). */
export let sheet = { entries: [], sessions: [], injuries: [], history: [], settings: DEFAULT_SETTINGS, ...read(KEYS.sheet, {}) };

/** Saved on the phone but not yet in the sheet. Sent on every sync until the sheet has them. */
export const pending = { entries: [], sessions: [], injuries: [], ...read(KEYS.pending, {}) };
{ // one-time move from the three separate queues used before the refactor (Dec 2026)
  const old = { entries: 'rc.outbox', sessions: 'rc.train', injuries: 'rc.inj' };
  for (const [kind, key] of Object.entries(old)) {
    const items = read(key, null);
    if (items) { pending[kind].push(...items); localStorage.removeItem(key); write(KEYS.pending, pending); }
  }
}

/** History chart controls, remembered between visits. */
export const chartPrefs = { range: '1y', from: '', to: '', rec: false, ...read(KEYS.chart, {}) };
export const saveChartPrefs = () => write(KEYS.chart, chartPrefs);

export const settings = () => ({ ...DEFAULT_SETTINGS, ...sheet.settings });
export const pendingCount = () => pending.entries.length + pending.sessions.length + pending.injuries.length;
export const newId = () => (crypto.randomUUID ? crypto.randomUUID() : Date.now() + '-' + Math.random().toString(36).slice(2)).replace(/-/g, '');

// Bumped whenever the data changes, so app.js knows when to rebuild cached calculations.
let version = 0;
export const dataVersion = () => version;

const byDate = (a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0);

/** Sheet data plus pending items, each marked `pending`. Pending items get their score/load worked out here. */
export function merged() {
  const s = settings();
  const entryDates = new Set(sheet.entries.map(e => e.date));
  const mergeById = (fromSheet, queued, fill = x => x) => {
    const ids = new Set(fromSheet.map(x => x.id));
    return fromSheet.map(x => ({ ...x, pending: false }))
      .concat(queued.filter(x => !ids.has(x.id)).map(x => ({ ...fill(x), pending: true })))
      .sort(byDate);
  };
  return {
    entries: sheet.entries.map(e => ({ ...e, pending: false }))
      .concat(pending.entries.filter(e => !entryDates.has(e.date)).map(e => ({ ...e, score: scoreOf(e, s), pending: true })))
      .sort(byDate),
    sessions: mergeById(sheet.sessions, pending.sessions, x => ({ ...x, load: sessionLoad(x.rpe, x.minutes) })),
    injuries: mergeById(sheet.injuries, pending.injuries),
    history: sheet.history,
  };
}

/** Save something on the phone; it goes to the sheet on the next sync. kind: 'entries' | 'sessions' | 'injuries'. */
export function queue(kind, item) {
  pending[kind].push(item);
  write(KEYS.pending, pending);
  version++;
}

// ---------------------------------------------------------------- talking to the Apps Script

async function call(cfg, payload) {
  const res = payload
    ? await fetch(cfg.url, {
        method: 'POST', redirect: 'follow',
        headers: { 'Content-Type': 'text/plain;charset=utf-8' }, // plain text avoids a CORS preflight
        body: JSON.stringify({ token: cfg.token, ...payload }),
      })
    : await fetch(`${cfg.url}?token=${encodeURIComponent(cfg.token)}&t=${Date.now()}`, { redirect: 'follow' });
  const data = await res.json();
  if (!data.ok) throw new ServerError(data.error);
  return data;
}
class ServerError extends Error {}

/** Take the sheet's state and drop pending items it now holds. */
function accept(data) {
  sheet = { entries: data.entries || [], sessions: data.sessions || [], injuries: data.injuries || [], history: data.history || [], settings: data.settings || DEFAULT_SETTINGS };
  write(KEYS.sheet, sheet);
  const lastEntry = sheet.entries.length ? sheet.entries[sheet.entries.length - 1].date : '';
  const sessionIds = new Set(sheet.sessions.map(x => x.id)), injuryIds = new Set(sheet.injuries.map(x => x.id));
  pending.entries = pending.entries.filter(e => e.date > lastEntry); // older days are in the sheet or can't be added any more
  pending.sessions = pending.sessions.filter(x => !sessionIds.has(x.id));
  pending.injuries = pending.injuries.filter(x => !injuryIds.has(x.id));
  write(KEYS.pending, pending);
  version++;
  return { oldScript: !('history' in data) }; // a script deployment from before the history feature
}

/** Check new connection details; saves them only if the script answers. Throws with a readable message. */
export async function connect(url, token) {
  const data = await call({ url, token });
  config = { url, token };
  write(KEYS.config, config);
  return accept(data);
}

let syncing = false;
/**
 * Send pending items (if any) and fetch the sheet's state.
 * Returns { status: 'ok' | 'offline' | 'error' | 'busy', message?, oldScript? }.
 */
export async function sync() {
  if (!config) return { status: 'error', message: 'Not connected' };
  if (syncing) return { status: 'busy' };
  syncing = true;
  try {
    if (!pendingCount()) return { status: 'ok', ...accept(await call(config)) };
    try {
      return { status: 'ok', ...accept(await call(config, { action: 'sync', ...pending })) };
    } catch (err) {
      // The sheet refused something: refresh so the app shows what the sheet holds, then report it.
      if (err instanceof ServerError) accept(await call(config));
      throw err;
    }
  } catch (err) {
    if (err instanceof TypeError) return { status: 'offline' }; // fetch itself failed: no network
    return { status: 'error', message: err.message };
  } finally {
    syncing = false;
  }
}
