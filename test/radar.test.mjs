import test from 'node:test';
import assert from 'node:assert/strict';
import { localD1 } from '../scripts/local-d1.mjs';
import { ready, run } from '../src/store.js';
import { preview, execute } from '../src/commands.js';
import { overlaps, writerRun, lockKey, lockStore, radarData } from '../src/radar.js';
import { WRITERS, ALL, id, now } from '../src/registry.js';

const T = 1_800_000_000;
const iso = (s) => new Date(s * 1000).toISOString();
const w = (engine, file) => WRITERS.find((x) => x.engine === engine && x.file === file);
const runOf = (n, start, end, extra = {}) => ({
  id: n,
  status: end ? 'completed' : 'in_progress',
  conclusion: end ? 'success' : null,
  event: 'schedule',
  run_started_at: iso(start),
  created_at: iso(start),
  updated_at: iso(end || start),
  ...extra,
});
const status = (n) => (err) => err.status === n;

test('only executed runs from different concurrency groups count as overlapping writers', () => {
  const aeo = writerRun(runOf(1, T - 3000, T - 1000), w('aeo', 'aeo-autopilot.yml'), T);
  const boxes = writerRun(runOf(2, T - 2000, T - 500), w('ace', 'daily-boxes.yml'), T);
  const audit = writerRun(runOf(3, T - 1900, T - 1800), w('ace', 'weekly-audit.yml'), T);
  const guard = writerRun(runOf(4, T - 600, null), w('ace', 'expiry-guard.yml'), T);
  const queued = writerRun(runOf(5, T - 700, null, { status: 'queued' }), w('index', 'hosted-runner.yml'), T);
  assert.equal(writerRun(runOf(6, T - 2500, T - 2400, { conclusion: 'skipped' }), w('index', 'hosted-runner.yml'), T), null);
  const found = overlaps([aeo, boxes, audit, guard, queued], T, { aeo: false });
  const pair = (x, y) =>
    found.find((o) => [o.a.file, o.b.file].sort().join() === [x, y].sort().join());
  // AEO takes no shared page lock, so its overlap with ACE is unguarded and measured exactly.
  assert.deepEqual(
    [pair('aeo-autopilot.yml', 'daily-boxes.yml').seconds, pair('aeo-autopilot.yml', 'daily-boxes.yml').guarded],
    [1000, 'no'],
  );
  // Daily boxes and the weekly audit share GitHub's wordpress-writes group: never parallel.
  assert.equal(pair('daily-boxes.yml', 'weekly-audit.yml'), undefined);
  // Two ACE groups still share ACE page locks; a live run counts until now.
  const live = pair('daily-boxes.yml', 'expiry-guard.yml');
  assert.deepEqual([live.guarded, live.live, live.seconds], ['yes', true, 100]);
  // A queued run has not started work.
  assert.ok(!found.some((o) => o.a.file === 'hosted-runner.yml' || o.b.file === 'hosted-runner.yml'));
  // Without lock-store evidence the AEO side is unverified, not declared safe.
  assert.equal(overlaps([aeo, boxes], T, {})[0].guarded, 'unverified');
});

test('lock keys match ACE key_for and the lock store attributes writers from its history', async (t) => {
  assert.equal(
    await lockKey('https://www.GearUpToGrow.com/productivity/focus-at-work-when-interrupted/?utm=1'),
    'gearuptogrow.com/ad8982c30c89625f70ef.json',
  );
  const head = 'c'.repeat(40);
  const url = 'https://gearuptogrow.com/productivity/focus-at-work-when-interrupted/';
  const commits = [
    { sha: head, author: { login: 'github-actions[bot]' }, commit: { committer: { date: iso(T - 60) }, message: 'lock ' + url + ' fence 3' } },
    { sha: 'd'.repeat(40), author: { login: 'github-actions[bot]' }, commit: { committer: { date: iso(T - 7200) }, message: 'lock https://frenchyfab.com/a/ fence 1' } },
    { sha: 'e'.repeat(40), author: { login: 'douphealth' }, commit: { committer: { date: iso(T - 90000) }, message: 'Merge pull request #1' } },
  ];
  const reads = [];
  t.mock.method(globalThis, 'fetch', async (u, init) => {
    reads.push(String(u));
    assert.equal(init.redirect, 'manual');
    if (String(u).startsWith('https://api.github.com/repos/douphealth/amazon-optimization/commits?sha=ace-locks'))
      return Response.json(commits);
    if (String(u) === 'https://raw.githubusercontent.com/douphealth/amazon-optimization/' + head + '/locks/gearuptogrow.com/ad8982c30c89625f70ef.json')
      return Response.json({
        url,
        fence: 3,
        holders: [
          { engine: 'ace', scopes: ['affiliate_links'], expires: iso(T + 900) },
          { engine: 'aeo', scopes: ['content'], expires: iso(T - 1) },
        ],
      });
    return new Response('not found', { status: 404 });
  });
  const locks = await lockStore({}, T);
  // Merge commits are history, not lock changes. Only the page touched in 30 minutes is read.
  assert.deepEqual([locks.changes, locks.ace, locks.other, locks.day], [2, 2, 0, 2]);
  assert.deepEqual(locks.live, [{ url, engine: 'ace', scopes: ['affiliate_links'], expires: T + 900 }]);
  assert.equal(reads.filter((r) => r.includes('raw.githubusercontent.com')).length, 1);
});

test('radar survives one failed writer list and marks it instead of guessing', async (t) => {
  t.mock.method(globalThis, 'fetch', async (u) => {
    u = String(u);
    if (u.includes('/commits?sha=ace-locks')) return Response.json([]);
    if (u.includes('/hosted-runner.yml/')) return new Response('', { status: 503 });
    if (u.includes('/aeo-autopilot.yml/'))
      return Response.json({ total_count: 1, workflow_runs: [runOf(11, T - 900, T - 100)] });
    if (u.includes('/daily-boxes.yml/'))
      return Response.json({ total_count: 1, workflow_runs: [runOf(12, T - 500, null)] });
    return Response.json({ total_count: 0, workflow_runs: [] });
  });
  const r = await radarData({}, T);
  assert.equal(r.writers.find((x) => x.file === 'hosted-runner.yml').ok, false);
  assert.deepEqual(r.writers.find((x) => x.file === 'daily-boxes.yml').active.map((a) => a.state), ['in_progress']);
  assert.equal(r.overlaps.length, 1);
  assert.equal(r.overlaps[0].guarded, 'no');
  assert.equal(r.overlaps[0].seconds, 400);
});

const env = {
  WCC_ENABLE_ACTIONS: 'yes',
  GITHUB_READ_TOKEN: 'read-' + id(),
  WCC_ACTIONS_TOKEN: 'actions-' + id(),
};
const actor = 'owner-session';
async function dispatchFixture(t) {
  const db = localD1();
  await ready(db);
  t.after(() => db.close());
  const model = { busy: null, own: null, posts: [], reject: false };
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    const u = new URL(url);
    assert.equal(u.host, 'api.github.com');
    const write = init.method !== 'GET';
    assert.equal(init.headers.Authorization, 'Bearer ' + (write ? env.WCC_ACTIONS_TOKEN : env.GITHUB_READ_TOKEN));
    if (write) {
      if (model.reject) return new Response('{"message":"Unexpected inputs"}', { status: 422 });
      model.posts.push({ path: u.pathname, body: JSON.parse(init.body) });
      return new Response(null, { status: 204 });
    }
    if (u.pathname.endsWith('/commits')) return Response.json([{ sha: 'b'.repeat(40) }]);
    const runs = u.pathname.match(/\/workflows\/([\w.-]+)\/runs$/);
    if (runs) {
      const file = runs[1];
      const list = [];
      if (model.busy === file) list.push(runOf(99, now() - 120, null));
      if (model.own === file) list.push(runOf(98, now() - 30, null, { status: 'queued' }));
      if (u.searchParams.get('event') === 'workflow_dispatch')
        list.push(runOf(321, now(), null, { status: 'queued', created_at: new Date().toISOString() }));
      return Response.json({ total_count: list.length, workflow_runs: list });
    }
    const wf = u.pathname.match(/\/workflows\/([\w.-]+)$/);
    if (wf) return Response.json({ id: 41, path: '.github/workflows/' + wf[1], state: 'active' });
    return new Response('', { status: 404 });
  });
  return { db, model };
}
const runAeo = { engine: 'aeo', file: 'aeo-autopilot.yml', action: 'dispatch' };

test('run now refuses while another WordPress writer runs, under a hold, or when already queued', async (t) => {
  const { db, model } = await dispatchFixture(t);
  model.busy = 'daily-boxes.yml';
  await assert.rejects(preview(db, env, actor, runAeo), (e) => e.status === 409 && /Amazon Engine daily-boxes/.test(e.message));
  model.busy = null;
  model.own = 'aeo-autopilot.yml';
  await assert.rejects(preview(db, env, actor, runAeo), status(409));
  model.own = null;
  await run(db, "INSERT INTO gates(name,stamp,memo) VALUES('engine:aeo',1,'maintenance')");
  await assert.rejects(preview(db, env, actor, runAeo), status(423));
  await run(db, 'DELETE FROM gates');
  // A non-writer only checks its own queue.
  model.busy = 'daily-boxes.yml';
  const tick = await preview(db, env, actor, { engine: 'aeo', file: 'aeo-tick.yml', action: 'dispatch' });
  assert.equal(tick.confirm, 'RUN aeo');
  assert.equal(model.posts.length, 0);
});

test('run now dispatches fixed inputs on main once, and a refusal is recorded as rejected', async (t) => {
  const { db, model } = await dispatchFixture(t);
  const p = await preview(db, env, actor, runAeo);
  assert.deepEqual(p.plan.inputs, { wake: 'true' });
  // The writer check is repeated at execution time.
  model.busy = 'expiry-guard.yml';
  await assert.rejects(execute(db, env, actor, { ticket: p.ticket, confirm: 'RUN aeo' }), status(409));
  model.busy = null;
  const q = await preview(db, env, actor, runAeo);
  await assert.rejects(execute(db, env, actor, { ticket: q.ticket, confirm: 'DISPATCH aeo' }), status(400));
  const done = await execute(db, env, actor, { ticket: q.ticket, confirm: 'RUN aeo' });
  assert.deepEqual(done, { state: 'accepted', detail: 'run 321' });
  assert.deepEqual(model.posts, [
    { path: '/repos/douphealth/aeo-optimization/actions/workflows/41/dispatches', body: { ref: 'main', inputs: { wake: 'true' } } },
  ]);
  await assert.rejects(execute(db, env, actor, { ticket: q.ticket, confirm: 'RUN aeo' }), status(409));
  await run(db, 'UPDATE commands SET stamp=stamp-61');
  model.reject = true;
  const r = await preview(db, env, actor, runAeo);
  assert.equal((await execute(db, env, actor, { ticket: r.ticket, confirm: 'RUN aeo' })).state, 'rejected');
});

test('every run-now workflow is a registered scheduler and writers are flagged', () => {
  for (const e of ALL)
    for (const [file, profile] of Object.entries(e.run)) {
      assert.ok(e.jobs.includes(file));
      assert.equal(profile.writes, WRITERS.some((x) => x.engine === e.id && x.file === file));
    }
  assert.ok(ALL.find((e) => e.id === 'ace').run['expiry-guard.yml'].writes);
});
