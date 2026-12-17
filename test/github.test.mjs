import test from 'node:test';
import assert from 'node:assert/strict';
import { localD1 } from '../scripts/local-d1.mjs';
import { ready, snapshot, run } from '../src/store.js';
import { controlsOn, preview, execute, reconcile } from '../src/commands.js';
import { sync } from '../src/sources.js';
import { id, now } from '../src/registry.js';

const actor = 'private-owner-session',
  sha = 'a'.repeat(40);
const env = {
  WCC_ENABLE_ACTIONS: 'yes',
  GITHUB_READ_TOKEN: 'read-' + id(),
  WCC_ACTIONS_TOKEN: 'actions-' + id(),
};
const pause = { engine: 'aeo', file: 'aeo-tick.yml', action: 'disable' };
async function fixture(t) {
  const db = localD1();
  await ready(db);
  t.after(() => db.close());
  const model = {
    head: sha,
    workflow: 'active',
    writes: 0,
    reads: 0,
    attempt: 1,
    event: 'push',
    source: false,
  };
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    const u = new URL(url),
      write = init.method !== 'GET';
    assert.equal(u.host, 'api.github.com');
    assert.ok(u.pathname.startsWith('/repos/douphealth/aeo-optimization/'));
    assert.equal(init.redirect, 'manual');
    assert.equal(
      init.headers.Authorization,
      'Bearer ' + (write ? env.WCC_ACTIONS_TOKEN : env.GITHUB_READ_TOKEN),
    );
    if (write) {
      model.writes++;
      if (model.timeout) throw Error('Network failed');
      if (u.pathname.endsWith('/rerun-failed-jobs')) return new Response('', { status: 201 });
      model.workflow = u.pathname.endsWith('/disable') ? 'disabled_manually' : 'active';
      return new Response(null, { status: 204 });
    }
    model.reads++;
    if (model.failure) return new Response('untrusted upstream detail', { status: 403 });
    if (u.pathname.endsWith('/commits')) return Response.json([{ sha: model.head }]);
    if (u.pathname.endsWith('/runs'))
      return Response.json({
        workflow_runs: [
          {
            id: 7,
            workflow_id: 15,
            run_attempt: model.attempt,
            head_sha: model.head,
            head_branch: 'main',
            event: model.event,
            head_repository: { full_name: 'douphealth/aeo-optimization' },
            status: 'completed',
            conclusion: 'failure',
          },
        ],
      });
    if (u.pathname.endsWith('/pulls')) return Response.json([]);
    return Response.json({
      id: 15,
      path: '.github/workflows/' + (u.pathname.endsWith('/tests.yml') ? 'tests.yml' : 'aeo-tick.yml'),
      state: model.workflow,
    });
  });
  return { model, db };
}
const status = (n) => (err) => err.status === n;
test('GitHub writes require distinct credentials, opt-in and action allowlist', async (t) => {
  const { db, model } = await fixture(t);
  assert.ok(
    !controlsOn({}) &&
      !controlsOn({ ...env, WCC_ENABLE_ACTIONS: 'no' }) &&
      !controlsOn({ ...env, WCC_ACTIONS_TOKEN: env.GITHUB_READ_TOKEN }),
  );
  for (const p of [
    { ...pause, file: 'tests.yml', action: 'dispatch' },
    { ...pause, action: 'merge' },
    { ...pause, file: '../other' },
    { ...pause, engine: 'unknown' },
    { ...pause, action: 'retry-ci' },
  ]) {
    await assert.rejects(preview(db, env, actor, p));
  }
  await assert.rejects(preview(db, env, actor, { ...pause, action: 'enable' }), status(409));
  assert.equal(model.writes + model.reads, 0);
});
test('fresh plan is session-bound, exact typed, single-use, atomic and verified by GET', async (t) => {
  const { db, model } = await fixture(t);
  const p = await preview(db, env, actor, pause);
  await assert.rejects(execute(db, env, 'someone-else', p), status(409));
  await assert.rejects(execute(db, env, actor, { ...p, confirm: 'yes' }), status(400));
  assert.equal(model.writes, 0);
  const a = await Promise.allSettled([execute(db, env, actor, p), execute(db, env, actor, p)]);
  assert.equal(a.filter((x) => x.value?.state === 'verified').length, 1);
  assert.equal(model.writes, 1);
  await assert.rejects(execute(db, env, actor, p), status(409));
  assert.equal(model.workflow, 'disabled_manually');
  const e = await preview(db, env, actor, { ...pause, action: 'enable' });
  await assert.rejects(execute(db, env, actor, e), status(409));
  await run(db, 'UPDATE commands SET stamp=stamp-61');
  assert.equal(
    (await execute(db, env, actor, await preview(db, env, actor, { ...pause, action: 'enable' }))).state,
    'verified',
  );
  assert.equal(model.workflow, 'active');
});
test('expired or changed GitHub plans never run', async (t) => {
  const { db, model } = await fixture(t);
  const p = await preview(db, env, actor, pause);
  await assert.rejects(execute(db, env, actor, p, p.expires), status(409));
  model.head = 'b'.repeat(40);
  await assert.rejects(execute(db, env, actor, p), status(409));
  assert.equal(model.writes, 0);
});
test('ambiguous calls are not retried; reconciliation is required', async (t) => {
  const { db, model } = await fixture(t);
  model.timeout = true;
  assert.equal((await execute(db, env, actor, await preview(db, env, actor, pause))).state, 'unknown');
  await assert.rejects(preview(db, env, actor, pause), status(409));
  const target = 'aeo/' + pause.file,
    payload = { target, confirm: 'REVIEWED ' + target };
  await assert.rejects(reconcile(db, env, payload), status(409));
  assert.equal((await reconcile(db, env, payload, now() + 121)).state, 'reviewed');
  assert.equal(model.writes, 1);
});
test('retry only permits failed default-branch push CI; response acceptance is not success', async (t) => {
  const { db, model } = await fixture(t),
    p = { engine: 'aeo', file: 'tests.yml', action: 'retry-ci' };
  model.event = 'pull_request';
  await assert.rejects(preview(db, env, actor, p), status(409));
  model.event = 'push';
  const a = await preview(db, env, actor, p);
  assert.equal((await execute(db, env, actor, a)).state, 'accepted');
  await assert.rejects(preview(db, env, actor, p), status(409));
  assert.equal(model.writes, 1);
});
test('site and repository IDs are allowlisted; upstream errors are sanitized, cached and rate-limited', async (t) => {
  const { db, model } = await fixture(t);
  for (const key of ['__proto__', 'https://outside.test', 'a/b'])
    await assert.rejects(sync(db, env, key), status(400));
  model.failure = true;
  const x = await sync(db, env, 'aeo');
  assert.equal(x.status, 'unavailable');
  assert.ok(x.problem.includes('403') && !x.problem.includes('untrusted'));
  assert.equal((await sync(db, env, 'aeo')).status, 'cached');
  assert.equal((await snapshot(db)).sources.aeo.value, null);
  assert.equal(model.reads, 1);
});

test('Workers-run code never uses fetch options the Cloudflare runtime rejects', async () => {
  const { readFile, readdir } = await import('node:fs/promises');
  const files = [
    ...(await readdir(new URL('../src/', import.meta.url))).map((f) => new URL('../src/' + f, import.meta.url)),
    new URL('../adapters/guard.mjs', import.meta.url),
  ];
  for (const f of files) {
    const code = await readFile(f, 'utf8');
    // Without the fetch_redirect_error flag workerd throws on redirect:'error' before any request.
    assert.doesNotMatch(code, /redirect:\s*['"]error['"]/, f.pathname);
  }
});
