import assert from 'node:assert/strict';
import { Miniflare, convertV4MiniflareOptions } from 'miniflare';
import { build } from 'esbuild';
import { resolve } from 'node:path';

const ROOT = resolve(process.argv[2] || '..');
const bundle = await build({
  stdin: {
    contents:
      "import {onRequest} from './functions/api/[[path]].js';export default {fetch(request,env){return onRequest({request,env})}}",
    resolveDir: ROOT,
  },
  format: 'esm',
  bundle: true,
  write: false,
});
const origin = 'https://wcc.test',
  key = crypto.randomUUID(),
  keys = { aeo: crypto.randomUUID(), ace: crypto.randomUUID(), index: crypto.randomUUID() };
const mf = new Miniflare(
  convertV4MiniflareOptions({
    workers: [
      {
        name: 'wcc',
        modules: true,
        script: bundle.outputFiles[0].text,
        compatibilityDate: '2025-11-05',
        d1Databases: ['DB'],
        bindings: {
          WCC_ORIGIN: origin,
          WCC_ADMIN_KEY: key,
          WCC_RUNNER_KEYS: JSON.stringify(keys),
          WCC_ENROLLMENT: JSON.stringify({
            aeo: { 'gearuptofit.com': ['content'] },
            ace: { 'gearuptofit.com': ['product_boxes'] },
          }),
        },
      },
    ],
  }),
);
let cookie = '';
async function call(path, body, engine) {
  const headers = {
    'Content-Type': 'application/json',
    ...(engine
      ? { 'X-WCC-Engine': engine, Authorization: 'Bearer ' + keys[engine] }
      : { Origin: origin, 'x-wcc-request': 'owner', Cookie: cookie }),
  };
  const r = await mf.dispatchFetch(origin + '/api/' + path, {
    method: body ? 'POST' : 'GET',
    headers,
    body: body ? JSON.stringify(body) : undefined,
  });
  if (r.headers.has('set-cookie')) cookie = r.headers.get('set-cookie').split(';')[0];
  const result = await r.json();
  if (r.status === 500) console.log(result);
  return { status: r.status, ...result };
}
async function check() {
  assert.equal((await call('state')).status, 401);
  assert.equal((await call('login', { key })).status, 200);
  assert.equal((await call('state')).engines.length, 6);
  const claims = Array.from({ length: 10 }, (_, i) => ({
    engine: i % 2 ? 'ace' : 'aeo',
    body: {
      site: 'gearuptofit.com',
      scope: i % 2 ? 'product_boxes' : 'content',
      postId: 183,
      requestId: crypto.randomUUID(),
      action: 'reserve',
      url: 'https://gearuptofit.com/post-' + i + '/',
      revision: '1'.repeat(64),
    },
  }));
  const attempts = await Promise.all(claims.map((x) => call('coordinate', x.body, x.engine)));
  assert.equal(attempts.filter((x) => x.status === 200).length, 1);
  assert.equal(attempts.filter((x) => x.status === 409).length, 9);
  const n = attempts.findIndex((r) => r.status === 200),
    winner = claims[n],
    fence = attempts[n].fence;
  const attempt = {
    requestId: winner.body.requestId,
    fence,
    currentRevision: winner.body.revision,
    action: 'begin',
  };
  assert.equal(
    (await call('coordinate', { ...attempt, currentRevision: '2'.repeat(64) }, winner.engine)).status,
    409,
  );
  const races = await Promise.all(
    Array.from({ length: 5 }, () => call('coordinate', attempt, winner.engine)),
  );
  assert.equal(races.filter((x) => x.status === 200).length, 1);
  assert.equal(
    (
      await call(
        'coordinate',
        { ...attempt, action: 'finish', outcome: 'verified', proof: '2'.repeat(64) },
        winner.engine,
      )
    ).status,
    200,
  );
  const state = await call('state');
  assert.equal(state.ops.length, 0);
  assert.deepEqual(
    state.history.map((r) => r.action),
    ['verified', 'begin', 'reserve'],
  );
  assert.equal((await call('gate', { name: 'all', memo: 'test', hold: true })).status, 200);
  assert.equal(
    (await call('coordinate', { ...winner.body, requestId: crypto.randomUUID() }, winner.engine)).status,
    423,
  );
  console.log(
    'PASS workerd + D1: login, state, 10 claim race (1 winner/9 holds), 5 begin race (1 authorized), revision, read-back, owner gate and audit.',
  );
}
try {
  await check();
} finally {
  await mf.dispose();
}
