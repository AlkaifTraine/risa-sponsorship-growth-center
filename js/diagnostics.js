// Deterministic diagnostics: each finding = evidence (numbers from metrics.js) + rule + recommended action.
// The copilot calls the same function, so the dashboard and the AI never disagree on the facts.
import { all, scalar, todayIST } from './db.js';
import { overview, campaignPerformance, pipeline, qualifiedWithoutOpportunity, ownerPerformance, inr, pct, LATEST, refDate, daysBetween } from './metrics.js';

export function diagnostics(A) {
  const ov = overview(A);
  const camps = campaignPerformance(A);
  const pipe = pipeline(A);
  const out = [];
  const ref = refDate(A);

  // 1. Target pace
  if (ov.target) {
    const ev = ov.event;
    const evDay = ev.starts_at.slice(0, 10);
    const daysLeft = daysBetween(ref, evDay);
    const gap = ov.target.confirmed_gap;
    if (gap > 0) {
      const openWarm = pipe.filter(p => p.is_open && p.group === 'warm').length;
      const expected = Math.round(pipe.filter(p => p.is_open).reduce((s, p) => s + p.win_probability, 0) * 10) / 10;
      out.push({
        id: 'target_gap', severity: daysLeft <= 14 ? 'high' : 'medium', area: 'Targets',
        title: `${gap} confirmed partnerships short of the "${ov.target.version}" goal`,
        evidence: `${ov.pipeline.confirmed_partnerships}/${ov.target.confirmed_partnerships_goal} confirmed (${pct(ov.target.confirmed_attainment)}). ` +
          (daysLeft > 0 ? `${daysLeft} days to event start. ` : `Event start (${evDay}) has passed. `) +
          `Open pipeline: ${ov.pipeline.open_opportunities} deals (${openWarm} warm), probability-weighted expectation ≈ ${expected} more wins.`,
        action: expected >= gap ? 'Pipeline can cover the gap. Protect it: daily follow-ups on every warm open deal.' :
          'Pipeline cannot cover the gap at current win rates. Source new warm deals (intros, creator referrals, inbound) now. Cold deals rarely close in time.',
        rule: 'Fires when confirmed partnerships < active goal.',
      });
    }
  }

  // 2. Campaign verdicts
  for (const c of camps) {
    if (c.verdict === 'STOP' || c.verdict === 'FIX') {
      out.push({
        id: `campaign_${c.campaign_id}`, severity: c.verdict === 'STOP' ? 'high' : 'medium', area: 'Campaigns',
        title: `${c.verdict}: ${c.campaign} (${c.campaign_id})`,
        evidence: c.verdict_reason + ` Hours: ${c.team_hours_per_week ?? '–'}/week; simulated spend ${inr(c.spent_inr)}.`,
        action: c.verdict === 'STOP' ? 'Pause new sends, move the hours to warm channels, and run one small pitch test before restarting.' :
          'Audit lost and stalled deals in this campaign: pricing, decision-maker access, proposal fit. Book decision calls or close them out.',
        rule: 'See Scale/Fix/Stop thresholds (Strategy slide 3).', campaign_id: c.campaign_id,
      });
    }
  }
  const scale = camps.filter(c => c.verdict === 'SCALE');
  if (scale.length) out.push({
    id: 'scale_channels', severity: 'opportunity', area: 'Campaigns',
    title: `Double down on ${scale.map(c => c.campaign).join(', ')}`,
    evidence: scale.map(c => `${c.campaign}: ${c.confirmed} confirmed, ${pct(c.win_rate_resolved)} win rate, ${inr(c.confirmed_value_inr)}`).join(' | '),
    action: 'Shift team hours from cold channels into sourcing more introductions, creator referrals and inbound demand.',
    rule: 'Scale rule: ≥3 wins and ≥50% win rate on resolved deals.',
  });

  // 3. Stale pipeline
  const stale = pipe.filter(p => p.is_stale);
  if (stale.length) {
    const byCamp = {};
    stale.forEach(s => { byCamp[s.originating_campaign_name] = (byCamp[s.originating_campaign_name] || 0) + 1; });
    out.push({
      id: 'stale_pipeline', severity: stale.length >= 10 ? 'high' : 'medium', area: 'Pipeline',
      title: `${stale.length} open deals (${inr(stale.reduce((s, p) => s + p.proposed_value_inr, 0))}) have not moved in >14 days`,
      evidence: Object.entries(byCamp).map(([k, v]) => `${k}: ${v}`).join(', ') + '.',
      action: 'For each deal: book a decision call this week or close it as lost/withdrawn. Stale deals inflate the forecast.',
      rule: 'Open stage and latest stage change > 14 days before the as-of date.',
    });
  }

  // 4. Qualified but not worked
  const qno = qualifiedWithoutOpportunity(A);
  if (qno.length) out.push({
    id: 'qualified_no_opp', severity: 'opportunity', area: 'Brands',
    title: `${qno.length} qualified brands have no opportunity`,
    evidence: `Qualified (fit confirmed) but no proposal opened. By source: ` +
      Object.entries(qno.reduce((m, b) => (m[b.source_campaign_name] = (m[b.source_campaign_name] || 0) + 1, m), {})).map(([k, v]) => `${k} ${v}`).join(', ') + '.',
    action: 'Open an opportunity and send a tiered proposal to each within 5 working days.',
    rule: 'Latest qualification = qualified AND no opportunity created by the as-of date.',
  });

  // 5. Cash risk
  if (ov.pipeline.confirmed_partnerships > 0) {
    const unpaid = ov.pipeline.confirmed_partnerships - ov.cash.deals_with_payment;
    out.push({
      id: 'cash_tracking', severity: ov.cash.cash_recorded_inr === 0 ? 'high' : 'medium', area: 'Cash',
      title: ov.cash.cash_recorded_inr === 0 ? 'No cash has been recorded against any confirmed partnership' : `${unpaid} confirmed deals have no payment recorded`,
      evidence: `Confirmed value ${inr(ov.pipeline.confirmed_value_inr)} = ${inr(ov.pipeline.confirmed_cash_type_value_inr)} cash-type + ${inr(ov.pipeline.confirmed_in_kind_value_inr)} in-kind. ` +
        `Recorded receipts: ${inr(ov.cash.cash_recorded_inr)}. The source says confirmed value is not proof of bank receipt.`,
      action: 'Invoice every confirmed cash deal at signature with ≥50% advance, and log receipts in the Pipeline view.',
      rule: 'Fires when confirmed deals exist without logged payments.',
    });
  }

  // 6. Post-confirmation churn
  const churn = all(`SELECT DISTINCT h.opportunity_id, h.brand_name FROM opportunity_history h
     WHERE h.stage='partner_confirmed' AND h.effective_at <= $A AND EXISTS (
       SELECT 1 FROM opportunity_history h2 WHERE h2.opportunity_id=h.opportunity_id AND h2.effective_at > h.effective_at
       AND h2.effective_at <= $A AND h2.stage IN ('withdrawn','lost'))`, { $A: A });
  if (churn.length) out.push({
    id: 'post_confirm_churn', severity: 'medium', area: 'Cash',
    title: `${churn.length} deal(s) withdrawn after being confirmed`,
    evidence: churn.map(c => `${c.brand_name} (${c.opportunity_id})`).join(', ') + '. A confirmed deal is not banked revenue.',
    action: 'Collect an advance at signature. Treat confirmed-but-unpaid deals as at risk.',
    rule: 'Any opportunity whose history goes partner_confirmed → withdrawn/lost.',
  });

  // 7. Owner concentration / workload
  const owners = ownerPerformance(A).filter(o => o.opportunities > 0);
  const totalVal = owners.reduce((s, o) => s + o.confirmed_value_inr, 0);
  if (totalVal > 0) {
    const top = owners[0];
    if (top.confirmed_value_inr / totalVal >= 0.45) out.push({
      id: 'owner_concentration', severity: 'low', area: 'Team',
      title: `${top.owner_name} carries ${pct(top.confirmed_value_inr / totalVal)} of confirmed value`,
      evidence: owners.map(o => `${o.owner_name}: ${o.confirmed} won / ${o.open_opps} open`).join(' | '),
      action: 'Pair the top closer with the owner of the weakest pipeline for deal reviews. Document the playbook.',
      rule: 'Top owner ≥45% of confirmed value.',
    });
  }

  const allOwners = ownerPerformance(A);
  const totalBrands = allOwners.reduce((s, o) => s + o.brands_owned, 0);
  for (const o of allOwners) {
    if (totalBrands && o.brands_owned / totalBrands >= 0.4 && (o.opportunities || 0) === 0) out.push({
      id: `owner_load_${o.owner_id}`, severity: 'medium', area: 'Team',
      title: `${o.owner_name} owns ${o.brands_owned} of ${totalBrands} brands but has no opportunities`,
      evidence: `${pct(o.brands_owned / totalBrands)} of the brand book sits with one owner whose accounts have produced 0 opportunities. Opportunity owners: ` +
        allOwners.filter(x => x.opportunities > 0).map(x => `${x.owner_name} ${x.opportunities}`).join(', ') + '.',
      action: 'Rebalance: move qualified/engaged brands from this book to owners with proven close rates, or pair on proposals.',
      rule: 'Owner holds ≥40% of brands and 0 opportunities.',
    });
  }

  // 8. Overdue tasks (always relative to the real date)
  const overdue = scalar(`SELECT COUNT(*) FROM tasks WHERE status!='done' AND due_date < $t`, { $t: todayIST() });
  if (overdue) out.push({
    id: 'overdue_tasks', severity: 'medium', area: 'Execution', title: `${overdue} task(s) overdue`,
    evidence: 'Open tasks whose due date is before today.', action: 'Re-plan or reassign in the Tasks board.', rule: 'status != done AND due_date < today',
  });

  const sevOrder = { high: 0, medium: 1, opportunity: 2, low: 3 };
  // Within a severity, the cash problem leads (Challenge B is cash collected), then problems with a concrete action this week.
  const pri = { cash_tracking: 0, stale_pipeline: 1, target_gap: 3 };
  return out.sort((a, b) => sevOrder[a.severity] - sevOrder[b.severity] || (pri[a.id] ?? 2) - (pri[b.id] ?? 2));
}
