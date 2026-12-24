import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { guard } from '../adapters/guard.mjs';
import { localD1 } from '../scripts/local-d1.mjs';
import { seed } from '../scripts/demo.mjs';
import { handle } from '../src/api.js';
import { runner, setGate, resolve } from '../src/coordination.js';
import { queue, decide } from '../src/commands.js';
import { CORE, id, now } from '../src/registry.js';
import { audit, cleanup, ddl, readSaving, ready, rows, one, run, snapshot, stmt } from '../src/store.js';
import { applyState, limitEnd, limitText, STATE_EVERY } from '../public/view.js';

const site = CORE[0],
  revision = '1'.repeat(64),
  proof = '2'.repeat(64);
const failed = (status) => (e) => e.status === status;
const claim = (extra = {}) => ({
  action: 'reserve',
  site,
  url: 'https://' + site + '/guide/',
  postId: 10,
  scope: 'content',
  revision,
  requestId: id(),
  ...extra,
});
const step = (c, r, extra = {}) => ({ requestId: c.requestId, fence: r.fence, action: 'begin', currentRevision: revision, ...extra });
async function database(t) {
  const db = localD1();
  t.after(() => db.close());
  await ready(db);
  return db;
}
// Every query the first release sent for one page refresh, unchanged: the answer the page must still show.
async function original(db, t) {
  const open =
    "SELECT fence,engine,scope,domain,url,started,updated,lease_until,phase FROM ops WHERE phase IN ('uncertain','committing') OR (phase='reserved' AND lease_until>?) ORDER BY updated DESC LIMIT 200";
  const tasks = await rows(
    db,
    "SELECT * FROM tasks ORDER BY CASE WHEN status IN ('queued','reviewing') THEN 0 ELSE 1 END,changed DESC LIMIT 250",
  );
  return {
    sources: Object.fromEntries(
      (await rows(db, 'SELECT k,stamp,body,problem,retry,busy FROM source')).map(({ k, body, ...meta }) => [
        k,
        { ...meta, value: body ? JSON.parse(body) : null },
      ]),
    ),
    gates: await rows(db, 'SELECT * FROM gates ORDER BY stamp DESC'),
    runners: await rows(db, 'SELECT * FROM runner'),
    ops: await rows(db, open, t),
    history: await rows(db, 'SELECT * FROM history ORDER BY num DESC LIMIT 120'),
    tasks: tasks.map((x) => ({ ...x, body: JSON.parse(x.body) })),
    commands: await rows(db, 'SELECT target,stamp,state,action,detail FROM commands ORDER BY stamp DESC'),
    recent: await rows(
      db,
      'SELECT fence,engine,scope,domain,url,started,updated,lease_until,phase FROM ops ORDER BY updated DESC LIMIT 40',
    ),
  };
}
const plain = (x) => JSON.parse(JSON.stringify(x));
const same = (state, expected) => {
  const { version, ...shown } = state;
  assert.match(version, /^[0-9a-f]{16}(\.\d+){9}$/);
  assert.deepEqual(plain(shown), plain(expected));
};

test('the read-saving step is additive, runs once and leaves a database an earlier release still accepts', async (t) => {
  const db = await database(t);
  await seed(db);
  const objects = () => rows(db, "SELECT type,name,sql FROM sqlite_master WHERE name NOT LIKE 'sqlite_%' ORDER BY name");
  const count = async () =>
    Object.fromEntries(
      await Promise.all(
        ['meta', 'source', 'ops', 'history', 'tasks', 'commands'].map(async (n) => [n, (await one(db, 'SELECT COUNT(*) n FROM ' + n)).n]),
      ),
    );
  const before = await objects(),
    data = await count(),
    expected = await original(db, now());
  assert.ok(!before.some((o) => o.name === 'rev'));
  same(await snapshot(db), expected);
  const after = await objects();
  assert.equal(after.length, before.length + readSaving.length - 1); // one statement only fills the counter row
  for (const o of before) assert.deepEqual(after.find((x) => x.name === o.name), o);
  assert.deepEqual(await count(), data);
  assert.equal((await one(db, "SELECT v FROM meta WHERE k='schema'")).v, '1');
  // Every statement can meet its own result, or a rerun of the first schema, without harm.
  const row = await one(db, 'SELECT * FROM rev');
  await db.batch([...ddl, ...readSaving].map((s) => stmt(db, s)));
  assert.deepEqual(await objects(), after);
  assert.deepEqual(await one(db, 'SELECT * FROM rev'), row);
  for (const s of readSaving) assert.match(s, /^(CREATE (INDEX|TABLE|TRIGGER) IF NOT EXISTS|INSERT OR IGNORE INTO rev)/);
  // It belongs to the owner's page only: a runner request neither runs it nor needs it.
  const fresh = await database(t);
  await runner(fresh, 'aeo', claim());
  assert.equal(await one(fresh, "SELECT name FROM sqlite_master WHERE name='rev'"), null);
});

test('a page that keeps what did not change always equals a full read, across every kind of write', async (t) => {
  const db = await database(t);
  await seed(db);
  let T = now(),
    base = applyState(null, await snapshot(db, null, T)),
    turn = 11;
  const rnd = (n) => (turn = (turn * 48271) % 2147483647) % n;
  const seen = { kept: 0, added: 0, expired: 0 };
  const look = async () => {
    const had = base.ops.length;
    const answer = await snapshot(db, base.version, T);
    // Pruned history gives a full answer, without `keep`.
    if (answer.ops && had > answer.ops.length) seen.expired++;
    seen.kept += answer.keep?.length || 0;
    seen.added += answer.history?.length || 0;
    base = applyState(base, answer);
    same(base, await original(db, T));
  };
  const held = [],
    quiet = (p) => p.catch((e) => assert.ok(e.status, e.message));
  for (let i = 0; i < 600; i++) {
    T += rnd(45);
    const engine = rnd(2) ? 'ace' : 'aeo';
    switch (rnd(9)) {
      case 0:
      case 1: {
        const c = claim({ postId: 20 + rnd(6), scope: engine === 'ace' ? 'product_boxes' : 'content' });
        c.url = 'https://' + site + '/p-' + c.postId;
        await quiet(runner(db, engine, c, T).then((r) => held.push([engine, c, r])));
        break;
      }
      case 2:
      case 3: {
        const h = held[rnd(held.length || 1)];
        if (h) await quiet(runner(db, h[0], step(h[1], h[2]), T));
        break;
      }
      case 4: {
        const h = held[rnd(held.length || 1)];
        if (h) await quiet(runner(db, h[0], step(h[1], h[2], { action: 'finish', outcome: ['verified', 'aborted', 'uncertain'][rnd(3)], proof }), T));
        if (h && rnd(2)) await quiet(resolve(db, h[2].fence, proof, 'verified', T));
        break;
      }
      case 5:
        await quiet(setGate(db, { name: ['all', 'site:' + site, 'engine:ace'][rnd(3)], hold: rnd(3) === 0, memo: 'Synthetic' }, T));
        break;
      case 6:
        await runner(db, engine, { action: 'heartbeat', version: '1.' + i, mode: 'observe' }, T);
        break;
      case 7: {
        const s = CORE[rnd(CORE.length)];
        const o = (await original(db, T)).sources[s].value.opportunities[0];
        if (o) await quiet(queue(db, { site: s, key: o.key }, now()));
        const open = await rows(db, "SELECT id FROM tasks WHERE status IN ('queued','reviewing')");
        if (open.length && rnd(2)) await quiet(decide(db, { task: open[0].id, status: ['reviewing', 'dismissed'][rnd(2)], note: 'Synthetic' }, T));
        break;
      }
      default:
        await run(db, 'UPDATE source SET busy=?,retry=? WHERE k=?', T, rnd(5), CORE[rnd(CORE.length)]);
        await run(
          db,
          "INSERT INTO commands VALUES(?,?,?,'accepted','comment','x') ON CONFLICT(target) DO UPDATE SET stamp=excluded.stamp",
          'aeo/issue/' + rnd(9) + ':/approve 1',
          id(),
          T + i,
        );
    }
    if (rnd(3)) await look();
  }
  // Nothing is written, time alone passes: reservations that ran out must leave the page.
  T += 100000;
  await look();
  assert.ok(seen.kept > 900 && seen.added > 60 && seen.expired > 0, JSON.stringify(seen));
  // More new events than the page shows, and pruning by a sign-in elsewhere.
  for (let i = 0; i < 130; i++) await audit(db, 'owner', 'synthetic', String(i), '', T).run();
  await look();
  assert.equal(base.history.length, 120);
  await run(db, 'UPDATE history SET stamp=? WHERE num>(SELECT MAX(num)-110 FROM history)', T - 200 * 86400);
  await cleanup(db, T);
  await look();
  assert.equal(base.history.length, 120);
});

test('an unusable, foreign or outdated version gives the full state, never a partial one', async (t) => {
  const db = await database(t);
  await seed(db);
  const { version } = await snapshot(db);
  for (const have of [null, '', 'x', version + '.1', version.replace(/^.{16}/, 'f'.repeat(16)), "' OR 1=1 --", '1'.repeat(5000)]) {
    const answer = await snapshot(db, have);
    assert.equal(answer.keep, undefined);
    assert.equal(Object.keys(answer.sources).length, 17);
  }
  const answer = await snapshot(db, version);
  assert.deepEqual(Object.keys(answer).sort(), ['keep', 'version']);
  assert.equal(answer.version, version);
});

test('if the step cannot run (the write quota is spent), the page still gets its full state', async (t) => {
  const db = await database(t);
  await seed(db);
  let attempts = 0;
  const readOnly = {
    prepare: (sql) => db.prepare(sql),
    async batch(list) {
      if (list.length === readSaving.length) {
        attempts++;
        throw new Error("D1_ERROR: Your account has exceeded D1's free tier daily row write limit");
      }
      return db.batch(list);
    },
  };
  // An early clock, so the ten-minute pause after a refusal does not reach the other tests in this process.
  for (const T of [1000, 1120, 1599]) {
    const { version, ...state } = await snapshot(readOnly, null, T);
    assert.equal(version, undefined);
    assert.deepEqual(plain(state), plain(await original(db, T)));
  }
  assert.equal(attempts, 1, 'a refused step is not repeated on every refresh');
  assert.ok((await snapshot(db, null, 1600)).version, 'it is tried again later');
});

test('no page, runner or decision query scans a table that grows without limit', async (t) => {
  const db = await database(t);
  await snapshot(db, null, 1).catch(() => {});
  await db.batch(readSaving.map((s) => stmt(db, s)));
  const seen = new Map();
  const spy = {
    prepare(sql) {
      const wrap = (s, args) => ({
        bind: (...a) => wrap(db.prepare(sql).bind(...a), a),
        execute: () => (seen.set(sql, args), s.execute()),
        run: () => (seen.set(sql, args), s.run()),
        all: () => (seen.set(sql, args), s.all()),
        first: (f) => (seen.set(sql, args), s.first(f)),
      });
      return wrap(db.prepare(sql), []);
    },
    batch: (list) => db.batch(list),
  };
  await seed(spy);
  const first = await snapshot(spy);
  await snapshot(spy, first.version);
  const c = claim(),
    r = await runner(spy, 'aeo', c);
  await runner(spy, 'aeo', step(c, r));
  await runner(spy, 'aeo', step(c, r, { action: 'finish', outcome: 'uncertain' }));
  await resolve(spy, r.fence, proof, 'verified');
  await setGate(spy, { name: 'all', hold: true, memo: 'Synthetic' });
  const o = first.sources[site].value.opportunities[0];
  await decide(spy, { task: (await queue(spy, { site, key: o.key })).task, status: 'dismissed', note: 'Synthetic' });
  await snapshot(spy, first.version);
  await cleanup(spy);
  assert.ok(seen.size > 25);
  const scans = [];
  for (const [sql, args] of seen) {
    if (/^(CREATE|INSERT OR IGNORE INTO (meta|rev))/.test(sql)) continue;
    for (const { detail } of await rows(db, 'EXPLAIN QUERY PLAN ' + sql, ...args))
      if (/^SCAN (ops|history|tasks|aliases)\b/.test(detail)) scans.push([detail, sql]);
  }
  // Allowed: walks along an index or the primary key that stop at their LIMIT.
  for (const [detail, sql] of scans) {
    assert.match(sql, /LIMIT \d+$/, detail + ' · ' + sql);
    assert.match(detail, /USING INDEX (recent_ops|open_ops|task_order)$/, detail + ' · ' + sql);
  }
  const plan = async (sql, ...a) => (await rows(db, 'EXPLAIN QUERY PLAN ' + sql, ...a)).map((x) => x.detail).join(' | ');
  const openOps = [...seen.keys()].find((s) => s.includes("phase IN ('uncertain','committing')"));
  assert.match(await plan(openOps, 1), /open_ops/);
  assert.doesNotMatch(await plan(openOps, 1), /TEMP B-TREE/);
  assert.match(await plan('SELECT 1 FROM tasks WHERE fingerprint=?', 'x'), /task_key/);
});

test('counter triggers do not disturb the lock protocol: one winner, one begin, one effect, exact audit', async (t) => {
  const db = await database(t);
  await snapshot(db);
  assert.ok(await one(db, 'SELECT epoch FROM rev'));
  const inputs = Array.from({ length: 20 }, (_, i) => ({
    e: i % 2 ? 'aeo' : 'ace',
    c: claim({ url: 'https://' + site + '/alias-' + i, scope: i % 2 ? 'content' : 'product_boxes' }),
  }));
  const res = await Promise.allSettled(inputs.map((x) => runner(db, x.e, x.c)));
  assert.equal(res.filter((x) => x.status === 'fulfilled').length, 1);
  assert.equal(res.filter((x) => x.reason?.status === 409).length, 19);
  const n = res.findIndex((x) => x.status === 'fulfilled'),
    { e, c } = inputs[n],
    r = res[n].value;
  const starts = await Promise.allSettled(Array.from({ length: 10 }, () => runner(db, e, step(c, r))));
  assert.equal(starts.filter((x) => x.status === 'fulfilled').length, 1);
  await runner(db, e, step(c, r, { action: 'finish', outcome: 'verified', proof }));
  // The audit rows depend on changes()=1 after the guarded statement: refused attempts must leave none.
  assert.deepEqual(
    (await snapshot(db)).history.map((h) => h.action),
    ['verified', 'begin', 'reserve'],
  );
  await setGate(db, { name: 'all', hold: true, memo: 'Synthetic' });
  await assert.rejects(runner(db, 'aeo', claim({ postId: 77, url: 'https://' + site + '/held' })), failed(423));
  await assert.rejects(setGate(db, { name: 'all', hold: true, memo: 'Synthetic' }), failed(409));
  assert.equal((await rows(db, "SELECT * FROM history WHERE action='hold'")).length, 1);
});

test('the lock path is the released one: no cached holds, tickets, sign-outs or reservations', async (t) => {
  const db = await database(t);
  const page = await snapshot(db);
  await setGate(db, { name: 'site:' + site, hold: true, memo: 'Synthetic' });
  // The very next reservation and the very next page check both see the hold.
  await assert.rejects(runner(db, 'aeo', claim()), failed(423));
  assert.deepEqual((await snapshot(db, page.version)).gates.map((g) => g.name), ['site:' + site]);
  const api = readFileSync(new URL('../src/api.js', import.meta.url), 'utf8');
  assert.match(api, /SELECT 1 AS r FROM auth WHERE digest=\?/);
});

test('sign-in cleanup removes only expired rows, history oldest first and in bounded steps', async (t) => {
  const db = await database(t),
    T = now();
  await snapshot(db);
  await db.batch([
    stmt(
      db,
      "WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i+1 FROM n WHERE i<5600) INSERT INTO history(stamp,actor,action,target,detail) SELECT ?-i,'aeo','old','x','' FROM n",
      T - 180 * 86400,
    ),
    stmt(db, "INSERT INTO history(stamp,actor,action,target,detail) VALUES(?,'owner','edge','x','')", T - 180 * 86400),
    stmt(db, "INSERT INTO history(stamp,actor,action,target,detail) VALUES(?,'owner','new','x','')", T),
    stmt(db, "INSERT INTO tickets(id,actor,expires,plan) VALUES('gone','a',?,'{}'),('kept','a',?,'{}')", T - 3600, T - 3599),
    stmt(db, 'INSERT INTO auth VALUES(?,?),(?,?)', 'gone', T, 'kept', T + 1),
    stmt(
      db,
      "INSERT INTO commands VALUES('aeo/issue/1:/approve 1','a',?1,'accepted','comment',''),('aeo/issue/2:/approve 1','b',?1,'unknown','comment',''),('aeo/aeo-tick.yml','c',?1,'verified','disable','')",
      T - 31 * 86400,
    ),
  ]);
  const left = async () => (await one(db, "SELECT COUNT(*) n FROM history WHERE action='old'")).n;
  await cleanup(db, T);
  assert.equal(await left(), 600);
  assert.equal((await one(db, "SELECT MIN(stamp) m FROM history WHERE action='old'")).m, T - 180 * 86400 - 600);
  await cleanup(db, T);
  assert.equal(await left(), 0);
  assert.deepEqual((await rows(db, 'SELECT action FROM history ORDER BY num')).map((x) => x.action), ['edge', 'new']);
  assert.deepEqual((await rows(db, 'SELECT id FROM tickets')).map((x) => x.id), ['kept']);
  assert.deepEqual((await rows(db, 'SELECT digest FROM auth')).map((x) => x.digest), ['kept']);
  assert.deepEqual((await rows(db, 'SELECT target FROM commands ORDER BY target')).map((x) => x.target), [
    'aeo/aeo-tick.yml',
    'aeo/issue/2:/approve 1',
  ]);
  // Without the counters (a sign-in just before the first page read after an update) it works the same.
  const older = await database(t);
  await run(older, "INSERT INTO history(stamp,actor,action,target,detail) VALUES(1,'x','old','x','')");
  await cleanup(older, T);
  assert.equal((await one(older, 'SELECT COUNT(*) n FROM history')).n, 0);
});

test('the API sends only what changed to a page that names its version, and everything to one that does not', async (t) => {
  const DB = localD1();
  t.after(() => DB.close());
  await seed(DB);
  const origin = 'https://wcc.test',
    key = id(),
    env = { DB, WCC_ORIGIN: origin, WCC_ADMIN_KEY: key };
  const send = (path, body, headers = {}) =>
    handle(
      new Request(origin + '/api/' + path, {
        method: body ? 'POST' : 'GET',
        headers: { Origin: origin, 'Content-Type': 'application/json', 'X-WCC-Request': 'owner', ...headers },
        body: body ? JSON.stringify(body) : undefined,
      }),
      env,
    );
  const Cookie = (await send('login', { key })).headers.get('Set-Cookie').split(';')[0];
  const full = await (await send('state', null, { Cookie })).json();
  const again = await send('state', null, { Cookie, 'X-WCC-Have': full.version });
  assert.match(again.headers.get('Cache-Control'), /no-store/);
  const small = await again.json();
  assert.equal(small.sources, undefined);
  assert.equal(small.engines.length, 6);
  const { stamp: s1, ...merged } = applyState(full, small),
    { stamp: s2, ...whole } = await (await send('state', null, { Cookie })).json();
  assert.deepEqual(merged, whole);
  assert.ok(s1 && s2);
  await send('gate', { name: 'all', hold: true, memo: 'Synthetic' }, { Cookie });
  const after = await (await send('state', null, { Cookie, 'X-WCC-Have': full.version })).json();
  assert.deepEqual(after.gates.map((g) => g.name), ['all']);
  assert.deepEqual([after.historyAfter, after.history.map((h) => h.action)], [0, ['hold']]);
  assert.equal(after.sources, undefined);
  // Signing out is checked in D1 on every request, whatever version the page holds.
  await send('logout', {}, { Cookie });
  assert.equal((await send('state', null, { Cookie, 'X-WCC-Have': full.version })).status, 401);
});

test('daily limit: the page says it in one sentence, asks nothing by itself until 00:00 UTC, then carries on', () => {
  const retryAt = '2026-12-25T00:00:00.000Z',
    end = limitEnd({ code: 'D1_DAILY_QUOTA_EXCEEDED', retryAt });
  assert.equal(end, Date.parse(retryAt));
  for (const other of [undefined, null, { ok: true }, { code: 'STORAGE_UNAVAILABLE' }, { code: 'D1_DAILY_QUOTA_EXCEEDED' }])
    assert.equal(limitEnd(other), 0);
  const text = limitText(end);
  assert.match(text, /daily database limit is used up/);
  assert.match(text, /until 00:00 UTC/);
  assert.equal(text.match(/[.!?](\s|$)/g).length, 1);
  assert.ok(STATE_EVERY >= 120);
  // app.js needs a browser; without one, this keeps its two automatic requests behind the limit and visibility.
  const app = readFileSync(new URL('../public/app.js', import.meta.url), 'utf8');
  const timer = app.slice(app.indexOf('setInterval('), app.indexOf('}, 60000);')),
    wake = app.slice(app.indexOf("addEventListener('visibilitychange'"), app.indexOf('setInterval('));
  for (const part of [timer, wake]) {
    assert.match(part, /Date\.now\(\) >= limited/);
    assert.match(part, /visibilityState === 'visible'/);
  }
  assert.equal(app.match(/setInterval\(/g).length, 1);
});

test('daily limit: a guard stops before the effect, whichever call meets it', async () => {
  const origin = 'https://wcc.test',
    token = id();
  const spent = async () => {
    throw new Error('D1_ERROR', { cause: new Error("Your account has exceeded D1's free tier daily row read limit") });
  };
  const dead = { bind: () => dead, first: spent, all: spent, run: spent };
  const down = { prepare: () => dead, batch: spent };
  for (const failAt of ['reserve', 'begin']) {
    const live = localD1();
    const env = {
      WCC_ORIGIN: origin,
      WCC_ADMIN_KEY: id(),
      WCC_RUNNER_KEYS: JSON.stringify({ aeo: token }),
      WCC_ENROLLMENT: JSON.stringify({ aeo: { [site]: ['content'] } }),
    };
    let writes = 0;
    const statuses = [];
    const client = guard({
      origin,
      engine: 'aeo',
      token,
      transport: async (url, init) => {
        const { action } = JSON.parse(init.body);
        const broken = action === failAt || (failAt === 'reserve' ? true : action === 'finish');
        const r = await handle(new Request(url, init), { ...env, DB: broken ? down : live });
        statuses.push(action + ' ' + r.status);
        return r;
      },
    });
    await assert.rejects(
      client.conditional({
        site,
        scope: 'content',
        read: async () => ({ url: 'https://' + site + '/guide/', postId: 10, revision }),
        record: async () => {},
        compareAndSet: async () => writes++,
        verify: async () => proof,
      }),
      (e) => e.status === 503 && /daily database limit/.test(e.message),
    );
    assert.equal(writes, 0);
    assert.deepEqual(statuses, failAt === 'reserve' ? ['reserve 503'] : ['reserve 200', 'begin 503']);
    live.close();
  }
});
