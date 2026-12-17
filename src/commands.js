import { byId, safeEngine, check, clip, now, id, error, int, hash, CORE, SITES, RUN, isWriter, canonical } from './registry.js';
import { stmt, one, run } from './store.js';
import { fresh } from './signals.js';
import { getHead, github, runSummary, sha } from './sources.js';
import { ACTIVE, activeWriters } from './radar.js';
import { drafts } from './inbox.js';

export function controlsOn(env) {
  return (
    env.WCC_ENABLE_ACTIONS === 'yes' &&
    Boolean(env.WCC_ACTIONS_TOKEN && env.GITHUB_READ_TOKEN && env.WCC_ACTIONS_TOKEN !== env.GITHUB_READ_TOKEN)
  );
}
// What the owner confirms: RUN, DISABLE, APPROVE, UNDO-CHANGE … followed by the repository.
const phrase = (plan) =>
  (plan.action === 'dispatch'
    ? 'RUN'
    : plan.action === 'comment'
      ? plan.command.slice(1).split(' ')[0].toUpperCase()
      : plan.action === 'control'
        ? plan.op.toUpperCase()
        : plan.action.toUpperCase()) +
  ' ' +
  plan.engine;
const label = (w) => byId[w.engine].name + ' ' + w.file.replace(/\.yml$/, '');
// No free-form mutations: only exact workflow files from registry.js. "Run now" is limited to
// the scheduler workflows in RUN with fixed inputs, and never starts a WordPress writer while
// another writer is queued or running, or while a hub hold covers the engine.
// Owner decisions the engines already accept, with no free text:
// AEO reads one-line commands from the owner's issue comments (aeo/comment_control.py);
// ACE's control.yml runs one page action for an address it checks against its own sites.yaml.
const DRAFTS = /^\/(approve-all|(approve|reject) \d{1,4}(,\d{1,4})*)$/;
const AEO_LINE = /^\/(done|dismiss) \d{1,6}$|^\/(pause|resume) ([a-z0-9.-]{4,60})$/;
// The two page remedies ACE's own alerts name: restore the backup from before an edit, rebuild a lost box.
export const ACE_OPS = { 'undo-change': true, 'rebuild-box': true };
async function engineCommand(db, env, engine, input) {
  let plan;
  if (input.action === 'comment') {
    check(engine.id === 'aeo', 403, 'That action is not permitted.');
    const issue = int(input.issue),
      command = typeof input.command === 'string' ? input.command.trim() : '';
    const site = AEO_LINE.exec(command)?.[3];
    check(issue && issue < 1e7, 400, 'Unknown issue.');
    check(DRAFTS.test(command) || (AEO_LINE.test(command) && (!site || SITES.includes(site))), 403, 'That command is not permitted.');
    const x = await github(env, engine, 'issues/' + issue);
    check(x?.number === issue && !x.pull_request && x.state === 'open', 409, 'That issue is closed or changed. Refresh first.');
    let picked = null;
    if (DRAFTS.test(command)) {
      check((x.labels || []).some((l) => l?.name === 'aeo-drafts'), 409, 'Draft decisions only apply on an AEO drafts issue.');
      // The drafts the numbers name now, read from the live issue: shown before confirming and
      // compared again on confirm, so a list AEO rewrote in between is never decided by position.
      const list = drafts(x.body);
      const nums = command === '/approve-all' ? list.items.map((d) => d.n) : command.split(' ')[1].split(',').map(Number);
      picked = [...new Set(nums)].map((n) => list.items.find((d) => d.n === n));
      check(
        picked.length && picked.every(Boolean) && (command !== '/approve-all' || list.count === list.items.length),
        409,
        'That draft list changed. Refresh first.',
      );
      picked = picked.map((d) => ({ n: d.n, site: d.site, path: d.path, kind: d.kind, id: d.id }));
    }
    // One target per command, so deciding several drafts in a row is not blocked by the first.
    plan = { engine: 'aeo', action: 'comment', issue, command, drafts: picked, target: 'aeo/issue/' + issue + ':' + command, head: clip(x.updated_at, 30) || 'open' };
  } else {
    check(engine.id === 'ace' && Object.hasOwn(ACE_OPS, input.op), 403, 'That action is not permitted.');
    let url = '';
    if (ACE_OPS[input.op]) {
      let u = null;
      try {
        u = new URL(input.url);
      } catch {
        error(400, 'Enter the full page address.');
      }
      const site = u.hostname.replace(/^www\./, '');
      check(CORE.includes(site), 400, 'Use a page on one of the nine core sites.');
      canonical(u.href, site);
      url = 'https://' + u.hostname + u.pathname;
    }
    const wf = await github(env, engine, 'actions/workflows/control.yml');
    check(wf?.path === '.github/workflows/control.yml' && int(wf.id) && wf.state === 'active', 409, 'ACE control workflow is not active.');
    // AEO and Index Engine saves do not take ACE's page locks.
    const busy = (await activeWriters(env, now())).filter((w) => w.engine !== 'ace');
    check(!busy.length, 409, [...new Set(busy.map(label))].join(', ') + ' is writing to the same WordPress sites now. Start this after it finishes.');
    plan = { engine: 'ace', action: 'control', op: input.op, url, workflow: wf.id, target: 'ace/control:' + input.op + (url ? ':' + url : ''), head: 'active' };
  }
  const previous = await one(db, 'SELECT * FROM commands WHERE target=?', plan.target);
  check(!['sending', 'unknown'].includes(previous?.state), 409, 'Prior result uncertain. Reconcile against GitHub first.');
  return plan;
}
async function inspect(db, env, input) {
  const { engine: engineId, file, action } = input;
  check(controlsOn(env), 403, 'GitHub Actions controls are not enabled.');
  check(safeEngine(engineId), 400, 'Unknown repository.');
  const engine = byId[engineId];
  if (action === 'comment' || action === 'control') return engineCommand(db, env, engine, input);
  const retry = action === 'retry-ci',
    dispatch = action === 'dispatch';
  check(
    retry
      ? file === engine.ci
      : engine.jobs.includes(file) &&
          (['disable', 'enable'].includes(action) || (dispatch && Object.hasOwn(RUN, engineId + '/' + file))),
    403,
    'That action is not permitted.',
  );
  const target = engine.id + '/' + file;
  const previous = await one(db, 'SELECT * FROM commands WHERE target=?', target);
  check(
    !['sending', 'unknown'].includes(previous?.state),
    409,
    'Prior result uncertain. Reconcile against GitHub first.',
  );
  if (action === 'enable')
    check(
      previous?.action === 'disable' && previous.state === 'verified',
      409,
      'Only a schedule paused by this hub can be resumed here.',
    );
  const [{ head }, wf] = await Promise.all([
    getHead(env, engine),
    github(env, engine, 'actions/workflows/' + file),
  ]);
  check(wf?.path === '.github/workflows/' + file && int(wf.id), 409, 'Unexpected workflow identity.');
  check(
    wf.state === (action === 'enable' ? 'disabled_manually' : 'active'),
    409,
    'Workflow state changed. Refresh first.',
  );
  const plan = { engine: engineId, action, file, target, head, workflow: wf.id, prior: wf.state };
  if (dispatch) {
    const hold = await one(db, 'SELECT name FROM gates WHERE name IN (?,?) LIMIT 1', 'all', 'engine:' + engineId);
    check(!hold, 423, 'A hub hold covers this engine. Resume it before starting new work.');
    const t = now();
    const [own, busy] = await Promise.all([
      github(env, engine, 'actions/workflows/' + file + '/runs?per_page=5&exclude_pull_requests=true'),
      isWriter(engineId, file) ? activeWriters(env, t) : [],
    ]);
    check(Array.isArray(own?.workflow_runs), 502, 'Unexpected GitHub response.');
    check(
      !own.workflow_runs.some((r) => ACTIVE.includes(r.status)),
      409,
      'This workflow already has a run queued or in progress.',
    );
    const others = busy.filter((w) => !(w.engine === engineId && w.file === file));
    check(
      !others.length,
      409,
      [...new Set(others.map(label))].join(', ') +
        ' is writing to the same WordPress sites now. Start this after it finishes.',
    );
    plan.inputs = RUN[engineId + '/' + file].inputs || {};
  }
  if (retry) {
    const ci = await github(env, engine, 'actions/workflows/' + file + '/runs?branch=main&per_page=1');
    const r = ci?.workflow_runs?.[0],
      row = runSummary(r);
    check(
      row?.state === 'failure' &&
        row.head === head &&
        r.workflow_id === wf.id &&
        r.head_branch === 'main' &&
        r.event === 'push' &&
        r.head_repository?.full_name === 'douphealth/' + engine.repo &&
        int(row.attempt),
      409,
      'Only a failed push CI run for the current main commit may be retried.',
    );
    check(previous?.detail !== 'attempt ' + row.id + '/' + row.attempt, 409, 'Retry already requested.');
    plan.run = row.id;
    plan.attempt = row.attempt;
  }
  return plan;
}
export async function preview(db, env, actor, input, t = now()) {
  const plan = await inspect(db, env, input),
    ticket = id();
  await run(
    db,
    'INSERT INTO tickets(id,actor,expires,plan) VALUES(?,?,?,?)',
    ticket,
    actor,
    t + 90,
    JSON.stringify(plan),
  );
  return { ticket, expires: t + 90, plan, confirm: phrase(plan) };
}
export async function execute(db, env, actor, { ticket, confirm }, t = now()) {
  check(typeof ticket === 'string' && ticket.length === 36);
  const rec = await one(
    db,
    'SELECT * FROM tickets WHERE id=? AND actor=? AND used=0 AND expires>?',
    ticket,
    actor,
    t,
  );
  check(rec, 409, 'This confirmation was used or expired.');
  const p = JSON.parse(rec.plan),
    engine = byId[p.engine];
  check(confirm === phrase(p), 400, 'Confirmation does not match.');
  const freshPlan = await inspect(db, env, p);
  check(JSON.stringify(freshPlan) === rec.plan, 409, 'GitHub state changed. Review again.');
  const live = now();
  const [accepted, claimed] = await db.batch([
    stmt(
      db,
      'UPDATE tickets SET used=1 WHERE id=? AND actor=? AND used=0 AND expires>? RETURNING id',
      ticket,
      actor,
      live,
    ),
    stmt(
      db,
      `INSERT INTO commands(target,ticket,stamp,state,action,detail)
       SELECT ?,?,?,'sending',?,? WHERE changes()=1
       ON CONFLICT(target) DO UPDATE SET ticket=excluded.ticket,stamp=excluded.stamp,state='sending',action=excluded.action,detail=excluded.detail
       WHERE commands.state NOT IN ('sending','unknown') AND commands.stamp<=? RETURNING target`,
      p.target,
      ticket,
      live,
      p.action,
      p.head,
      live - 60,
    ),
    stmt(
      db,
      "INSERT INTO history(stamp,actor,action,target,detail) SELECT ?,'owner',?,?,'Requested' WHERE changes()=1",
      live,
      p.action,
      p.target,
    ),
  ]);
  check(accepted.results.length && claimed.results.length, 409, 'Another request is pending or too recent.');
  let state = 'unknown',
    detail = 'Check GitHub before taking another action.',
    sent = false;
  try {
    if (p.action === 'retry-ci') {
      await github(env, engine, 'actions/runs/' + p.run + '/rerun-failed-jobs', 'POST', true);
      sent = true;
      state = 'accepted';
      detail = 'attempt ' + p.run + '/' + p.attempt;
    } else if (p.action === 'dispatch') {
      await github(env, engine, 'actions/workflows/' + p.workflow + '/dispatches', 'POST', true, {
        ref: 'main',
        inputs: p.inputs,
      });
      sent = true;
      // Accepted is not started or finished. Record the new run when GitHub already lists it.
      state = 'accepted';
      detail = 'dispatched at ' + new Date(live * 1000).toISOString().slice(11, 16) + ' UTC';
      try {
        const r = await github(
          env,
          engine,
          'actions/workflows/' + p.workflow + '/runs?event=workflow_dispatch&per_page=1&exclude_pull_requests=true',
        );
        const started = r?.workflow_runs?.[0];
        if (int(started?.id) && Date.parse(started.created_at) / 1000 >= live - 5) detail = 'run ' + started.id;
      } catch {
        /* the read-back is informational; the dispatch itself was accepted */
      }
    } else if (p.action === 'comment') {
      const c = await github(env, engine, 'issues/' + p.issue + '/comments', 'POST', true, { body: p.command });
      sent = true;
      state = 'accepted';
      detail = 'comment ' + (int(c?.id) || 'posted') + ' · AEO replies on the issue';
    } else if (p.action === 'control') {
      await github(env, engine, 'actions/workflows/' + p.workflow + '/dispatches', 'POST', true, {
        ref: 'main',
        inputs: { action: p.op, url: p.url, request_id: ticket, requested_by: 'dashboard' },
      });
      sent = true;
      state = 'accepted';
      detail = 'started ' + p.op;
    } else {
      await github(env, engine, 'actions/workflows/' + p.workflow + '/' + p.action, 'PUT', true);
      sent = true;
      const after = await github(env, engine, 'actions/workflows/' + p.workflow);
      if (
        after.id === p.workflow &&
        after.state === (p.action === 'disable' ? 'disabled_manually' : 'active')
      ) {
        state = 'verified';
        detail = after.state;
      }
    }
  } catch (e) {
    // GitHub refused (4xx): nothing happened. Anything else is ambiguous and never retried here.
    if (e?.definite && !sent) {
      state = 'rejected';
      detail = clip(e.message, 80);
    }
  }
  await db.batch([
    stmt(
      db,
      'UPDATE commands SET state=?,detail=?,stamp=? WHERE target=? AND ticket=?',
      state,
      detail,
      now(),
      p.target,
      ticket,
    ),
    stmt(db, "UPDATE source SET stamp=0,retry=0,busy=0,sync_id=NULL WHERE k IN (?,'radar','inbox')", p.engine),
    stmt(
      db,
      "INSERT INTO history(stamp,actor,action,target,detail) VALUES(?,'github',?,?,?)",
      now(),
      state,
      p.target,
      detail,
    ),
  ]);
  return { state, detail };
}
export async function reconcile(db, env, { target, confirm }, t = now()) {
  check(controlsOn(env), 403, 'Controls unavailable.');
  check(typeof target === 'string' && confirm === 'REVIEWED ' + target);
  const rec = await one(
    db,
    "SELECT * FROM commands WHERE target=? AND state IN ('sending','unknown') AND stamp<=?",
    target,
    t - 120,
  );
  check(rec, 409, 'Wait two minutes and verify the external outcome before reconciling.');
  // A comment or a page action has no state to read back here: the owner checked it on GitHub.
  const outside = /^(aeo\/issue\/\d+:|ace\/control:)/.test(target);
  let wf = { state: 'reviewed on GitHub' };
  if (!outside) {
    const [key, file] = target.split('/');
    check(safeEngine(key) && [byId[key].ci, ...byId[key].jobs].includes(file));
    wf = await github(env, byId[key], 'actions/workflows/' + file);
    check(wf.path === '.github/workflows/' + file);
  }
  const state =
    !outside &&
    ((rec.action === 'disable' && wf.state === 'disabled_manually') || (rec.action === 'enable' && wf.state === 'active'))
      ? 'verified'
      : 'reviewed';
  const [updated] = await db.batch([
    stmt(
      db,
      "UPDATE commands SET state=?,stamp=?,detail=? WHERE ticket=? AND state IN ('sending','unknown') RETURNING target",
      state,
      t,
      clip(wf.state, 32),
      rec.ticket,
    ),
    stmt(
      db,
      "INSERT INTO history(stamp,actor,action,target,detail) SELECT ?,'owner','reviewed',?,? WHERE changes()=1",
      t,
      target,
      clip(wf.state, 32),
    ),
  ]);
  check(updated.results.length, 409, 'Already reconciled.');
  return { state };
}

export async function queue(db, { site, key }, t = now()) {
  check(CORE.includes(site) && typeof key === 'string');
  const source = await one(db, 'SELECT * FROM source WHERE k=?', site);
  check(source?.body && !source.problem && source.stamp > t - 86400, 409, 'Refresh evidence first.');
  const data = JSON.parse(source.body),
    candidate = data.opportunities.find((r) => r.key === key);
  check(candidate && fresh(candidate.date, t), 409, 'This suggestion has changed or expired.');
  const task = id(),
    body = {
      ...candidate,
      ref: data.ref,
      baseline: data.windows[28].current,
      coverage: data.coverage,
      visibility: data.visibility,
    };
  const keyHash = await hash([site, key, candidate.date].join('|'));
  const [result] = await db.batch([
    stmt(
      db,
      `INSERT OR IGNORE INTO tasks(id,domain,kind,url,fingerprint,body,status,stamp,changed)
      SELECT ?,?,?,?,?,?,'queued',?,? WHERE EXISTS(SELECT 1 FROM source WHERE k=? AND stamp=? AND problem IS NULL)
        AND NOT EXISTS(SELECT 1 FROM tasks WHERE fingerprint=?) RETURNING id`,
      task,
      site,
      candidate.kind,
      candidate.url,
      keyHash,
      JSON.stringify(body),
      t,
      t,
      site,
      source.stamp,
      keyHash,
    ),
    stmt(
      db,
      "INSERT INTO history(stamp,actor,action,target,detail) SELECT ?,'owner','queued',?,? WHERE changes()=1",
      t,
      candidate.url,
      candidate.title,
    ),
  ]);
  check(
    result.results.length,
    409,
    'Already reviewed for this window, changed, or another task owns this URL.',
  );
  return { task };
}
export async function decide(db, { task, status, note }, t = now()) {
  check(typeof task === 'string' && ['reviewing', 'completed', 'dismissed'].includes(status));
  const memo = clip(note, 220).trim();
  if (status !== 'reviewing') check(memo.length >= 4, 400, 'Record a brief outcome or reason.');
  const [res] = await db.batch([
    stmt(
      db,
      `UPDATE tasks SET status=?,note=?,changed=? WHERE id=? AND (status='queued' OR (status='reviewing' AND ?<>'reviewing')) RETURNING id`,
      status,
      memo,
      t,
      task,
      status,
    ),
    stmt(
      db,
      "INSERT INTO history(stamp,actor,action,target,detail) SELECT ?,'owner',?,?,? WHERE changes()=1",
      t,
      status,
      task,
      memo,
    ),
  ]);
  check(res.results.length, 409, 'Decision already recorded.');
  return { ok: true };
}
