// Canonical metric engine. Every number in the UI and every copilot tool answer comes from here,
// so definitions live in exactly one place. All functions take an as-of cutoff (IST end-of-day string)
// and never let a later record leak into an earlier snapshot.
import { all, one, scalar, todayIST } from './db.js';

export const LATEST = '9999-12-31T23:59:59';
export const STAGES_OPEN = ['prospecting', 'contacted', 'proposal_sent', 'negotiating'];
export const STAGE_ORDER = ['prospecting', 'contacted', 'proposal_sent', 'negotiating', 'partner_confirmed', 'lost', 'withdrawn'];
export const WARM_CHANNELS = ['introduction', 'web_inbound'];
export const STALE_DAYS = 14;

export function cutoff(asOfDate) { return asOfDate ? `${asOfDate}T23:59:59` : LATEST; }
/** The date used as "today" for ageing / staleness: the as-of date, or the real date for Latest. */
export function refDate(A) {
  if (A !== LATEST) return A.slice(0, 10);
  // Latest view: "today" = the most recent recorded activity (data end, or the date of the newest app edit).
  return scalar(`SELECT MAX(d) FROM (
      SELECT substr(history_end,1,10) d FROM event
      UNION ALL SELECT substr(MAX(effective_at),1,10) FROM opportunity_history
      UNION ALL SELECT substr(MAX(effective_at),1,10) FROM qualification_history
      UNION ALL SELECT substr(MAX(occurred_at),1,10) FROM interactions
      UNION ALL SELECT substr(MAX(occurred_at),1,10) FROM collections)`);
}
export function channelGroup(channel) { return WARM_CHANNELS.includes(channel) ? 'warm' : 'cold'; }

// ---- reusable SQL fragments ---------------------------------------------------------------
export const SQL_OPP_LATEST = `
  opp_latest AS (
    SELECT * FROM (
      SELECT h.*, ROW_NUMBER() OVER (PARTITION BY h.opportunity_id ORDER BY h.effective_at DESC, h.history_id DESC) rn
      FROM opportunity_history h WHERE h.effective_at <= $A
    ) WHERE rn = 1
  ),
  opp AS (
    SELECT o.opportunity_id, o.opportunity_name, o.brand_id, o.brand_name, o.sponsor_campaign_id, o.originating_campaign_name,
           o.support_type, o.created_at, c.channel,
           l.stage, l.proposed_value_inr, l.confirmed_value_inr, l.owner_id, l.owner_name, l.effective_at AS stage_since
    FROM opportunities o
    JOIN opp_latest l ON l.opportunity_id = o.opportunity_id
    LEFT JOIN campaigns c ON c.sponsor_campaign_id = o.sponsor_campaign_id
    WHERE o.created_at <= $A
  )`;
export const SQL_QUAL_LATEST = `
  qual_latest AS (
    SELECT * FROM (
      SELECT q.*, ROW_NUMBER() OVER (PARTITION BY q.brand_id ORDER BY q.effective_at DESC, q.history_id DESC) rn
      FROM qualification_history q WHERE q.effective_at <= $A
    ) WHERE rn = 1
  )`;
const ROOT_EVENTS = `('outreach_sent','introduction_received','web_inbound')`;
const CONVERSATION_EVENT = `(event_type IN ('meeting_booked','meeting_held','web_inbound','introduction_received') OR (event_type='replied' AND outcome IN ('positive','neutral')))`;

// ---- targets -------------------------------------------------------------------------------
export function activeTarget(A) {
  return one(`SELECT * FROM targets WHERE effective_at <= $A ORDER BY effective_at DESC LIMIT 1`, { $A: A });
}

// ---- forecast probabilities (no leakage: learned only from outcomes known by A) ------------
/** P(confirmed | reached stage S, channel group G), Laplace-smoothed: (wins+1)/(resolved+2). */
export function stageWinProbabilities(A) {
  const rows = all(`
    WITH ${SQL_OPP_LATEST},
    reached AS (
      SELECT DISTINCT h.opportunity_id, h.stage FROM opportunity_history h WHERE h.effective_at <= $A
    )
    SELECT r.stage, opp.channel, opp.stage AS final_stage
    FROM reached r JOIN opp ON opp.opportunity_id = r.opportunity_id
    WHERE opp.stage IN ('partner_confirmed','lost','withdrawn')`, { $A: A });
  const agg = {};
  for (const r of rows) {
    const g = channelGroup(r.channel);
    const k = `${g}|${r.stage}`;
    agg[k] = agg[k] || { wins: 0, resolved: 0 };
    agg[k].resolved++;
    if (r.final_stage === 'partner_confirmed') agg[k].wins++;
  }
  const out = {};
  for (const g of ['warm', 'cold']) for (const s of STAGES_OPEN) {
    const a = agg[`${g}|${s}`] || { wins: 0, resolved: 0 };
    out[`${g}|${s}`] = { group: g, stage: s, wins: a.wins, resolved: a.resolved, p: (a.wins + 1) / (a.resolved + 2) };
  }
  return out;
}

// ---- headline KPIs -------------------------------------------------------------------------
export function overview(A) {
  const P = { $A: A };
  const brands_total = scalar(`SELECT COUNT(*) FROM brands WHERE created_at <= $A`, P);
  const reached = scalar(`SELECT COUNT(DISTINCT brand_id) FROM interactions WHERE occurred_at <= $A AND event_type IN ${ROOT_EVENTS}`, P);
  const conversations = scalar(`SELECT COUNT(DISTINCT brand_id) FROM interactions WHERE occurred_at <= $A AND ${CONVERSATION_EVENT}`, P);
  const meetings = scalar(`SELECT COUNT(DISTINCT brand_id) FROM interactions WHERE occurred_at <= $A AND event_type='meeting_held'`, P);
  const qual = all(`WITH ${SQL_QUAL_LATEST} SELECT qualification_status s, COUNT(*) n FROM qual_latest q
                    JOIN brands b ON b.brand_id=q.brand_id AND b.created_at <= $A GROUP BY 1`, P);
  const qualMap = Object.fromEntries(qual.map(r => [r.s, r.n]));
  const opps = all(`WITH ${SQL_OPP_LATEST} SELECT * FROM opp`, P);
  const reachedProposal = scalar(`SELECT COUNT(DISTINCT h.opportunity_id) FROM opportunity_history h JOIN opportunities o USING(opportunity_id)
      WHERE h.effective_at <= $A AND o.created_at <= $A AND h.stage IN ('proposal_sent','negotiating','partner_confirmed')`, P);
  const probs = stageWinProbabilities(A);
  const ref = refDate(A);
  let confirmed = 0, confirmed_value = 0, confirmed_cash_value = 0, confirmed_inkind_value = 0, lost = 0, withdrawn = 0,
      open = 0, open_value = 0, weighted = 0, stale = 0, stale_value = 0;
  for (const o of opps) {
    if (o.stage === 'partner_confirmed') {
      confirmed++; confirmed_value += o.confirmed_value_inr;
      if (o.support_type === 'in_kind') confirmed_inkind_value += o.confirmed_value_inr; else confirmed_cash_value += o.confirmed_value_inr;
    } else if (o.stage === 'lost') lost++;
    else if (o.stage === 'withdrawn') withdrawn++;
    else {
      open++; open_value += o.proposed_value_inr;
      weighted += o.proposed_value_inr * probs[`${channelGroup(o.channel)}|${o.stage}`].p;
      if (daysBetween(o.stage_since.slice(0, 10), ref) > STALE_DAYS) { stale++; stale_value += o.proposed_value_inr; }
    }
  }
  const coll = one(`SELECT COALESCE(SUM(CASE WHEN kind='payment' THEN amount_inr END),0) cash_received,
                           COALESCE(SUM(CASE WHEN kind='payment' THEN tds_inr END),0) tds,
                           COALESCE(SUM(CASE WHEN kind='invoice' THEN amount_inr END),0) invoiced,
                           COUNT(DISTINCT CASE WHEN kind='payment' THEN opportunity_id END) paying_deals
                    FROM collections WHERE occurred_at <= $A`, P);
  const target = activeTarget(A);
  const event = one(`SELECT * FROM event`);
  const resolved = confirmed + lost + withdrawn;
  return {
    as_of: A === LATEST ? 'latest (all records incl. app edits)' : A.slice(0, 10),
    funnel: {
      prospects_brands: brands_total, reached_brands: reached, conversation_brands: conversations, meeting_held_brands: meetings,
      qualified_brands: qualMap.qualified || 0, opportunities: opps.length, opportunities_reached_proposal: reachedProposal,
      confirmed_partnerships: confirmed, cash_recorded_inr: coll.cash_received,
    },
    qualification_mix: qualMap,
    pipeline: {
      confirmed_partnerships: confirmed, confirmed_value_inr: confirmed_value, confirmed_cash_type_value_inr: confirmed_cash_value,
      confirmed_in_kind_value_inr: confirmed_inkind_value, lost, withdrawn, open_opportunities: open, open_value_inr: open_value,
      weighted_open_value_inr: Math.round(weighted), projected_total_value_inr: Math.round(confirmed_value + weighted),
      stale_open_opportunities: stale, stale_open_value_inr: stale_value, stale_rule: `open and no stage change for > ${STALE_DAYS} days before ${ref}`,
      win_rate_resolved: resolved ? confirmed / resolved : null, avg_confirmed_deal_inr: confirmed ? Math.round(confirmed_value / confirmed) : null,
    },
    cash: {
      cash_recorded_inr: coll.cash_received, tds_recorded_inr: coll.tds, invoiced_inr: coll.invoiced, deals_with_payment: coll.paying_deals,
      max_collectible_from_confirmed_cash_deals_inr: confirmed_cash_value,
      note: 'Source data has no bank-receipt records; confirmed value is NOT cash. Cash appears here only when payments are logged in the app.',
    },
    target: target ? {
      version: target.target_version, effective_at: target.effective_at, source: target.source,
      qualified_brands_goal: target.qualified_brands_goal, confirmed_partnerships_goal: target.confirmed_partnerships_goal,
      qualified_gap: target.qualified_brands_goal - (qualMap.qualified || 0),
      confirmed_gap: target.confirmed_partnerships_goal - confirmed,
      confirmed_attainment: confirmed / target.confirmed_partnerships_goal,
      qualified_attainment: (qualMap.qualified || 0) / target.qualified_brands_goal,
    } : null,
    event: event ? { name: event.event_name, starts_at: event.event_starts_at, ends_at: event.event_ends_at, history: `${event.history_start.slice(0, 10)} to ${event.history_end.slice(0, 10)}` } : null,
  };
}

// ---- campaign performance ------------------------------------------------------------------
export function campaignPerformance(A) {
  const P = { $A: A };
  const camps = all(`SELECT c.*, p.status plan_status, p.budget_inr, p.spent_inr, p.team_hours_per_week, p.cost_basis, p.source plan_source
                     FROM campaigns c LEFT JOIN campaign_plans p USING(sponsor_campaign_id) WHERE c.created_at <= $A ORDER BY c.sponsor_campaign_id`, P);
  const touch = all(`SELECT sponsor_campaign_id cid,
      COUNT(DISTINCT CASE WHEN event_type IN ${ROOT_EVENTS} THEN attempt_id END) attempts,
      COUNT(DISTINCT CASE WHEN event_type IN ${ROOT_EVENTS} THEN brand_id END) brands_reached,
      COUNT(DISTINCT CASE WHEN event_type IN ${ROOT_EVENTS} THEN contact_id END) contacts_reached,
      COUNT(DISTINCT CASE WHEN ${CONVERSATION_EVENT} THEN brand_id END) conversation_brands,
      SUM(event_type='replied') replies,
      SUM(event_type='replied' AND outcome='positive') positive_replies,
      SUM(event_type='replied' AND outcome IN ('not_interested','wrong_contact')) negative_replies,
      COUNT(DISTINCT CASE WHEN event_type='meeting_held' THEN brand_id END) meeting_brands,
      SUM(event_type='opt_out') opt_outs,
      MAX(occurred_at) last_activity
    FROM interactions WHERE occurred_at <= $A GROUP BY 1`, P);
  const qual = all(`WITH ${SQL_QUAL_LATEST} SELECT sponsor_campaign_id cid, SUM(qualification_status='qualified') qualified,
      SUM(qualification_status='dormant') dormant, SUM(qualification_status='unqualified') unqualified FROM qual_latest GROUP BY 1`, P);
  const opp = all(`WITH ${SQL_OPP_LATEST} SELECT sponsor_campaign_id cid, COUNT(*) opps,
      SUM(stage='partner_confirmed') confirmed, SUM(stage='lost') lost, SUM(stage='withdrawn') withdrawn,
      SUM(stage IN ('prospecting','contacted','proposal_sent','negotiating')) open_opps,
      SUM(CASE WHEN stage IN ('prospecting','contacted','proposal_sent','negotiating') THEN proposed_value_inr ELSE 0 END) open_value_inr,
      SUM(confirmed_value_inr) confirmed_value_inr,
      SUM(CASE WHEN stage='partner_confirmed' AND support_type='in_kind' THEN confirmed_value_inr ELSE 0 END) in_kind_value_inr
      FROM opp GROUP BY 1`, P);
  const cycle = all(`WITH ${SQL_OPP_LATEST},
      firstconf AS (SELECT opportunity_id, MIN(effective_at) t FROM opportunity_history WHERE stage='partner_confirmed' AND effective_at <= $A GROUP BY 1)
      SELECT opp.sponsor_campaign_id cid, AVG(julianday(f.t) - julianday(opp.created_at)) avg_days
      FROM opp JOIN firstconf f USING(opportunity_id) WHERE opp.stage='partner_confirmed' GROUP BY 1`, P);
  const proposals = all(`SELECT o.sponsor_campaign_id cid, COUNT(DISTINCT h.opportunity_id) n FROM opportunity_history h JOIN opportunities o USING(opportunity_id)
      WHERE h.effective_at <= $A AND o.created_at <= $A AND h.stage IN ('proposal_sent','negotiating','partner_confirmed') GROUP BY 1`, P);
  const by = (arr) => Object.fromEntries(arr.map(r => [r.cid, r]));
  const T = by(touch), Q = by(qual), O = by(opp), C = by(cycle), PR = by(proposals);
  return camps.map(c => {
    const t = T[c.sponsor_campaign_id] || {}, q = Q[c.sponsor_campaign_id] || {}, o = O[c.sponsor_campaign_id] || {};
    const resolved = (o.confirmed || 0) + (o.lost || 0) + (o.withdrawn || 0);
    const row = {
      campaign_id: c.sponsor_campaign_id, campaign: c.campaign_name, channel: c.channel, group: channelGroup(c.channel), owner: c.owner_name,
      status: c.plan_status || 'active',
      attempts: t.attempts || 0, brands_reached: t.brands_reached || 0, contacts_reached: t.contacts_reached || 0,
      conversation_brands: t.conversation_brands || 0, replies: t.replies || 0, positive_replies: t.positive_replies || 0,
      negative_replies: t.negative_replies || 0, opt_outs: t.opt_outs || 0, meeting_brands: t.meeting_brands || 0,
      qualified_brands: q.qualified || 0, dormant_brands: q.dormant || 0, unqualified_brands: q.unqualified || 0,
      opportunities: o.opps || 0, reached_proposal: (PR[c.sponsor_campaign_id] || {}).n || 0,
      confirmed: o.confirmed || 0, lost: o.lost || 0, withdrawn: o.withdrawn || 0, open_opps: o.open_opps || 0,
      open_value_inr: o.open_value_inr || 0, confirmed_value_inr: o.confirmed_value_inr || 0, in_kind_value_inr: o.in_kind_value_inr || 0,
      meeting_rate: t.brands_reached ? (t.meeting_brands || 0) / t.brands_reached : null,
      conversation_rate: t.brands_reached ? (t.conversation_brands || 0) / t.brands_reached : null,
      win_rate_resolved: resolved ? (o.confirmed || 0) / resolved : null,
      avg_days_to_confirm: C[c.sponsor_campaign_id] ? Math.round(C[c.sponsor_campaign_id].avg_days * 10) / 10 : null,
      last_activity: t.last_activity || null,
      budget_inr: c.budget_inr, spent_inr: c.spent_inr, team_hours_per_week: c.team_hours_per_week, budget_source: c.plan_source || null,
    };
    row.cost_per_confirmed_inr = row.confirmed && row.spent_inr != null ? Math.round(row.spent_inr / row.confirmed) : null;
    row.value_per_rupee_spent = row.spent_inr ? Math.round((row.confirmed_value_inr / row.spent_inr) * 10) / 10 : null;
    Object.assign(row, campaignVerdict(row));
    return row;
  });
}

/** Scale / Fix / Stop thresholds — identical to Slide 3 of the strategy deck. */
export function campaignVerdict(r) {
  const resolved = r.confirmed + r.lost + r.withdrawn;
  if (r.attempts < 15 && r.opportunities < 3) return { verdict: 'TOO EARLY', verdict_reason: `Only ${r.attempts} attempts and ${r.opportunities} opportunities. Not enough evidence yet.` };
  if (r.confirmed >= 3 && resolved >= 3 && r.win_rate_resolved >= 0.5)
    return { verdict: 'SCALE', verdict_reason: `${r.confirmed} confirmed, ${pct(r.win_rate_resolved)} win rate on ${resolved} resolved deals (scale rule: ≥3 wins and ≥50%).` };
  if (r.confirmed === 0 && r.attempts >= 40 && (r.meeting_rate ?? 0) < 0.10)
    return { verdict: 'STOP', verdict_reason: `${r.attempts} attempts, ${pct(r.meeting_rate)} meeting rate, 0 confirmed (stop rule: ≥40 attempts, <10% meetings, no win).` };
  if (r.confirmed === 0 && r.opportunities >= 5)
    return { verdict: 'FIX', verdict_reason: `${r.opportunities} opportunities but 0 confirmed. Top of funnel works, closing does not (fix rule: ≥5 opps, 0 wins).` };
  if (r.win_rate_resolved != null && r.win_rate_resolved < 0.25 && resolved >= 4)
    return { verdict: 'FIX', verdict_reason: `Win rate ${pct(r.win_rate_resolved)} on ${resolved} resolved deals is below 25%.` };
  return { verdict: 'KEEP', verdict_reason: 'Within normal range. Keep running and monitor weekly.' };
}

// ---- pipeline ------------------------------------------------------------------------------
export function pipeline(A, f = {}) {
  const rows = all(`WITH ${SQL_OPP_LATEST}
    SELECT opp.*, (SELECT COALESCE(SUM(amount_inr),0) FROM collections c WHERE c.opportunity_id=opp.opportunity_id AND c.kind='payment' AND c.occurred_at <= $A) cash_received_inr,
           (SELECT COALESCE(SUM(amount_inr),0) FROM collections c WHERE c.opportunity_id=opp.opportunity_id AND c.kind='invoice' AND c.occurred_at <= $A) invoiced_inr
    FROM opp ORDER BY opp.created_at`, { $A: A });
  const probs = stageWinProbabilities(A);
  const ref = refDate(A);
  return rows.filter(r => (!f.stage || r.stage === f.stage) && (!f.campaign_id || r.sponsor_campaign_id === f.campaign_id) &&
                          (!f.owner || r.owner_name === f.owner || r.owner_id === f.owner))
    .map(r => {
      const isOpen = STAGES_OPEN.includes(r.stage);
      const days = daysBetween(r.stage_since.slice(0, 10), ref);
      const p = isOpen ? probs[`${channelGroup(r.channel)}|${r.stage}`].p : (r.stage === 'partner_confirmed' ? 1 : 0);
      return { ...r, group: channelGroup(r.channel), days_in_stage: days, is_open: isOpen, is_stale: isOpen && days > STALE_DAYS,
               win_probability: Math.round(p * 1000) / 1000, weighted_value_inr: isOpen ? Math.round(r.proposed_value_inr * p) : (r.stage === 'partner_confirmed' ? r.confirmed_value_inr : 0) };
    })
    .filter(r => !f.stale_only || r.is_stale);
}

// ---- time series ---------------------------------------------------------------------------
export function weeklySeries(A) {
  const ev = one(`SELECT substr(history_start,1,10) history_start, substr(history_end,1,10) history_end FROM event`);
  const end = A === LATEST ? (todayIST() < ev.history_end ? todayIST() : ev.history_end) : A.slice(0, 10);
  const pts = [];
  let d = ev.history_start;
  while (d <= end) { pts.push(d); d = addDays(d, 7); }
  if (pts[pts.length - 1] !== end) pts.push(end);
  return pts.map(day => {
    const C = `${day}T23:59:59`;
    const confirmed = scalar(`WITH ${SQL_OPP_LATEST} SELECT COUNT(*) FROM opp WHERE stage='partner_confirmed'`, { $A: C });
    const value = scalar(`WITH ${SQL_OPP_LATEST} SELECT COALESCE(SUM(confirmed_value_inr),0) FROM opp WHERE stage='partner_confirmed'`, { $A: C });
    const qualified = scalar(`WITH ${SQL_QUAL_LATEST} SELECT COUNT(*) FROM qual_latest WHERE qualification_status='qualified'`, { $A: C });
    const t = activeTarget(C);
    return { date: day, confirmed, confirmed_value_inr: value, qualified, confirmed_goal: t?.confirmed_partnerships_goal ?? null, qualified_goal: t?.qualified_brands_goal ?? null };
  });
}

export function ownerPerformance(A) {
  return all(`WITH ${SQL_OPP_LATEST}
    SELECT t.owner_id, t.owner_name, COUNT(opp.opportunity_id) opportunities,
      SUM(opp.stage='partner_confirmed') confirmed, SUM(opp.stage IN ('lost','withdrawn')) lost_or_withdrawn,
      SUM(opp.stage IN ('prospecting','contacted','proposal_sent','negotiating')) open_opps,
      COALESCE(SUM(opp.confirmed_value_inr),0) confirmed_value_inr,
      (SELECT COUNT(*) FROM tasks k WHERE k.owner_id=t.owner_id AND k.status!='done') open_tasks,
      (SELECT COUNT(*) FROM brands b WHERE b.owner_id=t.owner_id AND b.created_at <= $A) brands_owned
    FROM team t LEFT JOIN opp ON opp.owner_id=t.owner_id GROUP BY t.owner_id ORDER BY confirmed_value_inr DESC`, { $A: A });
}

export function industryPerformance(A) {
  return all(`WITH ${SQL_OPP_LATEST}
    SELECT b.industry, COUNT(DISTINCT b.brand_id) brands, COUNT(opp.opportunity_id) opportunities,
      SUM(opp.stage='partner_confirmed') confirmed, COALESCE(SUM(opp.confirmed_value_inr),0) confirmed_value_inr
    FROM brands b LEFT JOIN opp ON opp.brand_id=b.brand_id WHERE b.created_at <= $A GROUP BY 1 ORDER BY confirmed_value_inr DESC`, { $A: A });
}

export function qualifiedWithoutOpportunity(A) {
  return all(`WITH ${SQL_QUAL_LATEST}
    SELECT q.brand_id, q.brand_name, b.industry, b.owner_name, q.source_campaign_name, q.effective_at qualified_at
    FROM qual_latest q JOIN brands b ON b.brand_id=q.brand_id
    WHERE q.qualification_status='qualified' AND NOT EXISTS (SELECT 1 FROM opportunities o WHERE o.brand_id=q.brand_id AND o.created_at <= $A)
    ORDER BY q.effective_at`, { $A: A });
}

export function brandsTable(A) {
  return all(`WITH ${SQL_QUAL_LATEST}, ${SQL_OPP_LATEST.trim()}
    SELECT b.brand_id, b.brand_name, b.industry, b.owner_name, b.source,
      COALESCE(q.qualification_status,'unreviewed') qualification_status, q.reason qualification_reason, q.effective_at qualified_at,
      (SELECT COUNT(*) FROM contacts c WHERE c.brand_id=b.brand_id) contacts,
      (SELECT MAX(occurred_at) FROM interactions i WHERE i.brand_id=b.brand_id AND i.occurred_at <= $A) last_touch,
      (SELECT COUNT(DISTINCT attempt_id) FROM interactions i WHERE i.brand_id=b.brand_id AND i.occurred_at <= $A AND i.event_type IN ${ROOT_EVENTS}) attempts,
      (SELECT GROUP_CONCAT(DISTINCT campaign_name) FROM interactions i WHERE i.brand_id=b.brand_id AND i.occurred_at <= $A) campaigns,
      (SELECT GROUP_CONCAT(stage) FROM opp WHERE opp.brand_id=b.brand_id) opp_stages
    FROM brands b LEFT JOIN qual_latest q ON q.brand_id=b.brand_id WHERE b.created_at <= $A ORDER BY b.brand_name`, { $A: A });
}

// ---- helpers -------------------------------------------------------------------------------
export function daysBetween(a, b) { return Math.round((Date.parse(b + 'T00:00:00Z') - Date.parse(a + 'T00:00:00Z')) / 86400000); }
export function addDays(dateStr, n) { const d = new Date(dateStr + 'T00:00:00Z'); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); }
export function pct(x, dp = 0) { return x == null || isNaN(x) ? '–' : `${(x * 100).toFixed(dp)}%`; }
export function inr(x) {
  if (x == null || isNaN(x)) return '–';
  const n = Math.round(x), a = Math.abs(n);
  if (a >= 1e7) return `₹${(n / 1e7).toFixed(2)} Cr`;
  if (a >= 1e5) return `₹${(n / 1e5).toFixed(2)} L`;
  return `₹${n.toLocaleString('en-IN')}`;
}
