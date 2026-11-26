"""Build data/seed.sqlite from the original RISA 'Sponsor Dataset.xlsx'.

Rules applied (from the dataset's own Read-me / Field guide):
  * Exact duplicate rows that share a stable ID (import retries) are removed; the removed IDs are logged
    in data_quality_log so every cleaning step is auditable.
  * History tables are kept as full-state versions; "latest version <= as-of" is resolved at query time.
  * Nothing is summed across history versions.
Simulated additions (clearly flagged, NOT in the source):
  * campaign_plans: budget / spend / weekly hours per sponsor campaign  (source = 'simulated_assumption')
  * team: owner directory derived from IDs present in the source
Usage: python3 -I scripts/build_seed.py "data/source/Sponsor Dataset.xlsx" data/seed.sqlite
"""
import sqlite3, sys, os
import pandas as pd

src, out = sys.argv[1], sys.argv[2]
if os.path.exists(out):
    os.remove(out)
x = pd.ExcelFile(src)
con = sqlite3.connect(out)

def load(sheet):
    df = x.parse(sheet)
    for c in df.columns:
        if str(df[c].dtype).startswith('datetime'):
            df[c] = df[c].dt.strftime('%Y-%m-%dT%H:%M:%S')
    return df

dq = []
def dedupe(df, key, table):
    before = len(df)
    dups = df[df.duplicated(keep='first')]
    for k in dups[key]:
        dq.append((table, key, k, 'exact duplicate row (import retry) removed'))
    df = df.drop_duplicates(keep='first')
    # sanity: any remaining duplicate IDs with different payloads?
    clash = df[df.duplicated(subset=[key], keep=False)]
    if len(clash):
        raise SystemExit(f'{table}: same {key} with different payloads: {clash[key].tolist()}')
    print(f'{table}: {before} -> {len(df)} rows')
    return df

event = load('Event')
targets = load('Targets')
brands = load('Brands')
contacts = load('Sponsor contacts')
campaigns = load('Sponsor campaigns')
inter = dedupe(load('Sponsor interactions'), 'interaction_id', 'interactions')
qual = dedupe(load('Brand qualification'), 'history_id', 'qualification_history')
opps = load('Partner opportunities')
opph = dedupe(load('Opportunity history'), 'history_id', 'opportunity_history')
acts = load('Sponsor activations')

for df in (inter, qual, opph):
    df['source'] = 'dataset'
targets['source'] = 'dataset'
opps['source'] = 'dataset'
brands['source'] = 'dataset'

schema = """
CREATE TABLE event(event_name TEXT, history_start TEXT, history_end TEXT, event_starts_at TEXT, event_ends_at TEXT,
  timezone TEXT, currency TEXT, fictional INTEGER);
CREATE TABLE targets(effective_at TEXT, qualified_brands_goal INTEGER, confirmed_partnerships_goal INTEGER,
  target_version TEXT, source TEXT);
CREATE TABLE brands(brand_id TEXT PRIMARY KEY, brand_name TEXT, industry TEXT, owner_id TEXT, owner_name TEXT,
  created_at TEXT, source TEXT);
CREATE TABLE contacts(contact_id TEXT PRIMARY KEY, contact_name TEXT, job_title TEXT, brand_id TEXT, brand_name TEXT, created_at TEXT);
CREATE TABLE campaigns(sponsor_campaign_id TEXT PRIMARY KEY, campaign_name TEXT, channel TEXT, objective TEXT, audience TEXT,
  owner_id TEXT, owner_name TEXT, planned_start_at TEXT, planned_end_at TEXT, created_at TEXT);
CREATE TABLE interactions(interaction_id TEXT PRIMARY KEY, attempt_id TEXT, origin_interaction_id TEXT, brand_id TEXT, brand_name TEXT,
  contact_id TEXT, contact_name TEXT, sponsor_campaign_id TEXT, campaign_name TEXT, channel TEXT, event_type TEXT, outcome TEXT,
  summary TEXT, occurred_at TEXT, owner_id TEXT, source TEXT);
CREATE TABLE qualification_history(history_id TEXT PRIMARY KEY, brand_id TEXT, brand_name TEXT, qualification_status TEXT, reason TEXT,
  sponsor_campaign_id TEXT, source_campaign_name TEXT, effective_at TEXT, source TEXT);
CREATE TABLE opportunities(opportunity_id TEXT PRIMARY KEY, opportunity_name TEXT, brand_id TEXT, brand_name TEXT,
  primary_contact_id TEXT, primary_contact_name TEXT, sponsor_campaign_id TEXT, originating_campaign_name TEXT,
  support_type TEXT, created_at TEXT, source TEXT);
CREATE TABLE opportunity_history(history_id TEXT PRIMARY KEY, opportunity_id TEXT, opportunity_name TEXT, brand_id TEXT, brand_name TEXT,
  stage TEXT, proposed_value_inr INTEGER, confirmed_value_inr INTEGER, owner_id TEXT, owner_name TEXT, effective_at TEXT,
  note TEXT, source TEXT);
CREATE TABLE activations(activation_id TEXT PRIMARY KEY, brand_id TEXT, brand_name TEXT, opportunity_id TEXT, opportunity_name TEXT,
  attendee_campaign_id TEXT, attendee_campaign_name TEXT, activation_note TEXT, linked_at TEXT);
CREATE TABLE team(owner_id TEXT PRIMARY KEY, owner_name TEXT, role TEXT);
CREATE TABLE campaign_plans(sponsor_campaign_id TEXT PRIMARY KEY, status TEXT, budget_inr INTEGER, spent_inr INTEGER,
  team_hours_per_week REAL, cost_basis TEXT, source TEXT, updated_at TEXT);
CREATE TABLE collections(collection_id TEXT PRIMARY KEY, opportunity_id TEXT, brand_id TEXT, brand_name TEXT, kind TEXT,
  amount_inr INTEGER, tds_inr INTEGER, occurred_at TEXT, due_at TEXT, note TEXT, created_at TEXT, source TEXT);
CREATE TABLE tasks(task_id TEXT PRIMARY KEY, title TEXT, description TEXT, owner_id TEXT, owner_name TEXT, due_date TEXT,
  status TEXT, priority TEXT, related_type TEXT, related_id TEXT, related_name TEXT, created_at TEXT, created_by TEXT,
  completed_at TEXT, rationale TEXT);
CREATE TABLE activity_log(log_id INTEGER PRIMARY KEY AUTOINCREMENT, at TEXT, actor TEXT, action TEXT, entity_type TEXT,
  entity_id TEXT, details TEXT);
CREATE TABLE data_quality_log(table_name TEXT, id_field TEXT, id_value TEXT, issue TEXT);
CREATE TABLE meta(key TEXT PRIMARY KEY, value TEXT);
"""
con.executescript(schema)

def ins(table, df, cols):
    df[cols].to_sql(table, con, if_exists='append', index=False)

ins('event', event, ['event_name','history_start','history_end','event_starts_at','event_ends_at','timezone','currency','fictional'])
ins('targets', targets, ['effective_at','qualified_brands_goal','confirmed_partnerships_goal','target_version','source'])
ins('brands', brands, ['brand_id','brand_name','industry','owner_id','owner_name','created_at','source'])
ins('contacts', contacts, ['contact_id','contact_name','job_title','brand_id','brand_name','created_at'])
ins('campaigns', campaigns, ['sponsor_campaign_id','campaign_name','channel','objective','audience','owner_id','owner_name',
                             'planned_start_at','planned_end_at','created_at'])
ins('interactions', inter, ['interaction_id','attempt_id','origin_interaction_id','brand_id','brand_name','contact_id','contact_name',
                            'sponsor_campaign_id','campaign_name','channel','event_type','outcome','summary','occurred_at','owner_id','source'])
ins('qualification_history', qual, ['history_id','brand_id','brand_name','qualification_status','reason','sponsor_campaign_id',
                                     'source_campaign_name','effective_at','source'])
ins('opportunities', opps, ['opportunity_id','opportunity_name','brand_id','brand_name','primary_contact_id','primary_contact_name',
                            'sponsor_campaign_id','originating_campaign_name','support_type','created_at','source'])
opph['note'] = None
ins('opportunity_history', opph, ['history_id','opportunity_id','opportunity_name','brand_id','brand_name','stage','proposed_value_inr',
                                  'confirmed_value_inr','owner_id','owner_name','effective_at','note','source'])
ins('activations', acts, ['activation_id','brand_id','brand_name','opportunity_id','opportunity_name','attendee_campaign_id',
                          'attendee_campaign_name','activation_note','linked_at'])

# Team directory from IDs present in the source
team = {}
for df in (brands, campaigns, opph):
    for _, r in df[['owner_id','owner_name']].drop_duplicates().iterrows():
        team[r.owner_id] = r.owner_name
for oid, name in sorted(team.items()):
    con.execute('INSERT INTO team VALUES (?,?,?)', (oid, name, 'Sponsorship team'))

# SIMULATED campaign economics (not in source). Basis documented per row.
plans = [
 ('SC01','active', 30000, 28000, 6, 'Email platform + contact-data enrichment for ~100 contacts over 12 weeks'),
 ('SC02','active', 12000, 9000, 3, 'Alumni/partner meetups and thank-you hampers for introducers'),
 ('SC03','active', 36000, 34000, 6, 'LinkedIn Sales Navigator seats x2 for 3 months + InMail credits'),
 ('SC04','active', 20000, 18500, 2, 'Partner landing page + boosted posts driving brands to the form'),
 ('SC05','active', 40000, 38000, 3, 'Creator/community referral honoraria (fixed fee per qualified intro)'),
 ('SC06','active', 6000, 5000, 3, 'Re-engagement email sequence + CRM clean-up'),
]
for p in plans:
    con.execute('INSERT INTO campaign_plans VALUES (?,?,?,?,?,?,?,?)', (*p, 'simulated_assumption', '2025-01-15T09:00:00'))

for row in dq:
    con.execute('INSERT INTO data_quality_log VALUES (?,?,?,?)', row)
con.execute("INSERT INTO meta VALUES ('seed_version','2026-11-27.1')")
con.execute("INSERT INTO meta VALUES ('source_file','Sponsor Dataset.xlsx (RISA Labs Growth APM assignment)')")
con.commit()
con.execute('VACUUM')
con.close()
print('wrote', out, 'dq rows', len(dq))
