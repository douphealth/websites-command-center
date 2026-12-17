// Synthetic private rehearsal data. Never imported by the Pages app or written to dist.
import { ALL, CORE, SITES, WRITERS, now } from '../src/registry.js';
import { ready, run } from '../src/store.js';
import { summary, dateAt } from '../src/signals.js';
import { issueItem } from '../src/inbox.js';
export async function seed(db, t = now()) {
  await ready(db);
  const end = dateAt(new Date(t * 1000).toISOString(), -2),
    start = dateAt(end, -27),
    stamp = new Date((t - 600) * 1000).toISOString();
  const save = (k, value) =>
    run(db, 'INSERT INTO source(k,stamp,body) VALUES(?,?,?)', k, t, JSON.stringify(value));
  const ref = 'd'.repeat(40);
  for (const e of ALL) {
    const report =
      e.id === 'links'
        ? {
            stamp,
            published: 23,
            lost: 3,
            ready: 5,
            sites: Object.fromEntries(
              SITES.map((s, i) => [
                s,
                { fresh: 18 - (i % 7), known: 82 + i, live: i % 3, lost: i % 7 === 0 ? 1 : 0, eligible: 12 },
              ]),
            ),
          }
        : e.id === 'ace'
          ? { stamp, breaker: false, revenue: {} }
          : e.id === 'aeo'
            ? { stamp, label: 'ok', n: 63 }
            : null;
    const ci = {
      id: 1,
      state: e.id === 'hermes' ? 'failure' : 'success',
      head: ref,
      date: stamp,
      event: 'push',
      attempt: 1,
    };
    await save(e.id, {
      head: ref,
      committed: stamp,
      ci,
      report,
      // Synthetic AEO coordination report: locks configured in observe, Index Engine claims missing on 2 sites.
      ...(e.id === 'aeo'
        ? {
            coord: {
              checked: stamp.slice(0, 10),
              locks: { mode: 'observe', configured: true, ready: false, writes: 40, locked: 12, gaps: ['Synthetic: 12 of 20 writes took a lock token in 14 days'] },
              claims: { sites: 9, published: 7, note: 'Index Engine claims: not published' },
            },
          }
        : {}),
      jobs: e.jobs.map((file) => ({ file, state: 'active', last: ci })),
      // Synthetic workflow health: one failing CI and one failing unregistered scheduler with its reason.
      flows: [
        {
          file: e.ci,
          name: 'CI',
          state: 'active',
          registered: true,
          last: ci,
          health: ci.state === 'failure' ? 'failing' : 'ok',
          ...(ci.state === 'failure' ? { reasons: ['Synthetic: 2 tests failed in the smoke suite.'] } : {}),
        },
        ...e.jobs.map((file) => ({ file, name: file, state: 'active', registered: true, last: ci, health: 'ok' })),
        ...(e.id === 'index'
          ? [
              {
                file: 'coord-publish.yml',
                name: 'Publish coordination claims',
                state: 'active',
                registered: false,
                last: { ...ci, id: 2, state: 'failure', event: 'schedule' },
                health: 'failing',
                reasons: ['Synthetic: add the repository secrets DASHBOARD_URL and ENGINE_TOKEN.'],
              },
            ]
          : []),
      ],
      discovered: true,
      pulls: [],
    });
  }
  // Synthetic engine issues, parsed by the same reader as the live ones.
  const iso = new Date((t - 3600) * 1000).toISOString();
  await save('inbox', {
    checked: t,
    unread: [],
    issues: [
      issueItem('aeo', {
        number: 4242,
        title: 'AEO drafts (demo)',
        labels: [{ name: 'aeo-drafts' }],
        updated_at: iso,
        body:
          '**2 drafts wait for you** (demo).\n\n' +
          ['/demo-guide/', '/demo-review/']
            .map((p, i) => '**' + (i + 1) + '.** ' + CORE[0] + ' · `' + p + '` · Refresh\n   - id `r-demo-' + (i + 1) + '-20261201`\n   - why: Synthetic demonstration draft.\n')
            .join(''),
      }),
      issueItem('ace', {
        number: 4343,
        title: CORE[0] + ': 1 page(s) did worse after an edit',
        labels: [{ name: 'ace-alert' }],
        updated_at: iso,
        body: '**Warning** · since demo\n\n1 page(s) on ' + CORE[0] + ' did worse after an engine edit (demo).\n\n- https://' + CORE[0] + '/demo-guide/ (demo)\n',
      }),
      issueItem('links', {
        number: 4444,
        title: 'LinkForge: site_failing (demo)',
        labels: [{ name: 'linkforge-alert' }],
        updated_at: iso,
        body: '**' + CORE[1] + ': 3 of 90 URLs answered HTTP 503 (demo).**\n\n**Fix:** Fix the site itself first.\n\n<!-- linkforge-alert {"level":"action"} -->',
      }),
    ],
  });
  // Synthetic conflict evidence: one unguarded AEO/ACE overlap and one live ACE page lock.
  await save('radar', {
    checked: t,
    window: 3 * 86400,
    writers: WRITERS.map((w, i) => ({
      engine: w.engine,
      file: w.file,
      ok: true,
      total: 6,
      since: t - 3 * 86400,
      ran: w.file === 'hosted-runner.yml' ? 0 : 6 - i,
      active: w.file === 'daily-boxes.yml' ? [{ id: 9002, state: 'in_progress', start: t - 240, event: 'schedule' }] : [],
      last: null,
    })),
    overlaps: [
      {
        a: { engine: 'aeo', file: 'aeo-autopilot.yml', id: 9001, state: 'success' },
        b: { engine: 'ace', file: 'daily-boxes.yml', id: 9000, state: 'success' },
        start: t - 30 * 3600,
        seconds: 610,
        live: false,
        guarded: 'no',
      },
    ],
    locks: {
      head: ref,
      changes: 100,
      last: t - 200,
      day: 38,
      ace: 100,
      other: 0,
      actors: [{ name: 'github-actions[bot]', n: 100 }],
      live: [
        {
          url: 'https://' + CORE[0] + '/demo-guide/',
          engine: 'ace',
          scopes: ['product_boxes'],
          expires: t + 1500,
        },
      ],
    },
  });
  for (const [i, site] of CORE.entries()) {
    const url = 'https://' + site + '/demo-guide/',
      thin = i % 4 === 0;
    const daily =
      'date,clicks,impressions,position\n' +
      Array.from({ length: 56 }, (_, n) => {
        const n1 = Math.round(
          85 + 1.5 * n + Math.sin(n * 0.8) * 32 + Math.cos(i * 0.5 + n * 0.4) * 14 + i * 6,
        );
        return [
          dateAt(end, n - 55),
          Math.max(1, Math.floor((n1 + i * 3) / 25 + Math.cos(n * 0.65))),
          n1,
          (19 - i - n / 11).toFixed(2),
        ].join(',');
      }).join('\n');
    const data = {
      queries: 'page,query,clicks,impressions,position\n' + url + ',demonstration query,2,83,8.4',
      meta: { gsc: { start, end, property: 'sc-domain:' + site } },
      daily,
      pages: 'page,clicks,impressions,position\n' + url + ',2,530,7.53',
      index: {
        inspected: end,
        source: 'synthetic',
        total: 120 + i * 4,
        indexed: thin ? 18 : 93,
        counts: { unknown: 4, crawled: 8 },
        pages: [{ url, bucket: thin ? 'unknown' : 'indexed', inspected: end }],
      },
      geo: {
        site,
        updated: end,
        sources: { ga4: { status: 'ok', stale: false, start, end } },
        ai_visibility: { period: { start, end }, sessions: i === 5 ? 0 : i + 3 },
      },
      overlap: {
        domain: site,
        day: end,
        siblings: {},
        overlaps: {
          window_days: 7,
          inspected_by_both_7d: i + 1,
          posts_edited_by_both_3d: i === 0 ? 2 : 0,
          submitted_by_both: 0,
        },
      },
    };
    await save(site, { ...summary(data, site, t), ref });
  }
}
