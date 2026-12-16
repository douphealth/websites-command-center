import {
  OWNER_FOR,
  SITES,
  REUSE,
  canonical,
  check,
  error,
  safeEngine,
  now,
  clip,
  validSite,
} from './registry.js';
import { one, stmt, run, audit } from './store.js';

const validEngineScope = (engine, scope, allowed) =>
  OWNER_FOR[scope] === engine && SITES.some((site) => allowed(site, scope));
const TTL = 120;
const HEX = /^[0-9a-f]{64}$/;
const uuid = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;
const open = "phase IN ('reserved','committing','uncertain')";
const gateSQL = "NOT EXISTS (SELECT 1 FROM gates WHERE name IN ('all',?,?))";
const gateNames = (site, engine) => ['site:' + site, 'engine:' + engine];
export async function runner(db, engine, input, t = now(), allowed = () => true) {
  check(safeEngine(engine), 403, 'Unknown engine');
  if (input.action === 'heartbeat') {
    check(['observe', 'guarded'].includes(input.mode));
    if (input.mode === 'guarded')
      check(
        Object.keys(OWNER_FOR).some((scope) => validEngineScope(engine, scope, allowed)),
        403,
        'Monitor-only: no guarded scope is enrolled.',
      );
    const version = clip(input.version, 32);
    check(/^[a-zA-Z0-9.\-_]{1,32}$/.test(version));
    await run(
      db,
      'INSERT INTO runner(engine,stamp,version,mode) VALUES(?,?,?,?) ON CONFLICT(engine) DO UPDATE SET stamp=excluded.stamp,version=excluded.version,mode=excluded.mode',
      engine,
      t,
      version,
      input.mode,
    );
    return { ok: true, stamp: t };
  }
  check(uuid.test(input.requestId), 400, 'A v4 UUID requestId is required.');
  if (input.action === 'reserve') {
    check(allowed(input.site, input.scope), 403, 'Monitor-only: this site and scope are not enrolled.');
    return reserve(db, engine, input, t);
  }
  const rec = await one(db, 'SELECT * FROM ops WHERE req=? AND engine=?', input.requestId, engine);
  check(rec && input.fence === rec.fence, 409, 'Stale or unknown operation.');
  const { fence, url, domain, scope } = rec;
  if (input.action === 'begin') {
    check(allowed(domain, scope), 403, 'Monitor-only: this site and scope are not enrolled.');
    check(
      HEX.test(input.currentRevision) && input.currentRevision === rec.revision,
      409,
      'Revision changed. Re-read and re-plan.',
    );
    // Exactly one transition can authorize a write. No automatic release after begin.
    const [claimed] = await db.batch([
      stmt(
        db,
        `UPDATE ops SET phase='committing',updated=? WHERE fence=? AND phase='reserved' AND lease_until>? AND revision=? AND ${gateSQL} RETURNING fence`,
        t,
        fence,
        t,
        input.currentRevision,
        ...gateNames(domain, engine),
      ),
      stmt(
        db,
        "INSERT INTO history(stamp,actor,action,target,detail) SELECT ?,?,'begin',?,? WHERE changes()=1",
        t,
        engine,
        url,
        scope + ' #' + fence,
      ),
    ]);
    check(claimed.results.length, 409, 'Expired, held or already used. Do not write.');
    return { ok: true, fence, permission: 'one-conditional-attempt', leaseUntil: rec.lease_until };
  }
  if (input.action === 'finish') {
    const { outcome, proof } = input;
    const before = {
      verified: ['committing'],
      aborted: ['reserved'],
      uncertain: ['committing'],
      unchanged: ['committing'],
    };
    check(Object.hasOwn(before, outcome), 400, 'Unknown outcome.');
    if (['verified', 'unchanged'].includes(outcome))
      check(HEX.test(proof), 400, 'A SHA-256 proof digest is required.');
    // Lost replies require reconciliation, never an optimistic release.
    if (rec.phase === outcome) return { ok: true, fence, phase: outcome, replay: true };
    check(before[outcome].includes(rec.phase), 409, 'This outcome is not allowed now.');
    const [changed] = await db.batch([
      stmt(
        db,
        `UPDATE ops SET phase=?,proof=?,updated=? WHERE fence=? AND phase=? RETURNING fence`,
        outcome,
        HEX.test(proof) ? proof : null,
        t,
        fence,
        rec.phase,
      ),
      stmt(
        db,
        'INSERT INTO history(stamp,actor,action,target,detail) SELECT ?,?,?,?,? WHERE changes()=1',
        t,
        engine,
        outcome,
        url,
        scope + ' #' + fence,
      ),
    ]);
    check(changed.results.length, 409, 'Already settled.');
    return { ok: true, fence, phase: outcome };
  }
  if (input.action === 'status')
    return { fence, phase: rec.phase, leaseUntil: rec.lease_until, updated: rec.updated };
  error(400, 'Unknown coordination action.');
}
async function reserve(db, engine, data, t) {
  const { site, scope, requestId, postId, revision } = data;
  check(
    validSite(site) && Object.hasOwn(OWNER_FOR, scope) && OWNER_FOR[scope] === engine,
    403,
    'Wrong owner for this capability.',
  );
  const url = canonical(data.url, site);
  check(HEX.test(revision), 400, 'Use a SHA-256 revision of the current content.');
  const cooldown = REUSE[scope] || 0;
  if (!cooldown)
    check(
      Number.isSafeInteger(postId) && postId > 0,
      400,
      'Resolve the WordPress post ID before reserving a write.',
    );
  const resource = cooldown ? scope + ':' + url : site + ':wp:' + postId;
  // BEGIN is intentionally never sent to D1. A D1 batch is one serializable transaction.
  const statements = [
    stmt(
      db,
      "UPDATE ops SET phase='expired',updated=? WHERE resource=? AND phase='reserved' AND lease_until<=?",
      t,
      resource,
      t,
    ),
    stmt(
      db,
      `INSERT OR IGNORE INTO ops(req,resource,domain,url,engine,scope,revision,phase,started,updated,lease_until)
       SELECT ?,?,?,?,?,?,?,'reserved',?,?,? WHERE ${gateSQL}
       AND (?=1 OR NOT EXISTS(SELECT 1 FROM aliases WHERE url=? AND resource<>?))
       AND NOT EXISTS(SELECT 1 FROM ops WHERE resource=? AND phase='verified' AND revision=? AND updated>?)
       RETURNING fence`,
      requestId,
      resource,
      site,
      url,
      engine,
      scope,
      revision,
      t,
      t,
      t + TTL,
      ...gateNames(site, engine),
      cooldown ? 1 : 0,
      url,
      resource,
      resource,
      revision,
      t - cooldown,
    ),
    stmt(
      db,
      `INSERT INTO history(stamp,actor,action,target,detail) SELECT ?,?,'reserve',?,? WHERE changes()=1`,
      t,
      engine,
      url,
      scope,
    ),
    stmt(
      db,
      "INSERT OR IGNORE INTO aliases(url,resource) SELECT url,resource FROM ops WHERE req=? AND engine=? AND resource=? AND phase='reserved' AND ?=0",
      requestId,
      engine,
      resource,
      cooldown,
    ),
    stmt(db, 'SELECT * FROM ops WHERE req=?', requestId),
    stmt(db, "SELECT name FROM gates WHERE name IN ('all',?,?) LIMIT 1", ...gateNames(site, engine)),
    stmt(db, `SELECT engine,scope,phase,lease_until FROM ops WHERE resource=? AND ${open} LIMIT 1`, resource),
    stmt(
      db,
      "SELECT updated FROM ops WHERE resource=? AND revision=? AND phase='verified' AND updated>? ORDER BY updated DESC LIMIT 1",
      resource,
      revision,
      t - cooldown,
    ),
  ];
  const batch = await db.batch(statements);
  const [rec, gate, busy, recent] = batch.slice(4).map((r) => r.results[0]);
  if (gate) error(423, 'Paused by owner: ' + gate.name);
  if (rec) {
    check(
      rec.engine === engine &&
        rec.resource === resource &&
        rec.scope === scope &&
        rec.revision === revision &&
        rec.url === url,
      409,
      'Operation ID already in use.',
    );
    check(
      rec.phase === 'reserved' && rec.lease_until > t,
      409,
      'Do not repeat a completed or ambiguous operation.',
    );
    return {
      ok: true,
      fence: rec.fence,
      leaseUntil: rec.lease_until,
      phase: rec.phase,
      canonical: url,
      replay: !batch[1].results.length,
    };
  }
  if (busy) error(409, 'Reserved by ' + busy.engine + ' for ' + busy.scope + ' (' + busy.phase + ').');
  if (recent) error(409, 'Already verified for this revision within 24 hours.');
  error(409, 'Canonical identity conflict. Resolve the URL and post ID before continuing.');
}
export async function resolve(db, fence, proof, outcome, t = now()) {
  check(
    Number.isSafeInteger(fence) &&
      fence > 0 &&
      HEX.test(proof) &&
      ['verified', 'unchanged'].includes(outcome),
    400,
    'Provide stop confirmation and a read-back SHA-256 digest.',
  );
  const [r] = await db.batch([
    stmt(
      db,
      "UPDATE ops SET phase=?,proof=?,updated=? WHERE fence=? AND (phase='uncertain' OR (phase='committing' AND lease_until<=?)) RETURNING fence",
      outcome,
      proof,
      t,
      fence,
      t,
    ),
    stmt(
      db,
      "INSERT INTO history(stamp,actor,action,target,detail) SELECT ?,'owner','reconciled',?,? WHERE changes()=1",
      t,
      '#' + fence,
      outcome + ' · ' + proof.slice(0, 12),
    ),
  ]);
  check(r.results.length, 409, 'This reservation cannot be reconciled yet.');
  return { ok: true };
}
export function validateGate(name) {
  check(
    name === 'all' ||
      (typeof name === 'string' &&
        ((name.startsWith('site:') && validSite(name.slice(5))) ||
          (name.startsWith('engine:') && safeEngine(name.slice(7))))),
    400,
    'Invalid pause scope.',
  );
}
export async function setGate(db, { name, hold, memo }, t = now()) {
  validateGate(name);
  check(typeof hold === 'boolean');
  const note = clip(memo, 150).trim();
  check(!hold || note.length >= 3, 400, 'Give a reason for pausing.');
  const [r] = await db.batch([
    hold
      ? stmt(db, 'INSERT OR IGNORE INTO gates(name,stamp,memo) VALUES(?,?,?) RETURNING name', name, t, note)
      : stmt(db, 'DELETE FROM gates WHERE name=? RETURNING name', name),
    stmt(
      db,
      "INSERT INTO history(stamp,actor,action,target,detail) SELECT ?,'owner',?,?,? WHERE changes()=1",
      t,
      hold ? 'hold' : 'resume',
      name,
      note,
    ),
  ]);
  check(r.results.length, 409, 'Pause state already changed. Refresh first.');
  return { ok: true };
}
