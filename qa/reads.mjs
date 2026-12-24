// How many D1 rows does one day cost? Real workerd + D1 (its own meta.rows_read), synthetic data, no network.
//   node reads.mjs                         this tree, three table sizes, one simulated UTC day each
//   node reads.mjs --base <older tree>     the same day on both trees, then the same requests to both with every
//                                          answer compared
//   --json                                 raw numbers, --only quiet|month|year, --hours N (page visible, default 18)
import assert from 'node:assert/strict';
import { Miniflare, convertV4MiniflareOptions } from 'miniflare';
import { build } from 'esbuild';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const arg = (name) => {
  const i = process.argv.indexOf('--' + name);
  return i < 0 ? null : process.argv[i + 1];
};
const HERE = resolve(import.meta.dirname, '..'),
  BASE = arg('base') && resolve(arg('base')),
  HOURS = Number(arg('hours') || 18),
  JSON_OUT = process.argv.includes('--json');
const ORIGIN = 'https://wcc.test',
  KEY = 'synthetic-owner-key-'.padEnd(40, 'k'),
  ENGINES = ['index', 'aeo', 'ace', 'links', 'growth', 'hermes'],
  SITE = 'gearuptofit.com',
  KEYS = Object.fromEntries(ENGINES.map((e) => [e, ('synthetic-runner-' + e).padEnd(40, 'r')]));
const DAY0 = Date.UTC(2026, 11, 24) / 1000;

// Table sizes. "quiet" is the documented state of the hub: no runner installed, a few owner decisions.
// The other two assume enrolled runners at 170 reservations a day, after one month and after a year
// (history is pruned at 180 days, operations never).
const SIZES = {
  quiet: { ops: 0, history: 400, tasks: 40, commands: 20, tickets: 30, reservations: 0, heartbeats: 0 },
  month: { ops: 5000, history: 15000, tasks: 150, commands: 60, tickets: 60, reservations: 170, heartbeats: 96 },
  year: { ops: 60000, history: 92000, tasks: 1200, commands: 200, tickets: 200, reservations: 170, heartbeats: 96 },
};

async function server(root) {
  const bundle = await build({
    stdin: {
      contents: `
import { handle } from './src/api.js';
const meter = {};
let label = '';
const note = (sql, r) => {
  const k = label + '|' + sql, m = (meter[k] ||= { calls: 0, read: 0, written: 0 });
  m.calls++; m.read += r.meta.rows_read || 0; m.written += r.meta.rows_written || 0;
  return r;
};
const wrap = (db) => {
  const st = (sql, raw) => ({
    raw, sql,
    bind: (...a) => st(sql, raw.bind(...a)),
    async first(f) { const x = note(sql, await raw.all()).results[0] ?? null; return f ? (x?.[f] ?? null) : x; },
    async all() { return note(sql, await raw.all()); },
    async run() { return note(sql, await raw.run()); },
  });
  return {
    prepare: (s) => st(s, db.prepare(s)),
    async batch(list) {
      const rs = await db.batch(list.map((x) => x.raw));
      rs.forEach((r, i) => note(list[i].sql, r));
      return rs;
    },
  };
};
let clock = 0;
Date.now = () => clock * 1000;
const iso = (s) => new Date(s * 1000).toISOString();
globalThis.fetch = async (url) => {
  const u = new URL(url), p = u.pathname;
  if (u.host === 'raw.githubusercontent.com') {
    const site = /data\\/geo\\/(.+)\\.json$/.exec(p)?.[1];
    return site ? Response.json({ site, updated: iso(clock).slice(0, 10) }) : new Response('missing', { status: 404 });
  }
  if (p.endsWith('/commits')) return Response.json([{ sha: 'a'.repeat(40), commit: { committer: { date: iso(clock) } } }]);
  if (p.endsWith('/runs')) return Response.json({ total_count: 0, workflow_runs: [] });
  if (p.endsWith('/workflows')) return Response.json({ workflows: [] });
  return Response.json([]);
};
export default {
  async fetch(request, env) {
    if (new URL(request.url).pathname === '/meter') {
      const out = structuredClone(meter);
      for (const k in meter) delete meter[k];
      return Response.json(out);
    }
    clock = Number(request.headers.get('x-clock'));
    label = request.headers.get('x-label');
    return handle(request, { ...env, DB: wrap(env.DB) });
  },
};`,
      resolveDir: root,
    },
    format: 'esm',
    bundle: true,
    write: false,
  });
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
            WCC_ORIGIN: ORIGIN,
            WCC_ADMIN_KEY: KEY,
            GITHUB_READ_TOKEN: 'synthetic-read-token'.padEnd(40, 't'),
            WCC_RUNNER_KEYS: JSON.stringify(KEYS),
            WCC_ENROLLMENT: JSON.stringify({ aeo: { [SITE]: ['content'] }, ace: { [SITE]: ['product_boxes'] } }),
          },
        },
      ],
    }),
  );
  let cookie = '';
  const db = await mf.getD1Database('DB');
  return {
    root,
    db,
    stop: () => mf.dispose(),
    meter: async () => (await mf.dispatchFetch(ORIGIN + '/meter')).json(),
    async call(t, label, path, body, { engine, headers = {} } = {}) {
      const r = await mf.dispatchFetch(ORIGIN + '/api/' + path, {
        method: body ? 'POST' : 'GET',
        headers: {
          'Content-Type': 'application/json',
          'x-clock': String(t),
          'x-label': label,
          ...(engine
            ? { 'X-WCC-Engine': engine, Authorization: 'Bearer ' + KEYS[engine] }
            : { Origin: ORIGIN, 'x-wcc-request': 'owner', Cookie: cookie }),
          ...headers,
        },
        body: body ? JSON.stringify(body) : undefined,
      });
      if (r.headers.has('set-cookie')) cookie = r.headers.get('set-cookie').split(';')[0];
      return { status: r.status, body: await r.json() };
    },
  };
}

// The database as an earlier deployment left it: first schema, no read-saving step yet.
async function seed(db, ddl, size, t) {
  await db.batch(ddl.map((s) => db.prepare(s)));
  const n = 'WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i+1 FROM n WHERE i<?1) ';
  const put = (count, sql, ...a) => count && db.prepare(n + sql).bind(count, ...a).run();
  await put(
    size.ops,
    `INSERT INTO ops(req,resource,domain,url,engine,scope,revision,phase,started,updated,lease_until,proof)
     SELECT 'req-'||i, ?2||':wp:'||(i%900), ?2, 'https://'||?2||'/p-'||(i%900), CASE i%2 WHEN 0 THEN 'aeo' ELSE 'ace' END,
       CASE i%2 WHEN 0 THEN 'content' ELSE 'product_boxes' END, printf('%064d',i),
       CASE WHEN i%50=0 THEN 'aborted' WHEN i%97=0 THEN 'expired' ELSE 'verified' END,
       ?3-(?1-i)*508-60, ?3-(?1-i)*508, ?3-(?1-i)*508+60, NULL FROM n`,
    SITE,
    t - 600,
  );
  await put(
    size.history,
    "INSERT INTO history(stamp,actor,action,target,detail) SELECT ?2-(?1-i)*169,'aeo','verified','https://'||?3||'/p-'||(i%900),'content #'||i FROM n",
    t - 600,
    SITE,
  );
  await put(
    size.tasks,
    `INSERT INTO tasks SELECT printf('task-%06d',i), ?3, 'search', 'https://'||?3||'/t-'||i, 'fp-'||i,
       json_object('key','search:https://'||?3||'/t-'||i,'date','2026-11-01','title','Synthetic'),
       CASE WHEN i>?1-6 THEN 'queued' WHEN i%3=0 THEN 'dismissed' ELSE 'completed' END, ?2-(?1-i)*4000, ?2-(?1-i)*3900, 'Synthetic' FROM n`,
    t - 900,
    SITE,
  );
  await put(
    size.commands,
    "INSERT INTO commands SELECT 'aeo/issue/'||i||':/approve 1','ticket-'||i,?2-(?1-i)*9000,'accepted','comment','comment '||i FROM n",
    t - 900,
  );
  await put(size.tickets, "INSERT INTO tickets SELECT 'old-'||i,'actor',?2-i*3000,'{}',1 FROM n", t - 4000);
}

const HEX1 = '1'.repeat(64),
  HEX2 = '2'.repeat(64);
const uuid = (i) => '00000000-0000-4000-8000-' + String(i).padStart(12, '0');
async function reservation(s, t, i) {
  const engine = i % 2 ? 'ace' : 'aeo',
    requestId = uuid(i),
    scope = i % 2 ? 'product_boxes' : 'content',
    url = 'https://' + SITE + '/live-' + (i % 700) + '/',
    go = (label, body, at) => s.call(at, label, 'coordinate', { requestId, ...body }, { engine });
  const r = await go('runner reserve', { action: 'reserve', site: SITE, scope, url, postId: 5000 + (i % 700), revision: HEX1 }, t);
  assert.equal(r.status, 200, JSON.stringify(r.body));
  const fence = r.body.fence;
  assert.equal((await go('runner begin', { action: 'begin', fence, currentRevision: HEX1 }, t + 2)).status, 200);
  assert.equal((await go('runner finish', { action: 'finish', fence, outcome: 'verified', proof: HEX2 }, t + 5)).status, 200);
}

// The page's own rules (public/app.js): what it asks, and when. `view` holds the newer page's helpers when present.
function client(s, view) {
  let base = null,
    data = null,
    asked = 0;
  const ttl = (k) => (['radar', 'inbox'].includes(k) ? 300 : ENGINES.includes(k) ? 900 : 3600);
  const reload = async (t, label = 'page: state') => {
    const headers = view && base?.version ? { 'X-WCC-Have': base.version } : {};
    const r = await s.call(t, label, 'state', null, { headers });
    assert.equal(r.status, 200);
    base = view ? view.applyState(base, r.body) : r.body;
    data = { ...base, sources: { ...base.sources } };
    asked = t;
    return data;
  };
  const sync = async (t, keys) => {
    for (const key of keys) assert.ok((await s.call(t, 'page: sync', 'sync', { key })).body.status, 'sync');
    await reload(t, 'page: state after sync');
  };
  const all = () => [...data.engines.map((e) => e.id), ...data.core, 'radar', 'inbox'];
  const freshen = async (t) => {
    const stale = all().filter((k) => !(data.sources[k]?.stamp > t - ttl(k)) && !(data.sources[k]?.retry > t));
    if (stale.length) await sync(t, stale.length > 6 ? all() : stale);
  };
  return {
    reload,
    state: () => data,
    async tick(t) {
      // The older page asks every minute; the newer one every second minute, and re-reads due sources in between.
      if (!view || t - asked >= view.STATE_EVERY - 5) await reload(t);
      await freshen(t);
    },
  };
}

async function simulateDay(root, ddl, size) {
  const s = await server(root),
    view = await helpers(root),
    from = DAY0 + (24 - HOURS) * 3600;
  try {
    await seed(s.db, ddl, size, from);
    await s.call(from, 'sign in', 'login', { key: KEY });
    const page = client(s, view);
    await page.reload(from);
    let ops = 0;
    for (let t = DAY0; t < DAY0 + 86400; t += 60) {
      const minute = (t - DAY0) / 60;
      if (size.heartbeats && minute % (1440 / size.heartbeats) === 0)
        for (const engine of ENGINES)
          await s.call(t, 'runner heartbeat', 'coordinate', { action: 'heartbeat', version: '1.0', mode: 'observe' }, { engine });
      while (ops < size.reservations * ((minute + 1) / 1440)) await reservation(s, t, ++ops);
      if (t < from) continue;
      if (minute % 300 === 0) {
        const hold = !page.state().gates.length;
        await s.call(t, 'owner decision', 'gate', { name: 'site:frenchyfab.com', hold, memo: 'Synthetic' });
        await page.reload(t);
      }
      await page.tick(t);
    }
    return await s.meter();
  } finally {
    await s.stop();
  }
}
const helpers = async (root) => {
  const v = await import(pathToFileURL(resolve(root, 'public/view.js')).href);
  return v.applyState ? v : null;
};
const total = (m) => Object.values(m).reduce((a, x) => ({ read: a.read + x.read, written: a.written + x.written }), { read: 0, written: 0 });
const byLabel = (m) => {
  const out = {};
  for (const [k, v] of Object.entries(m)) {
    const l = k.slice(0, k.indexOf('|'));
    out[l] = (out[l] || 0) + v.read;
  }
  return out;
};
const bySql = (m) => {
  const out = {};
  for (const [k, v] of Object.entries(m)) {
    const q = k.slice(k.indexOf('|') + 1).replace(/\s+/g, ' ');
    const x = (out[q] ||= { calls: 0, read: 0 });
    x.calls += v.calls;
    x.read += v.read;
  }
  return Object.entries(out).sort((a, b) => b[1].read - a[1].read);
};

// The same requests, in the same order, to both trees on the same seeded rows: every answer must match, and the
// newer page's remembered state must equal the older tree's full answer after each step.
async function compare(ddl, size) {
  const a = await server(BASE),
    b = await server(HERE),
    view = await helpers(HERE);
  let compared = 0;
  try {
    const t0 = DAY0 + 30000;
    for (const s of [a, b]) await seed(s.db, ddl, size, t0);
    const both = async (t, path, body, opt) => {
      const [x, y] = [await a.call(t, 'x', path, body, opt), await b.call(t, 'x', path, body, opt)];
      assert.equal(y.status, x.status, path + ' ' + JSON.stringify([x.body, y.body]).slice(0, 300));
      if (path !== 'preview') assert.deepEqual(y.body, x.body);
      compared++;
      return x;
    };
    await both(t0, 'login', { key: KEY });
    let base = null;
    const look = async (t) => {
      const x = await a.call(t, 'x', 'state'),
        y = await b.call(t, 'x', 'state', null, { headers: base?.version ? { 'X-WCC-Have': base.version } : {} }),
        full = await b.call(t, 'x', 'state');
      base = view.applyState(base, y.body);
      const { version, ...remembered } = base,
        { version: v2, ...whole } = full.body;
      assert.ok(version && v2);
      assert.deepEqual(remembered, x.body);
      assert.deepEqual(whole, x.body);
      compared += 2;
    };
    await look(t0);
    let seedling = 7;
    const rnd = (n) => (seedling = (seedling * 48271) % 2147483647) % n;
    const held = [];
    for (let i = 1, t = t0 + 60; i <= 260; i++, t += 7 + rnd(70)) {
      const kind = rnd(9),
        engine = rnd(2) ? 'ace' : 'aeo',
        scope = engine === 'ace' ? 'product_boxes' : 'content';
      if (kind <= 2) {
        const requestId = uuid(100000 + i),
          postId = 9000 + rnd(12);
        const r = await both(t, 'coordinate', { action: 'reserve', requestId, site: SITE, scope, url: 'https://' + SITE + '/cmp-' + postId, postId, revision: HEX1 }, { engine });
        if (r.status === 200) held.push({ requestId, fence: r.body.fence, engine });
      } else if (kind <= 4 && held.length) {
        const h = held[rnd(held.length)];
        await both(t, 'coordinate', { action: 'begin', requestId: h.requestId, fence: h.fence, currentRevision: HEX1 }, { engine: h.engine });
      } else if (kind === 5 && held.length) {
        const h = held[rnd(held.length)];
        const outcome = ['verified', 'aborted', 'uncertain', 'unchanged'][rnd(4)];
        await both(t, 'coordinate', { action: 'finish', requestId: h.requestId, fence: h.fence, outcome, proof: HEX2 }, { engine: h.engine });
        if (rnd(2)) await both(t, 'resolve', { fence: h.fence, proof: HEX2, outcome: 'verified', confirm: 'STOPPED ' + h.fence });
      } else if (kind === 6) {
        const name = ['all', 'site:' + SITE, 'engine:aeo'][rnd(3)];
        await both(t, 'gate', { name, hold: rnd(2) === 1, memo: 'Synthetic hold' });
      } else if (kind === 7) {
        await both(t, 'sync', { key: ['radar', 'inbox', 'aeo', 'index', SITE][rnd(5)] });
        if (rnd(2)) await both(t, 'decide', { task: 'task-' + String(1 + rnd(size.tasks)).padStart(6, '0'), status: ['reviewing', 'completed'][rnd(2)], note: 'Synthetic' });
      } else {
        await both(t, 'coordinate', { action: 'heartbeat', version: '1.' + i, mode: 'observe' }, { engine });
        if (rnd(8) === 0) await both(t, 'login', { key: KEY });
      }
      await look(t + rnd(5));
    }
    // Long after every lease has run out, with nothing written in between.
    await look(t0 + 86400);
    return compared;
  } finally {
    await a.stop();
    await b.stop();
  }
}

const { ddl } = await import(pathToFileURL(resolve(BASE || HERE, 'src/store.js')).href);
const report = {};
for (const [name, size] of Object.entries(SIZES)) {
  if (arg('only') && arg('only') !== name) continue;
  const runs = {};
  for (const [label, root] of [...(BASE ? [['before', BASE]] : []), ['now', HERE]]) runs[label] = await simulateDay(root, ddl, size);
  report[name] = Object.fromEntries(
    Object.entries(runs).map(([k, m]) => [k, { ...total(m), routes: byLabel(m), queries: bySql(m).map(([sql, v]) => ({ sql, ...v })) }]),
  );
  if (BASE) report[name].compared = await compare(ddl, size);
}
if (JSON_OUT) console.log(JSON.stringify(report, null, 1));
else
  for (const [name, r] of Object.entries(report)) {
    console.log('\n' + name + ' · page visible ' + HOURS + ' h · ' + JSON.stringify(SIZES[name]));
    for (const k of ['before', 'now'])
      if (r[k]) {
        console.log('  ' + k + ': ' + r[k].read.toLocaleString('en-US') + ' rows read, ' + r[k].written.toLocaleString('en-US') + ' written');
        for (const [l, v] of Object.entries(r[k].routes).sort((x, y) => y[1] - x[1])) console.log('      ' + String(v).padStart(10) + '  ' + l);
        for (const q of r[k].queries.slice(0, 9))
          console.log('      ' + String(q.read).padStart(10) + '  ' + String(q.calls).padStart(5) + '×  ' + q.sql.slice(0, 118));
      }
    if (r.before) console.log('  fewer rows read: ' + (100 * (1 - r.now.read / r.before.read)).toFixed(1) + '% · ' + r.compared + ' answers compared, all equal');
  }
