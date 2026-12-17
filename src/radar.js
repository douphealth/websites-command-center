// Cross-repository conflict evidence, read-only: which WordPress writers ran at the same time,
// which run now, and which engines take the shared page locks. Nothing here grants permission.
import { byId, WRITERS, clip, int } from './registry.js';
import { github, raw, sha } from './sources.js';

export const ACTIVE = ['queued', 'in_progress', 'waiting', 'requested', 'pending'];
// Completed runs that executed steps. Skipped and neutral runs never reached a write.
const RAN = ['success', 'failure', 'timed_out', 'cancelled'];
const WINDOW = 3 * 86400;
const LOCK_BRANCH = 'ace-locks';
// Only amazon-optimization's own workflow token can author commits as this identity there.
const ACE_IDENTITY = 'github-actions[bot]';
const seconds = (s) => {
  const v = Date.parse(s);
  return Number.isFinite(v) ? Math.floor(v / 1000) : null;
};

export function writerRun(r, w, t) {
  if (!int(r?.id)) return null;
  const start = seconds(r.run_started_at || r.created_at),
    end = seconds(r.updated_at);
  const active = ACTIVE.includes(r.status);
  if (start === null || (!active && !(r.status === 'completed' && RAN.includes(r.conclusion)))) return null;
  return {
    id: r.id,
    engine: w.engine,
    file: w.file,
    // Requests that share a concurrency group are serialized by GitHub. Per-request groups are not.
    group: w.group ? w.engine + ':' + w.group : w.engine + ':' + w.file + ':' + r.id,
    locks: w.locks,
    event: clip(r.event, 28),
    state: clip(active ? r.status : r.conclusion, 20),
    start: Math.min(start, t),
    end: active ? null : Math.max(start, end ?? start),
  };
}

// Pairs of runs from different concurrency groups whose execution intervals intersect.
// Queued or waiting runs have not started work, so only in-progress and finished runs count.
export function overlaps(runs, t, participants = { ace: true }) {
  const working = runs.filter((r) => r.end !== null || r.state === 'in_progress');
  const out = [];
  for (let i = 0; i < working.length; i++)
    for (let j = i + 1; j < working.length; j++) {
      const a = working[i],
        b = working[j];
      if (a.group === b.group) continue;
      const start = Math.max(a.start, b.start),
        end = Math.min(a.end ?? t, b.end ?? t);
      if (end - start < 1) continue;
      // Both sides must take the same page lock store for a shared post to be protected.
      const guarded =
        a.locks && a.locks === b.locks
          ? 'yes'
          : [a, b].every((x) => x.locks || participants[x.engine] !== false)
            ? 'unverified'
            : 'no';
      const side = ({ engine, file, id, state }) => ({ engine, file, id, state });
      out.push({ a: side(a), b: side(b), start, seconds: end - start, live: !a.end || !b.end, guarded });
    }
  return out.sort((x, y) => y.start - x.start).slice(0, 25);
}

// ACE's key_for(): host without www, path without trailing slash, no query or fragment.
export async function lockKey(url) {
  const u = new URL(url);
  const n = u.hostname.toLowerCase().replace(/^www\./, '') + u.pathname.replace(/\/+$/, '');
  const digest = await crypto.subtle.digest('SHA-1', new TextEncoder().encode(n));
  const hex = [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('');
  return n.split('/')[0] + '/' + hex.slice(0, 20) + '.json';
}

export async function lockStore(env, t) {
  const ace = byId.ace;
  const commits = await github(env, ace, 'commits?sha=' + LOCK_BRANCH + '&per_page=100');
  check(Array.isArray(commits));
  const changes = commits
    .map((c) => ({
      sha: sha(c?.sha),
      date: seconds(c?.commit?.committer?.date),
      actor: clip(c?.author?.login || c?.commit?.author?.name || 'unknown', 60),
      url: /^lock (https?:\/\/\S+) fence \d+/.exec(c?.commit?.message || '')?.[1] || null,
    }))
    .filter((c) => c.sha && c.date && c.url);
  const actors = {};
  for (const c of changes) actors[c.actor] = (actors[c.actor] || 0) + 1;
  // Holders expire after 30 minutes, so only pages touched in that time can still be held.
  const head = sha(commits[0]?.sha),
    recent = [...new Set(changes.filter((c) => c.date > t - 1800).map((c) => c.url))].slice(0, 8);
  const live = [];
  if (head)
    await Promise.all(
      recent.map(async (url) => {
        try {
          const record = await raw(ace, head, 'locks/' + (await lockKey(url)));
          for (const h of Array.isArray(record?.holders) ? record.holders : []) {
            const expires = seconds(h?.expires);
            if (expires > t)
              live.push({
                url: /^https?:\/\/[^\s"'<>]+$/.test(record?.url) ? clip(record.url, 300) : url,
                engine: clip(h.engine, 16),
                scopes: Array.isArray(h.scopes) ? h.scopes.map((s) => clip(s, 24)).slice(0, 6) : [],
                expires,
              });
          }
        } catch {
          /* a missing or unreadable record is not a live lock */
        }
      }),
    );
  return {
    head,
    changes: changes.length,
    last: changes[0]?.date ?? null,
    day: changes.filter((c) => c.date > t - 86400).length,
    ace: actors[ACE_IDENTITY] || 0,
    other: changes.length - (actors[ACE_IDENTITY] || 0),
    actors: Object.entries(actors)
      .sort((x, y) => y[1] - x[1])
      .slice(0, 6)
      .map(([name, n]) => ({ name, n })),
    live: live.sort((x, y) => x.expires - y.expires),
  };
}
function check(ok) {
  if (!ok) {
    const e = new Error('Unexpected GitHub response.');
    e.status = 502;
    throw e;
  }
}

async function writerRuns(env, w, t, perPage = 20) {
  const since = new Date((t - WINDOW) * 1000).toISOString().slice(0, 10);
  const r = await github(
    env,
    byId[w.engine],
    'actions/workflows/' +
      w.file +
      '/runs?per_page=' +
      perPage +
      '&exclude_pull_requests=true&created=%3E%3D' +
      since,
  );
  check(Array.isArray(r?.workflow_runs));
  return r;
}

// Live check used before starting a writer: every WordPress writer queued or running now.
export async function activeWriters(env, t) {
  const lists = await Promise.all(
    WRITERS.map((w) =>
      github(env, byId[w.engine], 'actions/workflows/' + w.file + '/runs?per_page=5&exclude_pull_requests=true'),
    ),
  );
  return lists.flatMap((r, i) => {
    check(Array.isArray(r?.workflow_runs));
    return r.workflow_runs
      .filter((x) => ACTIVE.includes(x.status))
      .map((x) => writerRun(x, WRITERS[i], t))
      .filter(Boolean);
  });
}

export async function radarData(env, t) {
  const [lists, locks] = await Promise.all([
    Promise.all(WRITERS.map((w) => writerRuns(env, w, t).catch(() => null))),
    lockStore(env, t).catch(() => null),
  ]);
  check(lists.some(Boolean) || locks);
  const runs = [];
  const writers = WRITERS.map((w, i) => {
    const r = lists[i];
    if (!r) return { engine: w.engine, file: w.file, ok: false, active: [], ran: 0 };
    const mine = r.workflow_runs.map((x) => writerRun(x, w, t)).filter(Boolean);
    runs.push(...mine);
    const oldest = seconds(r.workflow_runs.at(-1)?.created_at);
    return {
      engine: w.engine,
      file: w.file,
      ok: true,
      total: int(r.total_count),
      // A full page means older runs in the window were not read.
      since: r.workflow_runs.length < (int(r.total_count) ?? 0) && oldest ? oldest : t - WINDOW,
      ran: mine.filter((x) => x.end !== null).length,
      active: mine.filter((x) => x.end === null).map(({ id, state, start, event }) => ({ id, state, start, event })),
      last: mine.find((x) => x.end !== null) || null,
    };
  });
  // Without lock evidence nobody is known to be outside the store.
  const participants = locks ? { aeo: locks.other > 0 ? undefined : false, index: locks.other > 0 ? undefined : false } : {};
  return { checked: t, window: WINDOW, writers, overlaps: overlaps(runs, t, participants), locks };
}
