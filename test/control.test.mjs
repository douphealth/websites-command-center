import test from 'node:test';
import assert from 'node:assert/strict';
import { guard } from '../adapters/guard.mjs';
import { localD1 } from '../scripts/local-d1.mjs';
import { handle } from '../src/api.js';
import { canonical, id, hash, now, CORE } from '../src/registry.js';
import { ready, snapshot, run, stmt, one } from '../src/store.js';
import { runner, setGate, resolve } from '../src/coordination.js';
import { seed } from '../scripts/demo.mjs';
import { queue, decide } from '../src/commands.js';
const origin = 'https://wcc.test',
  key = id(),
  tokens = { aeo: id(), ace: id(), index: id() },
  site = CORE[0],
  url = 'https://' + site + '/guide/',
  revision = '1'.repeat(64),
  proof = '2'.repeat(64);
async function setup(t) {
  const DB = localD1();
  t.after(() => DB.close());
  await ready(DB);
  const env = {
    DB,
    WCC_ORIGIN: origin,
    WCC_ADMIN_KEY: key,
    WCC_RUNNER_KEYS: JSON.stringify(tokens),
    WCC_ENROLLMENT: JSON.stringify({ aeo: { [site]: ['content'] }, ace: { [site]: ['product_boxes'] } }),
  };
  const request = async (path, body, headers = {}, url = origin, vars = env) =>
    handle(
      new Request(url + '/api/' + path, {
        method: body ? 'POST' : 'GET',
        headers: { Origin: origin, 'Content-Type': 'application/json', 'x-wcc-request': 'owner', ...headers },
        body: body ? JSON.stringify(body) : undefined,
      }),
      vars,
    );
  const client = (engine) =>
    guard({
      origin,
      engine,
      token: tokens[engine],
      transport: (url, init) => handle(new Request(url, init), env),
    });
  return { DB, env, request, client };
}
const claim = (extra = {}) => ({
  action: 'reserve',
  site,
  url,
  postId: 10,
  scope: 'content',
  revision,
  requestId: id(),
  ...extra,
});
const begin = (c, r, extra = {}) => ({
  requestId: c.requestId,
  fence: r.fence,
  action: 'begin',
  currentRevision: revision,
  ...extra,
});
const failed = (status) => (e) => e.status === status;
test('production API fails closed when unbound or accessed from a preview host', async (t) => {
  const { env, request } = await setup(t);
  assert.equal((await request('state', null, {}, origin, {})).status, 503);
  assert.equal((await request('state', null, {}, 'https://preview.test')).status, 503);
  const setupState = await (await request('setup', null, {}, origin, {})).json();
  assert.deepEqual(setupState.missing.sort(), ['DB', 'WCC_ADMIN_KEY', 'WCC_ORIGIN']);
  assert.equal((await request('state')).status, 401);
  assert.equal((await request('login', { key }, { Origin: 'https://outside.test' })).status, 403);
  assert.equal((await request('login', { key }, { 'Content-Type': 'text/plain' })).status, 415);
  assert.equal((await request('login', { key: 'x'.repeat(8193) })).status, 413);
  assert.equal((await request('login', { key: 'wrong' })).status, 401);
  const login = await request('login', { key }),
    cookie = login.headers.get('set-cookie');
  assert.match(cookie, /Secure; HttpOnly; SameSite=Strict/);
  const headers = { Cookie: cookie.split(';')[0] },
    state = await request('state', null, headers);
  assert.equal(state.status, 200);
  assert.match(state.headers.get('Cache-Control'), /no-store/);
  const text = await state.text();
  assert.ok(!text.includes(key) && !text.includes(tokens.ace));
  assert.equal((await request('state', null, headers, origin, { ...env, WCC_ADMIN_KEY: id() })).status, 401);
  assert.equal((await request('logout', {}, headers)).status, 200);
  assert.equal((await request('state', null, headers)).status, 401);
});
test('failed logins are throttled in D1', async (t) => {
  const { request } = await setup(t);
  for (let i = 0; i < 8; i++) assert.equal((await request('login', { key: 'bad' })).status, 401);
  assert.equal((await request('login', { key })).status, 429);
});
test('runner cannot use browser origin, wrong engine or shared secret', async (t) => {
  const { request, env } = await setup(t);
  const headers = {
    Authorization: 'Bearer ' + tokens.aeo,
    'X-WCC-Engine': 'aeo',
    'Content-Type': 'application/json',
  };
  assert.equal((await request('coordinate', claim(), headers)).status, 403);
  const raw = (vars, h) =>
    handle(
      new Request(origin + '/api/coordinate', { method: 'POST', headers: h, body: JSON.stringify(claim()) }),
      vars,
    );
  assert.equal((await raw(env, { ...headers, 'X-WCC-Engine': 'ace' })).status, 401);
  assert.equal(
    (await raw({ ...env, WCC_RUNNER_KEYS: JSON.stringify({ aeo: tokens.aeo, index: tokens.aeo }) }, headers))
      .status,
    401,
  );
});
test('identity normalizes common tracking variants and rejects ambiguous or external URLs', () => {
  assert.equal(
    canonical('http://www.' + site + '/guide//?utm_medium=x#test', site),
    'https://' + site + '/guide',
  );
  for (const bad of [
    'https://' + site + '.invalid/a',
    'https://' + site + '/?p=2',
    'https://' + site + '/a%2fb',
    'https://x@' + site + '/a',
    'file:///a',
    'https://' + site + ':8080/a',
  ])
    assert.throws(() => canonical(bad, site));
});
test('D1 batch rollback preserves the old state on failure', async (t) => {
  const { DB } = await setup(t);
  await assert.rejects(
    DB.batch([
      stmt(DB, "INSERT INTO meta VALUES('other','1')"),
      stmt(DB, "INSERT INTO meta VALUES('schema','duplicate')"),
    ]),
  );
  assert.equal(await one(DB, "SELECT * FROM meta WHERE k='other'"), null);
});
test('wrong owner, unsupported capability, untrusted identity and unresolved writes are denied', async (t) => {
  const { DB } = await setup(t);
  for (const e of ['ace', 'index', 'links', 'growth', 'hermes', '__proto__'])
    await assert.rejects(runner(DB, e, claim()), failed(403));
  await assert.rejects(runner(DB, 'aeo', claim({ postId: 0 })), failed(400));
  await assert.rejects(runner(DB, 'aeo', claim({ scope: 'affiliate_links' })), failed(403));
  await assert.rejects(runner(DB, 'aeo', claim({ scope: 'constructor' })), failed(403));
});
test('20 workers, cross-engine aliases and scopes: one reservation, one begin and one verified effect', async (t) => {
  const { DB } = await setup(t);
  const inputs = Array.from({ length: 20 }, (_, i) => ({
    e: i % 2 ? 'aeo' : 'ace',
    c: claim({ url: url + 'alias-' + i, scope: i % 2 ? 'content' : 'product_boxes' }),
  }));
  const res = await Promise.allSettled(inputs.map((x) => runner(DB, x.e, x.c)));
  const n = res.findIndex((x) => x.status === 'fulfilled'),
    { e, c } = inputs[n],
    r = res[n].value;
  assert.equal(res.filter((x) => x.reason?.status === 409).length, 19);
  assert.equal((await runner(DB, e, c)).fence, r.fence);
  await assert.rejects(runner(DB, e, { ...c, postId: 111 }), failed(409));
  await assert.rejects(runner(DB, e, begin(c, r, { currentRevision: proof })), failed(409));
  const starts = await Promise.allSettled(Array.from({ length: 10 }, () => runner(DB, e, begin(c, r))));
  assert.equal(starts.filter((x) => x.status === 'fulfilled').length, 1);
  const finish = begin(c, r, { action: 'finish', outcome: 'verified', proof });
  assert.equal((await runner(DB, e, finish)).phase, 'verified');
  assert.ok((await runner(DB, e, finish)).replay);
  await assert.rejects(runner(DB, e, claim({ ...c, requestId: id(), postId: 111 })), failed(409));
  const state = await snapshot(DB);
  assert.equal(state.ops.length, 0);
  assert.deepEqual(
    state.history.map((h) => h.action),
    ['verified', 'begin', 'reserve'],
  );
});
test('reservation expiry fences old holders; committing and uncertain writes never auto-release', async (t) => {
  const { DB } = await setup(t),
    a = claim(),
    b = claim(),
    c = claim(),
    T = now();
  const ra = await runner(DB, 'aeo', a, T),
    rb = await runner(DB, 'aeo', b, T + 121);
  assert.ok(rb.fence > ra.fence);
  await assert.rejects(runner(DB, 'aeo', begin(a, ra), T + 122), failed(409));
  await runner(DB, 'aeo', begin(b, rb), T + 122);
  await assert.rejects(runner(DB, 'aeo', c, T + 10000), failed(409));
  await runner(DB, 'aeo', begin(b, rb, { action: 'finish', outcome: 'uncertain' }), T + 10001);
  await assert.rejects(runner(DB, 'aeo', c, T + 10002), failed(409));
  await assert.rejects(resolve(DB, rb.fence, '', 'verified', T + 10003), failed(400));
  await resolve(DB, rb.fence, proof, 'verified', T + 10003);
  await assert.rejects(runner(DB, 'aeo', begin(b, rb), T + 10004), failed(409));
  assert.ok((await runner(DB, 'aeo', c, T + 10004)).fence > rb.fence);
});
test('global, site and engine holds also intercept already reserved work', async (t) => {
  const { DB } = await setup(t),
    a = claim(),
    r = await runner(DB, 'aeo', a);
  for (const name of ['site:' + site, 'engine:aeo', 'all']) {
    await setGate(DB, { name, hold: true, memo: 'Inspect' });
    await assert.rejects(runner(DB, 'aeo', claim({ postId: 11, url: url + 'b' })), failed(423));
    await assert.rejects(runner(DB, 'aeo', begin(a, r)), failed(409));
    await setGate(DB, { name, hold: false });
  }
  assert.ok((await runner(DB, 'aeo', begin(a, r))).ok);
});
test('inspection quota is reused only for a verified unchanged revision', async (t) => {
  const { DB } = await setup(t),
    T = now(),
    a = claim({ scope: 'inspect', postId: null }),
    r = await runner(DB, 'index', a, T);
  await runner(DB, 'index', begin(a, r), T + 1);
  await runner(DB, 'index', begin(a, r, { action: 'finish', outcome: 'verified', proof }), T + 2);
  const b = { ...a, url: url + '?utm_medium=one', requestId: id() };
  await assert.rejects(runner(DB, 'index', b, T + 3), failed(409));
  assert.ok((await runner(DB, 'index', { ...b, revision: proof }, T + 3)).ok);
  assert.ok((await runner(DB, 'index', { ...b, requestId: id() }, T + 86403)).ok);
});
test('two actual Node clients: one compare-and-set, read-back and journal; a rival gets an explicit hold', async (t) => {
  const { client, DB } = await setup(t);
  let value = revision,
    writes = 0;
  const read = async () => ({ postId: 10, url, revision: value });
  const calls = ['aeo', 'ace'].map((engine) =>
    client(engine).conditional({
      site,
      scope: engine === 'aeo' ? 'content' : 'product_boxes',
      read,
      record: async (o) => assert.ok(o.fence > 0),
      compareAndSet: async ({ expected }) => {
        assert.equal(value, expected.revision);
        writes++;
        value = proof;
        return true;
      },
      verify: async (ok, after) => (ok && after.revision === proof ? proof : null),
    }),
  );
  const runs = await Promise.allSettled(calls);
  assert.equal(writes, 1);
  assert.equal(runs.filter((x) => x.reason?.status === 409).length, 1);
  assert.equal((await snapshot(DB)).ops.length, 0);
});
test('runner aborts before a changed revision and holds after an ambiguous response', async (t) => {
  const { client, DB } = await setup(t);
  let reads = 0,
    writes = 0;
  const opts = {
    site,
    scope: 'content',
    read: async () => ({ postId: 10, url, revision: reads++ ? proof : revision }),
    record: async () => {},
    compareAndSet: async () => {
      writes++;
      throw Error('timeout');
    },
    verify: async () => proof,
  };
  await assert.rejects(client('aeo').conditional(opts), /changed/);
  assert.equal(writes, 0);
  await assert.rejects(client('aeo').conditional(opts), /timeout/);
  assert.equal(writes, 1);
  assert.equal((await snapshot(DB)).ops[0].phase, 'uncertain');
});
test('private review queue snapshots the evidence, deduplicates and requires an outcome', async (t) => {
  const { DB } = await setup(t);
  await seed(DB);
  const s = (await snapshot(DB)).sources[site].value;
  const data = { site, key: s.opportunities[0].key };
  const { task } = await queue(DB, data);
  await assert.rejects(queue(DB, data), failed(409));
  await decide(DB, { task, status: 'reviewing' });
  await assert.rejects(decide(DB, { task, status: 'completed', note: '' }), failed(400));
  await decide(DB, { task, status: 'completed', note: 'Checked with primary source' });
  await assert.rejects(queue(DB, data), failed(409));
  const entry = (await snapshot(DB)).tasks[0];
  assert.equal(entry.status, 'completed');
  assert.deepEqual(entry.body.baseline, s.windows[28].current);
});

test('a runner key alone gives monitor-only access and scope revocation blocks begin, not cleanup', async (t) => {
  const { env, client } = await setup(t);
  delete env.WCC_ENROLLMENT;
  const c = client('aeo'),
    job = claim();
  assert.ok((await c.heartbeat('1.0')).ok);
  await assert.rejects(c.heartbeat('1.0', 'guarded'), failed(403));
  await assert.rejects(c.call(job), failed(403));
  env.WCC_ENROLLMENT = '{invalid';
  await assert.rejects(c.call(job), failed(403));
  env.WCC_ENROLLMENT = JSON.stringify({ aeo: { [site]: ['*', 'metadata', 'affiliate_compliance'] } });
  await assert.rejects(c.call(job), failed(403));
  await assert.rejects(c.call(claim({ scope: 'affiliate_compliance' })), failed(403));
  env.WCC_ENROLLMENT = JSON.stringify({ aeo: { [site]: ['content'] } });
  assert.ok((await c.heartbeat('1.0', 'guarded')).ok);
  const r = await c.call(job);
  await assert.rejects(c.call(claim({ site: CORE[1], url: 'https://' + CORE[1] + '/guide/' })), failed(403));
  delete env.WCC_ENROLLMENT;
  await assert.rejects(c.call(begin(job, r, { site, scope: 'content' })), failed(403));
  assert.equal((await c.call(begin(job, r, { action: 'finish', outcome: 'aborted' }))).phase, 'aborted');
});
test('AEO affiliate_rel cannot shadow ACE ownership; any competing post-body writer is held', async (t) => {
  const { DB } = await setup(t);
  const conflicting = claim({ scope: 'affiliate_rel' }),
    commercial = claim({ scope: 'affiliate_compliance' });
  const results = await Promise.allSettled([runner(DB, 'aeo', conflicting), runner(DB, 'ace', commercial)]);
  assert.equal(results[0].reason.status, 403);
  assert.ok(results[1].value.ok);
  await assert.rejects(runner(DB, 'aeo', claim({ scope: 'affiliate_compliance' })), failed(403));
  await assert.rejects(runner(DB, 'aeo', claim({ scope: 'content', url: url + 'alias' })), failed(409));
});
test('IndexNow, inspection and Bing are independent, with no sibling fallback authority', async (t) => {
  const { DB } = await setup(t);
  for (const scope of ['inspect', 'indexnow', 'bing']) {
    for (const engine of ['growth', 'links', 'ace', 'aeo', 'hermes'])
      await assert.rejects(runner(DB, engine, claim({ scope })), failed(403));
    assert.ok((await runner(DB, 'index', claim({ scope }))).ok);
    await assert.rejects(runner(DB, 'index', claim({ scope, url: url + '?utm_source=repeat' })), failed(409));
  }
  assert.equal((await snapshot(DB)).ops.length, 3);
});
test('a competing edit between begin and the actual save must fail at the destination', async (t) => {
  const { DB, client } = await setup(t);
  let value = revision,
    applied = 0;
  const options = {
    site,
    scope: 'content',
    read: async () => ({ postId: 10, url, revision: value }),
    record: async () => {},
    compareAndSet: async ({ expected }) => {
      value = 'e'.repeat(64); // a separate non-participating writer
      if (value !== expected.revision) throw Error('Destination CAS refused');
      value = proof;
      applied++;
    },
    verify: async () => proof,
  };
  await assert.rejects(client('aeo').conditional(options), /CAS refused/);
  assert.equal(applied, 0);
  assert.equal((await snapshot(DB)).ops[0].phase, 'uncertain');
});
