import test from 'node:test';
import assert from 'node:assert/strict';
import { coordReport, engineData, health } from '../src/sources.js';
import { byId } from '../src/registry.js';

const T = 1_800_000_000,
  at = (s) => new Date(s * 1000).toISOString(),
  head = 'c'.repeat(40);
const run = (id, conclusion, ago = 600, status = 'completed') => ({
  id,
  status,
  conclusion,
  event: 'schedule',
  head_sha: head,
  updated_at: at(T - ago),
});

test('workflow health separates live failures from history, skips and disabled schedules', () => {
  const last = (state, ago = 600) => ({ state, date: at(T - ago) });
  assert.equal(health('active', last('failure'), T), 'failing');
  assert.equal(health('active', last('startup_failure'), T), 'failing');
  assert.equal(health('active', last('failure', 40 * 86400), T), 'dormant');
  assert.equal(health('active', last('waiting'), T), 'running');
  assert.equal(health('active', last('skipped'), T), 'idle');
  assert.equal(health('active', last('success'), T), 'ok');
  assert.equal(health('disabled_inactivity', last('failure'), T), 'disabled');
  assert.equal(health('active', null, T), 'none');
  assert.equal(health(null, last('success'), T), 'ok');
});

function stub(t, workflows, runs) {
  const seen = [];
  t.mock.method(globalThis, 'fetch', async (url) => {
    const u = new URL(url);
    seen.push(u.pathname);
    if (u.host === 'raw.githubusercontent.com') return new Response('missing', { status: 404 });
    if (u.pathname.endsWith('/commits')) return Response.json([{ sha: head, commit: { committer: { date: at(T) } } }]);
    if (u.pathname.endsWith('/actions/workflows'))
      return Response.json({
        workflows: workflows.map((file, i) => ({ id: i + 1, name: 'Flow ' + file, path: '.github/workflows/' + file, state: 'active' })),
      });
    const m = /\/actions\/workflows\/([\w.-]+)\/runs$/.exec(u.pathname);
    if (m) {
      assert.equal(u.searchParams.get('branch'), 'main');
      return Response.json({ workflow_runs: runs[m[1]] ? [runs[m[1]]] : [] });
    }
    const job = /\/actions\/runs\/(\d+)\/jobs$/.exec(u.pathname);
    if (job) return Response.json({ jobs: [{ id: 1000 + Number(job[1]), conclusion: 'failure' }] });
    if (/\/check-runs\/\d+\/annotations$/.test(u.pathname))
      return Response.json([
        { annotation_level: 'failure', message: 'Process completed with exit code 1.' },
        { annotation_level: 'warning', message: 'Add the repository secret ENGINE_TOKEN.' },
        { annotation_level: 'failure', message: 'Coordination incomplete.' },
      ]);
    if (u.pathname.endsWith('/pulls')) return Response.json([]);
    return new Response('missing', { status: 404 });
  });
  return seen;
}

test('with a read token every workflow on main is checked and failures carry GitHub’s reason', async (t) => {
  const extra = ['a.yml', 'b.yml', 'c.yml', 'd.yml'];
  const seen = stub(t, ['ci.yml', 'hosted-runner.yml', ...extra], {
    'ci.yml': run(1, 'success'),
    'hosted-runner.yml': run(2, 'skipped'),
    'a.yml': run(3, 'failure'),
    'b.yml': run(4, 'failure'),
    'c.yml': run(5, 'timed_out'),
    'd.yml': run(6, 'failure'),
  });
  const v = await engineData({ GITHUB_READ_TOKEN: 'read' }, byId.index, T);
  assert.equal(v.discovered, true);
  assert.equal(v.ci.state, 'success');
  assert.deepEqual(v.jobs.map((j) => [j.file, j.state, j.last.state]), [['hosted-runner.yml', 'active', 'skipped']]);
  const by = Object.fromEntries(v.flows.map((f) => [f.file, f]));
  assert.equal(by['hosted-runner.yml'].health, 'idle');
  assert.equal(by['a.yml'].registered, false);
  assert.equal(by['a.yml'].name, 'Flow a.yml');
  // Failure-level notes first, the generic exit code dropped, at most two.
  assert.deepEqual(by['a.yml'].reasons, ['Coordination incomplete.', 'Add the repository secret ENGINE_TOKEN.']);
  // Reason lookups are capped at three failing workflows per engine.
  assert.equal(v.flows.filter((f) => f.health === 'failing').length, 4);
  assert.equal(v.flows.filter((f) => f.reasons).length, 3);
  assert.equal(seen.filter((p) => p.endsWith('/annotations')).length, 3);
});

test('without a read token only registered workflows are read', async (t) => {
  const seen = stub(t, ['ci.yml', 'hosted-runner.yml', 'coord-publish.yml'], {
    'ci.yml': run(1, 'failure'),
    'coord-publish.yml': run(9, 'failure'),
  });
  const v = await engineData({}, byId.index, T);
  assert.equal(v.discovered, false);
  assert.deepEqual(v.flows.map((f) => f.file), ['ci.yml', 'hosted-runner.yml']);
  assert.equal(v.flows[0].health, 'failing');
  assert.equal(v.flows[1].health, 'none');
  assert.ok(!seen.some((p) => p.includes('coord-publish')));
});

test('AEO’s coordination report keeps only its verdicts on locks and Index Engine claims', () => {
  assert.equal(coordReport(null), null);
  assert.deepEqual(
    coordReport({
      checked: '2026-12-17',
      secrets_in_this_run: ['AEO_BYPASS_TOKEN'],
      shared_locks: {
        mode: 'observe',
        configured: false,
        writes: 322,
        locked_writes: 0,
        ready: false,
        gaps: ['AEO_LOCKS_URL is not set', 'b', 'c', 'd'],
      },
      index_engine: {
        'gearuptofit.com': 'Index Engine claims: published (updated 2026-12-17); doing on this site: nothing',
        'frenchyfab.com': 'Index Engine claims: not published',
        'evil.example': 'Index Engine claims: published',
        'mysticaldigits.com': 42,
      },
    }),
    {
      checked: '2026-12-17',
      locks: { mode: 'observe', configured: false, ready: false, writes: 322, locked: 0, gaps: ['AEO_LOCKS_URL is not set', 'b', 'c'] },
      claims: { sites: 2, published: 1, note: 'Index Engine claims: not published' },
    },
  );
  const odd = coordReport({ checked: '<b>', shared_locks: { mode: 'weird', ready: 'yes' }, index_engine: [] });
  assert.equal(odd.checked, null);
  assert.equal(odd.locks.mode, null);
  assert.equal(odd.locks.ready, false);
  assert.equal(odd.claims, null);
});

test('a failure without a failure-level note names the failed step and drops runner noise', async (t) => {
  t.mock.method(globalThis, 'fetch', async (url) => {
    const u = new URL(url);
    if (u.host === 'raw.githubusercontent.com') return new Response('missing', { status: 404 });
    if (u.pathname.endsWith('/commits')) return Response.json([{ sha: head, commit: { committer: { date: at(T) } } }]);
    if (u.pathname.endsWith('/actions/workflows'))
      return Response.json({ workflows: [{ id: 1, name: 'Guard', path: '.github/workflows/ci.yml', state: 'active' }] });
    if (/\/actions\/workflows\/[\w.-]+\/runs$/.test(u.pathname)) return Response.json({ workflow_runs: [run(7, 'failure')] });
    if (/\/actions\/runs\/7\/jobs$/.test(u.pathname))
      return Response.json({
        jobs: [
          {
            id: 70,
            conclusion: 'failure',
            steps: [
              { name: 'Check out', conclusion: 'success' },
              { name: 'Remove\u0007 expiring content', conclusion: 'failure' },
              { name: 'Report', conclusion: 'skipped' },
            ],
          },
        ],
      });
    if (u.pathname.endsWith('/check-runs/70/annotations'))
      return Response.json([
        { annotation_level: 'failure', message: 'Process completed with exit code 1.' },
        { annotation_level: 'warning', message: 'Node.js 20 is deprecated. The following actions target Node.js 20' },
        { annotation_level: 'warning', message: 'Sweep stopped early.' },
      ]);
    if (u.pathname.endsWith('/pulls')) return Response.json([]);
    return new Response('missing', { status: 404 });
  });
  const v = await engineData({ GITHUB_READ_TOKEN: 'read' }, byId.index, T);
  assert.deepEqual(v.flows.find((f) => f.file === 'ci.yml').reasons, [
    'Failed step: Remove  expiring content',
    'Sweep stopped early.',
  ]);
});
