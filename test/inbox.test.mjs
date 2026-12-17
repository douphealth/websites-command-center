import test from 'node:test';
import assert from 'node:assert/strict';
import { localD1 } from '../scripts/local-d1.mjs';
import { ready } from '../src/store.js';
import { preview, execute } from '../src/commands.js';
import { issueItem, drafts } from '../src/inbox.js';
import { id } from '../src/registry.js';

const actor = 'owner-session';
const env = { WCC_ENABLE_ACTIONS: 'yes', GITHUB_READ_TOKEN: 'read-' + id(), WCC_ACTIONS_TOKEN: 'act-' + id() };

test('engine alerts become inbox items with site, level, fix, pages and the engine’s own remedy', () => {
  const ace = issueItem('ace', {
    number: 38,
    title: 'mysticaldigits.com: 2 page(s) did worse after an edit',
    labels: [{ name: 'ace-alert' }],
    body:
      '<!-- ace-alert-key: worse:mysticaldigits.com -->\n**Warning** · since 2026-12-15\n\n2 page(s) on mysticaldigits.com did worse.\n\n' +
      '- https://mysticaldigits.com/a-page/ (2026-12-10)\n- https://evil.test/x/\n- https://www.mysticaldigits.com/b/?utm_source=x\n',
    created_at: '2026-12-15T00:00:00Z',
    updated_at: '2026-12-16T00:00:00Z',
  });
  assert.equal(ace.kind, 'alert');
  assert.equal(ace.level, 'warn');
  assert.equal(ace.site, 'mysticaldigits.com');
  assert.equal(ace.remedy, 'undo-change');
  assert.equal(ace.summary, '2 page(s) on mysticaldigits.com did worse.');
  // Only pages on the alert's own site are kept, exactly as ACE wrote them (its actions match them).
  assert.deepEqual(ace.pages, ['https://mysticaldigits.com/a-page/', 'https://www.mysticaldigits.com/b/']);
  const lf = issueItem('links', {
    number: 107,
    title: 'LinkForge: site_failing',
    labels: [{ name: 'linkforge-alert' }],
    body: '**tenderatlas.shop: 14 of 332 URLs answered HTTP 503.**\n\n**Fix:** Fix the site itself first.\n\n<!-- linkforge-alert {"level":"action"} -->',
  });
  assert.deepEqual([lf.level, lf.site, lf.fix], ['act', 'tenderatlas.shop', 'Fix the site itself first.']);
  const wide = issueItem('ace', {
    number: 39,
    title: 'Revenue not measured: no Associates reports imported (9 sites)',
    labels: [{ name: 'ace-alert' }],
    body: '**Warning** · since x\n\nNo export for gearuptofit.com, frenchyfab.com or mysticaldigits.com.',
  });
  assert.equal(wide.site, null, 'a portfolio-wide alert is not pinned to one site');
});

test('AEO drafts are parsed by number with their preview links', () => {
  const d = drafts(
    '**2 drafts wait for you** (2026-12-17).\n\n**1.** frenchyfab.com · `/a/` · Claim removals\n   - id `r-frenchyfab-1-20261210` · 1 remove\n   - why: Unverifiable claim.\n   - before/after: https://aeo-optimization.pages.dev/previews/x.html\n' +
      '**2.** unknown.example · `/b/` · Refresh\n',
  );
  assert.equal(d.count, 2);
  assert.deepEqual(d.items, [
    {
      n: 1,
      site: 'frenchyfab.com',
      path: '/a/',
      kind: 'Claim removals',
      id: 'r-frenchyfab-1-20261210',
      why: 'Unverifiable claim.',
      preview: 'https://aeo-optimization.pages.dev/previews/x.html',
    },
  ]);
});

async function fixture(t, model) {
  const db = localD1();
  await ready(db);
  t.after(() => db.close());
  const writes = [];
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    const u = new URL(url);
    if (init.method !== 'GET') {
      assert.equal(init.headers.Authorization, 'Bearer ' + env.WCC_ACTIONS_TOKEN);
      writes.push([u.pathname, JSON.parse(init.body)]);
      return u.pathname.endsWith('/comments') ? Response.json({ id: 99 }, { status: 201 }) : new Response(null, { status: 204 });
    }
    assert.equal(init.headers.Authorization, 'Bearer ' + env.GITHUB_READ_TOKEN);
    const issue = /\/issues\/(\d+)$/.exec(u.pathname);
    if (issue) return Response.json(model.issues[issue[1]] || {}, { status: model.issues[issue[1]] ? 200 : 404 });
    if (u.pathname.endsWith('/actions/workflows/control.yml'))
      return Response.json({ id: 31, path: '.github/workflows/control.yml', state: 'active' });
    if (u.pathname.endsWith('/runs'))
      return Response.json({
        workflow_runs:
          model.aeoBusy && u.pathname.includes('aeo-autopilot')
            ? [{ id: 5, status: 'in_progress', event: 'schedule', run_started_at: new Date().toISOString(), updated_at: new Date().toISOString() }]
            : [],
      });
    return new Response('missing', { status: 404 });
  });
  return { db, writes };
}
const status = (n) => (e) => e.status === n;

test('AEO decisions post only allowlisted one-line commands on the right open issue', async (t) => {
  const model = {
    issues: {
      42: {
        number: 42,
        state: 'open',
        labels: [{ name: 'aeo-drafts' }],
        updated_at: '2026-12-17T10:00:00Z',
        body:
          '**3 drafts wait for you** (2026-12-17).\n\n' +
          [1, 2, 3].map((n) => '**' + n + '.** frenchyfab.com · `/p' + n + '/` · Refresh\n   - id `r-frenchyfab-' + n + '-20261210`\n').join(''),
      },
      7: { number: 7, state: 'open', labels: [{ name: 'aeo-inbox' }], updated_at: '2026-12-16T10:00:00Z' },
      8: { number: 8, state: 'closed', labels: [] },
    },
  };
  const { db, writes } = await fixture(t, model);
  const ask = (issue, command) => preview(db, env, actor, { engine: 'aeo', action: 'comment', issue, command });
  for (const bad of ['/approve r-x\nfact-checked', 'approve-all', '/approve-all please', '/pause example.com', '/merge 3', '/approve 1;rm'])
    await assert.rejects(ask(42, bad), status(403));
  await assert.rejects(ask(7, '/approve-all'), status(409));
  await assert.rejects(ask(8, '/done 3'), status(409));
  await assert.rejects(preview(db, env, actor, { engine: 'ace', action: 'comment', issue: 42, command: '/approve-all' }), status(403));
  // A number missing from the live list is refused; the confirmation names the live drafts.
  await assert.rejects(ask(42, '/approve 4'), status(409));
  assert.deepEqual((await ask(42, '/approve 3,1')).plan.drafts.map((d) => d.id), ['r-frenchyfab-3-20261210', 'r-frenchyfab-1-20261210']);
  assert.equal((await ask(42, '/approve-all')).confirm, 'APPROVE-ALL aeo');
  // Several decisions in a row are independent.
  for (const command of ['/approve 1,3', '/reject 2']) {
    const p = await ask(42, command);
    assert.equal(p.confirm, command.startsWith('/approve') ? 'APPROVE aeo' : 'REJECT aeo');
    assert.equal((await execute(db, env, actor, { ticket: p.ticket, confirm: p.confirm })).state, 'accepted');
  }
  const pause = await ask(7, '/pause mysticaldigits.com');
  await execute(db, env, actor, { ticket: pause.ticket, confirm: pause.confirm });
  assert.deepEqual(writes, [
    ['/repos/douphealth/aeo-optimization/issues/42/comments', { body: '/approve 1,3' }],
    ['/repos/douphealth/aeo-optimization/issues/42/comments', { body: '/reject 2' }],
    ['/repos/douphealth/aeo-optimization/issues/7/comments', { body: '/pause mysticaldigits.com' }],
  ]);
});

test('ACE page actions run control.yml with fixed inputs, only for core-site pages and never beside AEO', async (t) => {
  const model = { issues: {} };
  const { db, writes } = await fixture(t, model);
  const ask = (op, url) => preview(db, env, actor, { engine: 'ace', action: 'control', op, url });
  for (const op of ['remove-box', 'purge-page', 'run-weekly', 'toString']) await assert.rejects(ask(op, 'https://mysticaldigits.com/a/'), status(403));
  await assert.rejects(ask('undo-change', 'https://evil.test/a/'), status(400));
  await assert.rejects(ask('undo-change', 'https://tenderatlas.shop/a/'), status(400));
  await assert.rejects(ask('undo-change', 'https://mysticaldigits.com/a/?p=1'), status(400));
  model.aeoBusy = true;
  await assert.rejects(ask('undo-change', 'https://mysticaldigits.com/a/'), status(409));
  model.aeoBusy = false;
  const p = await ask('undo-change', 'https://www.mysticaldigits.com/a/');
  assert.equal(p.plan.url, 'https://www.mysticaldigits.com/a/');
  assert.equal(p.confirm, 'UNDO-CHANGE ace');
  assert.equal((await execute(db, env, actor, { ticket: p.ticket, confirm: p.confirm })).state, 'accepted');
  assert.equal(writes.length, 1);
  const [path, body] = writes[0];
  assert.equal(path, '/repos/douphealth/amazon-optimization/actions/workflows/31/dispatches');
  assert.deepEqual(body, {
    ref: 'main',
    inputs: { action: 'undo-change', url: 'https://www.mysticaldigits.com/a/', request_id: p.ticket, requested_by: 'dashboard' },
  });
  await assert.rejects(execute(db, env, actor, { ticket: p.ticket, confirm: p.confirm }), status(409));
});
