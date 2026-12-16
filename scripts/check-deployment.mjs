// Public smoke check only: never sends an owner key, runner secret, or cookie.
import assert from 'node:assert/strict';
const origin = process.argv[2];
if (!origin?.startsWith('https://') || new URL(origin).origin !== origin)
  throw Error('Use an exact HTTPS production origin without a trailing slash.');
async function get(path) {
  const r = await fetch(origin + path, { redirect: 'error', signal: AbortSignal.timeout(10000) });
  return r;
}
const index = await get('/');
assert.equal(index.status, 200);
assert.ok(index.headers.get('content-security-policy')?.includes("frame-ancestors 'none'"));
assert.match(await index.text(), /Websites Command Center/);
const setup = await get('/api/setup');
assert.equal(setup.status, 200);
const config = await setup.json();
assert.ok(config.ready, 'Missing configuration: ' + config.missing?.join(', '));
const state = await get('/api/state');
assert.equal(state.status, 401);
assert.match(state.headers.get('cache-control') || '', /no-store/);
assert.ok((await state.json()).error);
console.log(
  'PASS: Pages shell, CSP, API bindings declared, unauthenticated access denied. Sign in separately to verify D1 and upstream reports.',
);
