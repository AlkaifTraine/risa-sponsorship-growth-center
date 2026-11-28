import { initDB, onChange, all, one, scalar, resetDB, exportBytes, todayIST, readOnlyQuery } from './db.js';
import * as M from './metrics.js';
import { diagnostics } from './diagnostics.js';
import * as act from './actions.js';
import { Copilot, aiStatus } from './copilot.js';
import * as X from './experiments.js';

// ---------------------------------------------------------------------------------------------
// State & helpers
// ---------------------------------------------------------------------------------------------
const S = { asOfDate: null, route: 'overview', charts: {}, filters: { pipe: {}, brands: {}, tasks: {} }, drawerOpen: false, ai: null, prevNums: {}, intro: true, flash: null, replay: null, aiSeen: new Set() };
const $ = (sel, el = document) => el.querySelector(sel);
const $$ = (sel, el = document) => [...el.querySelectorAll(sel)];
const esc = v => String(v ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const inr = M.inr, pct = M.pct;
const A = () => M.cutoff(S.asOfDate);
const asOfLabel = () => S.asOfDate ? S.asOfDate : 'latest (all records including app edits)';
const fmtDate = d => d ? new Date(d.slice(0, 10) + 'T00:00:00Z').toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric', timeZone: 'UTC' }) : '–';
const fmtDT = d => d ? `${fmtDate(d)} ${d.slice(11, 16)}` : '–';
const n = x => (x ?? 0).toLocaleString('en-IN');
const stageLabel = s => ({ prospecting: 'Prospecting', contacted: 'Contacted', proposal_sent: 'Proposal sent', negotiating: 'Negotiating', partner_confirmed: 'Confirmed', lost: 'Lost', withdrawn: 'Withdrawn' }[s] || s);
const AV = ['#4C5BD4', '#2F7FA8', '#8A5AC2', '#C06A2B', '#2E8A7A', '#B84A6B', '#5C6478'];
const avatar = name => { const s = String(name || '?'); const ini = s.split(/\s+/).map(w => w[0]).join('').slice(0, 2).toUpperCase(); let h = 0; for (const ch of s) h = (h * 31 + ch.charCodeAt(0)) >>> 0; return `<span class="avatar" style="background:${AV[h % AV.length]}" aria-hidden="true">${esc(ini)}</span>`; };
const TS_LABEL = { todo: 'To do', in_progress: 'In progress', blocked: 'Blocked', done: 'Done' };
const vLabel = v => ({ SCALE: 'Scale', FIX: 'Fix', STOP: 'Stop', KEEP: 'Keep', 'TOO EARLY': 'Too early' }[v] || v);
const FL = k => { const m = { owner_name: 'Owner', due_date: 'Due date', opportunity_id: 'Deal', campaign_id: 'Campaign', amount_inr: 'Amount (₹)', paid_on: 'Paid on', team_hours_per_week: 'Team hours per week', budget_inr: 'Budget (₹)', spent_inr: 'Spent (₹)', proposed_value_inr: 'Proposed value (₹)', confirmed_value_inr: 'Confirmed value (₹)', related_type: 'Related to', related_id: 'Related ID' }; return m[k] || (k.charAt(0).toUpperCase() + k.slice(1).replace(/_/g, ' ')); };
const badge = (cls, text) => `<span class="badge b-${esc(cls)}">${esc(text ?? cls)}</span>`;

// ---------- motion helpers ----------
const reduceMotion = () => window.matchMedia('(prefers-reduced-motion: reduce)').matches;
const FMT = { inr: v => inr(v), pct: v => pct(v), int: v => n(Math.round(v)) };
/** A number that counts from its previous value when the page re-renders. */
const NUM = (key, val, fmt = 'int') => val == null || Number.isNaN(+val) ? FMT[fmt](val) : `<span class="num-t" data-num="${val}" data-key="${key}" data-fmt="${fmt}">${FMT[fmt](val)}</span>`;
function tweenNums(root, intro = false) {
  $$('[data-num]', root).forEach(el => {
    const key = el.dataset.key, to = +el.dataset.num, F = FMT[el.dataset.fmt] || FMT.int;
    const from = intro ? 0 : (S.prevNums[key] ?? to); S.prevNums[key] = to;
    if (reduceMotion() || from === to) { el.textContent = F(to); return; }
    const t0 = performance.now(), d = intro ? 900 : 600;
    el.textContent = F(from);
    const step = now => { const k = Math.min(1, (now - t0) / d), e = 1 - Math.pow(1 - k, 3); el.textContent = F(from + (to - from) * e); if (k < 1 && el.isConnected) requestAnimationFrame(step); };
    requestAnimationFrame(step);
  });
}
const snapNums = root => $$('[data-num]', root).forEach(el => { S.prevNums[el.dataset.key] = +el.dataset.num; });
function setAsOf(d) {
  S.asOfDate = d || null; $('#asof-date').value = d || '';
  const opt = [...$('#asof-preset').options].find(o => o.value === (d || ''));
  $('#asof-preset').value = opt ? opt.value : (d ? 'custom' : ''); $('.asof').classList.toggle('custom', !opt && !!d);
  render();
}

function toast(msg, err = false, action = null) {
  const t = document.createElement('div'); t.className = 'toast' + (err ? ' err' : ''); t.textContent = msg;
  if (action) { const b = document.createElement('button'); b.className = 'toast-act'; b.textContent = action.label; b.addEventListener('click', () => { t.remove(); action.run(); }); t.appendChild(b); }
  $('#toast').appendChild(t); setTimeout(() => t.remove(), err ? 6000 : action ? 7000 : 3000);
}
function modal(title, bodyHTML, { wide = false } = {}) {
  const root = $('#modal-root');
  root.innerHTML = `<div class="modal-bg"><div class="modal" style="${wide ? 'width:min(1000px,100%)' : ''}"><header><h3>${title}</h3><button class="btn ghost" data-close>✕</button></header><div class="body">${bodyHTML}</div></div></div>`;
  const bg = $('.modal-bg', root);
  bg.addEventListener('click', e => { if (e.target === bg || e.target.closest('[data-close]')) closeModal(); });
  return $('.modal', root);
}
function closeModal() { $('#modal-root').innerHTML = ''; }
function formData(form) { return Object.fromEntries(new FormData(form).entries()); }
function onSubmit(form, fn) {
  form.addEventListener('submit', async e => {
    e.preventDefault();
    const btn = $('button[type=submit]', form); if (btn) btn.disabled = true;
    try { await fn(formData(form)); } catch (err) { toast(err.message, true); } finally { if (btn) btn.disabled = false; }
  });
}
const ownerOptions = (sel) => act.teamList().map(o => `<option ${o.owner_name === sel ? 'selected' : ''}>${esc(o.owner_name)}</option>`).join('');
const campaignOptions = (sel) => all(`SELECT sponsor_campaign_id id, campaign_name n FROM campaigns`).map(c => `<option value="${c.id}" ${c.id === sel ? 'selected' : ''}>${esc(c.id)} ${esc(c.n)}</option>`).join('');
const destroyCharts = () => { Object.values(S.charts).forEach(c => c.destroy()); S.charts = {}; };

// ---------------------------------------------------------------------------------------------
// Boot
// ---------------------------------------------------------------------------------------------
const C = { cobalt: '#4C5BD4', cobaltInk: '#3440B5', wash: '#C9CEFA', ink: '#15171C', grey: '#D9DCE6', cash: '#12875A', hair: '#EFF0F2', amber: '#F0A23B', coral: '#D64545' };
function chartDefaults() {
  if (!window.Chart) return;
  Chart.defaults.font.family = "'Inter', ui-sans-serif, system-ui, sans-serif";
  Chart.defaults.font.size = 12;
  Chart.defaults.color = '#6B7080';
  Chart.defaults.borderColor = C.hair;
  Chart.defaults.plugins.legend.labels.usePointStyle = true;
  Chart.defaults.plugins.legend.labels.pointStyle = 'circle';
  Chart.defaults.plugins.legend.labels.boxWidth = 7;
  Chart.defaults.plugins.legend.labels.boxHeight = 7;
  Chart.defaults.plugins.legend.labels.padding = 16;
  Chart.defaults.plugins.tooltip.backgroundColor = '#15171C';
  Chart.defaults.plugins.tooltip.cornerRadius = 6;
  Chart.defaults.plugins.tooltip.padding = 10;
  Chart.defaults.plugins.tooltip.titleFont = { family: "'Inter'", weight: '600' };
  Chart.defaults.elements.bar.borderRadius = 4;
  Chart.defaults.elements.bar.borderSkipped = false;
  Chart.defaults.elements.line.borderCapStyle = 'round';
}

async function boot() {
  chartDefaults();
  await initDB();
  S.ai = new Copilot({ getAsOf: () => ({ asOf: A(), label: asOfLabel() }), onUpdate: () => renderCopilotEverywhere() });
  $('#asof-date').max = todayIST();
  $('#asof-preset').addEventListener('change', e => {
    const v = e.target.value;
    $('.asof').classList.toggle('custom', v === 'custom');
    if (v === 'custom') { $('#asof-date').showPicker?.(); return; }
    setAsOf(v || null);
  });
  $('#asof-date').addEventListener('change', e => setAsOf(e.target.value || null));
  initCmdk();
  $('#toggle-copilot').addEventListener('click', () => toggleDrawer());
  window.addEventListener('hashchange', route);
  onChange(() => { render(); });
  route();
  updateFoot();
  setTimeout(showGuide, 1800);
}
// First visit: a small guide to the three things worth trying. Dismissal is remembered in this browser.
function showGuide() {
  let seen = false; try { seen = localStorage.getItem('dealroom.guide') === 'done'; } catch {}
  if (seen || $('#guide')) return;
  const g = document.createElement('aside'); g.id = 'guide'; g.className = 'guide'; g.setAttribute('aria-label', 'Getting started');
  g.innerHTML = `<div class="g-head"><b>New here? Try these three</b><button class="btn ghost sm" data-gx aria-label="Dismiss">✕</button></div>
    <button class="g-step" data-g="replay"><span>1</span><div><b>Replay the season</b><small>Watch sponsors land, January to the festival</small></div></button>
    <button class="g-step" data-g="ask"><span>2</span><div><b>Ask the analyst</b><small>"Which campaign should we stop, and why?"</small></div></button>
    <button class="g-step" data-g="xp"><span>3</span><div><b>See next season's plan</b><small>₹29.6 L base cash and the five experiments</small></div></button>
    <p class="g-foot">Press <kbd data-modkey>Ctrl K</kbd> anytime to search or ask.</p>`;
  document.body.appendChild(g);
  const done = () => { try { localStorage.setItem('dealroom.guide', 'done'); } catch {} g.remove(); };
  $('[data-gx]', g).addEventListener('click', done);
  $('[data-g="replay"]', g).addEventListener('click', () => { g.querySelector('[data-g="replay"]').classList.add('done'); if (S.route !== 'overview') { S.autoplay = true; location.hash = '#/overview'; } else startReplay(); });
  $('[data-g="ask"]', g).addEventListener('click', () => { g.querySelector('[data-g="ask"]').classList.add('done'); askCopilot('Which campaign should we stop, which should we scale, and why?'); });
  $('[data-g="xp"]', g).addEventListener('click', () => { g.querySelector('[data-g="xp"]').classList.add('done'); location.hash = '#/experiments'; });
  const mac = /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent); $$('[data-modkey]', g).forEach(k => { k.textContent = mac ? '⌘K' : 'Ctrl K'; });
}
function toggleDrawer(force) {
  S.drawerOpen = force ?? !S.drawerOpen;
  if (S.route === 'copilot') S.drawerOpen = false;
  $('#drawer').classList.toggle('open', S.drawerOpen);
  document.body.classList.toggle('drawer-open', S.drawerOpen);
  if (S.drawerOpen) renderCopilot($('#drawer'));
}
async function updateFoot() {
  const edits = scalar(`SELECT COUNT(*) FROM activity_log`);
  const st = await aiStatus();
  const open = scalar(`SELECT COUNT(*) FROM tasks WHERE status != 'done'`);
  const tc = document.getElementById('task-count'); if (tc) tc.textContent = open || '';
  $('#side-foot').innerHTML = `<span><span class="dot ${st.configured ? 'on' : 'off'}"></span>Analyst ${st.configured ? 'online' : st.ok ? 'needs an API key' : 'offline'}</span>
    <span><span class="dot on"></span>CampusFest 2025 dataset</span>
    <span>${edits ? `${edits} change${edits === 1 ? '' : 's'} saved in this browser` : 'No local changes yet'}</span>`;
}

const ROUTES = {
  overview: ['Command center', 'Where the sponsorship target stands, and what to do about it this week.'],
  campaigns: ['Campaigns', 'Which channels turn brands into paying sponsors, and which to scale, fix or stop.'],
  experiments: ['Experiments', 'Next season\'s cash plan and the five bets behind it, each with a live signal, decision thresholds and an owner.'],
  pipeline: ['Pipeline & cash', 'Every deal by stage, how long it has sat there, and whether the money has arrived.'],
  brands: ['Brands', 'Every sponsor prospect, its qualification and its outreach history.'],
  tasks: ['Tasks', 'Who does what by when, including actions drafted by the analyst.'],
  copilot: ['Growth analyst', 'Ask about the live data. Every answer shows the queries behind it.'],
  data: ['Method', 'What is sourced and what is assumed, how each metric is defined, and every change made here.'],
};
function route() {
  const r = (location.hash.replace('#/', '') || 'overview').split('?')[0];
  const prev = S.route;
  S.route = ROUTES[r] ? r : 'overview';
  if (S.route !== prev) S.intro = true;
  stopReplay(false);
  $$('#nav a').forEach(a => a.classList.toggle('active', a.dataset.r === S.route));
  if (S.route === 'copilot') toggleDrawer(false);
  $('#toggle-copilot').hidden = S.route === 'copilot';
  const mainEl = document.querySelector('main'); if (mainEl) mainEl.scrollTop = 0;
  render();
}
function render() {
  destroyCharts();
  const [t, sub] = ROUTES[S.route];
  $('#page-title').textContent = t; $('#page-sub').textContent = sub;
  const v = $('#view');
  try {
    ({ overview: renderOverview, campaigns: renderCampaigns, experiments: renderExperiments, pipeline: renderPipeline, brands: renderBrands, tasks: renderTasks, copilot: renderCopilotPage, data: renderData })[S.route](v);
  } catch (e) { console.error(e); v.innerHTML = `<div class="card"><b>Something went wrong rendering this view.</b><pre class="mono">${esc(e.stack || e.message)}</pre></div>`; }
  if (S.drawerOpen) renderCopilot($('#drawer'));
  updateFoot();
}

function snapshotBanner(extra = '') {
  const edits = scalar(`SELECT COUNT(*) FROM activity_log`);
  return `<div class="banner"><b>${S.asOfDate ? `As of ${fmtDate(S.asOfDate)}` : 'Latest'}</b>
    <span>${S.asOfDate ? 'End of day, IST. Anything recorded later is excluded.' : 'All source records plus edits made here.'}</span>
    <span>CampusFest 2025 ran 12–13 April; records cover 15 January to 20 April.</span>
    ${edits ? `<span class="badge b-app">${edits} edit${edits > 1 ? 's' : ''} in this browser</span>` : ''} ${extra}</div>`;
}

// ---------------------------------------------------------------------------------------------
// Overview
// ---------------------------------------------------------------------------------------------
// The season runs 15 Jan to 20 Apr 2025; the last timeline stop is "now" (all records plus app edits).
const SEASON = { start: '2025-01-15', end: '2025-04-20', marks: [['2025-03-15', 'Plan revised'], ['2025-04-12', 'Festival']] };
const dayMs = 86400000;
const seasonDays = () => Math.round((Date.parse(SEASON.end) - Date.parse(SEASON.start)) / dayMs);
const idxToDate = i => i > seasonDays() ? null : new Date(Date.parse(SEASON.start) + i * dayMs).toISOString().slice(0, 10);
const dateToIdx = d => d == null ? seasonDays() + 1 : Math.max(0, Math.min(seasonDays(), Math.round((Date.parse(d) - Date.parse(SEASON.start)) / dayMs)));

function heroModel(cut) {
  const o = M.overview(cut), p = o.pipeline, t = o.target;
  const expWins = M.pipeline(cut).filter(x => x.is_open).reduce((s, x) => s + x.win_probability, 0);
  const collectible = o.cash.max_collectible_from_confirmed_cash_deals_inr || 0;
  const goal = t ? t.confirmed_partnerships_goal : Math.max(p.confirmed_partnerships, 1);
  const conf = p.confirmed_partnerships;
  return { o, p, t, expWins, collectible, goal, conf, exp: Math.round(expWins), gap: t ? Math.max(0, t.confirmed_gap) : 0,
    cashFrac: collectible ? Math.min(1, o.cash.cash_recorded_inr / collectible) : 0 };
}
const RING_R = 80, RING_C = 2 * Math.PI * RING_R;
function heroParts(m, asOf) {
  const { p, t, goal, conf, exp, gap } = m;
  return {
    eyebrow: `${asOf ? `As of the end of ${fmtDate(asOf)}` : 'Live, including your edits'}${t ? `, measured against the ${esc(t.version.replace(/ plan$/i, ''))} plan` : ''}`,
    head: t ? (gap > 0 ? `${NUM('h-gap', gap)} more sponsors to reach the goal of ${goal}.` : `Goal of ${goal} sponsors reached. Now collect the cash.`)
            : `${NUM('h-conf', conf)} sponsors confirmed so far.`,
    legend: `<span><i style="background:#eef0ff"></i>${conf} confirmed</span><span><i style="background:rgba(154,165,255,.7)"></i>${exp} expected from open deals</span><span><i style="background:rgba(255,255,255,.12)"></i>${Math.max(0, goal - conf - exp)} still unaccounted for</span>`,
    stats: `<span><b>${NUM('h-signed', p.confirmed_value_inr, 'inr')}</b>signed value</span>
      <span><b>${NUM('h-weighted', p.weighted_open_value_inr, 'inr')}</b>weighted open pipeline</span>
      <span><b>${NUM('h-stale', p.stale_open_opportunities)}</b>deals stuck over 14 days</span>
      <span><b>${NUM('h-avg', p.avg_confirmed_deal_inr, 'inr')}</b>average deal</span>`,
    ring: `<b>${NUM('h-cash', m.o.cash.cash_recorded_inr, 'inr')}</b><span>cash in the bank</span>`,
    cap: `${pct(m.cashFrac)} of the ${inr(m.collectible)} owed by confirmed cash sponsors`,
  };
}
function slotClass(m, i) { return i < m.conf ? (i >= m.goal ? 'over' : 'on') : i < m.conf + m.exp ? 'exp' : ''; }
function paintSlots(box, m, { stagger = false } = {}) {
  const count = Math.max(m.goal, m.conf);
  if (box.children.length !== count) {
    box.style.gridTemplateColumns = `repeat(${Math.min(count, 32)},1fr)`;
    box.innerHTML = Array.from({ length: count }, () => '<span class="slot"></span>').join('');
  }
  box.setAttribute('aria-label', `${m.conf} of ${m.goal} sponsor slots confirmed`);
  [...box.children].forEach((el, i) => {
    const cls = slotClass(m, i);
    el.title = cls === 'on' || cls === 'over' ? 'Confirmed' : cls === 'exp' ? 'Expected from open pipeline' : 'Still to win';
    if ((el.dataset.s || '') === cls) return;
    const apply = () => { el.className = `slot ${cls}${(cls === 'on' || cls === 'over') && !reduceMotion() ? ' pop' : ''}`; el.dataset.s = cls; };
    if (stagger && !reduceMotion()) setTimeout(apply, 260 + i * 30); else apply();
  });
}
function paintHero(m, asOf, { instant = false } = {}) {
  const hero = $('#hero'); if (!hero) return;
  const parts = heroParts(m, asOf);
  $('#h-eyebrow').innerHTML = parts.eyebrow; $('#h-head').innerHTML = parts.head; $('#h-legend').innerHTML = parts.legend;
  $('#h-stats').innerHTML = parts.stats; $('#h-ringc').innerHTML = parts.ring; $('#h-cap').innerHTML = parts.cap;
  $('#h-ringfg').setAttribute('stroke-dashoffset', RING_C * (1 - m.cashFrac));
  paintSlots($('#h-slots'), m);
  if (instant) snapNums(hero); else tweenNums(hero);
}
function replayLabel(i) { const d = idxToDate(i); return d ? fmtDate(d) : 'Now'; }

function bindReplay() {
  const range = $('#rp-range'), btn = $('#rp-play'), lab = $('#rp-date');
  if (!range) return;
  let raf = 0;
  const scrubTo = i => {
    range.value = i; lab.textContent = replayLabel(i);
    range.style.setProperty('--p', `${i / range.max * 100}%`);
    cancelAnimationFrame(raf);
    raf = requestAnimationFrame(() => { const d = idxToDate(i); paintHero(heroModel(M.cutoff(d)), d, { instant: true }); });
  };
  range.addEventListener('input', () => { stopReplay(false); $('#view').classList.add('replaying'); scrubTo(+range.value); });
  range.addEventListener('change', () => { $('#view').classList.remove('replaying'); setAsOf(idxToDate(+range.value)); });
  btn.addEventListener('click', () => S.replay ? stopReplay(true) : startReplay());
  S._scrubTo = scrubTo;
}
function startReplay() {
  const range = $('#rp-range'); if (!range) return;
  if (reduceMotion()) { setAsOf(null); return; }
  let i = +range.value >= +range.max ? 0 : +range.value;
  $('#view').classList.add('replaying'); $('#hero').classList.add('playing');
  $('#rp-play').setAttribute('aria-label', 'Pause replay');
  let last = performance.now();
  const STEP_MS = 75; // one day every 75 ms: the whole season in about 7 seconds
  const tick = now => {
    if (!S.replay || !range.isConnected) return;
    if (now - last >= STEP_MS) { last = now; i += 1; S._scrubTo(i); if (i >= +range.max) { stopReplay(true); return; } }
    S.replay = requestAnimationFrame(tick);
  };
  S._scrubTo(i);
  S.replay = requestAnimationFrame(tick);
}
function stopReplay(commit) {
  if (!S.replay) return;
  cancelAnimationFrame(S.replay); S.replay = null;
  const range = $('#rp-range');
  $('#view')?.classList.remove('replaying'); $('#hero')?.classList.remove('playing');
  if (commit && range) setAsOf(idxToDate(+range.value));
}

function renderOverview(v) {
  const intro = S.intro; S.intro = false;
  const m = heroModel(A());
  const o = m.o, p = m.p, t = m.t, f = o.funnel;
  const findings = diagnostics(A());
  const kpi = (l, val, s, frac, cls = '') => `<div class="kpi ${cls}"><div class="l">${l}</div><div class="v">${val}</div><div class="s">${s}</div>${frac != null ? `<div class="bar"><i style="--w:${Math.min(100, Math.max(0, frac * 100))}%"></i></div>` : ''}</div>`;
  const expWins = m.expWins;
  const wk = M.weeklySeries(A());
  const delta = (key) => {
    if (wk.length < 2) return '';
    const d = wk[wk.length - 1][key] - wk[wk.length - 2][key];
    if (!d) return '';
    return `<span class="delta ${d > 0 ? 'up' : 'down'}" title="Change over the last week">${d > 0 ? '+' : d < 0 ? '−' : ''}${Math.abs(d)} this week</span>`;
  };
  const cashFrac = m.cashFrac, goal = m.goal, conf = m.conf;
  const parts = heroParts(m, S.asOfDate);
  const days = seasonDays(), cur = dateToIdx(S.asOfDate);
  v.classList.toggle('intro', intro && !reduceMotion());
  v.innerHTML = `
    <section class="hero" id="hero" aria-label="Target status">
      <div>
        <p class="eyebrow" id="h-eyebrow">${parts.eyebrow}</p>
        <h2 id="h-head">${parts.head}</h2>
        <div class="slots" id="h-slots"></div>
        <div class="slot-legend" id="h-legend">${parts.legend}</div>
        <div class="hero-stats" id="h-stats">${parts.stats}</div>
      </div>
      <div class="ring-wrap">
        <div class="ring-box"><svg class="ring" viewBox="0 0 190 190" aria-hidden="true"><circle class="bg" cx="95" cy="95" r="${RING_R}"/><circle class="fg" id="h-ringfg" cx="95" cy="95" r="${RING_R}" stroke-dasharray="${RING_C}" stroke-dashoffset="${intro ? RING_C : RING_C * (1 - cashFrac)}" transform="rotate(-90 95 95)"/></svg>
        <div class="ring-center" id="h-ringc">${parts.ring}</div></div>
        <p class="ring-cap" id="h-cap">${parts.cap}</p>
        <a class="plan-link" href="#/experiments">Next season's plan: <b>${inr(X.PLAN.base)}</b> cash, stretch ${inr(X.PLAN.stretch)}</a>
      </div>
      <div class="replay">
        <button class="rp-play" id="rp-play" aria-label="Replay the season" title="Replay the season, day by day"><svg viewBox="0 0 24 24" class="i-play"><path d="M8 5.5v13l10.5-6.5z"/></svg><svg viewBox="0 0 24 24" class="i-pause"><path d="M8 5v14M16 5v14"/></svg></button>
        <div class="rp-track">
          <input type="range" id="rp-range" min="0" max="${days + 1}" step="1" value="${cur}" style="--p:${cur / (days + 1) * 100}%" aria-label="Move through the season" />
          <div class="rp-marks" aria-hidden="true">
            <span style="left:0%">15 Jan</span>
            ${SEASON.marks.map(([d, l]) => `<span class="mk" style="left:${dateToIdx(d) / (days + 1) * 100}%">${l}</span>`).join('')}
            <span style="left:100%">Now</span>
          </div>
        </div>
        <span class="rp-date" id="rp-date">${replayLabel(cur)}</span>
      </div>
    </section>
    <section class="focus" aria-label="This week's priorities">
      <div class="focus-head"><h2>Fix these first</h2><span class="muted small">The ${Math.min(3, findings.length)} highest-impact problems on this snapshot. ${findings.length > 3 ? `<button class="linkish" data-allchecks>See all ${findings.length} checks</button>` : ''}</span></div>
      <div class="focus-row">${findings.slice(0, 3).map((x, i) => `<article class="fcard ${x.severity}">
        <div class="fc-top">${badge(x.severity, x.severity)}<span class="muted small">${esc(x.area)}</span></div>
        <h3>${esc(x.title)}</h3><p>${esc(x.action.split('. ')[0].replace(/\.$/, ''))}.</p>
        <div class="fc-act"><button class="btn sm primary" data-task="${i}">Create task</button><button class="btn sm ghost" data-why="${i}">Ask why</button></div></article>`).join('')}</div>
    </section>
    <div class="kpis">
      ${kpi('Confirmed sponsors', `${NUM('k-conf', conf)}${t ? `<span class="muted"> / ${goal}</span>` : ''}${delta('confirmed')}`, t ? `${pct(t.confirmed_attainment)} of goal` : 'No target active yet', t ? t.confirmed_attainment : null, t && t.confirmed_gap <= 0 ? 'good' : 'warn')}
      ${kpi('Signed value', NUM('k-signed', p.confirmed_value_inr, 'inr'), `<b>${inr(p.confirmed_cash_type_value_inr)}</b> cash, ${inr(p.confirmed_in_kind_value_inr)} in-kind`, null)}
      ${kpi('Cash collected', NUM('k-cash', o.cash.cash_recorded_inr, 'inr'), `${o.cash.deals_with_payment} of ${conf} sponsors have paid`, cashFrac, 'cashk')}
      ${kpi('Qualified brands', `${NUM('k-qual', f.qualified_brands)}${t ? `<span class="muted"> / ${t.qualified_brands_goal}</span>` : ''}${delta('qualified')}`, t ? `${pct(t.qualified_attainment)} of goal` : '', t ? t.qualified_attainment : null, t && t.qualified_gap <= 0 ? 'good' : 'warn')}
      ${kpi('Open pipeline', NUM('k-open', p.open_value_inr, 'inr'), `${p.open_opportunities} deals, <b>${p.stale_open_opportunities} stale</b>`, p.open_value_inr ? p.weighted_open_value_inr / p.open_value_inr : null)}
      ${kpi('Win rate', NUM('k-win', p.win_rate_resolved, 'pct'), `${conf} won, ${p.lost} lost, ${p.withdrawn} withdrawn`, p.win_rate_resolved)}
    </div>
    <div class="grid g2">
      <div class="card"><div class="card-head"><div><h2>From prospect to cash</h2><p class="hint">Brands first, then deals. Each percentage is conversion from the step above.</p></div></div>
        <div class="funnel" id="funnel"></div>
        <p class="legend-note">A conversation is a positive or neutral reply, a meeting, an inbound form or a warm intro. Cash counts only payments logged here: the source data has no bank receipts.</p></div>
      <div class="card"><div class="card-head"><div><h2>Progress against the goal</h2><p class="hint">Weekly snapshots. The dashed goal steps up on 15 March, when the plan was revised.</p></div></div>
        <div class="chart-box"><canvas id="trend"></canvas></div></div>
    </div>
    <div class="grid g-6040">
      <div class="card" id="all-checks"><div class="card-head"><div><h2>All checks</h2><p class="hint">Rule-based checks on this snapshot. Each shows its evidence, the rule that fired and the action to take.</p></div>
        <button class="btn sm" id="ask-diag">Ask the analyst to prioritise</button></div>
        <div class="findings">${findings.map((x, i) => `
          <div class="finding ${x.severity}"><div class="ft">${badge(x.severity, x.severity === 'opportunity' ? 'opportunity' : x.severity)} ${esc(x.title)}</div>
          <div class="fe">${esc(x.evidence)}</div><div class="fa"><b>Action:</b> ${esc(x.action)}</div>
          <div class="row"><span class="fr">${esc(x.area)}. Rule: ${esc(x.rule)}</span><button class="btn sm" data-task="${i}">Create task</button></div></div>`).join('') || '<div class="empty">No issues detected on this snapshot.</div>'}
        </div></div>
      <div class="grid" style="align-content:start">
        <div class="card"><h2>Forecast and cash</h2><p class="hint">Projected value is confirmed value plus each open deal weighted by its win probability, learned only from deals already decided by this date.</p>
          <div class="kv">
            <div>Confirmed value</div><div><b>${inr(p.confirmed_value_inr)}</b> (${p.confirmed_partnerships} deals)</div>
            <div>Weighted open pipeline</div><div>${inr(p.weighted_open_value_inr)} of ${inr(p.open_value_inr)} open</div>
            <div>Projected total value</div><div><b>${inr(p.projected_total_value_inr)}</b></div>
            <div>Expected additional wins</div><div>${expWins.toFixed(1)} ${t ? `(gap to goal: ${Math.max(0, t.confirmed_gap)})` : ''}</div>
            <div>Collectible cash</div><div>${inr(o.cash.max_collectible_from_confirmed_cash_deals_inr)} from confirmed cash deals</div>
            <div>Cash recorded</div><div>${inr(o.cash.cash_recorded_inr)} ${o.cash.invoiced_inr ? `· invoiced ${inr(o.cash.invoiced_inr)}` : ''}</div>
          </div>
          <div class="chart-box" style="height:150px;margin-top:10px"><canvas id="cashbar"></canvas></div></div>
        <div class="card"><h2>Team</h2><p class="hint">Who owns which deals on this snapshot.</p><div id="owners"></div></div>
      </div>
    </div>`;

  // funnel
  const steps = [['Prospect brands', f.prospects_brands], ['Reached', f.reached_brands], ['In conversation', f.conversation_brands], ['Meeting held', f.meeting_held_brands],
    ['Qualified (latest)', f.qualified_brands], ['Opportunities', f.opportunities], ['Reached proposal', f.opportunities_reached_proposal], ['Confirmed', f.confirmed_partnerships]];
  const max = Math.max(1, f.prospects_brands);
  $('#funnel').innerHTML = steps.map((s, i) => `<div class="fstep"><div class="name">${s[0]}</div><div class="track"><div class="fill" style="--w:${Math.max(3, s[1] / max * 100)}%;--i:${i}">${n(s[1])}</div></div>
      <div class="conv">${i ? pct(steps[i - 1][1] ? s[1] / steps[i - 1][1] : null) : ''}</div></div>`).join('') +
    `<div class="fstep"><div class="name">Cash collected</div><div class="track"><div class="fill cash" style="--i:8;--w:${Math.max(3, o.cash.max_collectible_from_confirmed_cash_deals_inr ? o.cash.cash_recorded_inr / o.cash.max_collectible_from_confirmed_cash_deals_inr * 100 * (f.confirmed_partnerships / max) : 3)}%">${inr(o.cash.cash_recorded_inr)}</div></div><div class="conv" title="Share of collectible cash">${pct(o.cash.max_collectible_from_confirmed_cash_deals_inr ? o.cash.cash_recorded_inr / o.cash.max_collectible_from_confirmed_cash_deals_inr : 0)} ₹</div></div>`;

  // trend
  const w = wk;
  S.charts.trend = new Chart($('#trend'), {
    type: 'line',
    data: { labels: w.map(x => fmtDate(x.date).slice(0, 6)), datasets: [
      { label: 'Confirmed partnerships', data: w.map(x => x.confirmed), borderColor: C.cobalt, backgroundColor: 'rgba(76,91,212,.08)', fill: true, tension: 0.3, borderWidth: 2.5, pointRadius: 0 },
      { label: 'Confirmed goal', data: w.map(x => x.confirmed_goal), borderColor: C.cobalt, borderDash: [4, 4], stepped: true, borderWidth: 1.5, pointRadius: 0 },
      { label: 'Qualified brands', data: w.map(x => x.qualified), borderColor: C.ink, tension: 0, borderWidth: 1.5, pointRadius: 0 },
      { label: 'Qualified goal', data: w.map(x => x.qualified_goal), borderColor: C.ink, borderDash: [4, 4], stepped: true, borderWidth: 1, pointRadius: 0 },
    ] },
    options: { maintainAspectRatio: false, interaction: { mode: 'index', intersect: false }, plugins: { legend: { position: 'bottom', align: 'start' } }, scales: { x: { grid: { display: false } }, y: { beginAtZero: true, border: { display: false } } } },
  });
  S.charts.cash = new Chart($('#cashbar'), {
    type: 'bar',
    data: { labels: ['Value'], datasets: [
      { label: 'Collected', data: [o.cash.cash_recorded_inr], backgroundColor: C.cash },
      { label: 'Confirmed, not yet paid', data: [Math.max(0, p.confirmed_cash_type_value_inr - o.cash.cash_recorded_inr)], backgroundColor: C.cobalt },
      { label: 'In-kind (no cash)', data: [p.confirmed_in_kind_value_inr], backgroundColor: C.grey },
      { label: 'Weighted open pipeline', data: [p.weighted_open_value_inr], backgroundColor: C.wash },
    ] },
    options: { indexAxis: 'y', maintainAspectRatio: false, plugins: { legend: { position: 'bottom', align: 'start' }, tooltip: { callbacks: { label: c => `${c.dataset.label}: ${inr(c.raw)}` } } },
      scales: { x: { stacked: true, ticks: { callback: v => inr(v) } }, y: { stacked: true, display: false } } },
  });
  const owners = M.ownerPerformance(A());
  $('#owners').innerHTML = `<table class="t"><tr><th>Owner</th><th class="n">Opps</th><th class="n">Won</th><th class="n">Open</th><th class="n">Value won</th><th class="n">Brands</th><th class="n">Open tasks</th></tr>
    ${owners.map(x => `<tr><td><span class="who">${avatar(x.owner_name)}${esc(x.owner_name)}</span></td><td class="n">${x.opportunities}</td><td class="n">${x.confirmed ?? 0}</td><td class="n">${x.open_opps ?? 0}</td><td class="n">${inr(x.confirmed_value_inr)}</td><td class="n">${x.brands_owned}</td><td class="n">${x.open_tasks}</td></tr>`).join('')}</table>`;
  $$('[data-task]', v).forEach(b => b.addEventListener('click', () => {
    const x = findings[+b.dataset.task];
    taskModal({ title: x.action.split('.')[0].slice(0, 90), description: `${x.title}\n\nEvidence: ${x.evidence}\nAction: ${x.action}`, priority: x.severity === 'high' ? 'high' : 'medium',
      related_type: x.campaign_id ? 'campaign' : 'segment', related_id: x.campaign_id || x.id, related_name: x.title, rationale: `Diagnostic rule: ${x.rule}` });
  }));
  paintSlots($('#h-slots'), m, { stagger: intro });
  if (intro) requestAnimationFrame(() => requestAnimationFrame(() => $('#h-ringfg')?.setAttribute('stroke-dashoffset', RING_C * (1 - cashFrac))));
  tweenNums(v, intro);
  bindReplay();
  if (S.autoplay) { S.autoplay = false; setTimeout(startReplay, 400); }
  $('[data-allchecks]', v)?.addEventListener('click', () => $('#all-checks').scrollIntoView({ behavior: reduceMotion() ? 'auto' : 'smooth', block: 'start' }));
  $$('[data-why]', v).forEach(b => b.addEventListener('click', () => { const x = findings[+b.dataset.why];
    askCopilot(`Explain this finding with evidence from the data, and tell me the single most valuable action and who should own it: "${x.title}". ${x.evidence}`); }));
  $('#ask-diag').addEventListener('click', () => askCopilot('Look at the current diagnostics and tell me the 3 actions that would add the most to our target and cash collection, with evidence. Then propose tasks for them.'));
}

// ---------------------------------------------------------------------------------------------
// Campaigns
// ---------------------------------------------------------------------------------------------
function renderCampaigns(v) {
  const rows = M.campaignPerformance(A());
  const tot = k => rows.reduce((s, r) => s + (r[k] || 0), 0);
  // Column spec: core columns always show; the rest appear with "More columns".
  const COLS = [
    { h: 'Campaign', core: 1, td: r => `<b>${esc(r.campaign)}</b><div class="muted small">${r.campaign_id}, ${esc(r.channel)}, ${r.group}${r.status !== 'active' ? ` ${badge('high', r.status)}` : ''}</div>`, tot: '<b>Total</b>' },
    { h: 'Verdict', core: 1, td: r => `<span title="${esc(r.verdict_reason)}">${badge(r.verdict, vLabel(r.verdict))}</span>`, tot: '' },
    { h: 'Attempts', n: 1, core: 1, td: r => r.attempts, tot: tot('attempts') },
    { h: 'Brands', n: 1, td: r => r.brands_reached, tot: '–' },
    { h: 'Conv. rate', n: 1, td: r => pct(r.conversation_rate), tot: '' },
    { h: 'Meeting rate', n: 1, core: 1, td: r => pct(r.meeting_rate), tot: '' },
    { h: 'Qualified', n: 1, td: r => r.qualified_brands, tot: tot('qualified_brands') },
    { h: 'Opps', n: 1, core: 1, td: r => r.opportunities, tot: tot('opportunities') },
    { h: 'Won', n: 1, core: 1, td: r => `<b>${r.confirmed}</b>`, tot: `<b>${tot('confirmed')}</b>` },
    { h: 'Lost/WD', n: 1, td: r => r.lost + r.withdrawn, tot: tot('lost') + tot('withdrawn') },
    { h: 'Open', n: 1, td: r => r.open_opps, tot: tot('open_opps') },
    { h: 'Win rate', n: 1, core: 1, td: r => pct(r.win_rate_resolved), tot: '' },
    { h: 'Value won', n: 1, core: 1, td: r => inr(r.confirmed_value_inr), tot: inr(tot('confirmed_value_inr')) },
    { h: 'Open value', n: 1, td: r => inr(r.open_value_inr), tot: inr(tot('open_value_inr')) },
    { h: 'Days to close', n: 1, td: r => r.avg_days_to_confirm ?? '–', tot: '' },
    { h: 'Spend', n: 1, td: r => inr(r.spent_inr), tot: inr(tot('spent_inr')) },
    { h: '₹ per win', n: 1, core: 1, td: r => r.cost_per_confirmed_inr != null ? inr(r.cost_per_confirmed_inr) : '–', tot: '' },
    { h: 'Hrs/wk', n: 1, core: 1, td: r => r.team_hours_per_week ?? '–', tot: tot('team_hours_per_week') },
    { h: 'Owner', td: r => `<span class="who">${avatar(r.owner)}${esc(r.owner)}</span>`, tot: '' },
  ];
  const cls = c => [c.n ? 'n' : '', c.core ? '' : 'x'].join(' ').trim();
  v.innerHTML = `${snapshotBanner()}
  <div class="card"><div class="card-head"><div><h2>Campaign scorecard</h2><p class="hint">Wins and value are credited to the campaign that originated the deal. Budget, spend and hours are <span class="badge b-sim">simulated</span> until you edit them. Click a row to edit, pause or drill in.</p></div>
      <div class="row"><label class="small toggle"><input type="checkbox" id="camp-all" ${S.campAll ? 'checked' : ''}> More columns</label><button class="btn primary" id="new-camp">+ New campaign</button></div></div>
    <div class="scroll"><table class="t ${S.campAll ? 'show-all' : ''}" id="camp-table"><thead><tr>${COLS.map(c => `<th class="${cls(c)}">${c.h}</th>`).join('')}</tr></thead><tbody>
      ${rows.map(r => `<tr class="click" data-c="${r.campaign_id}">${COLS.map(c => `<td class="${cls(c)}">${c.td(r)}</td>`).join('')}</tr>`).join('')}
      <tr class="tot">${COLS.map(c => `<td class="${cls(c)}">${c.tot}</td>`).join('')}</tr>
      </tbody></table></div></div>
  <div class="grid g2">
    <div class="card"><h2>Where the value comes from</h2><p class="hint">Confirmed vs open value by originating campaign.</p><div class="chart-box"><canvas id="c-val"></canvas></div></div>
    <div class="card"><h2>Hours vs results</h2><p class="hint">Team hours per week (simulated) against confirmed partnerships. Effort that produces no wins is the reallocation opportunity.</p><div class="chart-box"><canvas id="c-eff"></canvas></div></div>
  </div>
  <div class="card"><h2>Reallocation simulator <span class="badge b-sim">scenario</span></h2>
    <p class="hint">Move weekly hours between campaigns and see a <i>scenario</i> estimate of extra wins over the remaining weeks. It uses each campaign's historical wins per team-hour with a 50% diminishing-returns haircut. It is a planning aid, not a forecast.</p>
    <div id="sim"></div></div>`;
  $$('#camp-table tr[data-c]').forEach(tr => tr.addEventListener('click', () => campaignModal(tr.dataset.c)));
  $('#camp-all').addEventListener('change', e => { S.campAll = e.target.checked; $('#camp-table').classList.toggle('show-all', S.campAll); });
  $('#new-camp').addEventListener('click', newCampaignModal);
  S.charts.val = new Chart($('#c-val'), { type: 'bar', data: { labels: rows.map(r => r.campaign_id), datasets: [
    { label: 'Confirmed value', data: rows.map(r => r.confirmed_value_inr), backgroundColor: C.cobalt }, { label: 'Open value', data: rows.map(r => r.open_value_inr), backgroundColor: C.wash }] },
    options: { maintainAspectRatio: false, plugins: { legend: { position: 'bottom' }, tooltip: { callbacks: { title: i => rows[i[0].dataIndex].campaign, label: c => `${c.dataset.label}: ${inr(c.raw)}` } } }, scales: { x: { stacked: true }, y: { stacked: true, ticks: { callback: v => inr(v) } } } } });
  S.charts.eff = new Chart($('#c-eff'), { type: 'bar', data: { labels: rows.map(r => r.campaign_id), datasets: [
    { label: 'Hours per week (simulated)', data: rows.map(r => r.team_hours_per_week), backgroundColor: C.grey, yAxisID: 'y' }, { label: 'Confirmed partnerships', data: rows.map(r => r.confirmed), backgroundColor: C.cobalt, yAxisID: 'y1' }] },
    options: { maintainAspectRatio: false, plugins: { legend: { position: 'bottom' }, tooltip: { callbacks: { title: i => rows[i[0].dataIndex].campaign } } }, scales: { y: { beginAtZero: true, title: { display: true, text: 'hrs/wk' } }, y1: { beginAtZero: true, position: 'right', grid: { display: false }, title: { display: true, text: 'wins' } } } } });
  renderSimulator($('#sim'), rows);
}

function renderSimulator(el, rows) {
  const weeksHist = 12;
  const draw = () => {
    const weeks = +$('#sim-weeks', el).value;
    let extra = 0;
    const lines = rows.map(r => {
      const h0 = r.team_hours_per_week || 0, h1 = +$(`[data-h="${r.campaign_id}"]`, el).value;
      const winsPerHour = h0 ? r.confirmed / (h0 * weeksHist) : 0;
      const delta = (h1 - h0) * weeks * winsPerHour * (h1 > h0 ? 0.5 : 1);
      extra += delta;
      return `<tr><td>${esc(r.campaign)}</td><td class="n">${h0}</td><td class="n"><input type="number" min="0" step="1" value="${h1}" data-h="${r.campaign_id}" style="width:70px"></td><td class="n">${winsPerHour.toFixed(3)}</td><td class="n">${delta >= 0 ? '+' : ''}${delta.toFixed(1)}</td></tr>`;
    });
    const before = rows.reduce((s, r) => s + (r.team_hours_per_week || 0), 0), after = rows.reduce((s, r) => s + (+$(`[data-h="${r.campaign_id}"]`, el).value || 0), 0);
    $('#sim-body', el).innerHTML = lines.join('');
    $('#sim-out', el).innerHTML = `Total hours/week: ${before} → <b>${after}</b>${after !== before ? ` <span class="badge b-medium">capacity ${after > before ? '+' : ''}${after - before}</span>` : ''}, Scenario extra wins over ${weeks} weeks: <b>${extra >= 0 ? '+' : ''}${extra.toFixed(1)}</b> (≈ ${inr(extra * (M.overview(A()).pipeline.avg_confirmed_deal_inr || 0))} at the average deal size)`;
    $$('[data-h]', el).forEach(i => i.addEventListener('change', draw));
  };
  el.innerHTML = `<div class="row wrap" style="margin-bottom:8px"><label class="small">Weeks remaining <input id="sim-weeks" type="number" value="4" min="1" max="12" style="width:60px"></label>
    <button class="btn sm" id="sim-preset">Preset: move cold hours to warm channels</button><button class="btn sm" id="sim-reset">Reset</button></div>
    <table class="t"><thead><tr><th>Campaign</th><th class="n">Hours now</th><th class="n">Hours scenario</th><th class="n">Wins per hour (history)</th><th class="n">Δ wins</th></tr></thead><tbody id="sim-body">
    ${rows.map(r => `<tr><td></td><td></td><td><input type="number" value="${r.team_hours_per_week || 0}" data-h="${r.campaign_id}"></td></tr>`).join('')}</tbody></table>
    <p id="sim-out" class="small" style="margin:10px 0 0"></p>`;
  $('#sim-weeks', el).addEventListener('change', draw);
  $('#sim-reset', el).addEventListener('click', () => { rows.forEach(r => $(`[data-h="${r.campaign_id}"]`, el).value = r.team_hours_per_week || 0); draw(); });
  $('#sim-preset', el).addEventListener('click', () => {
    const cold = rows.filter(r => r.group === 'cold'), warm = rows.filter(r => r.group === 'warm' && r.confirmed > 0);
    const freed = cold.reduce((s, r) => s + Math.round((r.team_hours_per_week || 0) * 0.67), 0);
    cold.forEach(r => $(`[data-h="${r.campaign_id}"]`, el).value = (r.team_hours_per_week || 0) - Math.round((r.team_hours_per_week || 0) * 0.67));
    warm.forEach((r, i) => $(`[data-h="${r.campaign_id}"]`, el).value = (r.team_hours_per_week || 0) + Math.floor(freed / warm.length) + (i < freed % warm.length ? 1 : 0));
    draw();
  });
  draw();
}

function newCampaignModal() {
  const m = modal('New campaign', `<form class="form" id="nc-form">
    <label class="wide">Name<input name="campaign_name" required placeholder="e.g. Alumni founder introductions"></label>
    <label>Channel<select name="channel">${act.CHANNELS.map(c => `<option value="${c}">${c.replace('_', ' ')}</option>`).join('')}</select></label>
    <label>Owner<select name="owner_name">${act.teamList().map(o => `<option>${esc(o.owner_name)}</option>`).join('')}</select></label>
    <label>Start<input type="date" name="planned_start_at" value="${todayIST()}"></label>
    <label>End<input type="date" name="planned_end_at"></label>
    <label>Budget (₹)<input type="number" name="budget_inr" min="0" step="1000" placeholder="0"></label>
    <label>Team hours per week<input type="number" name="team_hours_per_week" min="0" step="0.5" placeholder="2"></label>
    <label class="wide">Objective<input name="objective" placeholder="What this campaign should achieve"></label>
    <label class="wide">Audience<input name="audience" placeholder="Who it targets"></label>
    <p class="wide muted small">It starts with no activity, so its verdict reads "Too early" until it has attempts and deals. Log outreach from a brand's page and attribute deals to it from the pipeline.</p>
    <div class="wide"><button class="btn primary" type="submit">Create campaign</button></div></form>`);
  $('#nc-form', m).addEventListener('submit', async e => {
    e.preventDefault();
    try { const id = await act.createCampaign(formData(e.target)); closeModal(); toast(`Campaign ${id} created`); }
    catch (err) { toast(err.message, true); }
  });
}
function campaignModal(id) {
  const r = M.campaignPerformance(A()).find(x => x.campaign_id === id);
  const c = one(`SELECT * FROM campaigns c LEFT JOIN campaign_plans p USING(sponsor_campaign_id) WHERE sponsor_campaign_id=$c`, { $c: id });
  const opps = M.pipeline(A(), { campaign_id: id });
  const m = modal(`${esc(r.campaign)} <span class="muted small">${id}</span> ${badge(r.verdict, vLabel(r.verdict))}`, `
    <div class="kv"><div>Objective</div><div>${esc(c.objective)}</div><div>Audience</div><div>${esc(c.audience)}</div><div>Channel</div><div>${esc(c.channel)} (${r.group})</div>
      <div>Verdict</div><div>${esc(r.verdict_reason)}</div><div>Plan window</div><div>${fmtDate(c.planned_start_at)} → ${fmtDate(c.planned_end_at)}</div>
      <div>Budget basis</div><div>${esc(c.cost_basis || '–')} ${badge('sim', c.source || 'simulated')}</div></div>
    <div><div class="section-title">Funnel</div><div class="kv">
      <div>Attempts → brands</div><div>${r.attempts} attempts on ${r.contacts_reached} contacts at ${r.brands_reached} brands</div>
      <div>Replies</div><div>${r.replies} (${r.positive_replies} positive, ${r.negative_replies} negative), ${r.opt_outs} opt-outs</div>
      <div>Conversation / meeting</div><div>${r.conversation_brands} brands (${pct(r.conversation_rate)}) / ${r.meeting_brands} brands (${pct(r.meeting_rate)})</div>
      <div>Qualified / opps</div><div>${r.qualified_brands} qualified, ${r.opportunities} opportunities, ${r.reached_proposal} reached proposal</div>
      <div>Outcome</div><div>${r.confirmed} confirmed (${inr(r.confirmed_value_inr)}), ${r.lost} lost, ${r.withdrawn} withdrawn, ${r.open_opps} open (${inr(r.open_value_inr)})</div></div></div>
    <form class="form" id="camp-form"><div class="section-title wide">Edit campaign (changes recompute all analytics)</div>
      <label>Status<select name="status">${['active', 'paused', 'stopped'].map(s => `<option ${s === (c.status || 'active') ? 'selected' : ''}>${s}</option>`).join('')}</select></label>
      <label>Owner<select name="owner_name">${ownerOptions(c.owner_name)}</select></label>
      <label>Budget (₹)<input name="budget_inr" type="number" min="0" value="${c.budget_inr ?? ''}"></label>
      <label>Spent (₹)<input name="spent_inr" type="number" min="0" value="${c.spent_inr ?? ''}"></label>
      <label>Hours / week<input name="team_hours_per_week" type="number" min="0" step="0.5" value="${c.team_hours_per_week ?? ''}"></label>
      <div class="row"><button class="btn primary" type="submit">Save</button><button class="btn" type="button" id="camp-task">+ Task</button></div></form>
    <div><div class="section-title">Opportunities from this campaign (${opps.length})</div>${oppTable(opps)}</div>`, { wide: true });
  onSubmit($('#camp-form', m), async d => { await act.updateCampaign({ campaign_id: id, ...d }); toast('Campaign updated'); closeModal(); });
  $('#camp-task', m).addEventListener('click', () => taskModal({ related_type: 'campaign', related_id: id, related_name: r.campaign, title: `${r.verdict === 'STOP' ? 'Pause and test' : r.verdict === 'FIX' ? 'Fix closing in' : 'Scale'} ${r.campaign}`, rationale: r.verdict_reason }));
  bindOppRows(m);
}
function oppTable(opps) {
  if (!opps.length) return '<div class="empty">None</div>';
  return `<div class="scroll" style="max-height:300px"><table class="t"><tr><th>Opportunity</th><th>Stage</th><th class="n">Value</th><th>Owner</th><th class="n">Days in stage</th><th class="n">P(win)</th></tr>
    ${opps.map(o => `<tr class="click" data-opp="${o.opportunity_id}"><td>${esc(o.brand_name)} <span class="muted small">${o.opportunity_id}</span></td><td>${badge(o.stage, stageLabel(o.stage))}${o.is_stale ? ' ' + badge('medium', 'stale') : ''}</td>
      <td class="n">${inr(o.stage === 'partner_confirmed' ? o.confirmed_value_inr : o.proposed_value_inr)}</td><td>${esc(o.owner_name)}</td><td class="n">${o.days_in_stage}</td><td class="n">${pct(o.win_probability)}</td></tr>`).join('')}</table></div>`;
}
function bindOppRows(el) { $$('[data-opp]', el).forEach(tr => tr.addEventListener('click', () => oppModal(tr.dataset.opp))); }


/** Native drag and drop between kanban columns. `attr` is the card's data attribute (opp | t). */
function bindBoard(root, attr, onDrop) {
  let dragId = null;
  $$(`[data-${attr}][draggable="true"]`, root).forEach(card => {
    card.addEventListener('dragstart', e => { dragId = card.dataset[attr]; e.dataTransfer.effectAllowed = 'move'; e.dataTransfer.setData('text/plain', dragId);
      requestAnimationFrame(() => card.classList.add('dragging')); root.classList.add('is-dragging'); });
    card.addEventListener('dragend', () => { card.classList.remove('dragging'); root.classList.remove('is-dragging'); $$('.col.over', root).forEach(c => c.classList.remove('over')); });
  });
  $$('.col[data-col]', root).forEach(col => {
    col.addEventListener('dragover', e => { if (!dragId) return; e.preventDefault(); e.dataTransfer.dropEffect = 'move'; col.classList.add('over'); });
    col.addEventListener('dragleave', e => { if (!col.contains(e.relatedTarget)) col.classList.remove('over'); });
    col.addEventListener('drop', async e => { e.preventDefault(); col.classList.remove('over'); const id = dragId; dragId = null; if (!id) return;
      try { await onDrop(id, col.dataset.col); } catch (err) { toast(err.message, true); } });
  });
  setTimeout(() => { S.flash = null; }, 0);
}

// ---------------------------------------------------------------------------------------------
// Search and jump (Cmd/Ctrl + K)
// ---------------------------------------------------------------------------------------------
const CK = { open: false, items: [], active: 0 };
function cmdkItems(q) {
  const ql = q.trim().toLowerCase();
  const hit = (...xs) => !ql || xs.some(x => String(x || '').toLowerCase().includes(ql));
  const go = r => () => { location.hash = '#/' + r; };
  const out = [];
  const ask = ql.length > 2 ? [{ group: 'Growth analyst', label: `Ask: “${q.trim()}”`, kind: 'Ask', run: () => askCopilot(q.trim()) }] : [];
  const looksLikeQuestion = /\?|^(how|what|why|which|where|when|who|should|can|show|compare|create|draft)\b/i.test(q.trim());
  if (looksLikeQuestion) out.push(...ask);
  out.push(...Object.entries(ROUTES).filter(([r, [t, sub]]) => hit(t, sub)).map(([r, [t, sub]]) => ({ group: 'Go to', label: t, hint: sub, kind: 'Page', run: go(r) })));
  const actions = [
    { label: 'Replay the season', hint: 'Watch sponsors land, day by day', run: () => { if (S.route !== 'overview') { S.autoplay = true; location.hash = '#/overview'; } else startReplay(); } },
    { label: 'New task', hint: 'Assign an owner and a due date', run: () => taskModal({}) },
    { label: 'New opportunity', hint: 'Open a deal for a brand', run: () => newOppModal() },
    { label: 'View as of 15 Mar 2025', hint: 'The day the plan was revised', run: () => setAsOf('2025-03-15') },
    { label: 'View as of 11 Apr 2025', hint: 'The eve of the festival', run: () => setAsOf('2025-04-11') },
    { label: 'View today, with all edits', hint: 'Back to the live numbers', run: () => setAsOf(null) },
  ].filter(a => hit(a.label, a.hint)).map(a => ({ ...a, group: 'Actions', kind: 'Action' }));
  out.push(...actions);
  if (ql) {
    const deals = M.pipeline(A()).filter(x => hit(x.brand_name, x.opportunity_id, x.owner_name)).slice(0, 5)
      .map(x => ({ group: 'Deals', label: x.brand_name, hint: `${stageLabel(x.stage)}, ${inr(x.stage === 'partner_confirmed' ? x.confirmed_value_inr : x.proposed_value_inr)}, ${x.owner_name || 'unassigned'}`, kind: x.opportunity_id, run: () => oppModal(x.opportunity_id) }));
    const brands = all(`SELECT brand_id, brand_name, industry, owner_name FROM brands`).filter(b => hit(b.brand_name, b.brand_id, b.industry)).slice(0, 5)
      .map(b => ({ group: 'Brands', label: b.brand_name, hint: `${b.industry || ''}${b.owner_name ? `, owned by ${b.owner_name}` : ''}`, kind: b.brand_id, run: () => brandModal(b.brand_id) }));
    const camps = all(`SELECT sponsor_campaign_id id, campaign_name n, channel FROM campaigns`).filter(c => hit(c.n, c.id, c.channel)).slice(0, 4)
      .map(c => ({ group: 'Campaigns', label: c.n, hint: c.channel, kind: c.id, run: () => campaignModal(c.id) }));
    const tasks = all(`SELECT * FROM tasks WHERE status != 'done'`).filter(t => hit(t.title, t.owner_name)).slice(0, 4)
      .map(t => ({ group: 'Tasks', label: t.title, hint: `${t.owner_name || 'unassigned'}, due ${fmtDate(t.due_date)}`, kind: 'Task', run: () => taskModal(t) }));
    out.push(...deals, ...brands, ...camps, ...tasks);
  }
  if (!looksLikeQuestion) out.push(...ask);
  return out;
}
function cmdkRender() {
  const root = $('#cmdk'); if (!root) return;
  const list = $('.ck-list', root);
  if (!CK.items.length) { list.innerHTML = `<div class="ck-empty">Nothing matches. Press Enter to ask the analyst instead.</div>`; return; }
  let g = null;
  list.innerHTML = CK.items.map((it, i) => {
    const head = it.group !== g ? `<div class="ck-group">${esc(it.group)}</div>` : ''; g = it.group;
    return `${head}<div class="ck-item ${i === CK.active ? 'on' : ''}" role="option" aria-selected="${i === CK.active}" data-i="${i}">
      <span class="ck-label">${esc(it.label)}</span>${it.hint ? `<span class="ck-hint">${esc(it.hint)}</span>` : ''}<span class="ck-kind">${esc(it.kind || '')}</span></div>`;
  }).join('');
  $$('.ck-item', list).forEach(el => {
    el.addEventListener('mousemove', () => { if (CK.active !== +el.dataset.i) { CK.active = +el.dataset.i; $$('.ck-item', list).forEach(x => x.classList.toggle('on', x === el)); } });
    el.addEventListener('click', () => cmdkRun(+el.dataset.i));
  });
  $('.ck-item.on', list)?.scrollIntoView({ block: 'nearest' });
}
function cmdkRun(i) {
  const it = CK.items[i]; const q = $('#cmdk input')?.value || '';
  cmdkClose();
  if (it) it.run(); else if (q.trim()) askCopilot(q.trim());
}
function cmdkOpen() {
  if (CK.open) return; CK.open = true;
  const el = document.createElement('div'); el.id = 'cmdk'; el.className = 'ck-bg';
  el.innerHTML = `<div class="ck" role="dialog" aria-label="Search and jump"><div class="ck-in"><svg viewBox="0 0 24 24"><circle cx="11" cy="11" r="6.5"/><path d="M20 20l-4.2-4.2"/></svg>
    <input placeholder="Search deals, brands, tasks, pages, or ask a question" aria-label="Search" autocomplete="off" spellcheck="false" /><kbd>Esc</kbd></div>
    <div class="ck-list" role="listbox"></div>
    <div class="ck-foot"><span><kbd>↑</kbd><kbd>↓</kbd> to move</span><span><kbd>Enter</kbd> to open</span><span>Questions go to the analyst</span></div></div>`;
  document.body.appendChild(el);
  const input = $('input', el);
  const update = () => { CK.items = cmdkItems(input.value); CK.active = 0; cmdkRender(); };
  input.addEventListener('input', update);
  input.addEventListener('keydown', e => {
    if (e.key === 'ArrowDown') { e.preventDefault(); CK.active = Math.min(CK.items.length - 1, CK.active + 1); cmdkRender(); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); CK.active = Math.max(0, CK.active - 1); cmdkRender(); }
    else if (e.key === 'Enter') { e.preventDefault(); cmdkRun(CK.active); }
    else if (e.key === 'Escape') { e.preventDefault(); cmdkClose(); }
  });
  el.addEventListener('mousedown', e => { if (e.target === el) cmdkClose(); });
  update(); input.focus();
}
function cmdkClose() { CK.open = false; $('#cmdk')?.remove(); }
function initCmdk() {
  document.addEventListener('keydown', e => {
    const typing = /^(INPUT|TEXTAREA|SELECT)$/.test(document.activeElement?.tagName || '') || document.activeElement?.isContentEditable;
    if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') { e.preventDefault(); CK.open ? cmdkClose() : cmdkOpen(); }
    else if (e.key === '/' && !typing && !CK.open) { e.preventDefault(); cmdkOpen(); }
    else if (e.key === 'Escape' && CK.open) cmdkClose();
  });
  $('#open-cmdk')?.addEventListener('click', cmdkOpen);
  const mac = /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent);
  $$('[data-modkey]').forEach(k => { k.textContent = mac ? '⌘K' : 'Ctrl K'; });
}


// ---------------------------------------------------------------------------------------------
// Experiments: next season's plan and the five bets, run against pre-agreed thresholds
// ---------------------------------------------------------------------------------------------
function fmtUnit(x, v) { return v == null ? '–' : x.unit === '%' ? `${+v}%` : x.unit === '/wk' ? `${+v} a week` : `${+v}`; }
function bandHTML(x, base, rs) {
  const span = x.max - x.min, pos = v => Math.max(0, Math.min(100, (v - x.min) / span * 100));
  let from = x.min;
  const zones = x.zones.map(z => { const to = Math.min(z.to, x.max); const h = `<span class="z z-${z.v}" style="left:${pos(from)}%;width:${pos(to) - pos(from)}%"></span>`; from = to; return h; }).join('');
  const ticks = x.zones.slice(0, -1).map(z => `<span class="tk" style="left:${pos(z.to)}%">${fmtUnit(x, z.to)}</span>`).join('');
  const bm = base.value != null ? `<span class="mk base" style="left:${pos(base.value)}%" title="2025 baseline: ${fmtUnit(x, base.value)}"><i></i><em>2025: ${fmtUnit(x, base.value)}</em></span>` : '';
  const pts = rs.map((r, i) => `<span class="mk rd ${i === rs.length - 1 ? 'last' : ''}" style="left:${pos(r.value)}%" title="${fmtDate(r.reading_date)}: ${fmtUnit(x, r.value)}"><i></i>${i === rs.length - 1 ? `<em>${fmtUnit(x, r.value)}</em>` : ''}</span>`).join('');
  return `<div class="band" aria-label="${esc(x.metric)} thresholds">${zones}${ticks}${bm}${pts}</div>`;
}
function renderExperiments(v) {
  const st = X.experimentStatus(A());
  const P = X.PLAN, maxV = P.statusQuo + P.steps.reduce((a, b) => a + b.value, 0);
  const W = val => `${val / maxV * 100}%`;
  const running = st.filter(e => e.latest).length;
  const counts = st.reduce((m, e) => (m[e.verdict] = (m[e.verdict] || 0) + 1, m), {});
  v.innerHTML = `
  <section class="card plan">
    <div class="plan-top">
      <div><h2>Next season's cash plan</h2><p class="hint">Cash in the bank before the festival, built bottom-up from last season's funnel rates (with haircuts for small samples) and capped by ${P.slots} sponsor slots worth ${inr(P.faceValue)}. Model: <code>model/sponsorship_model.py</code>.</p></div>
      <div class="plan-nums">
        <div><span>Last season</span><b>₹0</b><small>evidenced, of ₹20.00 L cash signed</small></div>
        <div><span>Status quo terms</span><b>${inr(P.statusQuo)}</b><small>same funnel, invoice after the event</small></div>
        <div class="hl"><span>Base plan</span><b>${inr(P.base)}</b><small>on ${inr(P.signedBase)} signed</small></div>
        <div class="hl2"><span>Stretch</span><b>${inr(P.stretch)}</b><small>on ${inr(P.signedStretch)} signed</small></div>
      </div>
    </div>
    <div class="wf" aria-label="Where the stretch cash comes from">
      <div class="wf-bar"><span class="seg sq" style="width:${W(P.statusQuo)}" title="Status quo ${inr(P.statusQuo)}"></span>${P.steps.map(st2 => `<span class="seg s-${st2.id}" style="width:${W(st2.value)}" title="${esc(st2.label)}: +${inr(st2.value)}"></span>`).join('')}
        <span class="cap" style="width:${W(-P.cap)}" title="Inventory cap ${inr(P.cap)}"></span></div>
      <div class="wf-legend"><span><i class="sq"></i>Status quo ${inr(P.statusQuo)}</span>${P.steps.map(st2 => `<span><i class="s-${st2.id}"></i>${esc(st2.label)} +${inr(st2.value)}</span>`).join('')}<span><i class="cap"></i>Slot cap −${inr(-P.cap)}</span></div>
    </div>
  </section>
  <div class="xp-summary"><b>${running} of ${st.length}</b> experiments have a reading.
    ${['SCALE', 'KEEP', 'CHANGE', 'STOP'].filter(k => counts[k]).map(k => `${badge(X.VERDICT_BADGE[k], X.VERDICT_LABEL[k])} ${counts[k]}`).join(' ')}
    <span class="muted">Each bet has one leading signal and pre-agreed thresholds, so the decision is made before the data arrives. Log a reading and the verdict updates.</span></div>
  <div class="xps">${st.map(e => {
    const x = X.EXPERIMENTS.find(d => d.id === e.id), rs = X.readings(e.id), base = e.baseline_2025;
    const z = e.latest ? X.zoneFor(x, e.latest.value) : null;
    return `<article class="xp card" data-x="${e.id}">
      <div class="xp-head">
        <span class="rank">${e.rank}</span>
        <div class="xp-title"><h3>${esc(e.name)}</h3><div class="muted small"><span class="who">${avatar(e.owner)}${esc(e.owner)}</span>, expected <b>+${inr(e.expected_cash_inr)}</b> cash, Cash-ICE ${e.cash_ice_score}</div></div>
        <div class="xp-verdict">${badge(X.VERDICT_BADGE[e.verdict], X.VERDICT_LABEL[e.verdict])}</div>
      </div>
      <p class="xp-hyp">${esc(e.hypothesis)}</p>
      <div class="xp-signal"><div><span class="muted small">Leading signal</span><b>${esc(e.metric)}</b><span class="muted small">${esc(e.signal_due)}</span></div>
        <div class="xp-read"><span class="muted small">Latest reading</span><b>${e.latest ? fmtUnit(x, e.latest.value) : '–'}</b><span class="muted small">${e.latest ? fmtDate(e.latest.date) : 'Not started'}</span></div></div>
      ${bandHTML(x, base, rs)}
      <div class="xp-rules">${x.zones.map(zz => `<div class="rule ${z === zz ? 'on' : ''}">${badge(X.VERDICT_BADGE[zz.v], X.VERDICT_LABEL[zz.v])}<span>${esc(zz.act)}</span></div>`).join('')}</div>
      <p class="xp-base"><b>2025 evidence.</b> ${esc(base.text)} <span class="muted">${esc(x.guard)}</span></p>
      <div class="xp-foot"><button class="btn sm primary" data-log="${e.id}">Log a reading</button><button class="btn sm" data-xtask="${e.id}">Create task</button><button class="btn sm ghost" data-xask="${e.id}">Ask the analyst</button>
        ${rs.length ? `<span class="muted small">${rs.length} reading${rs.length > 1 ? 's' : ''}, last by ${esc(rs[rs.length - 1].created_by || 'user')}</span>` : ''}</div>
    </article>`; }).join('')}</div>`;
  $$('[data-log]', v).forEach(b => b.addEventListener('click', () => readingModal(b.dataset.log)));
  $$('[data-xtask]', v).forEach(b => b.addEventListener('click', () => { const e = st.find(q => q.id === b.dataset.xtask);
    taskModal({ title: e.verdict === 'NONE' ? `Start the ${e.name.toLowerCase()} test` : `${X.VERDICT_LABEL[e.verdict]}: ${e.name}`, description: `${e.next_action}\n\nSignal: ${e.metric} (${e.signal_due}).`,
      owner_name: e.owner, priority: e.rank <= 2 ? 'high' : 'medium', related_type: 'experiment', related_id: e.id, related_name: e.name, rationale: `Experiment ${e.id}` }); }));
  $$('[data-xask]', v).forEach(b => b.addEventListener('click', () => { const e = st.find(q => q.id === b.dataset.xask);
    askCopilot(`Review the "${e.name}" experiment (${e.id}): what does the 2025 data say about it, where does the latest reading sit against the thresholds, and what should ${e.owner} do next? Draft a task if action is needed.`); }));
}
function readingModal(id) {
  const x = X.EXPERIMENTS.find(d => d.id === id);
  const m = modal(`Log a reading <span class="muted">${esc(x.name)}</span>`, `
    <form class="form" id="xr-form">
      <label>${esc(x.metric)}${x.unit ? ` (${x.unit === '/wk' ? 'per week' : x.unit})` : ''}<input name="value" type="number" step="any" min="0" required placeholder="e.g. ${x.zones[1] ? x.zones[1].to : ''}"></label>
      <label>Date of the reading<input name="reading_date" type="date" value="${todayIST()}" required></label>
      <label class="wide">Note<textarea name="note" placeholder="Sample size, what changed, anything unusual"></textarea></label>
      <div class="wide xr-rules">${x.zones.map((z, i) => `<span>${badge(X.VERDICT_BADGE[z.v], X.VERDICT_LABEL[z.v])} ${i ? fmtUnit(x, x.zones[i - 1].to) : fmtUnit(x, x.min)}${z.to === Infinity ? ' and above' : ` to under ${fmtUnit(x, z.to)}`}</span>`).join('')}</div>
      <div class="wide"><button class="btn primary" type="submit">Save reading</button></div>
    </form>`);
  $('#xr-form', m).addEventListener('submit', async e => {
    e.preventDefault(); const f = Object.fromEntries(new FormData(e.target));
    try { await act.logExperimentReading({ experiment_id: id, ...f }); closeModal();
      const z = X.zoneFor(x, +f.value); toast(`Reading saved. Verdict: ${X.VERDICT_LABEL[z.v]}. ${z.act}.`); }
    catch (err) { toast(err.message, true); }
  });
}

// ---------------------------------------------------------------------------------------------
// Pipeline
// ---------------------------------------------------------------------------------------------
function renderPipeline(v) {
  const f = S.filters.pipe;
  const opps = M.pipeline(A(), { campaign_id: f.campaign || undefined, owner: f.owner || undefined, stale_only: f.stale });
  const cols = M.STAGE_ORDER;
  const o = M.overview(A());
  v.innerHTML = `${snapshotBanner()}
    <div class="row wrap"><div class="filters">
      <select id="pf-c"><option value="">All campaigns</option>${campaignOptions(f.campaign)}</select>
      <select id="pf-o"><option value="">All owners</option>${ownerOptions(f.owner)}</select>
      <label class="small"><input type="checkbox" id="pf-s" ${f.stale ? 'checked' : ''}> Stale only (&gt;${M.STALE_DAYS} days in stage)</label>
      <span class="muted small drag-hint">${S.asOfDate ? 'Viewing a past date, so cards are read-only.' : 'Drag a deal to another column to change its stage.'}</span></div>
      <div class="spacer" style="flex:1"></div><button class="btn primary" id="new-opp">+ New opportunity</button></div>
    <div class="kanban">${cols.map(s => {
      const list = opps.filter(x => x.stage === s);
      const val = list.reduce((a, x) => a + (s === 'partner_confirmed' ? x.confirmed_value_inr : x.proposed_value_inr), 0);
      return `<div class="col" data-col="${s}"><h3>${stageLabel(s)} <small>${list.length}, ${inr(val)}</small></h3>
        ${list.map(x => `<div class="kcard ${x.is_stale ? 'stale' : ''} ${S.flash === x.opportunity_id ? 'landed' : ''}" data-opp="${x.opportunity_id}" ${S.asOfDate ? '' : 'draggable="true"'}><div class="kt">${esc(x.brand_name)}</div>
          <div class="km"><b>${inr(s === 'partner_confirmed' ? x.confirmed_value_inr : x.proposed_value_inr)}</b>${x.support_type === 'in_kind' ? badge('sim', 'in-kind') : ''}<span>${esc(x.sponsor_campaign_id)}</span></div><div class="km"><span class="who">${avatar(x.owner_name)}${esc(x.owner_name || 'Unassigned')}</span></div>
          <div class="km">${x.is_open ? `${x.days_in_stage} days in stage, ${pct(x.win_probability)} to win` : `since ${fmtDate(x.stage_since)}`}${x.is_stale ? ' ' + badge('medium', 'stale') : ''}
          ${s === 'partner_confirmed' && x.support_type !== 'in_kind' ? (x.cash_received_inr ? badge('good', 'paid ' + inr(x.cash_received_inr)) : badge('high', 'no cash logged')) : ''}</div></div>`).join('') || '<div class="empty small">Nothing here yet</div>'}
      </div>`; }).join('')}</div>
    <div class="card"><h2>Collections ledger</h2><p class="hint">Invoices and payments logged against confirmed cash deals. Collectible ceiling: ${inr(o.cash.max_collectible_from_confirmed_cash_deals_inr)}. TDS (2% u/s 194C) is recorded separately, because it is deducted at source, not received in the bank.</p>
      <div id="ledger"></div></div>`;
  $('#pf-c').addEventListener('change', e => { f.campaign = e.target.value; render(); });
  $('#pf-o').addEventListener('change', e => { f.owner = e.target.value; render(); });
  $('#pf-s').addEventListener('change', e => { f.stale = e.target.checked; render(); });
  $('#new-opp').addEventListener('click', newOppModal);
  bindOppRows(v);
  bindBoard(v, 'opp', async (id, to) => {
    const cur = M.pipeline(M.LATEST).find(x => x.opportunity_id === id);
    if (!cur || cur.stage === to) return;
    await act.updateOpportunity({ opportunity_id: id, new_stage: to, note: 'Moved on the pipeline board' });
    const total = M.overview(M.LATEST).pipeline.confirmed_partnerships;
    S.flash = id;
    toast(to === 'partner_confirmed' ? `${cur.brand_name} confirmed. ${total} sponsors signed.` : `${cur.brand_name} moved to ${stageLabel(to)}`, false,
      { label: 'Undo', run: async () => { await act.updateOpportunity({ opportunity_id: id, new_stage: cur.stage, note: 'Undo board move' }); S.flash = id; toast('Move undone'); } });
  });
  const led = all(`SELECT * FROM collections WHERE occurred_at <= $A ORDER BY occurred_at DESC`, { $A: A() });
  $('#ledger').innerHTML = led.length ? `<table class="t"><tr><th>Date</th><th>Brand</th><th>Opportunity</th><th>Kind</th><th class="n">Amount</th><th class="n">TDS</th><th>Due</th><th>Note</th></tr>
    ${led.map(c => `<tr class="click" data-opp="${c.opportunity_id}"><td>${fmtDate(c.occurred_at)}</td><td>${esc(c.brand_name)}</td><td>${c.opportunity_id}</td><td>${badge(c.kind === 'payment' ? 'good' : 'opportunity', c.kind)}</td><td class="n">${inr(c.amount_inr)}</td><td class="n">${c.tds_inr ? inr(c.tds_inr) : '–'}</td><td>${fmtDate(c.due_at)}</td><td>${esc(c.note || '')}</td></tr>`).join('')}</table>`
    : '<div class="empty">No invoices or payments logged yet. Open a confirmed deal to record one.</div>';
  bindOppRows($('#ledger'));
}

function oppModal(id) {
  const o = M.pipeline(A()).find(x => x.opportunity_id === id) || M.pipeline(M.LATEST).find(x => x.opportunity_id === id);
  if (!o) return toast('This opportunity does not exist at this snapshot.', true);
  const hist = all(`SELECT * FROM opportunity_history WHERE opportunity_id=$id ORDER BY effective_at, history_id`, { $id: id });
  const col = all(`SELECT * FROM collections WHERE opportunity_id=$id ORDER BY occurred_at`, { $id: id });
  const base = one(`SELECT * FROM opportunities WHERE opportunity_id=$id`, { $id: id });
  const m = modal(`${esc(o.opportunity_name)} <span class="muted small">${id}</span>`, `
    <div class="kv"><div>Brand</div><div>${esc(o.brand_name)} <span class="muted">${o.brand_id}</span></div><div>Originating campaign</div><div>${esc(o.originating_campaign_name)} (${o.sponsor_campaign_id}, ${o.group})</div>
      <div>Primary contact</div><div>${esc(base.primary_contact_name || '–')}</div><div>Support type</div><div>${esc(o.support_type)}</div>
      <div>Stage at snapshot</div><div>${badge(o.stage, stageLabel(o.stage))} since ${fmtDT(o.stage_since)} (${o.days_in_stage} days)${o.is_stale ? ' ' + badge('medium', 'stale') : ''}</div>
      <div>Value</div><div>${inr(o.proposed_value_inr)} proposed, ${inr(o.confirmed_value_inr)} confirmed, P(win) ${pct(o.win_probability)}</div>
      <div>Cash</div><div>${inr(o.invoiced_inr)} invoiced, ${inr(o.cash_received_inr)} received</div></div>
    <div><div class="section-title">Stage history (all versions)</div><div class="timeline">${hist.map(h => `<div class="ti"><div class="d">${fmtDT(h.effective_at)}</div>
      <div>${badge(h.stage, stageLabel(h.stage))} ${inr(h.proposed_value_inr)}, ${esc(h.owner_name || '')} ${h.source === 'app' ? badge('app', 'app edit') : ''}${h.effective_at > A() ? ' <span class="muted small">(after snapshot)</span>' : ''}${h.note ? `<div class="muted small">${esc(h.note)}</div>` : ''}</div></div>`).join('')}</div></div>
    <form class="form" id="opp-form"><div class="section-title wide">Update stage / value (adds a new version; history is never overwritten)</div>
      <label>Stage<select name="new_stage">${M.STAGE_ORDER.map(s => `<option value="${s}" ${s === o.stage ? 'selected' : ''}>${stageLabel(s)}</option>`).join('')}</select></label>
      <label>Proposed value (₹)<input name="proposed_value_inr" type="number" min="0" value="${o.proposed_value_inr}"></label>
      <label>Owner<select name="owner_name">${ownerOptions(o.owner_name)}</select></label>
      <label>Effective date<input name="effective_date" type="date" placeholder="now"></label>
      <label class="wide">Note<input name="note" placeholder="Why did this change?"></label>
      <div class="row"><button class="btn primary" type="submit">Save new version</button><button class="btn" type="button" id="opp-task">+ Task</button></div></form>
    ${o.stage === 'partner_confirmed' && o.support_type !== 'in_kind' ? `
    <form class="form" id="col-form"><div class="section-title wide">Log invoice or payment</div>
      <label>Kind<select name="kind"><option value="payment">payment received</option><option value="invoice">invoice raised</option></select></label>
      <label>Amount (₹)<input name="amount_inr" type="number" min="1" required value="${Math.max(0, o.confirmed_value_inr - o.cash_received_inr)}"></label>
      <label>TDS withheld (₹)<input name="tds_inr" type="number" min="0" value="0"></label>
      <label>Date<input name="date" type="date" value="${todayIST()}"></label>
      <label>Due date (invoice)<input name="due_date" type="date"></label>
      <label class="wide">Note<input name="note"></label><button class="btn primary" type="submit">Record</button></form>
    ${col.length ? `<div class="timeline">${col.map(c => `<div class="ti"><div class="d">${fmtDate(c.occurred_at)}</div><div>${badge(c.kind === 'payment' ? 'good' : 'opportunity', c.kind)} ${inr(c.amount_inr)} ${c.tds_inr ? `(TDS ${inr(c.tds_inr)})` : ''} ${esc(c.note || '')}</div></div>`).join('')}</div>` : ''}` :
    `<p class="muted small">Invoices and payments can be logged once the deal is confirmed${o.support_type === 'in_kind' ? '. This is an in-kind deal, so no cash is expected' : ''}.</p>`}`, { wide: true });
  onSubmit($('#opp-form', m), async d => { await act.updateOpportunity({ opportunity_id: id, ...d }); toast('New version saved. Analytics updated.'); closeModal(); });
  const cf = $('#col-form', m); if (cf) onSubmit(cf, async d => { await act.logCollection({ opportunity_id: id, ...d }); toast(`${d.kind} recorded`); closeModal(); });
  $('#opp-task', m).addEventListener('click', () => taskModal({ related_type: 'opportunity', related_id: id, related_name: o.brand_name, title: `Follow up with ${o.brand_name}`, owner_name: o.owner_name }));
}
function newOppModal() {
  const brands = all(`SELECT brand_id, brand_name FROM brands ORDER BY brand_name`);
  const m = modal('New opportunity', `<form class="form" id="no-form">
    <label>Brand<select name="brand_id" required>${brands.map(b => `<option value="${b.brand_id}">${esc(b.brand_name)}</option>`).join('')}</select></label>
    <label>Originating campaign<select name="sponsor_campaign_id">${campaignOptions()}</select></label>
    <label>Proposed value (₹)<input name="proposed_value_inr" type="number" min="0" value="100000"></label>
    <label>Support type<select name="support_type"><option>cash</option><option>in_kind</option></select></label>
    <label>Owner<select name="owner_name">${ownerOptions()}</select></label>
    <label class="wide">Note<input name="note"></label><button class="btn primary" type="submit">Create</button></form>`);
  onSubmit($('#no-form', m), async d => { const id = await act.createOpportunity(d); toast(`Opportunity ${id} created (prospecting)`); closeModal(); });
}

// ---------------------------------------------------------------------------------------------
// Brands
// ---------------------------------------------------------------------------------------------
function renderBrands(v) {
  const f = S.filters.brands;
  const rows = M.brandsTable(A());
  const filtered = rows.filter(b => (!f.q || b.brand_name.toLowerCase().includes(f.q.toLowerCase())) && (!f.status || b.qualification_status === f.status) &&
    (!f.industry || b.industry === f.industry) && (!f.owner || b.owner_name === f.owner) && (!f.noopp || (b.qualification_status === 'qualified' && !b.opp_stages)));
  const industries = [...new Set(rows.map(r => r.industry))].sort();
  v.innerHTML = `${snapshotBanner()}
    <div class="row wrap"><div class="filters"><input type="search" id="bf-q" placeholder="Search brands…" value="${esc(f.q || '')}">
      <select id="bf-s"><option value="">All statuses</option>${act.QUAL.map(s => `<option ${s === f.status ? 'selected' : ''}>${s}</option>`).join('')}</select>
      <select id="bf-i"><option value="">All industries</option>${industries.map(s => `<option ${s === f.industry ? 'selected' : ''}>${esc(s)}</option>`).join('')}</select>
      <select id="bf-o"><option value="">All owners</option>${ownerOptions(f.owner)}</select>
      <label class="small"><input type="checkbox" id="bf-n" ${f.noopp ? 'checked' : ''}> Qualified without opportunity</label></div>
      <div style="flex:1"></div><span class="muted small">${filtered.length} of ${rows.length}</span><button class="btn primary" id="new-brand">+ New brand</button></div>
    <div class="card" style="padding:0"><div class="scroll" style="max-height:calc(100vh - 230px)"><table class="t"><thead><tr><th>Brand</th><th>Industry</th><th>Owner</th><th>Qualification</th><th class="n">Contacts</th><th class="n">Attempts</th><th>Campaigns</th><th>Last touch</th><th>Opportunity</th></tr></thead><tbody>
    ${filtered.map(b => `<tr class="click" data-b="${b.brand_id}"><td><b>${esc(b.brand_name)}</b> <span class="muted small">${b.brand_id}</span>${b.source === 'app' ? ' ' + badge('app', 'new') : ''}</td><td>${esc(b.industry)}</td><td>${esc(b.owner_name || '')}</td>
      <td>${badge(b.qualification_status)}</td><td class="n">${b.contacts}</td><td class="n">${b.attempts}</td><td class="small">${esc((b.campaigns || '').replace(/,/g, ', '))}</td><td>${fmtDate(b.last_touch)}</td>
      <td>${b.opp_stages ? b.opp_stages.split(',').map(s => badge(s, stageLabel(s))).join(' ') : '<span class="muted">–</span>'}</td></tr>`).join('')}</tbody></table></div></div>`;
  const rer = () => render();
  $('#bf-q').addEventListener('input', e => { f.q = e.target.value; clearTimeout(S._bt); S._bt = setTimeout(() => { rer(); const i = $('#bf-q'); i.focus(); i.setSelectionRange(i.value.length, i.value.length); }, 250); });
  $('#bf-s').addEventListener('change', e => { f.status = e.target.value; rer(); });
  $('#bf-i').addEventListener('change', e => { f.industry = e.target.value; rer(); });
  $('#bf-o').addEventListener('change', e => { f.owner = e.target.value; rer(); });
  $('#bf-n').addEventListener('change', e => { f.noopp = e.target.checked; rer(); });
  $('#new-brand').addEventListener('click', newBrandModal);
  $$('[data-b]', v).forEach(tr => tr.addEventListener('click', () => brandModal(tr.dataset.b)));
}
function brandModal(id) {
  const b = one(`SELECT * FROM brands WHERE brand_id=$b`, { $b: id });
  const contacts = all(`SELECT * FROM contacts WHERE brand_id=$b`, { $b: id });
  const inter = all(`SELECT * FROM interactions WHERE brand_id=$b ORDER BY occurred_at DESC`, { $b: id });
  const qh = all(`SELECT * FROM qualification_history WHERE brand_id=$b ORDER BY effective_at DESC`, { $b: id });
  const opps = M.pipeline(M.LATEST).filter(o => o.brand_id === id);
  const m = modal(`${esc(b.brand_name)} <span class="muted small">${id}, ${esc(b.industry)}, owner ${esc(b.owner_name || '–')}</span>`, `
    <div class="grid g2"><div><div class="section-title">Contacts</div>${contacts.map(c => `<div class="small">${esc(c.contact_name)}, <span class="muted">${esc(c.job_title)}</span></div>`).join('') || '<span class="muted small">None</span>'}</div>
      <div><div class="section-title">Opportunities</div>${opps.map(o => `<div class="small click" data-opp="${o.opportunity_id}" style="cursor:pointer">${badge(o.stage, stageLabel(o.stage))} ${esc(o.opportunity_name)}, ${inr(o.proposed_value_inr)}</div>`).join('') || '<span class="muted small">None</span>'}</div></div>
    <div class="grid g2"><div><div class="section-title">Qualification history</div><div class="timeline">${qh.map(q => `<div class="ti"><div class="d">${fmtDT(q.effective_at)}</div><div>${badge(q.qualification_status)} <span class="small">${esc(q.reason)}</span> ${q.source === 'app' ? badge('app', 'app') : ''}</div></div>`).join('')}</div></div>
      <div><div class="section-title">Outreach timeline (${inter.length})</div><div class="timeline scroll" style="max-height:260px">${inter.map(i => `<div class="ti"><div class="d">${fmtDT(i.occurred_at)}</div><div><b>${esc(i.event_type)}</b>, ${esc(i.outcome)}, ${esc(i.campaign_name)}<div class="muted small">${esc(i.contact_name || '')}: ${esc(i.summary)}</div></div></div>`).join('')}</div></div></div>
    <form class="form" id="q-form"><div class="section-title wide">Update qualification (new version)</div>
      <label>Status<select name="status">${act.QUAL.map(s => `<option ${s === qh[0]?.qualification_status ? 'selected' : ''}>${s}</option>`).join('')}</select></label>
      <label>Effective date<input type="date" name="effective_date"></label><label class="wide">Reason<input name="reason" placeholder="What did we learn?"></label><button class="btn primary" type="submit">Save</button></form>
    <form class="form" id="i-form"><div class="section-title wide">Log outreach / response</div>
      <label>Event<select name="event_type">${Object.keys(act.EVENT_TYPES).map(e => `<option>${e}</option>`).join('')}</select></label>
      <label>Reply outcome<select name="outcome"><option value="">(for replies)</option><option>positive</option><option>neutral</option><option>not_interested</option><option>wrong_contact</option></select></label>
      <label>Campaign<select name="sponsor_campaign_id">${campaignOptions(inter[0]?.sponsor_campaign_id)}</select></label>
      <label>Contact<select name="contact_id">${contacts.map(c => `<option value="${c.contact_id}">${esc(c.contact_name)}</option>`).join('')}</select></label>
      <label>Date<input type="date" name="date"></label><label class="wide">Summary<input name="summary"></label><button class="btn primary" type="submit">Log</button></form>
    <div class="row"><button class="btn" id="b-opp">+ Opportunity</button><button class="btn" id="b-task">+ Task</button></div>`, { wide: true });
  onSubmit($('#q-form', m), async d => { await act.updateQualification({ brand_id: id, ...d }); toast('Qualification updated'); closeModal(); });
  onSubmit($('#i-form', m), async d => { await act.logInteraction({ brand_id: id, ...d }); toast('Interaction logged'); closeModal(); });
  $('#b-opp', m).addEventListener('click', () => { newOppModal(); $('select[name=brand_id]').value = id; });
  $('#b-task', m).addEventListener('click', () => taskModal({ related_type: 'brand', related_id: id, related_name: b.brand_name, owner_name: b.owner_name, title: `Next step with ${b.brand_name}` }));
  bindOppRows(m);
}
function newBrandModal() {
  const m = modal('New brand', `<form class="form" id="nb"><label>Brand name<input name="brand_name" required></label>
    <label>Industry<select name="industry">${['Consumer products', 'Education', 'Food and beverage', 'Media', 'Mobility', 'Personal care', 'Other'].map(s => `<option>${s}</option>`).join('')}</select></label>
    <label>Owner<select name="owner_name">${ownerOptions()}</select></label><label>Source campaign<select name="sponsor_campaign_id">${campaignOptions()}</select></label>
    <label>Contact name<input name="contact_name"></label><label>Job title<input name="job_title" value="Partnerships Manager"></label><button class="btn primary" type="submit">Create</button></form>`);
  onSubmit($('#nb', m), async d => { await act.createBrand(d); toast('Brand added'); closeModal(); });
}

// ---------------------------------------------------------------------------------------------
// Tasks
// ---------------------------------------------------------------------------------------------
function renderTasks(v) {
  const f = S.filters.tasks;
  const today = todayIST();
  const tasks = all(`SELECT * FROM tasks ORDER BY CASE priority WHEN 'high' THEN 0 WHEN 'medium' THEN 1 ELSE 2 END, due_date`)
    .filter(t => (!f.owner || t.owner_name === f.owner) && (!f.by || (f.by === 'copilot' ? (t.created_by || '').startsWith('copilot') : !(t.created_by || '').startsWith('copilot'))));
  const counts = { open: tasks.filter(t => t.status !== 'done').length, overdue: tasks.filter(t => t.status !== 'done' && t.due_date && t.due_date < today).length, ai: tasks.filter(t => (t.created_by || '').startsWith('copilot')).length };
  v.innerHTML = `<div class="row wrap"><div class="filters"><select id="tf-o"><option value="">All owners</option>${ownerOptions(f.owner)}</select>
    <select id="tf-b"><option value="">Created by anyone</option><option value="copilot" ${f.by === 'copilot' ? 'selected' : ''}>Drafted by the analyst</option><option value="user" ${f.by === 'user' ? 'selected' : ''}>Created by team</option></select></div>
    <span class="muted small">${counts.open} open, <b>${counts.overdue} overdue</b>, ${counts.ai} drafted by the analyst. Due dates are real (today is ${fmtDate(today)}). Drag a card to change its status.</span>
    <div style="flex:1"></div><button class="btn primary" id="new-task">+ New task</button></div>
    <div class="kanban">${act.TASK_STATUS.map(s => { const list = tasks.filter(t => t.status === s); return `<div class="col" data-col="${s}"><h3>${TS_LABEL[s] || s} <small>${list.length}</small></h3>
      ${list.map(t => `<div class="kcard ${t.status !== 'done' && t.due_date && t.due_date < today ? 'overdue' : ''} ${S.flash === t.task_id ? 'landed' : ''}" data-t="${t.task_id}" draggable="true"><div class="kt">${esc(t.title)}</div>
        <div class="km">${badge(t.priority)}<span>due ${fmtDate(t.due_date)}</span></div><div class="km"><span class="who">${avatar(t.owner_name)}${esc(t.owner_name || 'Unassigned')}</span>${(t.created_by || '').startsWith('copilot') ? badge('ai', 'analyst') : ''}</div>
        ${t.related_name ? `<div class="km">↳ ${esc(t.related_type)}: ${esc(t.related_name)}</div>` : ''}
        <div class="km" style="margin-top:6px"><select data-ts="${t.task_id}">${act.TASK_STATUS.map(x => `<option value="${x}" ${x === t.status ? 'selected' : ''}>${TS_LABEL[x] || x}</option>`).join('')}</select></div></div>`).join('') || '<div class="empty small">Nothing here yet</div>'}</div>`; }).join('')}</div>`;
  $('#tf-o').addEventListener('change', e => { f.owner = e.target.value; render(); });
  $('#tf-b').addEventListener('change', e => { f.by = e.target.value; render(); });
  $('#new-task').addEventListener('click', () => taskModal({}));
  $$('[data-ts]', v).forEach(s => { s.addEventListener('click', e => e.stopPropagation()); s.addEventListener('change', async e => { try { await act.updateTask(s.dataset.ts, { status: e.target.value }); toast('Task updated'); } catch (err) { toast(err.message, true); } }); });
  bindBoard(v, 't', async (id, to) => {
    const cur = one(`SELECT * FROM tasks WHERE task_id=$t`, { $t: id });
    if (!cur || cur.status === to) return;
    S.flash = id;
    await act.updateTask(id, { status: to });
    toast(`${to === 'done' ? 'Done: ' : 'Moved to ' + (TS_LABEL[to] || to) + ': '}${cur.title.slice(0, 48)}`, false,
      { label: 'Undo', run: async () => { S.flash = id; await act.updateTask(id, { status: cur.status }); } });
  });
  $$('[data-t]', v).forEach(c => c.addEventListener('click', () => taskModal(one(`SELECT * FROM tasks WHERE task_id=$t`, { $t: c.dataset.t }))));
}
function taskModal(t = {}) {
  const editing = !!t.task_id;
  const due = t.due_date || M.addDays(todayIST(), 3);
  const m = modal(editing ? `Edit task <span class="muted small">${t.task_id}</span>` : 'New task', `<form class="form" id="tk">
    <label class="wide">Title<input name="title" required value="${esc(t.title || '')}"></label>
    <label class="wide">Description<textarea name="description">${esc(t.description || '')}</textarea></label>
    <label>Owner<select name="owner_name">${ownerOptions(t.owner_name)}</select></label><label>Due date<input type="date" name="due_date" value="${due}"></label>
    <label>Priority<select name="priority">${act.PRIORITY.map(p => `<option ${p === (t.priority || 'medium') ? 'selected' : ''}>${p}</option>`).join('')}</select></label>
    <label>Status<select name="status">${act.TASK_STATUS.map(p => `<option value="${p}" ${p === (t.status || 'todo') ? 'selected' : ''}>${TS_LABEL[p] || p}</option>`).join('')}</select></label>
    <input type="hidden" name="related_type" value="${esc(t.related_type || '')}"><input type="hidden" name="related_id" value="${esc(t.related_id || '')}"><input type="hidden" name="related_name" value="${esc(t.related_name || '')}"><input type="hidden" name="rationale" value="${esc(t.rationale || '')}">
    ${t.related_name ? `<div class="wide small muted">Linked to ${esc(t.related_type)}: ${esc(t.related_name)}</div>` : ''}${t.rationale ? `<div class="wide small muted">Why: ${esc(t.rationale)}</div>` : ''}
    ${t.created_by ? `<div class="wide small muted">Created ${fmtDT(t.created_at)} by ${esc(t.created_by)}</div>` : ''}
    <div class="row wide"><button class="btn primary" type="submit">${editing ? 'Save' : 'Create task'}</button>${editing ? '<button class="btn danger" type="button" id="tk-del">Delete</button>' : ''}</div></form>`);
  onSubmit($('#tk', m), async d => {
    if (editing) { await act.updateTask(t.task_id, d); toast('Task saved'); } else { const id = await act.createTask(d); toast(`Task ${id} created`); }
    closeModal();
  });
  $('#tk-del', m)?.addEventListener('click', async () => { if (confirm('Delete this task?')) { await act.deleteTask(t.task_id); toast('Task deleted'); closeModal(); } });
}

// ---------------------------------------------------------------------------------------------
// Copilot UI
// ---------------------------------------------------------------------------------------------
const SUGGESTIONS = [
  'Where are we vs target right now, and will the pipeline close the gap?',
  'Which campaign should we stop, which should we scale, and why?',
  'How much sponsorship cash have we actually collected?',
  'Why did none of the cold-channel deals close? Separate evidence from assumptions.',
  'Which experiment should we start first next season, and what would make us stop it?',
  'Create a task for each owner to clear their stale deals this week.',
];
function renderCopilotPage(v) { v.innerHTML = `<div class="card cp-page" style="padding:0" id="cp-page"></div>`; renderCopilot($('#cp-page')); }
function renderCopilotEverywhere() { if (S.route === 'copilot') renderCopilot($('#cp-page')); if (S.drawerOpen) renderCopilot($('#drawer')); }
function askCopilot(q) { if (S.route !== 'copilot') toggleDrawer(true); S.ai.ask(q); }

const STEP_LABEL = { get_overview: 'Read the headline numbers', get_campaign_performance: 'Compared the campaigns', get_pipeline: 'Scanned the pipeline',
  get_diagnostics: 'Ran the diagnostic rules', get_weekly_trend: 'Pulled the weekly trend', get_owner_performance: 'Checked team performance', get_experiments: 'Read the experiments and the plan',
  run_sql: 'Ran a custom query', calculate: 'Did the arithmetic', propose_task: 'Drafted a task', propose_opportunity_update: 'Drafted a deal update',
  propose_payment: 'Drafted a payment record', propose_campaign_update: 'Drafted a campaign change' };
const liveSteps = m => `<ol class="steps">${m.evidence.map(e => `<li class="${e.error ? 'bad' : 'ok'}">${esc(STEP_LABEL[e.tool] || e.tool)}<span>${esc(e.label || '')}</span></li>`).join('')}
  <li class="now">${m.evidence.length ? 'Working out the answer' : 'Reading your question'}</li></ol>`;
function renderCopilot(el) {
  if (!el) return;
  const ai = S.ai;
  let shell = $('.cp', el);
  if (!shell) {
    el.innerHTML = `<div class="cp"><div class="cp-head"><div style="flex:1"><b>Growth analyst</b><span class="st" data-st></span></div>
      <button class="btn sm" data-new>New chat</button>${el.id === 'drawer' ? '<button class="btn sm ghost" data-close>✕</button>' : ''}</div>
      <div class="cp-msgs" data-msgs></div><div class="cp-suggest" data-sug></div>
      <form class="cp-input" data-form><textarea placeholder="Ask about targets, campaigns, deals or cash, or ask for a task" maxlength="2000" data-in></textarea><button class="btn primary" type="submit" data-send>Send</button></form></div>`;
    shell = $('.cp', el);
    $('[data-new]', el).addEventListener('click', () => ai.reset());
    $('[data-close]', el)?.addEventListener('click', () => toggleDrawer(false));
    const form = $('[data-form]', el), input = $('[data-in]', el);
    form.addEventListener('submit', e => { e.preventDefault(); const q = input.value; input.value = ''; ai.ask(q); });
    input.addEventListener('keydown', e => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); form.requestSubmit(); } });
  }
  $('[data-st]', el).textContent = `live data, as of ${S.asOfDate || 'latest'}${ai.model ? `, ${ai.model}` : ''}`;
  $('[data-send]', el).disabled = ai.busy;
  const msgs = $('[data-msgs]', el);
  if (!ai.messages.length) {
    msgs.innerHTML = `<div class="msg assistant"><p>I work from the live data in this app: the RISA sponsor dataset plus any edits you make. Every number I give comes from a query you can open under <i>Evidence</i>.</p>
      <p>I can compare campaigns, find bottlenecks, forecast against the target, and draft tasks or updates for you to confirm. When the data can't answer something, I'll say so.</p></div>`;
    $('[data-sug]', el).innerHTML = SUGGESTIONS.map(s => `<button class="chip" type="button">${esc(s)}</button>`).join('');
    $$('[data-sug] .chip', el).forEach(c => c.addEventListener('click', () => ai.ask(c.textContent)));
  } else {
    $('[data-sug]', el).innerHTML = '';
    msgs.innerHTML = ai.messages.map((m, mi) => {
      const fresh = m.role !== 'user' && !m.pending && !S.aiSeen.has(m); if (fresh) S.aiSeen.add(m);
      return m.role === 'user' ? `<div class="msg user">${esc(m.text)}</div>` : `<div class="msg assistant ${fresh && !reduceMotion() ? 'reveal' : ''}">
      ${m.text ? md(m.text) : ''}${m.pending ? liveSteps(m) : ''}
      ${m.error ? `<div class="err">⚠ ${esc(m.error)}</div>` : ''}
      ${m.drafts.map(d => draftCard(d)).join('')}
      ${m.evidence.length && !m.pending ? `<details class="ev"><summary>Evidence: ${m.evidence.length} data step${m.evidence.length > 1 ? 's' : ''}</summary>${m.evidence.map(e => `<div class="evi"><b>${esc(e.tool)}</b> ${e.error ? '<span style="color:var(--red)">' : ''}${esc(e.label)}${e.error ? '</span>' : ''}
        ${e.sql ? `<pre>${esc(e.sql)}</pre>` : ''}${e.output && !e.error ? `<details><summary class="small">result</summary><pre>${esc(JSON.stringify(e.output, null, 1).slice(0, 4000))}</pre></details>` : ''}</div>`).join('')}</details>` : ''}
    </div>`; }).join('');
    bindDrafts(el);
    msgs.scrollTop = msgs.scrollHeight;
  }
}
function md(text) {
  const html = window.marked.parse(String(text).replace(/</g, '&lt;'), { breaks: true, gfm: true });
  return html;
}
const DRAFT_FIELDS = {
  propose_task: [['title', 'text'], ['owner_name', 'owner'], ['due_date', 'date'], ['priority', ['high', 'medium', 'low']], ['description', 'text']],
  propose_opportunity_update: [['opportunity_id', 'ro'], ['new_stage', M.STAGE_ORDER], ['proposed_value_inr', 'number'], ['owner_name', 'owner'], ['effective_date', 'date'], ['note', 'text']],
  propose_payment: [['opportunity_id', 'ro'], ['kind', ['payment', 'invoice']], ['amount_inr', 'number'], ['tds_inr', 'number'], ['date', 'date'], ['note', 'text']],
  propose_campaign_update: [['campaign_id', 'ro'], ['status', ['', 'active', 'paused', 'stopped']], ['team_hours_per_week', 'number'], ['budget_inr', 'number'], ['spent_inr', 'number'], ['owner_name', 'owner'], ['note', 'text']],
};
const DRAFT_TITLES = { propose_task: 'Draft task', propose_opportunity_update: 'Draft opportunity update', propose_payment: 'Draft collection record', propose_campaign_update: 'Draft campaign change' };
function draftCard(d) {
  const fields = DRAFT_FIELDS[d.type] || [];
  const input = (k, t) => {
    const val = d.args[k] ?? '';
    if (d.status !== 'pending' || t === 'ro') return `<label>${FL(k)}<input value="${esc(val)}" disabled></label>`;
    if (t === 'owner') return `<label>${FL(k)}<select name="${k}"><option value=""></option>${act.teamList().map(o => `<option ${o.owner_name.toLowerCase() === String(val).toLowerCase() ? 'selected' : ''}>${esc(o.owner_name)}</option>`).join('')}</select></label>`;
    if (Array.isArray(t)) return `<label>${FL(k)}<select name="${k}">${t.map(o => `<option ${o === val ? 'selected' : ''}>${o}</option>`).join('')}</select></label>`;
    return `<label ${k === 'title' || k === 'description' || k === 'note' ? 'class="wide"' : ''}>${FL(k)}<input name="${k}" type="${t === 'date' ? 'date' : t === 'number' ? 'number' : 'text'}" value="${esc(val)}"></label>`;
  };
  return `<div class="draft ${d.status}" data-draft="${d.id}"><b>${DRAFT_TITLES[d.type]} ${d.id}</b> ${d.status === 'confirmed' ? badge('good', '✓ saved') : d.status === 'discarded' ? badge('low', 'discarded') : d.status === 'invalid' ? badge('high', 'invalid') : badge('medium', 'needs your confirmation')}
    ${d.args.rationale ? `<div class="small muted" style="margin-top:4px">Why: ${esc(d.args.rationale)}</div>` : ''}
    <form class="form">${fields.map(([k, t]) => input(k, t)).join('')}</form>
    ${d.errors?.length ? `<div class="err small">${d.errors.map(esc).join('<br>')}</div>` : ''}${d.result ? `<div class="small" style="color:var(--green)">${esc(d.result)}</div>` : ''}
    ${d.status === 'pending' ? `<div class="acts"><button class="btn primary sm" data-confirm>Confirm & save</button><button class="btn sm" data-discard>Discard</button></div>` : ''}</div>`;
}
function bindDrafts(el) {
  $$('[data-draft]', el).forEach(card => {
    const id = card.dataset.draft;
    $('[data-confirm]', card)?.addEventListener('click', async () => {
      const edited = Object.fromEntries([...$$('input[name],select[name]', card)].map(i => [i.name, i.type === 'number' ? (i.value === '' ? undefined : Number(i.value)) : (i.value === '' ? undefined : i.value)]).filter(([, v]) => v !== undefined));
      await S.ai.confirmDraft(id, edited);
      const d = S.ai.drafts.get(id); if (d.status === 'confirmed') toast(`Saved: ${d.result}`);
    });
    $('[data-discard]', card)?.addEventListener('click', () => S.ai.discardDraft(id));
  });
}

// ---------------------------------------------------------------------------------------------
// Data & method
// ---------------------------------------------------------------------------------------------
function renderData(v) {
  const counts = ['brands', 'contacts', 'campaigns', 'interactions', 'qualification_history', 'opportunities', 'opportunity_history', 'activations', 'targets', 'collections', 'tasks', 'campaign_plans']
    .map(t => ({ t, n: scalar(`SELECT COUNT(*) FROM ${t}`), app: ['interactions', 'qualification_history', 'opportunities', 'opportunity_history', 'brands', 'targets'].includes(t) ? scalar(`SELECT COUNT(*) FROM ${t} WHERE source='app'`) : null }));
  const dq = all(`SELECT * FROM data_quality_log`);
  const logs = all(`SELECT * FROM activity_log ORDER BY log_id DESC LIMIT 100`);
  const targets = all(`SELECT * FROM targets ORDER BY effective_at`);
  v.innerHTML = `
  <div class="grid g2">
    <div class="card"><h2>What is sourced vs assumed</h2><table class="t">
      <tr><th>Data</th><th>Status</th><th>Notes</th></tr>
      <tr><td>Brands, contacts, campaigns, outreach, qualification, opportunities, stage history, targets, activations</td><td>${badge('good', 'sourced')}</td><td class="small">RISA "Sponsor Dataset.xlsx", fictional CampusFest 2025. Loaded unchanged apart from duplicate removal.</td></tr>
      <tr><td>Campaign budget, spend, team hours</td><td>${badge('sim', 'simulated')}</td><td class="small">Not in the source. Plausible assumptions with a written cost basis, used for cost-per-win and the reallocation simulator. Editable.</td></tr>
      <tr><td>Invoices & payments (cash)</td><td>${badge('app', 'app-entered')}</td><td class="small">The source has no bank receipts. Confirmed value is not cash. Cash exists only when logged here.</td></tr>
      <tr><td>Tasks</td><td>${badge('app', 'app-entered')}</td><td class="small">5 starter tasks derived from the diagnostics, plus anything the team or copilot creates.</td></tr>
      <tr><td>Win probabilities, verdicts, diagnostics</td><td>${badge('opportunity', 'derived')}</td><td class="small">Computed live from the data at the selected as-of date. No hard-coded numbers.</td></tr></table></div>
    <div class="card"><h2>Record counts</h2><table class="t"><tr><th>Table</th><th class="n">Rows</th><th class="n">Added in app</th></tr>${counts.map(c => `<tr><td class="mono">${c.t}</td><td class="n">${n(c.n)}</td><td class="n">${c.app ?? '–'}</td></tr>`).join('')}</table>
      <div class="row wrap" style="margin-top:12px"><button class="btn" id="dl-db">⬇ Download database (.sqlite)</button><button class="btn" id="dl-csv">⬇ Export a table as CSV</button><select id="csv-t">${counts.map(c => `<option>${c.t}</option>`).join('')}<option>activity_log</option></select>
      <button class="btn danger" id="reset">↺ Reset to original dataset</button></div></div>
  </div>
  <div class="card"><h2>Metric definitions</h2><div class="kv">
    <div>As-of snapshot</div><div>Every view is computed at the end of the selected day (IST). History tables are full-state versions: the latest version at or before the cutoff wins. Nothing is summed across versions, and no later record leaks into an earlier date.</div>
    <div>Reached / conversation</div><div>Reached = ≥1 root touch (outreach sent, introduction, inbound form). Conversation = positive/neutral reply, meeting booked/held, inbound form or warm intro. Counted per distinct brand.</div>
    <div>Qualified brand</div><div>Latest qualification status = qualified. A positive reply alone is not qualification.</div>
    <div>Confirmed partnership</div><div>Opportunity whose latest stage = partner_confirmed. Counted per opportunity: Beardo has two.</div>
    <div>Win rate</div><div>Confirmed ÷ (confirmed + lost + withdrawn) among resolved opportunities.</div>
    <div>Stale deal</div><div>Open stage with no stage change for more than ${M.STALE_DAYS} days before the as-of date. In Latest view this is measured from the newest record.</div>
    <div>Forecast</div><div>Weighted open value = Σ proposed value × P(win | stage, warm/cold channel), with P learned only from deals resolved by the as-of date. Laplace-smoothed (wins+1)/(resolved+2) so small samples never give 0% or 100%.</div>
    <div>Attribution</div><div>Opportunities, wins and value → originating campaign (source of record). Touch metrics → every campaign that touched the brand (observational, not causal).</div>
    <div>Cash</div><div>Payments logged in the collections ledger. Collectible ceiling = confirmed cash-type value (in-kind excluded). TDS is recorded separately.</div>
    <div>Verdicts</div><div><b>Scale</b> at 3 or more wins and a win rate of at least 50%. <b>Stop</b> at 40 or more attempts with a meeting rate under 10% and no wins. <b>Fix</b> at 5 or more opportunities with no wins, or a win rate under 25% on 4 or more resolved deals. <b>Too early</b> below 15 attempts and 3 opportunities.</div></div></div>
  <div class="grid g2">
    <div class="card"><h2>Targets (dated versions)</h2><table class="t"><tr><th>Effective</th><th>Version</th><th class="n">Qualified goal</th><th class="n">Confirmed goal</th><th>Source</th></tr>
      ${targets.map(t => `<tr><td>${fmtDT(t.effective_at)}</td><td>${esc(t.target_version)}</td><td class="n">${t.qualified_brands_goal}</td><td class="n">${t.confirmed_partnerships_goal}</td><td>${badge(t.source === 'app' ? 'app' : 'good', t.source)}</td></tr>`).join('')}</table>
      <form class="form" id="tg" style="margin-top:10px"><div class="section-title wide">Add a new target version (e.g. a constraint change)</div>
        <label>Version name<input name="target_version" required placeholder="Stretch plan"></label><label>Effective date<input type="date" name="effective_date"></label>
        <label>Qualified brands goal<input type="number" name="qualified_brands_goal" min="1" required></label><label>Confirmed partnerships goal<input type="number" name="confirmed_partnerships_goal" min="1" required></label>
        <button class="btn primary" type="submit">Add target</button></form></div>
    <div class="card"><h2>Data quality log</h2><p class="hint">Exact duplicate rows that share a stable ID (import retries) were removed at load. Distinct attempts on the same brand are kept.</p>
      <table class="t"><tr><th>Table</th><th>ID</th><th>Issue</th></tr>${dq.map(d => `<tr><td class="mono">${d.table_name}</td><td class="mono">${d.id_value}</td><td class="small">${esc(d.issue)}</td></tr>`).join('')}</table></div>
  </div>
  <div class="card"><h2>Audit log</h2><p class="hint">Every change made in this app, by the team or by the copilot after confirmation. Stored in this browser (IndexedDB).</p>
    ${logs.length ? `<div class="scroll" style="max-height:320px"><table class="t"><tr><th>When (IST)</th><th>Actor</th><th>Action</th><th>Entity</th><th>Details</th></tr>${logs.map(l => `<tr><td>${fmtDT(l.at)}</td><td>${l.actor.startsWith('copilot') ? badge('ai', l.actor) : esc(l.actor)}</td><td class="mono">${esc(l.action)}</td><td class="mono">${esc(l.entity_type || '')} ${esc(l.entity_id || '')}</td><td class="small mono">${esc((l.details || '').slice(0, 160))}</td></tr>`).join('')}</table></div>` : '<div class="empty">No changes yet.</div>'}</div>`;
  $('#dl-db').addEventListener('click', () => download(new Blob([exportBytes()]), `growth-center-${todayIST()}.sqlite`));
  $('#dl-csv').addEventListener('click', () => {
    const t = $('#csv-t').value; const r = readOnlyQuery(`SELECT * FROM ${t}`, 100000);
    const csv = [r.columns.join(','), ...r.rows.map(row => row.map(x => x == null ? '' : `"${String(x).replace(/"/g, '""')}"`).join(','))].join('\n');
    download(new Blob([csv], { type: 'text/csv' }), `${t}.csv`);
  });
  $('#reset').addEventListener('click', async () => { if (confirm('Reset all data in this browser to the original RISA dataset? Your edits, tasks and payments will be lost.')) { await resetDB(); S.ai.reset(); toast('Reset to original dataset'); } });
  onSubmit($('#tg'), async d => { await act.addTarget({ ...d, qualified_brands_goal: +d.qualified_brands_goal, confirmed_partnerships_goal: +d.confirmed_partnerships_goal }); toast('Target version added'); });
}
function download(blob, name) { const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = name; a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 2000); }

boot().catch(e => { console.error(e); $('#view').innerHTML = `<div class="card"><b>Could not start the app.</b><pre class="mono">${esc(e.stack || e.message)}</pre></div>`; });
