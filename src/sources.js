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
import { inboxData } from './inbox.js';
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
// AEO's own view of the coordination it depends on (data/connections.json): whether its saves take the shared page
// locks, and whether it reads Index Engine's page claims for each site. Only AEO's verdicts are kept, never raw data.
export function coordReport(x) {
  if (!x || typeof x !== 'object') return null;
  const l = x.shared_locks,
    claims = Object.entries(x.index_engine && typeof x.index_engine === 'object' ? x.index_engine : {}).filter(
      ([d, v]) => validSite(d) && typeof v === 'string',
    );
  return {
    checked: /^\d{4}-\d{2}-\d{2}$/.test(x.checked) ? x.checked : null,
    locks:
      l && typeof l === 'object'
        ? {
            mode: ['observe', 'enforce', 'off'].includes(l.mode) ? l.mode : null,
            configured: l.configured === true,
            ready: l.ready === true,
            writes: int(l.writes),
            locked: int(l.locked_writes),
            gaps: (Array.isArray(l.gaps) ? l.gaps : []).map((g) => clip(g, 160)).filter(Boolean).slice(0, 3),
          }
        : null,
    claims: claims.length
      ? {
          sites: claims.length,
          published: claims.filter(([, v]) => v.startsWith('Index Engine claims: published')).length,
          note: clip(claims.find(([, v]) => !v.startsWith('Index Engine claims: published'))?.[1], 120) || null,
        }
      : null,
  };
}
const FAILED = ['failure', 'timed_out', 'startup_failure', 'action_required'];
const RUNNING = ['queued', 'in_progress', 'waiting', 'requested', 'pending'];
const FILE = /^\.github\/workflows\/([\w.-]{1,80}\.ya?ml)$/;
// A failure older than this on a workflow that has not run since is history, not a live problem.
const DORMANT = 30 * 86400;
export function health(state, last, t) {
  if (state && state !== 'active') return 'disabled';
  if (!last?.state) return 'none';
  if (RUNNING.includes(last.state)) return 'running';
  if (FAILED.includes(last.state))
    return Date.parse(last.date) / 1000 > t - DORMANT ? 'failing' : 'dormant';
  return last.state === 'success' ? 'ok' : 'idle';
}
// GitHub's own failure notes for the failed job: usually the actionable reason (a missing secret,
// a refused push), not the generic exit code.
async function reasons(env, engine, runId) {
  const jobs = await github(env, engine, 'actions/runs/' + runId + '/jobs?filter=latest&per_page=20');
  const job = jobs?.jobs?.find((j) => FAILED.includes(j.conclusion) && int(j.id));
  if (!job) return [];
  const notes = await github(env, engine, 'check-runs/' + job.id + '/annotations?per_page=20');
  const rank = { failure: 0, warning: 1, notice: 2 };
  const kept = (Array.isArray(notes) ? notes : [])
    .filter((n) => typeof n?.message === 'string' && !NOISE.test(n.message))
    .sort((a, b) => (rank[a.annotation_level] ?? 3) - (rank[b.annotation_level] ?? 3));
  // Without a failure-level note, the failed step's name leads: it says which stage broke.
  const step = (Array.isArray(job.steps) ? job.steps : []).find((s) => FAILED.includes(s?.conclusion));
  const lead =
    step?.name && !kept.some((n) => n.annotation_level === 'failure') ? ['Failed step: ' + clip(step.name, 200)] : [];
  return [...lead, ...kept.map((n) => clip(n.message, 240))].slice(0, 2);
}
// GitHub's own notes that never explain a failure: the bare exit code and runner deprecation notices.
const NOISE = /^Process completed with exit code \d+\.?$|Node\.js \d+ (?:is|are) deprecated|forced to run on Node\.js/;
export async function engineData(env, engine, t = now()) {
  const { head, committed } = await getHead(env, engine);
  // Without a read token, GitHub's anonymous 60/hour limit is shared by everyone on the same
  // Cloudflare egress address, so only the registered workflows are read.
  const discover = !!env.GITHUB_READ_TOKEN;
  const [list, pulls, report, coord] = await Promise.all([
    maybe(github(env, engine, 'actions/workflows?per_page=100')),
    maybe(github(env, engine, 'pulls?state=open&per_page=20')),
    PATHS[engine.id] ? maybe(raw(engine, head, PATHS[engine.id])) : null,
    engine.id === 'aeo' ? maybe(raw(engine, head, 'data/connections.json')) : null,
  ]);
  const known = new Map();
  for (const w of Array.isArray(list?.workflows) ? list.workflows : []) {
    const file = FILE.exec(w?.path || '')?.[1];
    if (file) known.set(file, { name: clip(w.name, 80) || file, state: clip(w.state, 32) || null });
  }
  const registered = [engine.ci, ...engine.jobs];
  const files = [...new Set([...registered, ...(discover ? known.keys() : [])])].slice(0, 16);
  const flows = await Promise.all(
    files.map(async (file) => {
      const r = await maybe(
        github(env, engine, 'actions/workflows/' + file + '/runs?branch=main&per_page=1&exclude_pull_requests=true'),
      );
      const last = runSummary(r?.workflow_runs?.[0]),
        state = known.get(file)?.state ?? null;
      return {
        file,
        name: known.get(file)?.name || file,
        state,
        registered: registered.includes(file),
        last,
        health: r ? health(state, last, t) : 'unknown',
      };
    }),
  );
  // Reasons cost two reads per failing workflow, so they are capped.
  await Promise.all(
    flows
      .filter((f) => f.health === 'failing')
      .slice(0, 3)
      .map(async (f) => (f.reasons = (await maybe(reasons(env, engine, f.last.id))) || [])),
  );
  const flow = (file) => flows.find((f) => f.file === file);
  return {
    head,
    committed,
    ci: flow(engine.ci)?.last || null,
    report: engineReport(engine, report),
    ...(engine.id === 'aeo' ? { coord: coordReport(coord) } : {}),
    jobs: engine.jobs.map((file) => ({ file, state: flow(file)?.state ?? null, last: flow(file)?.last || null })),
    flows,
    discovered: discover && !!list,
    pulls: Array.isArray(pulls)
      ? pulls
          .slice(0, 20)
          .filter((p) => int(p.number))
          .map((p) => ({
            number: p.number,
            title: clip(p.title, 100),
            draft: !!p.draft,
            author: clip(p.user?.login, 40),
            bot: p.user?.type === 'Bot',
            updated: iso(p.updated_at),
          }))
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
// One source read straight from GitHub. `pin` is an aeo-optimization commit shared by the site
// readers; any other value is ignored and the current main head is used.
export async function load(env, key, t = now(), pin = null) {
  check(CORE.includes(key) || safeEngine(key) || key === 'radar' || key === 'inbox', 400, 'Unknown data source.');
  if (safeEngine(key)) return engineData(env, byId[key], t);
  if (key === 'radar') return radarData(env, t);
  if (key === 'inbox') return inboxData(env, t);
  return siteData(env, key, sha(pin) || (await getHead(env, byId.aeo)).head, t);
}
export async function sync(db, env, key, t = now()) {
  check(CORE.includes(key) || safeEngine(key) || key === 'radar' || key === 'inbox', 400, 'Unknown data source.');
  const engine = safeEngine(key),
    ttl = key === 'radar' || key === 'inbox' ? 300 : engine ? 900 : 3600,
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
    let pin = null;
    if (!engine && key !== 'radar' && key !== 'inbox') {
      const row = await one(db, "SELECT body,stamp,problem FROM source WHERE k='aeo'");
      pin = row?.body && !row.problem && row.stamp > t - 3600 ? JSON.parse(row.body).head : null;
    }
    const value = await load(env, key, t, pin);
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
