// The five bets from the strategy deck, run as live experiments. Definitions, thresholds and the cash plan
// match model/sponsorship_model.py and slide 3 exactly; baselines are computed live from the dataset.
import { all } from './db.js';
import * as M from './metrics.js';

/** Cash plan for next season (model/sponsorship_model.py), rounded to the ₹0.1 L shown on the slides. Values in rupees. */
export const PLAN = {
  statusQuo: 1030000, base: 2960000, stretch: 5270000, signedBase: 4530000, signedStretch: 7150000,
  slots: 53, faceValue: 6900000, extraInventory: 1050000, cap: -1420000,
  steps: [
    { id: 'X1', label: 'Cash-first terms', value: 2280000 },   // +19.3 L base level, +3.5 L stretch level
    { id: 'X2', label: 'Referral engine', value: 1660000 },
    { id: 'X3', label: 'ROI packaging', value: 980000 },
    { id: 'X4', label: 'Inbound + self-serve', value: 690000 },
    { id: 'X5', label: 'Targeted outbound', value: 40000 },
  ],
};

// Zones run low to high. verdict: STOP | CHANGE | KEEP | SCALE. `to` is the exclusive upper bound.
export const EXPERIMENTS = [
  { id: 'X1', rank: 1, name: 'Cash-first deal terms', owner: 'Kabir Shah', score: 72.9, cash: 2280000, campaign: null,
    hypothesis: 'Startups pay 100% upfront (5% off) and corporates pay 50% at signing. Activation is gated on payment and the invoice goes out the hour the contract is signed.',
    metric: 'Advance acceptance on new proposals', unit: '%', min: 0, max: 100, when: 'Week 2, first 10 proposals',
    zones: [{ to: 40, v: 'STOP', act: 'Corporates move to PO-backed 30/70; startups stay at 100% upfront' },
            { to: 70, v: 'CHANGE', act: 'Offer 50/50 plus a 3% early-pay discount' },
            { to: Infinity, v: 'SCALE', act: 'Make cash-first terms the default for every tier' }],
    guard: 'Also stop if the win rate falls more than 15 points.' },
  { id: 'X2', rank: 2, name: 'Partner-referral engine', owner: 'Meera Iyer', score: 42.4, cash: 1660000, campaign: 'SC02',
    hypothesis: 'Each signed sponsor, alumnus and faculty mentor gives 2 named introductions, thanked with an upgraded logo placement.',
    metric: 'Introductions per ask', unit: '', min: 0, max: 3, when: 'Week 2, first 5 partners',
    zones: [{ to: 0.8, v: 'CHANGE', act: 'Change the ask: named targets and a better perk' },
            { to: 1.5, v: 'KEEP', act: 'Keep running; check that 60% of intros become meetings' },
            { to: Infinity, v: 'SCALE', act: 'Add the alumni channel and a second closer' }],
    guard: 'Drop any source that gives 3 intros and 0 meetings.' },
  { id: 'X3', rank: 3, name: 'Proof-of-ROI packaging', owner: 'Riya Kapoor', score: 17.6, cash: 980000, campaign: null,
    hypothesis: 'Every tier sells a measurable outcome: QR-tracked sampling, footfall data and a post-event report, so scarce slots command full price.',
    metric: 'Price realised vs list', unit: '%', min: 70, max: 100, when: 'First 8 proposals',
    zones: [{ to: 85, v: 'CHANGE', act: 'Discounts above 15% needed: simplify the package' },
            { to: 95, v: 'KEEP', act: 'Keep testing both price points' },
            { to: Infinity, v: 'SCALE', act: 'Roll the packages out to every tier' }],
    guard: 'Revert to standard packages if the win rate falls more than 10 points.' },
  { id: 'X4', rank: 4, name: 'Inbound + self-serve checkout', owner: 'Nisha Rao', score: 14.5, cash: 690000, campaign: 'SC04',
    hypothesis: 'A partner page with audience data, a public rate card and online stall checkout turns inbound interest into instant cash.',
    metric: 'Qualified inbound leads per week', unit: '/wk', min: 0, max: 12, when: 'Week 3, after ₹15K of promotion',
    zones: [{ to: 3, v: 'STOP', act: 'Stop paid promotion' },
            { to: 8, v: 'CHANGE', act: 'Fix the partner page or the pricing' },
            { to: Infinity, v: 'SCALE', act: 'Double the promotion budget' }],
    guard: 'Keep cheap stalls under 20% of total value so they do not cannibalise bigger tiers.' },
  { id: 'X5', rank: 5, name: 'Targeted AI-assisted outbound', owner: 'Kabir Shah', score: 0.5, cash: 40000, campaign: 'SC01',
    hypothesis: 'A list of recently funded Gen-Z brands, personalised first lines and decision-makers only, with positive replies handed to a warm closer.',
    metric: 'Meeting rate on 100 targeted contacts', unit: '%', min: 0, max: 20, when: 'Day 10',
    zones: [{ to: 5, v: 'STOP', act: 'Stop: it is repeating last season\'s cold pattern' },
            { to: 10, v: 'CHANGE', act: 'Test one new pitch for one week' },
            { to: Infinity, v: 'SCALE', act: 'Keep it, capped at 2 hours a week' }],
    guard: 'The coded rule also stops any campaign at 40+ attempts, under 10% meetings and no wins.' },
];

export const VERDICT_LABEL = { STOP: 'Stop', CHANGE: 'Change', KEEP: 'Keep running', SCALE: 'Scale', NONE: 'Not started' };
export const VERDICT_BADGE = { STOP: 'STOP', CHANGE: 'FIX', KEEP: 'KEEP', SCALE: 'SCALE', NONE: 'low' };

export function zoneFor(x, value) {
  if (value == null || Number.isNaN(+value)) return null;
  return x.zones.find(z => +value < z.to) || x.zones[x.zones.length - 1];
}

/** 2025 evidence for each bet. `value` is set only when it is measured in the same unit as the experiment's metric. */
export function baselines(A) {
  const camps = M.campaignPerformance(A);
  const c = id => camps.find(r => r.campaign_id === id) || {};
  const pipe = M.pipeline(A);
  const conf = pipe.filter(x => x.stage === 'partner_confirmed');
  const cashDeals = conf.filter(x => x.support_type !== 'in_kind');
  const paid = cashDeals.filter(x => x.cash_received_inr > 0).length;
  const warm = ['SC02', 'SC05'].map(c);
  const wWon = warm.reduce((s, r) => s + (r.confirmed || 0), 0), wRes = warm.reduce((s, r) => s + (r.confirmed || 0) + (r.lost || 0) + (r.withdrawn || 0), 0);
  const avg = conf.length ? conf.reduce((s, x) => s + x.confirmed_value_inr, 0) / conf.length : 0;
  const weeks = 95 / 7;
  const inbound = c('SC04'), cold = c('SC01');
  const r1 = v => Math.round(v * 10) / 10;
  return {
    X1: { value: null, text: `Last season ${paid} of ${cashDeals.length} confirmed cash sponsors had paid before the festival, and 1 deal was withdrawn after confirmation.` },
    X2: { value: null, text: `Warm introductions and creator referrals won ${wWon} of ${wRes} resolved deals last season.` },
    X3: { value: null, text: `Average confirmed deal last season: ₹${Math.round(avg).toLocaleString('en-IN')}. The data has no list prices, so realisation starts at the first proposals.` },
    X4: { value: r1((inbound.qualified_brands || 0) / weeks), text: `The interest form qualified ${inbound.qualified_brands || 0} brands in ${Math.round(weeks)} weeks with no partner page and no promotion.` },
    X5: { value: r1((cold.meeting_rate || 0) * 100), text: `Brand Discovery Email reached ${cold.brands_reached || 0} brands with a ${Math.round((cold.meeting_rate || 0) * 100)}% meeting rate and ${cold.confirmed || 0} wins.` },
  };
}

export function readings(id) {
  return all(`SELECT * FROM experiment_readings WHERE experiment_id=$e ORDER BY reading_date, created_at`, { $e: id });
}

/** Everything about the experiments in one object: used by the page and by the analyst's get_experiments tool. */
export function experimentStatus(A) {
  const base = baselines(A);
  return EXPERIMENTS.map(x => {
    const rs = readings(x.id);
    const last = rs[rs.length - 1] || null;
    const z = last ? zoneFor(x, last.value) : null;
    return { id: x.id, rank: x.rank, name: x.name, owner: x.owner, cash_ice_score: x.score, expected_cash_inr: x.cash,
      hypothesis: x.hypothesis, metric: x.metric, unit: x.unit, signal_due: x.when,
      thresholds: x.zones.map((zz, i) => ({ verdict: zz.v, from: i ? x.zones[i - 1].to : x.min, to: zz.to === Infinity ? null : zz.to, action: zz.act })), guardrail: x.guard,
      baseline_2025: base[x.id], readings: rs.map(r => ({ date: r.reading_date, value: r.value, note: r.note })),
      latest: last ? { date: last.reading_date, value: last.value } : null,
      verdict: z ? z.v : 'NONE', next_action: z ? z.act : `Start the test and log the first reading (${x.when}).` };
  });
}
