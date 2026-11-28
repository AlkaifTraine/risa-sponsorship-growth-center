// All writes go through here (UI forms and copilot drafts alike). History tables are append-only:
// an update creates a new full-state version, so as-of snapshots stay correct and nothing is overwritten.
import { write, one, all, nowIST, newId, todayIST } from './db.js';

const STAGES = ['prospecting', 'contacted', 'proposal_sent', 'negotiating', 'partner_confirmed', 'lost', 'withdrawn'];
const QUAL = ['unreviewed', 'engaged', 'qualified', 'unqualified', 'dormant'];
const TASK_STATUS = ['todo', 'in_progress', 'blocked', 'done'];
const PRIORITY = ['high', 'medium', 'low'];

function owner(nameOrId) {
  if (!nameOrId) return null;
  return one(`SELECT * FROM team WHERE owner_id=$x OR lower(owner_name)=lower($x)`, { $x: String(nameOrId).trim() });
}
function stamp(effectiveDate) {
  // A user-chosen effective date is stamped at 18:00 IST that day; default = now (IST).
  if (effectiveDate && /^\d{4}-\d{2}-\d{2}$/.test(effectiveDate)) return `${effectiveDate}T18:00:00`;
  return nowIST();
}
const isDate = d => /^\d{4}-\d{2}-\d{2}$/.test(d || '');

export function teamList() { return all(`SELECT * FROM team ORDER BY owner_name`); }

// ---- tasks ---------------------------------------------------------------------------------
export function validateTask(t) {
  const errs = [];
  if (!t.title || t.title.trim().length < 3) errs.push('Title is required.');
  if (t.owner_name && !owner(t.owner_name)) errs.push(`Unknown owner "${t.owner_name}". Team: ${teamList().map(o => o.owner_name).join(', ')}.`);
  if (t.due_date && !isDate(t.due_date)) errs.push('Due date must be YYYY-MM-DD.');
  if (t.priority && !PRIORITY.includes(t.priority)) errs.push(`Priority must be one of ${PRIORITY.join(', ')}.`);
  if (t.status && !TASK_STATUS.includes(t.status)) errs.push(`Status must be one of ${TASK_STATUS.join(', ')}.`);
  return errs;
}
export async function createTask(t, actor = 'user') {
  const errs = validateTask(t); if (errs.length) throw new Error(errs.join(' '));
  const o = owner(t.owner_name);
  const id = newId('TK');
  await write(({ run }) => run(`INSERT INTO tasks VALUES ($id,$ti,$de,$oid,$on,$due,$st,$pr,$rt,$rid,$rn,$ca,$cb,NULL,$ra)`, {
    $id: id, $ti: t.title.trim(), $de: t.description || '', $oid: o?.owner_id || null, $on: o?.owner_name || null,
    $due: t.due_date || null, $st: t.status || 'todo', $pr: t.priority || 'medium', $rt: t.related_type || null,
    $rid: t.related_id || null, $rn: t.related_name || null, $ca: nowIST(), $cb: actor, $ra: t.rationale || null,
  }), { actor, action: 'task.create', entity_type: 'task', entity_id: id, details: { title: t.title, owner: o?.owner_name, due: t.due_date } });
  return id;
}
export async function updateTask(id, patch, actor = 'user') {
  const cur = one(`SELECT * FROM tasks WHERE task_id=$id`, { $id: id });
  if (!cur) throw new Error(`Task ${id} not found`);
  const next = { ...cur, ...patch };
  const errs = validateTask(next); if (errs.length) throw new Error(errs.join(' '));
  const o = owner(next.owner_name);
  const completed = next.status === 'done' ? (cur.completed_at || nowIST()) : null;
  await write(({ run }) => run(`UPDATE tasks SET title=$ti, description=$de, owner_id=$oid, owner_name=$on, due_date=$due, status=$st,
      priority=$pr, related_type=$rt, related_id=$rid, related_name=$rn, completed_at=$comp WHERE task_id=$id`, {
    $id: id, $ti: next.title, $de: next.description, $oid: o?.owner_id || null, $on: o?.owner_name || null, $due: next.due_date,
    $st: next.status, $pr: next.priority, $rt: next.related_type, $rid: next.related_id, $rn: next.related_name, $comp: completed,
  }), { actor, action: 'task.update', entity_type: 'task', entity_id: id, details: patch });
}
export async function deleteTask(id, actor = 'user') {
  await write(({ run }) => run(`DELETE FROM tasks WHERE task_id=$id`, { $id: id }), { actor, action: 'task.delete', entity_type: 'task', entity_id: id });
}

// ---- opportunities -------------------------------------------------------------------------
export function latestOpp(id) {
  return one(`SELECT h.*, o.support_type, o.sponsor_campaign_id FROM opportunity_history h JOIN opportunities o USING(opportunity_id)
              WHERE h.opportunity_id=$id ORDER BY h.effective_at DESC, h.history_id DESC LIMIT 1`, { $id: id });
}
export function validateOppUpdate(u) {
  const errs = [];
  const cur = latestOpp(u.opportunity_id);
  if (!cur) errs.push(`Opportunity ${u.opportunity_id} not found.`);
  if (u.new_stage && !STAGES.includes(u.new_stage)) errs.push(`Stage must be one of ${STAGES.join(', ')}.`);
  if (u.proposed_value_inr != null && !(Number(u.proposed_value_inr) >= 0)) errs.push('Value must be a non-negative number.');
  if (u.effective_date && !isDate(u.effective_date)) errs.push('Effective date must be YYYY-MM-DD.');
  if (cur && u.effective_date && stamp(u.effective_date) < cur.effective_at) errs.push(`Effective date is earlier than the current version (${cur.effective_at.slice(0, 10)}).`);
  if (u.owner_name && !owner(u.owner_name)) errs.push(`Unknown owner "${u.owner_name}".`);
  return errs;
}
export async function updateOpportunity(u, actor = 'user') {
  const errs = validateOppUpdate(u); if (errs.length) throw new Error(errs.join(' '));
  const cur = latestOpp(u.opportunity_id);
  const stage = u.new_stage || cur.stage;
  const value = u.proposed_value_inr != null && u.proposed_value_inr !== '' ? Math.round(Number(u.proposed_value_inr)) : cur.proposed_value_inr;
  const o = u.owner_name ? owner(u.owner_name) : { owner_id: cur.owner_id, owner_name: cur.owner_name };
  const hid = newId('OHAPP');
  await write(({ run }) => run(`INSERT INTO opportunity_history VALUES ($hid,$oid,$on,$bid,$bn,$st,$pv,$cv,$owid,$own,$eff,$note,'app')`, {
    $hid: hid, $oid: cur.opportunity_id, $on: cur.opportunity_name, $bid: cur.brand_id, $bn: cur.brand_name, $st: stage, $pv: value,
    $cv: stage === 'partner_confirmed' ? value : 0, $owid: o.owner_id, $own: o.owner_name, $eff: stamp(u.effective_date), $note: u.note || null,
  }), { actor, action: 'opportunity.update', entity_type: 'opportunity', entity_id: cur.opportunity_id,
        details: { from: { stage: cur.stage, value: cur.proposed_value_inr }, to: { stage, value }, note: u.note } });
  return hid;
}
export async function createOpportunity(o, actor = 'user') {
  const brand = one(`SELECT * FROM brands WHERE brand_id=$b`, { $b: o.brand_id });
  if (!brand) throw new Error('Brand not found');
  const camp = one(`SELECT * FROM campaigns WHERE sponsor_campaign_id=$c`, { $c: o.sponsor_campaign_id });
  if (!camp) throw new Error('Campaign not found');
  const ow = owner(o.owner_name) || owner(brand.owner_id);
  const id = newId('OPP'), hid = newId('OHAPP'), t = nowIST();
  const contact = one(`SELECT * FROM contacts WHERE brand_id=$b ORDER BY created_at LIMIT 1`, { $b: brand.brand_id });
  await write(({ run }) => {
    run(`INSERT INTO opportunities VALUES ($id,$n,$bid,$bn,$cid,$cn,$sc,$scn,$st,$ca,'app')`, {
      $id: id, $n: o.opportunity_name || `${brand.brand_name} festival partnership`, $bid: brand.brand_id, $bn: brand.brand_name,
      $cid: contact?.contact_id || null, $cn: contact?.contact_name || null, $sc: camp.sponsor_campaign_id, $scn: camp.campaign_name,
      $st: o.support_type || 'cash', $ca: t });
    run(`INSERT INTO opportunity_history VALUES ($hid,$id,$n,$bid,$bn,'prospecting',$pv,0,$owid,$own,$t,$note,'app')`, {
      $hid: hid, $id: id, $n: o.opportunity_name || `${brand.brand_name} festival partnership`, $bid: brand.brand_id, $bn: brand.brand_name,
      $pv: Math.round(Number(o.proposed_value_inr) || 0), $owid: ow?.owner_id || null, $own: ow?.owner_name || null, $t: t, $note: o.note || null });
  }, { actor, action: 'opportunity.create', entity_type: 'opportunity', entity_id: id, details: { brand: brand.brand_name, value: o.proposed_value_inr } });
  return id;
}

// ---- collections (invoices / payments) ----------------------------------------------------
export function validateCollection(c) {
  const errs = [];
  const cur = latestOpp(c.opportunity_id);
  if (!cur) errs.push(`Opportunity ${c.opportunity_id} not found.`);
  if (!['invoice', 'payment'].includes(c.kind)) errs.push('kind must be invoice or payment.');
  if (!(Number(c.amount_inr) > 0)) errs.push('Amount must be positive.');
  if (c.date && !isDate(c.date)) errs.push('Date must be YYYY-MM-DD.');
  if (cur && cur.stage !== 'partner_confirmed') errs.push(`Opportunity is "${cur.stage}", not partner_confirmed. Only confirmed deals can be invoiced or paid.`);
  if (cur && cur.support_type === 'in_kind') errs.push('This is an in-kind partnership. There is no cash to collect.');
  if (cur && c.kind === 'payment' && cur.stage === 'partner_confirmed') {
    const paid = one(`SELECT COALESCE(SUM(amount_inr + COALESCE(tds_inr,0)),0) s FROM collections WHERE opportunity_id=$o AND kind='payment'`, { $o: c.opportunity_id }).s;
    if (paid + Number(c.amount_inr) + (Number(c.tds_inr) || 0) > cur.confirmed_value_inr)
      errs.push(`Payment would exceed the confirmed value (${cur.confirmed_value_inr}); already received incl. TDS: ${paid}.`);
  }
  return errs;
}
export async function logCollection(c, actor = 'user') {
  const errs = validateCollection(c); if (errs.length) throw new Error(errs.join(' '));
  const cur = latestOpp(c.opportunity_id);
  const id = newId('COL');
  await write(({ run }) => run(`INSERT INTO collections VALUES ($id,$oid,$bid,$bn,$k,$a,$tds,$at,$due,$note,$ca,'app')`, {
    $id: id, $oid: cur.opportunity_id, $bid: cur.brand_id, $bn: cur.brand_name, $k: c.kind, $a: Math.round(Number(c.amount_inr)),
    $tds: Math.round(Number(c.tds_inr) || 0), $at: c.date ? `${c.date}T12:00:00` : nowIST(), $due: c.due_date || null, $note: c.note || null, $ca: nowIST(),
  }), { actor, action: `collection.${c.kind}`, entity_type: 'opportunity', entity_id: cur.opportunity_id, details: { amount: c.amount_inr, date: c.date } });
  return id;
}

// ---- brands, qualification, interactions --------------------------------------------------
export async function updateQualification(q, actor = 'user') {
  if (!QUAL.includes(q.status)) throw new Error(`Status must be one of ${QUAL.join(', ')}`);
  const b = one(`SELECT * FROM brands WHERE brand_id=$b`, { $b: q.brand_id }); if (!b) throw new Error('Brand not found');
  const c = q.sponsor_campaign_id ? one(`SELECT * FROM campaigns WHERE sponsor_campaign_id=$c`, { $c: q.sponsor_campaign_id }) :
    one(`SELECT q.sponsor_campaign_id, q.source_campaign_name campaign_name FROM qualification_history q WHERE brand_id=$b ORDER BY effective_at DESC LIMIT 1`, { $b: b.brand_id });
  const id = newId('BQAPP');
  await write(({ run }) => run(`INSERT INTO qualification_history VALUES ($id,$bid,$bn,$s,$r,$cid,$cn,$t,'app')`, {
    $id: id, $bid: b.brand_id, $bn: b.brand_name, $s: q.status, $r: q.reason || 'Updated in Growth Center', $cid: c?.sponsor_campaign_id || null,
    $cn: c?.campaign_name || null, $t: stamp(q.effective_date) }), { actor, action: 'brand.qualification', entity_type: 'brand', entity_id: b.brand_id, details: { status: q.status } });
}
export async function createBrand(b, actor = 'user') {
  if (!b.brand_name) throw new Error('Brand name required');
  const ow = owner(b.owner_name); const id = newId('BR');
  await write(({ run }) => {
    run(`INSERT INTO brands VALUES ($id,$n,$i,$oid,$on,$t,'app')`, { $id: id, $n: b.brand_name, $i: b.industry || 'Other', $oid: ow?.owner_id || null, $on: ow?.owner_name || null, $t: nowIST() });
    run(`INSERT INTO qualification_history VALUES ($h,$id,$n,'unreviewed','Brand added in Growth Center',$c,$cn,$t,'app')`, {
      $h: newId('BQAPP'), $id: id, $n: b.brand_name, $c: b.sponsor_campaign_id || null,
      $cn: b.sponsor_campaign_id ? one(`SELECT campaign_name FROM campaigns WHERE sponsor_campaign_id=$c`, { $c: b.sponsor_campaign_id })?.campaign_name : null, $t: nowIST() });
    if (b.contact_name) run(`INSERT INTO contacts VALUES ($cid,$cn,$jt,$id,$n,$t)`, { $cid: newId('SCON'), $cn: b.contact_name, $jt: b.job_title || 'Partnerships Manager', $id: id, $n: b.brand_name, $t: nowIST() });
  }, { actor, action: 'brand.create', entity_type: 'brand', entity_id: id, details: { name: b.brand_name } });
  return id;
}
export const EVENT_TYPES = { outreach_sent: 'sent', delivered: 'delivered', replied: null, meeting_booked: 'scheduled', meeting_held: 'attended', opt_out: 'do_not_contact', introduction_received: 'introduced', web_inbound: 'interest_submitted' };
export async function logInteraction(i, actor = 'user') {
  if (!(i.event_type in EVENT_TYPES)) throw new Error('Unknown event type');
  const b = one(`SELECT * FROM brands WHERE brand_id=$b`, { $b: i.brand_id }); if (!b) throw new Error('Brand not found');
  const c = one(`SELECT * FROM campaigns WHERE sponsor_campaign_id=$c`, { $c: i.sponsor_campaign_id }); if (!c) throw new Error('Campaign not found');
  const ct = one(`SELECT * FROM contacts WHERE contact_id=$c`, { $c: i.contact_id }) || one(`SELECT * FROM contacts WHERE brand_id=$b LIMIT 1`, { $b: b.brand_id });
  const outcome = i.event_type === 'replied' ? (i.outcome || 'neutral') : EVENT_TYPES[i.event_type];
  const id = newId('SIAPP');
  await write(({ run }) => run(`INSERT INTO interactions VALUES ($id,$att,NULL,$bid,$bn,$cid,$cn,$sc,$scn,$ch,$et,$oc,$sum,$t,$own,'app')`, {
    $id: id, $att: newId('SAAPP'), $bid: b.brand_id, $bn: b.brand_name, $cid: ct?.contact_id || null, $cn: ct?.contact_name || null,
    $sc: c.sponsor_campaign_id, $scn: c.campaign_name, $ch: c.channel, $et: i.event_type, $oc: outcome, $sum: i.summary || 'Logged in Growth Center',
    $t: stamp(i.date), $own: c.owner_id }), { actor, action: 'interaction.log', entity_type: 'brand', entity_id: b.brand_id, details: { event: i.event_type, outcome } });
}

// ---- campaigns & targets -------------------------------------------------------------------
export async function updateCampaign(u, actor = 'user') {
  const c = one(`SELECT * FROM campaigns c LEFT JOIN campaign_plans p USING(sponsor_campaign_id) WHERE sponsor_campaign_id=$c`, { $c: u.campaign_id });
  if (!c) throw new Error(`Campaign ${u.campaign_id} not found`);
  if (u.status && !['active', 'paused', 'stopped'].includes(u.status)) throw new Error('Status must be active, paused or stopped');
  const ow = u.owner_name ? owner(u.owner_name) : null;
  if (u.owner_name && !ow) throw new Error(`Unknown owner "${u.owner_name}"`);
  await write(({ run }) => {
    run(`INSERT OR IGNORE INTO campaign_plans(sponsor_campaign_id,status,source) VALUES ($c,'active','app')`, { $c: u.campaign_id });
    run(`UPDATE campaign_plans SET status=COALESCE($s,status), budget_inr=COALESCE($b,budget_inr), spent_inr=COALESCE($sp,spent_inr),
         team_hours_per_week=COALESCE($h,team_hours_per_week), updated_at=$t,
         source=CASE WHEN $b IS NOT NULL OR $sp IS NOT NULL OR $h IS NOT NULL THEN 'app_edit (was simulated)' ELSE source END WHERE sponsor_campaign_id=$c`, {
      $c: u.campaign_id, $s: u.status || null, $b: num(u.budget_inr), $sp: num(u.spent_inr), $h: num(u.team_hours_per_week), $t: nowIST() });
    if (ow) run(`UPDATE campaigns SET owner_id=$o, owner_name=$n WHERE sponsor_campaign_id=$c`, { $o: ow.owner_id, $n: ow.owner_name, $c: u.campaign_id });
  }, { actor, action: 'campaign.update', entity_type: 'campaign', entity_id: u.campaign_id, details: u });
}
export const CHANNELS = ['email', 'linkedin', 'introduction', 'web_inbound', 'event', 'other'];
export async function createCampaign(c, actor = 'user') {
  const errs = [];
  if (!c.campaign_name || String(c.campaign_name).trim().length < 3) errs.push('Give the campaign a name.');
  if (!CHANNELS.includes(c.channel)) errs.push(`Channel must be one of ${CHANNELS.join(', ')}.`);
  const ow = owner(c.owner_name); if (!ow) errs.push(`Unknown owner "${c.owner_name}".`);
  if (c.planned_start_at && !isDate(c.planned_start_at)) errs.push('Start date must be YYYY-MM-DD.');
  if (c.planned_end_at && !isDate(c.planned_end_at)) errs.push('End date must be YYYY-MM-DD.');
  if (errs.length) throw new Error(errs.join(' '));
  const n = Math.max(0, ...all(`SELECT sponsor_campaign_id id FROM campaigns`).map(r => +String(r.id).replace(/\D/g, '') || 0)) + 1;
  const id = `SC${String(n).padStart(2, '0')}`;
  await write(({ run }) => {
    run(`INSERT INTO campaigns VALUES ($id,$n,$ch,$ob,$au,$oid,$on,$st,$en,$t)`, { $id: id, $n: c.campaign_name.trim(), $ch: c.channel, $ob: c.objective || null, $au: c.audience || null,
      $oid: ow.owner_id, $on: ow.owner_name, $st: c.planned_start_at ? stamp(c.planned_start_at) : nowIST(), $en: c.planned_end_at ? stamp(c.planned_end_at) : null, $t: nowIST() });
    run(`INSERT INTO campaign_plans VALUES ($id,'active',$b,0,$h,$cb,'app',$t)`, { $id: id, $b: num(c.budget_inr) ?? 0, $h: num(c.team_hours_per_week) ?? 0, $cb: c.cost_basis || 'Entered in the app', $t: nowIST() });
  }, { actor, action: 'campaign.create', entity_type: 'campaign', entity_id: id, details: c });
  return id;
}
export async function logExperimentReading(r, actor = 'user') {
  const errs = [];
  if (!r.experiment_id) errs.push('Missing experiment.');
  if (!isDate(r.reading_date)) errs.push('Date must be YYYY-MM-DD.');
  if (r.value === '' || r.value == null || !Number.isFinite(Number(r.value)) || Number(r.value) < 0) errs.push('Reading must be a non-negative number.');
  if (errs.length) throw new Error(errs.join(' '));
  const id = newId('XR');
  await write(({ run }) => run(`INSERT INTO experiment_readings VALUES ($id,$e,$d,$v,$n,$a,$t)`, { $id: id, $e: r.experiment_id, $d: r.reading_date, $v: Number(r.value), $n: r.note || null, $a: actor, $t: nowIST() }),
    { actor, action: 'experiment.reading', entity_type: 'experiment', entity_id: r.experiment_id, details: r });
  return id;
}
export async function addTarget(t, actor = 'user') {
  if (!(t.confirmed_partnerships_goal > 0) || !(t.qualified_brands_goal > 0)) throw new Error('Both goals must be positive numbers');
  await write(({ run }) => run(`INSERT INTO targets VALUES ($e,$q,$c,$v,'app')`, {
    $e: stamp(t.effective_date), $q: Math.round(t.qualified_brands_goal), $c: Math.round(t.confirmed_partnerships_goal), $v: t.target_version || 'Updated in Growth Center' }),
  { actor, action: 'target.add', entity_type: 'target', entity_id: t.target_version, details: t });
}
function num(x) { return x === '' || x == null ? null : Number(x); }
export { STAGES, QUAL, TASK_STATUS, PRIORITY, todayIST };
