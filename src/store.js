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
// Read-saving step, apart from the first schema: indexes for the growing tables the page reads, and one row of change
// counters kept by triggers, so a page that is up to date costs one row instead of every table again. Additive,
// idempotent, one transaction, run once: when the owner's page first finds no counters. Runners never wait for it.
// meta.schema stays '1' on purpose: an earlier deployment still accepts this database (rollback).
const OPEN = "phase IN ('reserved','committing','uncertain')";
const TASK_ORDER = "CASE WHEN status IN ('queued','reviewing') THEN 0 ELSE 1 END,changed DESC";
const COUNTED = {
  source: 'sources',
  gates: 'gates',
  runner: 'runners',
  ops: 'ops',
  tasks: 'tasks',
  commands: 'commands',
};
export const readSaving = [
  'CREATE INDEX IF NOT EXISTS open_ops ON ops(updated DESC) WHERE ' + OPEN,
  'CREATE INDEX IF NOT EXISTS task_order ON tasks(' + TASK_ORDER + ')',
  'CREATE INDEX IF NOT EXISTS task_key ON tasks(fingerprint)',
  'CREATE TABLE IF NOT EXISTS rev (id INTEGER PRIMARY KEY CHECK(id=1), epoch TEXT NOT NULL, ' +
    [...Object.values(COUNTED), 'trimmed'].map((c) => c + ' INTEGER NOT NULL DEFAULT 1').join(', ') +
    ')',
  'INSERT OR IGNORE INTO rev(id,epoch) VALUES(1,lower(hex(randomblob(8))))',
  // history needs none: it only grows, so its last number says what is new.
  ...Object.entries(COUNTED).flatMap(([table, part]) =>
    ['INSERT', 'UPDATE', 'DELETE'].map(
      (event) =>
        `CREATE TRIGGER IF NOT EXISTS rev_${table}_${event.toLowerCase()} AFTER ${event} ON ${table} BEGIN UPDATE rev SET ${part}=${part}+1 WHERE id=1; END`,
    ),
  ),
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
const noTable = (e) => /no such table/i.test(e?.message) || /no such table/i.test(e?.cause?.message);
export async function cleanup(db, t = now()) {
  await db.batch([
    stmt(db, 'DELETE FROM auth WHERE expiry<=?', t),
    stmt(db, 'DELETE FROM throttle WHERE until<=?', t),
    stmt(db, 'DELETE FROM tickets WHERE expires<=?', t - 3600),
    // Inbox decisions (comments, page actions) need no record past a month; workflow pauses stay.
    stmt(
      db,
      "DELETE FROM commands WHERE (target LIKE 'aeo/issue/%' OR target LIKE 'ace/control:%') AND state NOT IN ('sending','unknown') AND stamp<?",
      t - 30 * 86400,
    ),
  ]);
  // History past 180 days, oldest first through its stamp index, in small steps: one long-overdue sign-in must not
  // spend the day's write quota. What is left waits for the next sign-in.
  let removed = 0;
  for (let i = 0; i < 10; i++) {
    const gone = await rows(
      db,
      'DELETE FROM history WHERE num IN (SELECT num FROM history WHERE stamp<? ORDER BY stamp LIMIT 500) RETURNING num',
      t - 180 * 86400,
    );
    removed += gone.length;
    if (gone.length < 500) break;
  }
  if (removed)
    try {
      await run(db, 'UPDATE rev SET trimmed=trimmed+1 WHERE id=1');
    } catch (e) {
      if (!noTable(e)) throw e;
    }
}
// What the page shows, part by part. Each part is read again only after its counter moved.
const PARTS = {
  sources: (db) => [stmt(db, 'SELECT k,stamp,body,problem,retry,busy FROM source')],
  gates: (db) => [stmt(db, 'SELECT * FROM gates ORDER BY stamp DESC')],
  runners: (db) => [stmt(db, 'SELECT * FROM runner')],
  // The first condition repeats the partial index, so settled operations (they are kept for good) are never scanned.
  ops: (db, t) => [
    stmt(
      db,
      `SELECT fence,engine,scope,domain,url,started,updated,lease_until,phase FROM ops WHERE ${OPEN} AND (phase IN ('uncertain','committing') OR (phase='reserved' AND lease_until>?)) ORDER BY updated DESC LIMIT 200`,
      t,
    ),
    stmt(
      db,
      'SELECT fence,engine,scope,domain,url,started,updated,lease_until,phase FROM ops ORDER BY updated DESC LIMIT 40',
    ),
  ],
  tasks: (db) => [stmt(db, 'SELECT * FROM tasks ORDER BY ' + TASK_ORDER + ' LIMIT 250')],
  commands: (db) => [stmt(db, 'SELECT target,stamp,state,action,detail FROM commands ORDER BY stamp DESC')],
};
const NAMES = Object.keys(PARTS);
const SHAPE = {
  sources: ([list]) => ({
    sources: Object.fromEntries(
      list.map(({ k, body, ...meta }) => [k, { ...meta, value: body ? JSON.parse(body) : null }]),
    ),
  }),
  ops: ([ops, recent]) => ({ ops, recent }),
  tasks: ([list]) => ({ tasks: list.map((t) => ({ ...t, body: JSON.parse(t.body) })) }),
};
const HISTORY_SHOWN = 120;
const counters = (db) => stmt(db, 'SELECT * FROM rev WHERE id=1');
const historyAfter = (db, num) =>
  stmt(db, 'SELECT * FROM history WHERE num>? ORDER BY num DESC LIMIT ' + HISTORY_SHOWN, num);
async function readParts(db, names, t, extra = []) {
  const wanted = names.map((name) => PARTS[name](db, t));
  const lists = [...extra, ...wanted.flat()];
  const results = lists.length ? (await db.batch(lists)).map((r) => r.results) : [];
  const first = results.splice(0, extra.length);
  const parts = Object.assign(
    {},
    ...names.map((name, i) => {
      const own = results.splice(0, wanted[i].length);
      return SHAPE[name] ? SHAPE[name](own) : { [name]: own[0] };
    }),
  );
  return [parts, first];
}
// A version names what an answer contained: the database, each part's counter, the first lease that runs out (an
// expired reservation leaves the list without any write), and the newest history number.
const TOKEN = new RegExp('^([0-9a-f]{16})((?:\\.\\d{1,15}){' + (NAMES.length + 3) + '})$');
const token = (rev, until, last) => [rev.epoch, ...NAMES.map((n) => rev[n]), rev.trimmed, until, last].join('.');
function parseToken(value) {
  const m = TOKEN.exec(value || '');
  if (!m) return null;
  const counts = m[2].slice(1).split('.').map(Number),
    [trimmed, until, last] = counts.splice(NAMES.length);
  return { epoch: m[1], ...Object.fromEntries(NAMES.map((n, i) => [n, counts[i]])), trimmed, until, last };
}
const firstLease = (ops) =>
  ops.reduce((a, o) => (o.phase === 'reserved' && (!a || o.lease_until < a) ? o.lease_until : a), 0);
let retrySaving = 0;
async function saveReads(db, t) {
  if (t < retrySaving) return false;
  try {
    await db.batch(readSaving.map((s) => stmt(db, s)));
    return true;
  } catch {
    // For example today's write quota is spent. The page keeps its full reads; try again in ten minutes.
    retrySaving = t + 600;
    return false;
  }
}
async function everything(db, t, counted) {
  const extra = [...(counted ? [counters(db)] : []), historyAfter(db, 0)];
  const [parts, first] = await readParts(db, NAMES, t, extra);
  const history = first.pop(),
    [rev] = first.pop() || [];
  return {
    ...parts,
    history,
    ...(rev ? { version: token(rev, firstLease(parts.ops), history[0]?.num ?? 0) } : {}),
  };
}
// `have` is the version the page already holds. The answer then carries only the parts that changed: `keep` names
// the others and `historyAfter` marks history as additions. Without a usable version it is the full state. The
// counters are read before the parts, so a write in between is picked up by the next check, never missed.
export async function snapshot(db, have = null, t = now()) {
  const known = parseToken(have);
  if (known) {
    let rev, added;
    try {
      [[rev], added] = (await db.batch([counters(db), historyAfter(db, known.last)])).map((r) => r.results);
    } catch (e) {
      if (!noTable(e)) throw e;
    }
    if (rev?.epoch === known.epoch && rev.trimmed === known.trimmed) {
      const changed = NAMES.filter((n) => rev[n] !== known[n] || (n === 'ops' && known.until && known.until <= t));
      const [parts] = await readParts(db, changed, t);
      return {
        ...parts,
        ...(added.length ? { history: added, historyAfter: known.last } : {}),
        keep: [
          ...NAMES.filter((n) => !changed.includes(n)).flatMap((n) => (n === 'ops' ? ['ops', 'recent'] : [n])),
          ...(added.length ? [] : ['history']),
        ],
        version: token(rev, parts.ops ? firstLease(parts.ops) : known.until, added[0]?.num ?? known.last),
      };
    }
  }
  try {
    return await everything(db, t, true);
  } catch (e) {
    if (!noTable(e)) throw e;
  }
  return everything(db, t, await saveReads(db, t));
}
