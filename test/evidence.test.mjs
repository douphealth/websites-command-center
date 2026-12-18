import test from 'node:test';
import assert from 'node:assert/strict';
import { csv, summary, windowOf, dateAt, parseDaily, matchQueries } from '../src/signals.js';
import { CORE, now } from '../src/registry.js';
import { collective, esc } from '../public/view.js';
import { runSummary, engineReport } from '../src/sources.js';
const end = dateAt(new Date().toISOString(), -2),
  start = dateAt(end, -27),
  site = CORE[0],
  url = 'https://' + site + '/guide/';
function source(d = site, k = end) {
  const daily =
    'date,clicks,impressions,position\n' +
    Array.from({ length: 56 }, (_, i) =>
      [dateAt(k, i - 55), i % 2 ? 0 : 1, i % 2 ? 300 : 100, i % 2 ? 8 : 4].join(','),
    ).join('\n');
  return {
    meta: { gsc: { start: dateAt(k, -27), end: k, property: 'sc-domain:' + d } },
    daily,
    pages: 'page,clicks,impressions,position\n' + url + ',1,1450,8.35',
    index: {
      inspected: k,
      source: 'gsc',
      total: 100,
      indexed: 82,
      pages: [{ url, bucket: 'indexed', inspected: k }],
    },
    geo: {
      site: d,
      updated: k,
      sources: { ga4: { start: dateAt(k, -27), end: k, status: 'ok', stale: false } },
      ai_visibility: { sessions: 0, period: { start: dateAt(k, -27), end: k } },
    },
  };
}
const sum = (data, d = site) => summary(data, d, now());
test('no emulated metrics for missing, stale or mismatched sources', () => {
  const empty = sum({});
  assert.equal(empty.windows[28].current, null);
  assert.equal(empty.coverage, null);
  const invalid = source();
  invalid.meta.gsc.property = 'sc-domain:other.invalid';
  invalid.geo.site = 'other.invalid';
  invalid.index.site = 'other.invalid';
  const x = sum(invalid);
  assert.equal(x.end, null);
  assert.equal(x.visibility, null);
  assert.equal(x.coverage, null);
  const stale = sum(source(site, dateAt(end, -10)));
  assert.deepEqual(stale.opportunities, []);
  assert.ok(stale.problems.includes('Stale search window'));
});
test('weighted position, true zero referrals and unmeasured direct AI citations stay distinct', () => {
  const x = sum(source());
  assert.equal(x.windows[28].current.position, 7);
  assert.equal(x.windows[28].current.clicks, 14);
  assert.equal(x.windows[28].prior.impressions, 5600);
  assert.equal(x.visibility.referrals, 0);
  assert.equal(x.visibility.direct, null);
  const data = source();
  data.geo.sources.ga4.stale = true;
  assert.equal(sum(data).visibility.referrals, null);
});
test('malformed CSV and omitted or duplicate days cannot silently lower totals', () => {
  assert.deepEqual(csv('key,value\r\n"one, two","a ""quote"""\r\n'), [
    { key: 'one, two', value: 'a "quote"' },
  ]);
  assert.deepEqual(csv('key,value\n"bad,a'), []);
  const data = source();
  const duplicate = data.daily + '\n' + data.daily.split('\n').at(-1);
  assert.equal(windowOf(parseDaily(duplicate, end), end, 28), null);
  assert.equal(
    sum({ ...data, daily: data.daily.replace(end + ',0,300', end + ',,300') }).windows[7].current,
    null,
  );
});
test('portfolio comparison uses the latest complete cohort only and refuses an incomplete prior', () => {
  const second = CORE[1],
    third = CORE[2],
    data = source();
  data.daily = data.daily
    .split('\n')
    .filter((s, i) => i !== 10)
    .join('\n');
  const x = collective(
    {
      [site]: { stamp: now(), value: sum(data) },
      [second]: { stamp: now(), value: sum(source(second, dateAt(end, -1)), second) },
      [third]: { stamp: now(), value: sum(source(third), third), problem: 'error' },
    },
    CORE,
    28,
  );
  assert.equal(x.n, 1);
  assert.equal(x.clicks, 14);
  assert.equal(x.priorClicks, null);
  assert.equal(x.series.length, 28);
  assert.deepEqual(x.prior, []);
  assert.equal(collective({}, CORE, 7).clicks, null);
});
test('low inspected coverage puts discovery ahead of snippet edits', () => {
  const data = source();
  data.index.indexed = 2;
  data.index.pages[0].bucket = 'unknown';
  const x = sum(data);
  assert.equal(x.opportunities.length, 1);
  assert.equal(x.opportunities[0].kind, 'recovery');
  data.index.pages = [];
  assert.deepEqual(sum(data).opportunities, []);
});
test('page/query comparisons use exact pairs and never invent a missing prior', () => {
  const csv = 'page,query,clicks,impressions,position\n' + url + ',term,3,200,7.2\n' + url + ',other,0,180,4';
  const prior =
    'page,query,clicks,impressions,position\n' + url + ',term,0,125,9\n' + url + 'else,other,1,100,8';
  const rows = matchQueries(csv, prior, site);
  assert.equal(rows[0].prior.clicks, 0);
  assert.equal(rows[1].prior, null);
  const data = source();
  data.queries = csv;
  data.priorQueries = prior;
  assert.equal(sum(data).queries[0].prior, null);
  data.meta.gsc.prior_start = dateAt(end, -55);
  data.meta.gsc.prior_end = dateAt(end, -28);
  assert.equal(sum(data).queries[0].prior.position, 9);
  assert.equal(matchQueries(csv + '\n' + url + ',term,0,200,4', prior, site).length, 1);
});
test('untrusted report text is escaped and only selected operational fields are imported', () => {
  const attack = '<img src=x onerror=alert(1)>';
  assert.equal(esc(attack).includes('<'), false);
  const x = engineReport(
    { id: 'links' },
    {
      schema: 'linkforge-autopilot/1',
      email: 'private',
      vault: 'private',
      sites: [{ domain: site, notes: 'private' }],
    },
  );
  assert.ok(!JSON.stringify(x).includes('private'));
  assert.equal(runSummary({ id: 'not-numeric' }), null);
});

test('the CSV fast path matches the quoted path, including CRLF, stray CR and multi-line cells', () => {
  assert.deepEqual(csv('a,b\r\n1,2\r\n"x,\r\ny",3\r\n4\r,5\r\n\r\n'), [
    { a: '1', b: '2' },
    { a: 'x,\r\ny', b: '3' },
    { a: '4', b: '5' },
  ]);
  assert.deepEqual(csv('\uFEFFa,b\n1,2,3\n4\nab"c,d"e,6'), [{ a: 'abc,de', b: '6' }]);
  assert.deepEqual(csv('a,a\n1,2'), []);
  assert.deepEqual(csv(null), []);
});
test('query comparisons keep the largest pairs in a stable order and cap the list', () => {
  const head = 'page,query,clicks,impressions,position\n';
  const rows = [
    [url, 'a', 1, 50],
    [url, 'b', 2, 90],
    [url + '/', 'c', 0, 90],
    [url, 'd', 5, 90],
    [url, 'e', 0, 10],
    ['https://elsewhere.example/x', 'f', 0, 999],
  ];
  const text = head + rows.map(([p, q, c, i]) => [p, q, c, i, 3].join(',')).join('\n');
  // Ties on impressions fall back to clicks, then to file order; the off-site row is ignored.
  assert.deepEqual(matchQueries(text, '', site).map((r) => r.q), ['d', 'b', 'c', 'a', 'e']);
  assert.deepEqual(matchQueries(text, '', site, 2).map((r) => r.q), ['d', 'b']);
  const prior = head + url + ',b,1,40,5\n' + url + ',d,0,30,6\n' + url + '/,d,0,30,6';
  // A pair that appears twice in the prior window is ambiguous, so it has no prior.
  assert.deepEqual(matchQueries(text, prior, site, 2).map((r) => r.prior), [null, { clicks: 1, impressions: 40, position: 5 }]);
});
