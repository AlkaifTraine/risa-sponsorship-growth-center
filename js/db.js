// Data layer: SQLite (sql.js / WebAssembly) in the browser, persisted to IndexedDB after every write.
// The whole database is one file, so "Reset" restores the original RISA dataset exactly.
const SEED_VERSION = '2026-11-27.1';
const IDB_NAME = 'risa-growth-center';
const IDB_STORE = 'kv';

let SQL = null;
let db = null;
const listeners = new Set();

function idb() {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(IDB_NAME, 1);
    req.onupgradeneeded = () => req.result.createObjectStore(IDB_STORE);
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}
async function idbGet(key) {
  try {
    const d = await idb();
    return await new Promise((res, rej) => {
      const r = d.transaction(IDB_STORE).objectStore(IDB_STORE).get(key);
      r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error);
    });
  } catch { return undefined; }
}
async function idbSet(key, val) {
  try {
    const d = await idb();
    await new Promise((res, rej) => {
      const tx = d.transaction(IDB_STORE, 'readwrite');
      tx.objectStore(IDB_STORE).put(val, key);
      tx.oncomplete = res; tx.onerror = () => rej(tx.error);
    });
    return true;
  } catch { return false; }
}

export async function initDB({ forceReset = false } = {}) {
  SQL = SQL || await window.initSqlJs({ locateFile: f => `vendor/${f}` });
  let bytes = null, fresh = false;
  if (!forceReset) {
    const saved = await idbGet('db');
    if (saved && saved.seedVersion === SEED_VERSION && saved.bytes) bytes = saved.bytes;
  }
  if (!bytes) {
    const res = await fetch(`data/seed.sqlite?v=${SEED_VERSION}`);
    bytes = new Uint8Array(await res.arrayBuffer());
    fresh = true;
  }
  db = new SQL.Database(bytes);
  db.exec('PRAGMA foreign_keys = OFF;');
  // Tables added after the seed was built. Created in place so saved browser data is kept.
  db.exec(`CREATE TABLE IF NOT EXISTS experiment_readings (reading_id TEXT PRIMARY KEY, experiment_id TEXT NOT NULL, reading_date TEXT NOT NULL,
    value REAL NOT NULL, note TEXT, created_by TEXT, created_at TEXT NOT NULL)`);
  if (fresh) {
    seedStarterTasks();
    await persist();
  }
  return { fresh };
}

export async function resetDB() {
  await initDB({ forceReset: true });
  emit({ type: 'reset' });
}

async function persist() {
  const bytes = db.export();
  const ok = await idbSet('db', { seedVersion: SEED_VERSION, bytes, savedAt: new Date().toISOString() });
  if (!ok) console.warn('Could not persist to IndexedDB (private mode?) — changes live for this tab only.');
  return ok;
}

/** Read query → array of plain objects. */
export function all(sql, params = {}) {
  const stmt = db.prepare(sql);
  try {
    stmt.bind(params);
    const rows = [];
    while (stmt.step()) rows.push(stmt.getAsObject());
    return rows;
  } finally { stmt.free(); }
}
export function one(sql, params = {}) { return all(sql, params)[0] || null; }
export function scalar(sql, params = {}) { const r = one(sql, params); return r ? Object.values(r)[0] : null; }

/** Read-only query for the copilot: returns columns + rows, refuses anything that is not a single SELECT/WITH. */
export function readOnlyQuery(sql, maxRows = 200) {
  const cleaned = String(sql || '').trim().replace(/;+\s*$/, '');
  if (!/^(with|select)\b/i.test(cleaned)) throw new Error('Only a single SELECT (or WITH … SELECT) statement is allowed.');
  if (/;/.test(cleaned)) throw new Error('Only one statement is allowed.');
  if (/\b(insert|update|delete|drop|alter|create|replace|attach|detach|pragma|vacuum|reindex)\b/i.test(cleaned.replace(/'[^']*'/g, '')))
    throw new Error('Write/DDL keywords are not allowed in read-only queries.');
  const stmt = db.prepare(cleaned);
  try {
    const columns = stmt.getColumnNames();
    const rows = []; let total = 0;
    while (stmt.step()) { total++; if (rows.length < maxRows) rows.push(stmt.get()); }
    return { columns, rows, row_count: total, truncated: total > maxRows };
  } finally { stmt.free(); }
}

/** Write helper: runs statements in a transaction, logs the action, persists, notifies listeners. */
export async function write(fn, logEntry) {
  db.exec('BEGIN');
  try {
    fn({ run: (sql, params = {}) => db.run(sql, params) });
    if (logEntry) {
      db.run(`INSERT INTO activity_log(at, actor, action, entity_type, entity_id, details) VALUES ($at,$actor,$action,$et,$eid,$d)`, {
        $at: nowIST(), $actor: logEntry.actor || 'user', $action: logEntry.action, $et: logEntry.entity_type || null,
        $eid: logEntry.entity_id || null, $d: logEntry.details ? JSON.stringify(logEntry.details) : null,
      });
    }
    db.exec('COMMIT');
  } catch (e) {
    db.exec('ROLLBACK');
    throw e;
  }
  await persist();
  emit({ type: 'write', action: logEntry?.action });
}

export function onChange(fn) { listeners.add(fn); return () => listeners.delete(fn); }
function emit(evt) { listeners.forEach(fn => { try { fn(evt); } catch (e) { console.error(e); } }); }

export function exportBytes() { return db.export(); }

/** Current time as an IST wall-clock string (all source timestamps are IST without offset). */
export function nowIST() {
  const d = new Date(Date.now() + 5.5 * 3600 * 1000);
  return d.toISOString().slice(0, 19);
}
export function todayIST() { return nowIST().slice(0, 10); }
export function newId(prefix) {
  return `${prefix}-${Date.now().toString(36).toUpperCase()}${Math.random().toString(36).slice(2, 5).toUpperCase()}`;
}

function addDays(dateStr, n) {
  const d = new Date(dateStr + 'T00:00:00Z'); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10);
}

/** A few starter tasks derived from what the data shows, dated relative to first load so they never look stale. */
function seedStarterTasks() {
  const t = todayIST(), now = nowIST();
  const rows = [
    ['Close out or revive the 26 open cold-channel opportunities', 'All 26 open deals originate from Brand Discovery Email, Brand Leader LinkedIn or Past Conversation Revival. None has moved stage in 2+ weeks. Mark each lost/withdrawn or book a decision call.', 'T01', 'Riya Kapoor', addDays(t, 3), 'todo', 'high', 'campaign', 'SC03', 'Brand Leader LinkedIn', 'Diagnostics: stale cold-channel pipeline'],
    ['Draft proposals for qualified brands with no opportunity', 'Brands with latest qualification = qualified but no opportunity record. Each is a proposal we have not sent.', 'T05', 'Nisha Rao', addDays(t, 5), 'in_progress', 'high', 'segment', 'qualified_no_opp', 'Qualified brands without opportunity', 'Diagnostics: qualified-but-unworked brands'],
    ['Log invoices and payments for every confirmed partnership', 'Confirmed value is not cash. Record invoice date, due date and receipt for each confirmed deal so cash collected is measurable.', 'T02', 'Kabir Shah', addDays(t, 2), 'todo', 'high', 'segment', 'confirmed_deals', 'Confirmed partnerships', 'Source note: confirmed value is not proof of bank receipt'],
    ['Pause new sends on Brand Discovery Email pending a messaging test', '224 attempts, <10% meeting rate and no confirmed partnership. Run a 2-week A/B test on a new pitch before spending more hours.', 'T02', 'Kabir Shah', addDays(t, 7), 'todo', 'medium', 'campaign', 'SC01', 'Brand Discovery Email', 'Stop threshold: >=40 attempts and <10% meeting rate with 0 wins'],
    ['Ask each confirmed partner for 2 warm introductions', 'Warm introductions and creator referrals convert far better than cold outreach. Turn existing partners into an introduction engine.', 'T03', 'Meera Iyer', addDays(t, 10), 'todo', 'medium', 'campaign', 'SC02', 'Warm Partner Introductions', 'Scale signal: warm channels have the highest win rate'],
  ];
  rows.forEach((r, i) => {
    db.run(`INSERT INTO tasks VALUES ($id,$ti,$de,$oid,$on,$due,$st,$pr,$rt,$rid,$rn,$ca,$cb,$comp,$ra)`, {
      $id: `TK-${String(i + 1).padStart(3, '0')}`, $ti: r[0], $de: r[1], $oid: r[2], $on: r[3], $due: r[4], $st: r[5], $pr: r[6],
      $rt: r[7], $rid: r[8], $rn: r[9], $ca: now, $cb: 'starter', $comp: null, $ra: r[10],
    });
  });
}
