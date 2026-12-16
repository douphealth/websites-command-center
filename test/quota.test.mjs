import test from 'node:test';
import assert from 'node:assert/strict';
import { handle } from '../src/api.js';
import { localD1 } from '../scripts/local-d1.mjs';

const origin = 'https://wcc.test',
  secret = crypto.randomUUID();
const server = (DB) => ({ DB, WCC_ORIGIN: origin, WCC_ADMIN_KEY: secret });
const post = (key = 'synthetic-unauthenticated-value') =>
  new Request(origin + '/api/login', {
    method: 'POST',
    headers: {
      Origin: origin,
      'Content-Type': 'application/json',
      'X-WCC-Request': 'owner',
    },
    body: JSON.stringify({ key }),
  });
const dbFailingWith = (failure) => ({
  prepare() {
    return {
      async first() {
        throw failure;
      },
    };
  },
  async batch() {
    throw Error('Must not attempt a schema write after quota exhaustion.');
  },
});

for (const kind of ['read', 'write']) {
  test('D1 daily ' + kind + ' quota is distinguished from a bad key and remains fail-closed', async () => {
    const evidence = new Error(
      "Your account has exceeded D1's free tier daily row " + kind + ' limit. hidden-id',
    );
    const db = dbFailingWith(new Error('D1_ERROR: Query failed', { cause: evidence }));
    const response = await handle(post(secret), server(db));
    assert.equal(response.status, 503);
    assert.ok(!response.headers.has('Set-Cookie'));
    assert.match(response.headers.get('Cache-Control'), /no-store/);
    const payload = await response.json();
    assert.equal(payload.code, 'D1_DAILY_QUOTA_EXCEEDED');
    assert.match(payload.error, /account-wide daily database limit/);
    assert.ok(!JSON.stringify(payload).includes('hidden-id'));
    assert.ok(!JSON.stringify(payload).includes(secret));
    assert.equal(payload.retryAt.slice(11), '00:00:00.000Z');
    assert.equal(response.headers.get('Retry-After'), new Date(payload.retryAt).toUTCString());
    assert.ok(Date.parse(payload.retryAt) > Date.now());
  });
}

test('unexpected D1 failures keep internal details private', async () => {
  const response = await handle(post(), server(dbFailingWith(new Error('internal stack /private/id'))));
  assert.equal(response.status, 500);
  assert.ok(!response.headers.has('Set-Cookie'));
  const payload = await response.json();
  assert.ok(!payload.code && !payload.error.includes('/private/id'));
});

test('readiness and signed-out gate still work when storage is exhausted', async () => {
  const db = dbFailingWith(new Error("Your account has exceeded D1's free tier daily row read limit"));
  const setup = await handle(new Request(origin + '/api/setup'), server(db));
  assert.deepEqual(await setup.json(), { ready: true, missing: [] });
  const denied = await handle(new Request(origin + '/api/state'), server(db));
  assert.equal(denied.status, 401);
});

test('after storage recovers, invalid keys still fail and valid owners get the protected dashboard', async (t) => {
  const db = localD1();
  t.after(() => db.close());
  const env = server(db);
  assert.equal((await handle(post(), env)).status, 401);
  const successful = await handle(post(secret), env);
  assert.equal(successful.status, 200);
  const cookie = successful.headers.get('Set-Cookie').split(';')[0];
  const response = await handle(new Request(origin + '/api/state', { headers: { Cookie: cookie } }), env);
  assert.equal(response.status, 200);
  assert.equal((await response.json()).engines.length, 6);
});
