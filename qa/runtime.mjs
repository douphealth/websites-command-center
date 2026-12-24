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
// Synthetic GitHub, answered inside workerd's own fetch: proves the runtime accepts the
// request options (it rejects redirect:'error') and that SHA-1 lock lookups work there.
const T = Math.floor(Date.now() / 1000),
  isoAt = (s) => new Date(s * 1000).toISOString(),
  head = 'a'.repeat(40),
  lockHead = 'b'.repeat(40);
const outbound = [];
function github(request) {
  const u = new URL(request.url);
  outbound.push(u.href);
  const json = (v) => Response.json(v);
  if (u.host === 'raw.githubusercontent.com') {
    if (u.pathname.startsWith('/douphealth/amazon-optimization/' + lockHead + '/locks/gearuptofit.com/'))
      return json({
        url: 'https://gearuptofit.com/lock-check/',
        fence: 2,
        holders: [{ engine: 'ace', scopes: ['product_boxes'], expires: isoAt(T + 600) }],
      });
    return new Response('missing', { status: 404 });
  }
  if (u.searchParams.get('sha') === 'ace-locks')
    return json([
      {
        sha: lockHead,
        author: { login: 'github-actions[bot]' },
        commit: { committer: { date: isoAt(T - 30) }, message: 'lock https://gearuptofit.com/lock-check/ fence 2' },
      },
    ]);
  if (u.pathname.endsWith('/commits')) return json([{ sha: head, commit: { committer: { date: isoAt(T) } } }]);
  if (u.pathname.endsWith('/daily-boxes.yml/runs'))
    return json({
      total_count: 1,
      workflow_runs: [
        { id: 77, status: 'in_progress', event: 'schedule', run_started_at: isoAt(T - 90), created_at: isoAt(T - 90), updated_at: isoAt(T - 5) },
      ],
    });
  // One failing unregistered workflow whose reason comes from GitHub's job annotations.
  if (u.pathname.endsWith('/coord-publish.yml/runs'))
    return json({
      total_count: 1,
      workflow_runs: [
        { id: 88, status: 'completed', conclusion: 'failure', event: 'schedule', head_sha: head, updated_at: isoAt(T - 60) },
      ],
    });
  if (u.pathname.endsWith('/actions/runs/88/jobs')) return json({ jobs: [{ id: 99, conclusion: 'failure' }] });
  if (u.pathname.endsWith('/check-runs/99/annotations'))
    return json([
      { annotation_level: 'failure', message: 'Process completed with exit code 1.' },
      { annotation_level: 'warning', message: 'Add the repository secrets DASHBOARD_URL and ENGINE_TOKEN.' },
    ]);
  // One open ACE alert for the Inbox; the other engines have none.
  if (u.pathname.endsWith('/issues'))
    return json(
      u.pathname.includes('/amazon-optimization/')
        ? [
            {
              number: 38,
              title: 'gearuptofit.com: 1 page(s) did worse after an edit',
              labels: [{ name: 'ace-alert' }],
              body: '**Warning** · since today\n\n1 page(s) on gearuptofit.com did worse.\n\n- https://gearuptofit.com/a/ (today)\n',
              created_at: isoAt(T - 600),
              updated_at: isoAt(T - 60),
            },
          ]
        : [],
    );
  if (u.pathname.endsWith('/runs')) return json({ total_count: 0, workflow_runs: [] });
  if (u.pathname.endsWith('/workflows'))
    return json({
      workflows: [{ id: 5, name: 'Publish coordination claims', path: '.github/workflows/coord-publish.yml', state: 'active' }],
    });
  if (u.pathname.endsWith('/pulls')) return json([]);
  return new Response('missing', { status: 404 });
}
const mf = new Miniflare(
  convertV4MiniflareOptions({
    workers: [
      {
        name: 'wcc',
        modules: true,
        script: bundle.outputFiles[0].text,
        compatibilityDate: '2025-11-05',
        d1Databases: ['DB'],
        outboundService: github,
        bindings: {
          WCC_ORIGIN: origin,
          WCC_ADMIN_KEY: key,
          GITHUB_READ_TOKEN: 'read-' + crypto.randomUUID(),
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
async function call(path, body, engine, have) {
  const headers = {
    'Content-Type': 'application/json',
    ...(engine
      ? { 'X-WCC-Engine': engine, Authorization: 'Bearer ' + keys[engine] }
      : { Origin: origin, 'x-wcc-request': 'owner', Cookie: cookie, ...(have ? { 'X-WCC-Have': have } : {}) }),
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
  // Several first page reads at once: each may run the one-time read-saving step; all agree on one version.
  const first = await Promise.all(Array.from({ length: 5 }, () => call('state')));
  assert.ok(first.every((s) => s.engines.length === 6 && s.version && s.version === first[0].version));
  assert.ok((await call('state', null, null, first[0].version)).keep.includes('sources'));
  assert.equal((await call('sync', { key: 'index' })).status, 'updated');
  assert.equal((await call('sync', { key: 'radar' })).status, 'updated');
  assert.equal((await call('sync', { key: 'inbox' })).status, 'updated');
  const synced = await call('state');
  assert.equal(synced.sources.index.value.head, head);
  const coord = synced.sources.index.value.flows.find((f) => f.file === 'coord-publish.yml');
  assert.equal(coord.health, 'failing');
  assert.deepEqual(coord.reasons, ['Add the repository secrets DASHBOARD_URL and ENGINE_TOKEN.']);
  assert.deepEqual(
    synced.sources.inbox.value.issues.map((x) => [x.engine, x.number, x.level, x.remedy, x.pages]),
    [['ace', 38, 'warn', 'undo-change', ['https://gearuptofit.com/a/']]],
  );
  const radar = synced.sources.radar.value;
  assert.equal(synced.sources.radar.problem, null);
  assert.deepEqual(radar.locks.live.map((l) => [l.engine, l.url]), [['ace', 'https://gearuptofit.com/lock-check/']]);
  assert.deepEqual(radar.writers.find((w) => w.file === 'daily-boxes.yml').active.map((a) => a.id), [77]);
  // Before the fix workerd threw on every GitHub request, so no sync could reach 'updated'.
  assert.ok(outbound.length >= 10);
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
  const held = await call('state', null, null, state.version);
  assert.deepEqual([held.gates.map((g) => g.name), held.history.map((h) => h.action)], [['all'], ['hold']]);
  assert.ok(held.keep.includes('sources') && held.keep.includes('ops'));
  assert.equal(
    (await call('coordinate', { ...winner.body, requestId: crypto.randomUUID() }, winner.engine)).status,
    423,
  );
  console.log(
    'PASS workerd + D1: login, state, GitHub engine + conflict-radar + inbox sync (' +
      outbound.length +
      ' outbound reads), 10 claim race (1 winner/9 holds), 5 begin race (1 authorized), revision, read-back, owner gate and audit.',
  );
}
try {
  await check();
} finally {
  await mf.dispose();
}
