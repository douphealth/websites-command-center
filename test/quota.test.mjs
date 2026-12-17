import test from 'node:test';
import assert from 'node:assert/strict';
import { handle, SESSION_TTL } from '../src/api.js';
import { localD1 } from '../scripts/local-d1.mjs';

const origin = 'https://wcc.test',
  secret = crypto.randomUUID();
const server = (DB, extra = {}) => ({ DB, WCC_ORIGIN: origin, WCC_ADMIN_KEY: secret, ...extra });
const call = (path, body, cookie, ip = '198.51.100.7') =>
  new Request(origin + '/api/' + path, {
    method: body ? 'POST' : 'GET',
    headers: {
      Origin: origin,
      'Content-Type': 'application/json',
      'X-WCC-Request': 'owner',
      'CF-Connecting-IP': ip,
      ...(cookie ? { Cookie: cookie } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
  });
const post = (key = 'synthetic-unauthenticated-value', ip) => call('login', { key }, null, ip);
const quota = (kind) =>
  new Error('D1_ERROR: Query failed', {
    cause: new Error("Your account has exceeded D1's free tier daily row " + kind + ' limit. hidden-id'),
  });
// Every D1 call fails the same way, as it does once the account-wide quota is spent.
const dbFailingWith = (failure) => {
  const statement = {
    bind: () => statement,
    first: async () => {
      throw failure;
    },
    all: async () => {
      throw failure;
    },
    run: async () => {
      throw failure;
    },
  };
  return {
    prepare: () => statement,
    async batch() {
      throw failure;
    },
  };
};
const cookieOf = (r) => r.headers.get('Set-Cookie')?.split(';')[0];

for (const kind of ['read', 'write']) {
  test('D1 daily ' + kind + ' quota no longer locks the owner out; a wrong key still fails', async () => {
    const env = server(dbFailingWith(quota(kind)));
    const bad = await handle(post(), env);
    assert.equal(bad.status, 401);
    assert.ok(!bad.headers.has('Set-Cookie'));
    const ok = await handle(post(secret), env);
    assert.equal(ok.status, 200);
    assert.match(ok.headers.get('Set-Cookie'), new RegExp('Max-Age=' + SESSION_TTL + '; Secure; HttpOnly; SameSite=Strict'));
    const state = await handle(call('state', null, cookieOf(ok)), env);
    assert.equal(state.status, 200);
    assert.match(state.headers.get('Cache-Control'), /no-store/);
    const payload = await state.json();
    assert.equal(payload.engines.length, 6);
    assert.deepEqual(payload.sources, {});
    assert.equal(payload.storage.ok, false);
    assert.equal(payload.storage.code, 'D1_DAILY_QUOTA_EXCEEDED');
    assert.equal(payload.storage.retryAt.slice(11), '00:00:00.000Z');
    const text = JSON.stringify(payload);
    assert.ok(!text.includes('hidden-id') && !text.includes(secret));
    // Anything that writes or must be audited still needs D1 and fails closed with the reset time.
    const gate = await handle(call('gate', { name: 'all', hold: true, memo: 'x' }, cookieOf(ok)), env);
    assert.equal(gate.status, 503);
    const refused = await gate.json();
    assert.equal(refused.code, 'D1_DAILY_QUOTA_EXCEEDED');
    assert.equal(gate.headers.get('Retry-After'), new Date(refused.retryAt).toUTCString());
  });
}

test('without D1, sync reads GitHub live and returns the value for the browser to keep', async (t) => {
  const head = 'd'.repeat(40);
  t.mock.method(globalThis, 'fetch', async (url) => {
    const u = new URL(url);
    if (u.pathname.endsWith('/commits')) return Response.json([{ sha: head, commit: { committer: { date: new Date().toISOString() } } }]);
    if (u.pathname.endsWith('/workflows')) return Response.json({ workflows: [] });
    if (u.pathname.endsWith('/runs')) return Response.json({ workflow_runs: [] });
    if (u.pathname.endsWith('/pulls')) return Response.json([]);
    return new Response('missing', { status: 404 });
  });
  const env = server(dbFailingWith(quota('read')), { GITHUB_READ_TOKEN: 'read-' + crypto.randomUUID() });
  const owner = cookieOf(await handle(post(secret), env));
  const r = await handle(call('sync', { key: 'hermes' }, owner), env);
  assert.equal(r.status, 200);
  const live = await r.json();
  assert.equal(live.status, 'live');
  assert.equal(live.value.head, head);
  assert.equal((await handle(call('sync', { key: '__proto__' }, owner), env)).status, 400);
});

test('unexpected D1 failures degrade viewing without leaking details', async () => {
  const env = server(dbFailingWith(new Error('internal stack /private/id')));
  const ok = await handle(post(secret), env);
  assert.equal(ok.status, 200);
  const payload = await (await handle(call('state', null, cookieOf(ok)), env)).json();
  assert.deepEqual(payload.storage, { ok: false, code: 'STORAGE_UNAVAILABLE' });
  const gate = await handle(call('gate', { name: 'all', hold: true, memo: 'x' }, cookieOf(ok)), env);
  assert.equal(gate.status, 500);
  assert.ok(!(await gate.text()).includes('/private/id'));
});

test('without D1, failed sign-ins are still throttled', async () => {
  const env = server(dbFailingWith(quota('write')));
  const ip = '203.0.113.' + Math.floor(Math.random() * 200);
  for (let i = 0; i < 8; i++) assert.equal((await handle(post('wrong', ip), env)).status, 401);
  assert.equal((await handle(post(secret, ip), env)).status, 429);
});

test('readiness and signed-out gate still work when storage is exhausted', async () => {
  const db = dbFailingWith(quota('read'));
  const setup = await handle(new Request(origin + '/api/setup'), server(db));
  assert.deepEqual(await setup.json(), { ready: true, missing: [] });
  assert.equal((await handle(new Request(origin + '/api/state'), server(db))).status, 401);
});

test('signed sessions: forged, expired or old-key cookies fail; use renews; sign-out revokes', async (t) => {
  const db = localD1();
  t.after(() => db.close());
  const env = server(db);
  assert.equal((await handle(post(), env)).status, 401);
  const owner = cookieOf(await handle(post(secret), env));
  const [, exp, sid, sig] = owner.split('=')[1].split('.');
  const flip = (s) => s.slice(0, -1) + (s.at(-1) === '0' ? '1' : '0');
  for (const forged of [
    'v1.' + exp + '.' + sid + '.' + flip(sig),
    'v1.' + (Number(exp) + 60) + '.' + sid + '.' + sig,
    'v1.' + exp + '.' + flip(sid) + '.' + sig,
    'v1.' + (Math.floor(Date.now() / 1000) - 5) + '.' + sid + '.' + sig,
    'not-a-session',
  ])
    assert.equal((await handle(call('state', null, '__Host-wcc=' + forged), env)).status, 401);
  // Rotating the admin key signs every device out.
  assert.equal((await handle(call('state', null, owner), server(db, { WCC_ADMIN_KEY: crypto.randomUUID() }))).status, 401);
  const fresh = await handle(call('state', null, owner), env);
  assert.equal(fresh.status, 200);
  assert.equal((await fresh.json()).storage.ok, true);
  assert.ok(!fresh.headers.has('Set-Cookie'), 'a fresh session is not reissued on every refresh');
  // A day-old session is renewed for another 90 days with the same session ID.
  t.mock.method(Date, 'now', () => (Number(exp) - SESSION_TTL + 86400 + 10) * 1000);
  const renewed = await handle(call('state', null, owner), env);
  const next = cookieOf(renewed);
  assert.ok(next && next !== owner);
  assert.equal(next.split('.')[2], sid);
  t.mock.restoreAll();
  assert.equal((await handle(call('logout', {}, owner), env)).status, 200);
  assert.equal((await handle(call('state', null, owner), env)).status, 401);
  assert.equal((await handle(call('state', null, next), env)).status, 401);
});
