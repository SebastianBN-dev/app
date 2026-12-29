// Screens and buttons. Calculations: model.js. Phone storage + sync: store.js. Chart drawing: chart.js.
// Every screen is redrawn from scratch by render(); user input lives in the small `form` objects below.
import * as M from './model.js';
import * as store from './store.js';
import { drawChart, legendHtml, showTip, hideTip } from './chart.js';

// ---------------------------------------------------------------- helpers

const $ = id => document.getElementById(id);
const show = (id, visible = true) => $(id).classList.toggle('hidden', !visible);
const esc = s => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
/** Lists show today and the 6 days before it. */
const inLastWeek = (date, today) => date > M.addDays(today, -7) && date <= today;
const pendingTag = item => item.pending ? '<span class="tag pending-tag">not synced</span>' : '';
let toastTimer;
function toast(msg) {
  $('toast').textContent = msg; $('toast').classList.add('show');
  clearTimeout(toastTimer); toastTimer = setTimeout(() => $('toast').classList.remove('show'), 2600);
}

/** Everything render() needs, rebuilt only when the data or the date changes. */
let cache = {};
function data() {
  const today = M.todayISO(), key = `${store.dataVersion()}|${today}`;
  if (cache.key !== key) {
    const m = store.merged();
    cache = { key, today, ...m, settings: store.settings(), idx: M.buildLoadIndex(m.history, m.sessions, today) };
  }
  return cache;
}

function render() {
  const d = data();
  renderCheckin(d); renderReadiness(d); renderTraining(d); renderChart(d); renderInjuries(d); renderRecentDays(d);
}

// ---------------------------------------------------------------- daily check-in

const checkin = { ratings: {}, missedArmed: null }; // ratings tapped so far; day waiting for a 2nd "missed" tap

function buildQuestions() {
  $('questions').innerHTML = M.QUESTIONS.map(q => `
    <div class="q">
      <div class="q-top"><span class="q-title">${q.title}</span><span class="q-weight" data-weight="${q.key}"></span></div>
      <div class="q-hint">${q.hint}</div>
      <div class="scale${q.max === 5 ? ' five' : ''}" style="--n:${q.max}" data-key="${q.key}">
        ${Array.from({ length: q.max }, (_, i) => `<button type="button" data-v="${i + 1}">${i + 1}</button>`).join('')}
      </div>
      <div class="scale-ends"><span>1 = ${q.lo}</span><span>${q.max} = ${q.hi}</span></div>
    </div>`).join('');
  $('questions').addEventListener('click', ev => {
    const b = ev.target.closest('button'); if (!b) return;
    checkin.ratings[b.parentElement.dataset.key] = Number(b.dataset.v);
    renderCheckinForm();
  });
}

function renderCheckinForm() {
  const { settings } = data(), r = checkin.ratings;
  for (const el of $('questions').querySelectorAll('.scale'))
    for (const b of el.children) b.classList.toggle('sel', r[el.dataset.key] === Number(b.dataset.v));
  for (const q of M.QUESTIONS) $('questions').querySelector(`[data-weight="${q.key}"]`).textContent = Math.round(settings.weights[q.key] * 100) + '%';
  const complete = M.QUESTIONS.every(q => r[q.key]);
  $('btnSave').disabled = !complete;
  $('liveScore').textContent = complete ? M.fmt1(M.scoreOf({ status: 'logged', ...r }, settings)) : '–';
}

function renderCheckin({ entries, today }) {
  const toLog = M.daysToLog(entries, today), day = toLog[0];
  show('checkin', !!day); show('doneCard', !day);
  if (day) {
    $('checkin').dataset.date = day;
    $('ciLabel').textContent = day === today ? 'Today’s check-in' : 'Catch up';
    $('ciDate').textContent = M.fmtDayLong(day);
    $('ciCount').textContent = toLog.length > 1 ? `${toLog.length} days to log` : '';
    show('btnMissed', day !== today);
    $('btnMissed').textContent = checkin.missedArmed === day ? 'Tap again to confirm: mark as missed' : 'I can’t remember this day: mark as missed';
    renderCheckinForm();
  } else {
    const t = entries.find(e => e.date === today);
    $('doneText').textContent = t && t.score != null ? `Day score ${M.fmt1(t.score)}. See you tomorrow.` : 'See you tomorrow.';
  }
}

function saveCheckin(status) {
  const date = $('checkin').dataset.date;
  const entry = status === 'logged' ? { date, status, ...checkin.ratings } : { date, status };
  store.queue('entries', { ...entry, note: $('note').value.trim() });
  checkin.ratings = {}; checkin.missedArmed = null; $('note').value = '';
  window.scrollTo({ top: 0, behavior: 'smooth' });
  toast(status === 'logged' ? 'Saved ' + M.fmtDay(date) : M.fmtDay(date) + ' marked as missed');
  render(); sync();
}

// ---------------------------------------------------------------- readiness

const BAND_LABEL = { green: 'Ready to train hard', amber: 'Train easier', red: 'Rest' };

function renderReadiness({ entries, today, settings }) {
  const avg = days => M.rollingAvg(entries, today, days);
  const pip = v => { const b = M.bandOf(v, settings); return b ? `<span class="pip" style="background:var(--${b})"></span>` : ''; };
  const r2 = avg(2), r7 = avg(7), r30 = avg(30), band = M.bandOf(r2.avg, settings);
  $('avg2').textContent = M.fmt1(r2.avg);
  $('band').className = 'band ' + (band || 'none');
  $('band').textContent = BAND_LABEL[band] || 'No data yet';
  $('avg2n').textContent = r2.n ? `${r2.n} of 2 days logged` : 'Log a day to see your readiness';
  $('avg7').innerHTML = M.fmt1(r7.avg) + pip(r7.avg); $('avg7n').textContent = `7-day average · ${r7.n} days`;
  $('avg30').innerHTML = M.fmt1(r30.avg) + pip(r30.avg); $('avg30n').textContent = `30-day average · ${r30.n} days`;
}

// ---------------------------------------------------------------- training

const RPE_GUIDE = { 10: 'Testing and limit single moves', 9: 'Projecting', 7: 'Flash level', 5: 'Bouldering mileage (minimal pump)', 3: 'No pump at all' };
const DURATIONS = [30, 60, 75, 90, 120];
const training = { rpe: null }; // the other form fields live in their inputs

function rpeText(v) {
  if (!v || RPE_GUIDE[v]) return ''; // guide levels are highlighted in the list instead
  const levels = Object.keys(RPE_GUIDE).map(Number).sort((a, b) => a - b);
  const lo = levels.filter(k => k < v).pop(), hi = levels.find(k => k > v), name = k => RPE_GUIDE[k].toLowerCase();
  return lo ? `RPE ${v}: between ${name(lo)} (${lo}) and ${name(hi)} (${hi})` : `RPE ${v}: easier than ${name(hi)}`;
}

function buildTrainingForm() {
  $('tRpe').innerHTML = Array.from({ length: 10 }, (_, i) => `<button type="button" data-v="${i + 1}">${i + 1}</button>`).join('');
  $('tAnchors').innerHTML = Object.keys(RPE_GUIDE).reverse().map(k => `<li data-v="${k}"><b>${k}</b><span>${RPE_GUIDE[k]}</span></li>`).join('');
  $('tChips').innerHTML = DURATIONS.map(m => `<button type="button" data-m="${m}">${m >= 60 ? M.fmtHours(m) + ' h' : m + ' min'}</button>`).join('');
  const onPick = (id, attr, fn) => $(id).addEventListener('click', ev => { const el = ev.target.closest(`[${attr}]`); if (el) { fn(el.getAttribute(attr)); renderTrainingForm(); } });
  onPick('tRpe', 'data-v', v => { training.rpe = Number(v); });
  onPick('tAnchors', 'data-v', v => { training.rpe = Number(v); });
  onPick('tChips', 'data-m', m => { $('tMin').value = m; });
  for (const id of ['tStretch', 'tStrength'])
    $(id).addEventListener('click', () => $(id).setAttribute('aria-pressed', String($(id).getAttribute('aria-pressed') !== 'true')));
  $('tMin').addEventListener('input', renderTrainingForm);
  $('tDate').addEventListener('input', renderTrainingForm);
}

function openTrainingForm(open) {
  show('trainForm', open); show('btnTrain', !open);
  if (!open) return;
  training.rpe = null;
  $('tDate').value = $('tDate').max = M.todayISO();
  $('tMin').value = ''; $('tNote').value = '';
  for (const id of ['tStretch', 'tStrength']) $(id).setAttribute('aria-pressed', 'false');
  renderTrainingForm();
}

function renderTrainingForm() {
  const v = training.rpe, min = Math.round(Number($('tMin').value));
  for (const b of $('tRpe').children) b.classList.toggle('sel', Number(b.dataset.v) === v);
  for (const li of $('tAnchors').children) li.classList.toggle('sel', Number(li.dataset.v) === v);
  for (const b of $('tChips').children) b.classList.toggle('sel', Number(b.dataset.m) === min);
  $('tRpeVal').textContent = v ? `RPE ${v}` : '';
  $('tRpeDesc').textContent = rpeText(v);
  $('tLoad').textContent = v && min > 0 ? `${v} × ${M.fmtHours(min)} h = ${M.fmt1(M.sessionLoad(v, min))}` : '–';
  $('btnTrainSave').disabled = !(v && min >= 1 && min <= 600 && $('tDate').value && $('tDate').value <= M.todayISO());
}

function saveSession() {
  const s = {
    id: store.newId(), date: $('tDate').value, rpe: training.rpe, minutes: Math.round(Number($('tMin').value)),
    note: $('tNote').value.trim(),
    stretched: $('tStretch').getAttribute('aria-pressed') === 'true',
    strength: $('tStrength').getAttribute('aria-pressed') === 'true',
  };
  store.queue('sessions', s);
  openTrainingForm(false);
  toast(`Session saved: load ${M.fmt1(M.sessionLoad(s.rpe, s.minutes))}`);
  render(); sync();
}

/** The coloured box: spike now / in the risk window after one / big jump from a low base / building / steady. */
function spikeMessage(idx, today, s) {
  const now = M.spikeAt(idx, today, s), last = M.lastSpike(idx, today, s);
  if (!now || now.ratio == null) return { cls: '', lines: ['Spike check needs 5 weeks of training data.'] };
  const r = now.ratio.toFixed(2), rule = `A spike is ${s.spikeRatio}× or more (when your usual week is at least ${s.spikeBase}).`;
  if (now.spike) return { cls: 'warn', lines: [`Spike: your last 7 days are ${r}× your usual week.`,
    'Each of your 3 past injuries came 4–6 weeks after a spike like this. Plan a lighter week.'] };
  if (last) {
    const w = Math.floor(last.daysAgo / 7), ago = w ? M.plural(w, 'week') : M.plural(last.daysAgo, 'day');
    return { cls: 'warn', lines: [`Risk window: spike ${ago} ago (${last.ratio.toFixed(2)}×).`,
      `Your past injuries came 4–6 weeks after a spike. Avoid stacking more hard weeks until ${M.fmtDay(M.addDays(last.date, s.riskWeeks * 7))}. Now: ${r}× your usual week.`] };
  }
  if (now.ratio >= s.spikeRatio) return { cls: 'watch', lines: [`Big jump: last 7 days are ${r}× your usual week.`,
    `Your usual week is only ${M.fmt1(now.base)}, below ${s.spikeBase}, so this doesn't count as a spike. Jumps back after a break never came before an injury in your history, but build up gradually.`] };
  if (now.ratio >= 1.3) return { cls: 'watch', lines: [`Building: last 7 days are ${r}× your usual week.`, rule] };
  return { cls: '', lines: [`Steady: last 7 days are ${r}× your usual week.`, rule] };
}

function renderTraining({ idx, today, sessions, settings }) {
  $('load7').textContent = M.fmt1(M.acuteLoad(idx, today));
  $('load30').textContent = M.fmt1(M.chronicLoad(idx, today));
  const msg = spikeMessage(idx, today, settings);
  $('spikeBox').className = 'spike ' + msg.cls;
  $('spikeBox').innerHTML = msg.lines.map((t, i) => `<div${i ? ' class="sub"' : ''}>${esc(t)}</div>`).join('');
  const week = sessions.filter(x => inLastWeek(x.date, today));
  $('tHist').innerHTML = !week.length ? '<li class="muted small">No sessions in the last 7 days.</li>' : week.slice().reverse().map(x => `
    <li>
      <div>
        <div class="d">${M.fmtDay(x.date)} ${pendingTag(x)}</div>
        <div class="parts">RPE ${x.rpe} · ${M.fmtHours(x.minutes)} h${x.stretched ? ' · Stretched' : ''}${x.strength ? ' · Strength' : ''}${x.note ? ' · ' + esc(x.note) : ''}</div>
      </div>
      <div class="s">${M.fmt1(x.load)}</div>
    </li>`).join('');
}

// ---------------------------------------------------------------- history chart

const RANGE_DAYS = { '1m': 30, '3m': 91, '6m': 182, '1y': 365 };
const prefs = store.chartPrefs;

function chartRange({ today, entries, sessions, injuries, history }) {
  if (prefs.range === 'custom' && prefs.from && prefs.to && prefs.from <= prefs.to) return [prefs.from, prefs.to];
  if (prefs.range === 'all') {
    const firsts = [entries[0], sessions[0], injuries[0]].filter(Boolean).map(x => x.date);
    if (history.length) firsts.push(M.addDays(history[0].sunday, -6));
    const first = firsts.sort()[0];
    return [first && first < today ? first : M.addDays(today, -29), today];
  }
  return [M.addDays(today, -((RANGE_DAYS[prefs.range] || 365) - 1)), today];
}

function renderChart(d) {
  const [from, to] = chartRange(d);
  const series = M.chartSeries({ idx: d.idx, entries: d.entries, injuries: d.injuries, settings: d.settings, from, to });
  for (const b of $('hRange').children) b.classList.toggle('sel', b.dataset.r === prefs.range);
  show('hCustom', prefs.range === 'custom');
  $('hFrom').value = from; $('hTo').value = to; $('hFrom').max = $('hTo').max = d.today;
  $('hRec').setAttribute('aria-pressed', String(prefs.rec));
  $('hRec').textContent = prefs.rec ? '✓ Recovery shown' : '+ Show recovery';
  show('hAxisR', prefs.rec);
  $('hLegend').innerHTML = legendHtml(prefs.rec);
  drawChart($('hChart'), series, { showRecovery: prefs.rec, settings: d.settings });
  hideTip($('hChart'), $('hTip'));

  const inRange = x => x >= from && x <= to;
  const weeks = d.history.filter(w => w.load != null && inRange(w.sunday)).length;
  const trainDays = new Set(d.sessions.filter(x => x.date > d.idx.historyEnd && inRange(x.date)).map(x => x.date)).size;
  const checkins = d.entries.filter(e => e.status === 'logged' && inRange(e.date)).length;
  $('hNote').textContent = `${M.fmtDate(from)} – ${M.fmtDate(to)} · ` +
    (weeks ? `${M.plural(weeks, 'week')} of history (spread evenly over each week) + ` : '') +
    `${M.plural(trainDays, 'logged training day')}` + (prefs.rec ? ` · ${M.plural(checkins, 'check-in')}` : '') +
    '. Training: days without a session count as 0. Recovery: days without a check-in are left out.';
}

function wireChart() {
  const setPrefs = changes => { Object.assign(prefs, changes); store.saveChartPrefs(); renderChart(data()); };
  $('hRange').addEventListener('click', ev => {
    const b = ev.target.closest('button'); if (!b) return;
    const firstCustom = b.dataset.r === 'custom' && !prefs.from;
    setPrefs(firstCustom ? { range: 'custom', from: M.addDays(M.todayISO(), -89), to: M.todayISO() } : { range: b.dataset.r });
  });
  const onDate = () => {
    const [f, t] = [$('hFrom').value, $('hTo').value].sort();
    if (f && t) setPrefs({ range: 'custom', from: f, to: t });
  };
  $('hFrom').addEventListener('change', onDate); $('hTo').addEventListener('change', onDate);
  $('hRec').addEventListener('click', () => setPrefs({ rec: !prefs.rec }));
  const svg = $('hChart'), tip = $('hTip'), card = $('histCard');
  for (const type of ['pointermove', 'pointerdown']) svg.addEventListener(type, ev => showTip(svg, tip, card, ev.clientX));
  svg.addEventListener('pointerleave', ev => { if (ev.pointerType === 'mouse') hideTip(svg, tip); });
  document.addEventListener('pointerdown', ev => { if (!ev.target.closest('.hchart')) hideTip(svg, tip); });
  let resizeTimer; window.addEventListener('resize', () => { clearTimeout(resizeTimer); resizeTimer = setTimeout(() => renderChart(data()), 150); });
}

// ---------------------------------------------------------------- injuries

function openInjuryForm(open) {
  show('injForm', open); show('btnInj', !open);
  if (open) { $('iDate').value = $('iDate').max = M.todayISO(); $('iNote').value = ''; }
}

function saveInjury() {
  const date = $('iDate').value;
  if (!date || date > M.todayISO()) return toast('Pick a date up to today');
  store.queue('injuries', { id: 'inj' + store.newId(), date, note: $('iNote').value.trim() });
  openInjuryForm(false);
  toast('Injury logged');
  render(); sync();
}

function renderInjuries({ injuries }) {
  $('iHist').innerHTML = injuries.slice().reverse().map(x => `
    <li><div>
      <div class="d">${M.fmtDay(x.date)} ${x.date.slice(0, 4)} ${pendingTag(x)}</div>
      <div class="parts">${esc(x.note || '')}</div>
    </div></li>`).join('');
}

// ---------------------------------------------------------------- recent days

function renderRecentDays({ entries, sessions, settings, today }) {
  const loadByDay = new Map();
  for (const x of sessions) loadByDay.set(x.date, (loadByDay.get(x.date) || 0) + x.load);
  const loadOn = date => loadByDay.get(date) || 0;
  const week = entries.filter(e => inLastWeek(e.date, today));
  $('hist').innerHTML = week.length ? week.slice().reverse().map(e => {
    const parts = [e.status === 'logged' ? `Sleep ${e.sleep}/10 · Stress ${e.stress}/5 · Body ${e.body}/5 · Motivation ${e.motivation}/5` : 'Missed'];
    if (loadOn(e.date)) parts.push('Load ' + M.fmt1(loadOn(e.date)));
    if (e.note) parts.push(esc(e.note));
    const score = e.status === 'logged'
      ? `<div class="s" style="color:var(--${M.bandOf(e.score, settings) || 'text'})">${M.fmt1(e.score)}</div>`
      : '<span class="tag">missed</span>';
    return `<li><div><div class="d">${M.fmtDay(e.date)} ${pendingTag(e)}</div><div class="parts">${parts.join(' · ')}</div></div>${score}</li>`;
  }).join('') : '<li class="muted small">No check-ins in the last 7 days.</li>';
}

// ---------------------------------------------------------------- sync + setup screen

function setSyncStatus(state, text) { $('syncDot').className = 'dot ' + state; $('syncText').textContent = text; }

async function sync() {
  if (!store.config) return;
  setSyncStatus('busy', 'Syncing');
  const r = await store.sync();
  if (r.status === 'busy') return;
  if (r.status === 'ok') setSyncStatus('ok', 'Synced');
  else if (r.status === 'offline') setSyncStatus('off', store.pendingCount() ? `Offline · ${store.pendingCount()} waiting` : 'Offline');
  else { setSyncStatus('err', 'Sync error'); toast(r.message); }
  if (r.oldScript) setTimeout(() => toast('Your Apps Script is an old version: in Apps Script, Deploy > Manage deployments > edit > New version'), 400);
  render();
}

function showSetup(cancelable) {
  show('setup'); show('app', false); show('btnCancelSetup', cancelable); show('setupErr', false);
  $('inUrl').value = store.config ? store.config.url : '';
  $('inToken').value = store.config ? store.config.token : '';
}
function showApp() { show('setup', false); show('app'); }

async function connect() {
  const url = $('inUrl').value.trim(), token = $('inToken').value.trim();
  const fail = msg => { $('setupErr').textContent = msg; show('setupErr'); };
  if (!/^https:\/\/script\.google(usercontent)?\.com\/.+\/exec$/.test(url)) return fail('The URL should start with https://script.google.com/ and end with /exec.');
  if (!token) return fail('Paste the token too.');
  $('btnConnect').disabled = true; $('btnConnect').textContent = 'Connecting…';
  try {
    await store.connect(url, token);
    showApp(); setSyncStatus('ok', 'Synced'); render(); sync();
  } catch (e) {
    fail('Could not connect: ' + (e.message || e));
  } finally {
    $('btnConnect').disabled = false; $('btnConnect').textContent = 'Connect';
  }
}

// ---------------------------------------------------------------- start

const on = (id, fn) => $(id).addEventListener('click', fn);
on('btnSave', () => saveCheckin('logged'));
on('btnMissed', () => {
  const day = $('checkin').dataset.date;
  if (checkin.missedArmed === day) return saveCheckin('missed');
  checkin.missedArmed = day; render(); // two taps instead of a browser dialog
  setTimeout(() => { if (checkin.missedArmed === day) { checkin.missedArmed = null; render(); } }, 4000);
});
on('btnTrain', () => openTrainingForm(true));
on('btnTrainCancel', () => openTrainingForm(false));
on('btnTrainSave', saveSession);
on('btnInj', () => openInjuryForm(true));
on('btnInjCancel', () => openInjuryForm(false));
on('btnInjSave', saveInjury);
on('btnSettings', () => showSetup(!!store.config));
on('btnCancelSetup', showApp);
on('btnConnect', connect);
window.addEventListener('online', sync);
document.addEventListener('visibilitychange', () => { if (!document.hidden) { render(); sync(); } });

buildQuestions();
buildTrainingForm();
wireChart();
if (store.config) { showApp(); render(); sync(); } else showSetup(false);
if ('serviceWorker' in navigator && location.protocol === 'https:') navigator.serviceWorker.register('sw.js');
