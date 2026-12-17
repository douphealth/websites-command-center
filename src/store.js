// Single D1 primary; D1 batch is atomic. No KV, eventual consistency, or per-isolate lock.
import { now, check } from './registry.js';
export const ddl = [
  'CREATE TABLE IF NOT EXISTS meta (k TEXT PRIMARY KEY, v TEXT NOT NULL)',
  'CREATE TABLE IF NOT EXISTS auth (digest TEXT PRIMARY KEY, expiry INTEGER NOT NULL)',
  'CREATE TABLE IF NOT EXISTS throttle (ip TEXT PRIMARY KEY, attempt INTEGER NOT NULL, until INTEGER NOT NULL)',
  'CREATE TABLE IF NOT EXISTS source (k TEXT PRIMARY KEY, stamp INTEGER DEFAULT 0, body TEXT, problem TEXT, retry INTEGER DEFAULT 0, busy INTEGER DEFAULT 0, sync_id TEXT)',
  'CREATE TABLE IF NOT EXISTS gates (name TEXT PRIMARY KEY, stamp INTEGER NOT NULL, memo TEXT NOT NULL)',
  'CREATE TABLE IF NOT EXISTS history (num INTEGER PRIMARY KEY AUTOINCREMENT, stamp INTEGER NOT NULL, actor TEXT NOT NULL, action TEXT NOT NULL, target TEXT NOT NULL, detail TEXT NOT NULL)',
  'CREATE TABLE IF NOT EXISTS runner (engine TEXT PRIMARY KEY, stamp INTEGER NOT NULL, version TEXT, mode TEXT NOT NULL)',
  'CREATE TABLE IF NOT EXISTS tickets (id TEXT PRIMARY KEY, actor TEXT NOT NULL, expires INTEGER NOT NULL, plan TEXT NOT NULL, used INTEGER NOT NULL DEFAULT 0)',
  'CREATE TABLE IF NOT EXISTS commands (target TEXT PRIMARY KEY, ticket TEXT NOT NULL, stamp INTEGER NOT NULL, state TEXT NOT NULL, action TEXT NOT NULL, detail TEXT NOT NULL)',
  'CREATE TABLE IF NOT EXISTS tasks (id TEXT PRIMARY KEY, domain TEXT NOT NULL, kind TEXT NOT NULL, url TEXT NOT NULL, fingerprint TEXT NOT NULL, body TEXT NOT NULL, status TEXT NOT NULL, stamp INTEGER NOT NULL, changed INTEGER NOT NULL, note TEXT)',
  "CREATE UNIQUE INDEX IF NOT EXISTS active_task ON tasks(domain,url) WHERE status IN ('queued','reviewing')",
  'CREATE TABLE IF NOT EXISTS aliases (url TEXT PRIMARY KEY, resource TEXT NOT NULL)',
  'CREATE TABLE IF NOT EXISTS ops (fence INTEGER PRIMARY KEY AUTOINCREMENT, req TEXT UNIQUE NOT NULL, resource TEXT NOT NULL, domain TEXT NOT NULL, url TEXT NOT NULL, engine TEXT NOT NULL, scope TEXT NOT NULL, revision TEXT NOT NULL, phase TEXT NOT NULL, started INTEGER NOT NULL, updated INTEGER NOT NULL, lease_until INTEGER NOT NULL, proof TEXT)',
  "CREATE UNIQUE INDEX IF NOT EXISTS one_writer ON ops(resource) WHERE phase IN ('reserved','committing','uncertain')",
  'CREATE INDEX IF NOT EXISTS reuse ON ops(resource,phase,revision,updated)',
  'CREATE INDEX IF NOT EXISTS recent_ops ON ops(updated DESC)',
  'CREATE INDEX IF NOT EXISTS recent_tasks ON tasks(changed DESC)',
  'CREATE INDEX IF NOT EXISTS recent_history ON history(stamp DESC)',
  "INSERT OR IGNORE INTO meta(k,v) VALUES('schema','1')",
];
export const stmt = (db, sql, ...a) => (a.length ? db.prepare(sql).bind(...a) : db.prepare(sql));
export const one = (db, sql, ...a) => stmt(db, sql, ...a).first();
export const run = (db, sql, ...a) => stmt(db, sql, ...a).run();
export const rows = async (db, sql, ...a) => (await stmt(db, sql, ...a).all()).results;
export const audit = (db, actor, action, target, detail = '', t = now()) =>
  stmt(
    db,
    'INSERT INTO history(stamp,actor,action,target,detail) VALUES(?,?,?,?,?)',
    t,
    actor,
    action,
    target,
    String(detail).slice(0, 200),
  );
export async function ready(db) {
  check(db?.prepare && db.batch, 503, 'D1 binding DB required.');
  try {
    const row = await one(db, "SELECT v FROM meta WHERE k='schema'");
    if (row?.v === '1') return;
    check(!row, 503, 'Incompatible schema.');
  } catch (e) {
    if (e.status) throw e;
    if (!/no such table|not found/i.test(e.message)) throw e;
  }
  await db.batch(ddl.map((s) => stmt(db, s)));
}
export async function cleanup(db, t = now()) {
  await db.batch([
    stmt(db, 'DELETE FROM auth WHERE expiry<=?', t),
    stmt(db, 'DELETE FROM throttle WHERE until<=?', t),
    stmt(db, 'DELETE FROM tickets WHERE expires<=?', t - 3600),
    stmt(db, 'DELETE FROM history WHERE stamp<?', t - 180 * 86400),
    // Inbox decisions (comments, page actions) need no record past a month; workflow pauses stay.
    stmt(
      db,
      "DELETE FROM commands WHERE (target LIKE 'aeo/issue/%' OR target LIKE 'ace/control:%') AND state NOT IN ('sending','unknown') AND stamp<?",
      t - 30 * 86400,
    ),
  ]);
}
export async function snapshot(db) {
  const rs = await db.batch([
    stmt(db, 'SELECT k,stamp,body,problem,retry,busy FROM source'),
    stmt(db, 'SELECT * FROM gates ORDER BY stamp DESC'),
    stmt(db, 'SELECT * FROM runner'),
    stmt(
      db,
      "SELECT fence,engine,scope,domain,url,started,updated,lease_until,phase FROM ops WHERE phase IN ('uncertain','committing') OR (phase='reserved' AND lease_until>?) ORDER BY updated DESC LIMIT 200",
      now(),
    ),
    stmt(db, 'SELECT * FROM history ORDER BY num DESC LIMIT 120'),
    stmt(
      db,
      "SELECT * FROM tasks ORDER BY CASE WHEN status IN ('queued','reviewing') THEN 0 ELSE 1 END,changed DESC LIMIT 250",
    ),
    stmt(db, 'SELECT target,stamp,state,action,detail FROM commands ORDER BY stamp DESC'),
    stmt(
      db,
      'SELECT fence,engine,scope,domain,url,started,updated,lease_until,phase FROM ops ORDER BY updated DESC LIMIT 40',
    ),
  ]);
  let [sources, gates, runners, ops, history, tasks, commands, recent] = rs.map((r) => r.results);
  sources = Object.fromEntries(
    sources.map(({ k, body, ...meta }) => [k, { ...meta, value: body ? JSON.parse(body) : null }]),
  );
  return {
    sources,
    gates,
    runners,
    ops,
    history,
    tasks: tasks.map((t) => ({ ...t, body: JSON.parse(t.body) })),
    commands,
    recent,
  };
}
