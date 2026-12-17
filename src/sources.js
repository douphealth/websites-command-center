import {
  ALL,
  byId,
  OWNER,
  CORE,
  validSite,
  safeEngine,
  int,
  clip,
  now,
  id,
  check,
  error,
} from './registry.js';
import { summary } from './signals.js';
import { radarData } from './radar.js';
import { stmt, one, run } from './store.js';
const PUBLIC = 'https://raw.githubusercontent.com/';
const API = 'https://api.github.com/repos/';
const PATHS = { links: 'public/data/autopilot.json', ace: 'data/health.json', aeo: 'data/last-run.json' };
export const sha = (s) => (typeof s === 'string' && /^[0-9a-f]{40}$/.test(s) ? s : null);
const iso = (s) =>
  typeof s === 'string' && Number.isFinite(Date.parse(s)) ? new Date(s).toISOString() : null;
async function read(r, max = 1800000) {
  if (Number(r.headers.get('content-length')) > max) throw new Error('size');
  const reader = r.body?.getReader();
  if (!reader) return '';
  let data = '',
    size = 0;
  const decoder = new TextDecoder();
  while (true) {
    const { value, done } = await reader.read();
    if (done) break;
    size += value.length;
    if (size > max) {
      await reader.cancel();
      throw new Error('size');
    }
    data += decoder.decode(value, { stream: true });
  }
  return data + decoder.decode();
}
async function get(url, opts = {}, max) {
  let r;
  try {
    // Workers throw on the "error" redirect mode unless the fetch_redirect_error flag is set. 'manual' returns
    // the 3xx itself, which is not ok and is refused below: redirects are never followed.
    r = await fetch(url, { redirect: 'manual', signal: AbortSignal.timeout(10000), ...opts });
  } catch {
    error(502, 'GitHub connection failed or timed out.');
  }
  if (!r.ok) {
    await r.body?.cancel();
    const e = new Error(
      'GitHub HTTP ' +
        r.status +
        (r.status === 403 || r.status === 429 ? ' · Check token scope and rate limits.' : ''),
    );
    e.status = 502;
    // A 4xx answer means GitHub refused the request; a 5xx or a lost reply may still have taken effect.
    e.definite = r.status >= 300 && r.status < 500;
    throw e;
  }
  return r.status === 204 ? null : await read(r, max);
}
export async function github(env, engine, path, method = 'GET', control = false, body) {
  const token = control ? env.WCC_ACTIONS_TOKEN : env.GITHUB_READ_TOKEN;
  const headers = {
    'User-Agent': 'Websites-Command-Center',
    Accept: 'application/vnd.github+json',
    'X-GitHub-Api-Version': '2022-11-28',
  };
  if (token) headers.Authorization = 'Bearer ' + token;
  const init = { headers, method };
  if (body !== undefined) {
    headers['Content-Type'] = 'application/json';
    init.body = JSON.stringify(body);
  }
  const data = await get(API + OWNER + '/' + engine.repo + '/' + path, init);
  return data ? JSON.parse(data) : null;
}
export async function raw(engine, ref, path, asText = false) {
  check(sha(ref), 502, 'Missing source revision.');
  const result = await get(PUBLIC + OWNER + '/' + engine.repo + '/' + ref + '/' + path, {
    headers: { 'User-Agent': 'Websites-Command-Center' },
  });
  return asText ? result : JSON.parse(result);
}
const maybe = (p) => p.catch(() => null);
export async function getHead(env, engine) {
  const c = await github(env, engine, 'commits?sha=main&per_page=1');
  const head = sha(c?.[0]?.sha);
  check(head, 502, 'Unconfirmed repository head.');
  return { head, committed: iso(c[0].commit?.committer?.date) };
}
export function runSummary(r) {
  if (!r?.id || !Number.isSafeInteger(r.id)) return null;
  return {
    id: r.id,
    state: clip(r.conclusion || r.status, 32),
    head: sha(r.head_sha),
    date: iso(r.updated_at),
    event: clip(r.event, 28),
    attempt: int(r.run_attempt),
  };
}
export function engineReport(engine, x) {
  if (!x) return null;
  if (engine.id === 'aeo')
    return { stamp: iso(x.finished), label: clip(x.outcome, 25) || 'Unknown', n: int(x.run_number) };
  if (engine.id === 'ace')
    return {
      stamp: iso(x.generated),
      breaker: typeof x.breaker_tripped === 'boolean' ? x.breaker_tripped : null,
      revenue: Object.fromEntries(CORE.map((d) => [d, clip(x.revenue?.sites?.[d], 20) || null])),
    };
  if (engine.id === 'links' && x.schema === 'linkforge-autopilot/1') {
    return {
      stamp: iso(x.generated_at),
      published: int(x.backlinks?.live),
      lost: int(x.backlinks?.lost),
      ready: int(x.outreach?.verified_ready),
      sites: Object.fromEntries(
        (Array.isArray(x.sites) ? x.sites : [])
          .filter((s) => validSite(s.domain))
          .map((s) => [
            s.domain,
            {
              fresh: int(s.coverage?.fresh_14d),
              known: int(s.coverage?.known),
              live: int(x.backlinks?.by_site?.[s.domain]?.live),
              lost: int(x.backlinks?.by_site?.[s.domain]?.lost),
              eligible: int(s.eligible),
            },
          ]),
      ),
    };
  }
  return null;
}
export async function engineData(env, engine) {
  const { head, committed } = await getHead(env, engine);
  const [ci, runs, flows, pulls, report] = await Promise.all([
    maybe(github(env, engine, 'actions/workflows/' + engine.ci + '/runs?branch=main&per_page=1')),
    engine.jobs.length ? maybe(github(env, engine, 'actions/runs?branch=main&per_page=24')) : null,
    engine.jobs.length ? maybe(github(env, engine, 'actions/workflows?per_page=100')) : null,
    maybe(github(env, engine, 'pulls?state=open&per_page=20')),
    PATHS[engine.id] ? maybe(raw(engine, head, PATHS[engine.id])) : null,
  ]);
  const workflow = (file) => flows?.workflows?.find((w) => w.path === '.github/workflows/' + file);
  return {
    head,
    committed,
    ci: runSummary(ci?.workflow_runs?.[0]),
    report: engineReport(engine, report),
    jobs: engine.jobs.map((file) => ({
      file,
      state: clip(workflow(file)?.state, 32) || null,
      last: runSummary(runs?.workflow_runs?.find((r) => r.path === '.github/workflows/' + file)),
    })),
    pulls: Array.isArray(pulls)
      ? pulls
          .slice(0, 20)
          .filter((p) => int(p.number))
          .map((p) => ({ number: p.number, title: clip(p.title, 100), draft: !!p.draft }))
      : null,
  };
}
export async function siteData(env, site, ref, t) {
  check(CORE.includes(site));
  const src = byId.aeo;
  const search = 'data/search/' + site + '/';
  const [meta, daily, pages, index, geo, overlap, queries, priorQueries] = await Promise.all([
    maybe(raw(src, ref, search + 'meta.json')),
    maybe(raw(src, ref, search + 'gsc_daily.csv', true)),
    maybe(raw(src, ref, search + 'gsc_pages.csv', true)),
    maybe(raw(src, ref, 'data/indexation/' + site + '.json')),
    maybe(raw(src, ref, 'data/geo/' + site + '.json')),
    maybe(raw(src, ref, 'data/coord/report/' + site + '.json')),
    maybe(raw(src, ref, search + 'gsc_queries.csv', true)),
    maybe(raw(src, ref, search + 'gsc_queries_prior.csv', true)),
  ]);
  check(meta || geo || index || overlap, 502, 'No report could be verified at this revision.');
  return { ...summary({ meta, daily, pages, index, geo, overlap, queries, priorQueries }, site, t), ref };
}
export async function sync(db, env, key, t = now()) {
  check(CORE.includes(key) || safeEngine(key) || key === 'radar', 400, 'Unknown data source.');
  const engine = safeEngine(key),
    ttl = key === 'radar' ? 300 : engine ? 900 : 3600,
    token = id();
  const cached = await one(db, 'SELECT * FROM source WHERE k=?', key);
  if (cached?.busy > t) return { key, status: 'busy' };
  if (cached?.retry > t || (!cached?.problem && cached?.stamp > t - ttl)) return { key, status: 'cached' };
  const gate = await one(
    db,
    `INSERT INTO source(k,busy,sync_id) VALUES(?,?,?) ON CONFLICT(k) DO UPDATE SET busy=excluded.busy,sync_id=excluded.sync_id
    WHERE source.busy<=? AND source.retry<=? AND (source.stamp<=? OR source.problem IS NOT NULL) RETURNING k`,
    key,
    t + 60,
    token,
    t,
    t,
    t - ttl,
  );
  if (!gate) return { key, status: 'busy' };
  try {
    let value;
    if (engine) value = await engineData(env, byId[key]);
    else if (key === 'radar') value = await radarData(env, t);
    else {
      const row = await one(db, "SELECT body,stamp,problem FROM source WHERE k='aeo'");
      const pin = row?.body && !row.problem && row.stamp > t - 3600 ? JSON.parse(row.body).head : null;
      const ref = sha(pin) || (await getHead(env, byId.aeo)).head;
      value = await siteData(env, key, ref, t);
    }
    await run(
      db,
      'UPDATE source SET body=?,stamp=?,problem=NULL,busy=0,retry=0 WHERE k=? AND sync_id=?',
      JSON.stringify(value),
      t,
      key,
      token,
    );
    return { key, status: 'updated' };
  } catch (e) {
    const problem = e.status === 502 ? e.message : 'Source response could not be validated.';
    await run(
      db,
      'UPDATE source SET problem=?,retry=?,busy=0 WHERE k=? AND sync_id=?',
      problem,
      t + 120,
      key,
      token,
    );
    return { key, status: 'unavailable', problem };
  }
}
