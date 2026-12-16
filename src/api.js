import {
  ALL,
  CORE,
  SITES,
  OWNER_FOR,
  validSite,
  id,
  hash,
  now,
  clip,
  safeEngine,
  sameSecret,
  check,
  error,
} from './registry.js';
import { one, ready, snapshot, run, stmt, cleanup } from './store.js';
import { sync } from './sources.js';
import { runner, setGate, resolve } from './coordination.js';
import { controlsOn, preview, execute, reconcile, queue, decide } from './commands.js';

const headers = {
  'Content-Type': 'application/json; charset=utf-8',
  'Cache-Control': 'private, no-store, max-age=0',
  'X-Content-Type-Options': 'nosniff',
  'Content-Security-Policy': "default-src 'none'; frame-ancestors 'none'",
  'X-Robots-Tag': 'noindex, nofollow',
};
const reply = (data, status = 200, extra = {}) =>
  new Response(JSON.stringify(data), { status, headers: { ...headers, ...extra } });
const SESSION = '__Host-wcc';
const cookie = (s, max) =>
  SESSION + '=' + s + '; Path=/; Max-Age=' + max + '; Secure; HttpOnly; SameSite=Strict';
async function bodyOf(request) {
  check(
    request.headers.get('content-type')?.split(';')[0] === 'application/json',
    415,
    'Use application/json.',
  );
  check(Number(request.headers.get('content-length')) <= 8192, 413, 'Payload too large.');
  const reader = request.body?.getReader();
  check(reader, 400, 'JSON payload required.');
  let data = '',
    size = 0;
  const decoder = new TextDecoder();
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.length;
    if (size > 8192) {
      await reader.cancel();
      error(413, 'Payload too large.');
    }
    data += decoder.decode(value, { stream: true });
  }
  let obj;
  try {
    obj = JSON.parse(data + decoder.decode());
  } catch {
    error(400, 'Malformed JSON.');
  }
  check(obj && typeof obj === 'object' && !Array.isArray(obj));
  return obj;
}
function config(env, url) {
  const missing = [];
  if (!env.DB?.prepare) missing.push('DB');
  if (
    typeof env.WCC_ADMIN_KEY !== 'string' ||
    env.WCC_ADMIN_KEY.length < 32 ||
    env.WCC_ADMIN_KEY.length > 512
  )
    missing.push('WCC_ADMIN_KEY');
  if (
    !env.WCC_ORIGIN ||
    env.WCC_ORIGIN !== url.origin ||
    (url.protocol !== 'https:' && url.hostname !== '127.0.0.1')
  )
    missing.push('WCC_ORIGIN');
  return missing;
}
async function auth(req, env, body, t) {
  const db = env.DB;
  const ip = await hash((req.headers.get('cf-connecting-ip') || 'local') + '|' + env.WCC_ADMIN_KEY);
  const turn = await one(
    db,
    `INSERT INTO throttle(ip,attempt,until) VALUES(?,1,?) ON CONFLICT(ip) DO UPDATE SET
    attempt=CASE WHEN until<=? THEN 1 ELSE attempt+1 END,until=CASE WHEN until<=? THEN ? ELSE until END RETURNING attempt`,
    ip,
    t + 600,
    t,
    t,
    t + 600,
  );
  check(turn.attempt <= 8, 429, 'Try again in ten minutes.');
  check(await sameSecret(body.key, env.WCC_ADMIN_KEY), 401, 'Sign-in failed.');
  const token = id() + id(),
    digest = await hash(token + ':' + env.WCC_ADMIN_KEY);
  await db.batch([
    stmt(db, 'DELETE FROM throttle WHERE ip=?', ip),
    stmt(db, 'INSERT INTO auth(digest,expiry) VALUES(?,?)', digest, t + 28800),
  ]);
  await cleanup(db, t);
  return reply({ ok: true }, 200, { 'Set-Cookie': cookie(token, 28800) });
}
async function session(request, env, t) {
  const token = (request.headers.get('cookie') || '').match(
    /(?:^|;\s*)__Host-wcc=([0-9a-f-]{72})(?:;|$)/,
  )?.[1];
  check(token, 401, 'Please sign in.');
  const digest = await hash(token + ':' + env.WCC_ADMIN_KEY);
  const session = await one(env.DB, 'SELECT expiry FROM auth WHERE digest=? AND expiry>?', digest, t);
  check(session, 401, 'Session expired.');
  return digest;
}
function runners(env) {
  try {
    return JSON.parse(env.WCC_RUNNER_KEYS || '{}') || {};
  } catch {
    return {};
  }
}
// Authentication is not enrollment. A valid key alone permits observation only.
// Intersect the operator's per-site grant with static ownership; no wildcards.
function permissions(env) {
  let grants;
  try {
    grants = JSON.parse(env.WCC_ENROLLMENT || '{}');
  } catch {
    return [];
  }
  const keys = runners(env);
  return Object.entries(OWNER_FOR).flatMap(([scope, engine]) => {
    const token = keys[engine];
    if (
      typeof token !== 'string' ||
      token.length < 32 ||
      token.length > 505 ||
      [env.WCC_ADMIN_KEY, env.GITHUB_READ_TOKEN, env.WCC_ACTIONS_TOKEN].includes(token) ||
      Object.values(keys).filter((v) => v === token).length !== 1
    )
      return [];
    return SITES.filter((s) => Array.isArray(grants?.[engine]?.[s]) && grants[engine][s].includes(scope)).map(
      (site) => ({ site, scope, engine }),
    );
  });
}
async function dispatch(request, env) {
  const url = new URL(request.url),
    path = url.pathname.slice(5),
    t = now(),
    db = env.DB;
  const missing = config(env, url);
  if (path === 'setup' && request.method === 'GET') return reply({ ready: !missing.length, missing });
  check(!missing.length, 503, 'This deployment is not configured for private access.');
  check(['GET', 'POST'].includes(request.method), 405, 'Unsupported method.');
  if (path === 'coordinate') {
    check(request.method === 'POST' && !request.headers.get('origin'), 403, 'Server-side runners only.');
    const engine = request.headers.get('x-wcc-engine'),
      keys = runners(env);
    const secret = keys[engine];
    check(
      safeEngine(engine) &&
        typeof secret === 'string' &&
        ![env.WCC_ADMIN_KEY, env.GITHUB_READ_TOKEN, env.WCC_ACTIONS_TOKEN].includes(secret) &&
        Object.values(keys).filter((v) => v === secret).length === 1 &&
        (await sameSecret(request.headers.get('authorization'), 'Bearer ' + secret)) &&
        secret.length >= 32,
      401,
      'Invalid runner token.',
    );
    await ready(db);
    const input = await bodyOf(request);
    const enrolled = permissions(env);
    const allowed = (site, scope) =>
      enrolled.some((g) => g.engine === engine && g.site === site && g.scope === scope);
    return reply(await runner(db, engine, input, now(), allowed));
  }
  if (request.method === 'POST')
    check(
      request.headers.get('origin') === url.origin && request.headers.get('x-wcc-request') === 'owner',
      403,
      'Same-origin owner request required.',
    );
  else check(path === 'state', 405, 'Use POST.');
  if (path === 'login' && request.method === 'POST') {
    await ready(db);
    return auth(request, env, await bodyOf(request), t);
  }
  if (!request.headers.has('cookie')) error(401, 'Please sign in.');
  await ready(db);
  const actor = await session(request, env, t);
  if (path === 'state' && request.method === 'GET') {
    const snapshotData = await snapshot(db);
    return reply({
      stamp: t,
      engines: ALL,
      sites: SITES,
      core: CORE,
      owners: OWNER_FOR,
      grants: permissions(env),
      readToken: !!env.GITHUB_READ_TOKEN,
      actions: controlsOn(env),
      ...snapshotData,
    });
  }
  check(request.method === 'POST', 405, 'Use POST.');
  const data = await bodyOf(request);
  switch (path) {
    case 'logout':
      await run(db, 'DELETE FROM auth WHERE digest=?', actor);
      return reply({ ok: true }, 200, { 'Set-Cookie': cookie('', 0) });
    case 'sync':
      return reply(await sync(db, env, data.key, t));
    case 'gate':
      return reply(await setGate(db, data, t));
    case 'resolve':
      check(data.confirm === 'STOPPED ' + data.fence, 400, 'Confirm the original process has stopped.');
      return reply(await resolve(db, data.fence, data.proof, data.outcome, t));
    case 'preview':
      return reply(await preview(db, env, actor, data, t));
    case 'execute':
      return reply(await execute(db, env, actor, data, t));
    case 'reconcile':
      return reply(await reconcile(db, env, data, t));
    case 'queue':
      return reply(await queue(db, data, t));
    case 'decide':
      return reply(await decide(db, data, t));
    default:
      error(404, 'Unknown API operation.');
  }
}
const DAILY_D1_LIMIT = /\bexceeded D1['’]s free[ -]tier daily row (?:read|write) limit\b/i;
function isDailyD1Limit(error) {
  // D1 binds provider messages in nested causes in some runtimes. Do not copy
  // raw errors, query text, database identifiers, or credentials into the UI.
  for (let depth = 0, e = error; e && depth < 5; depth++, e = e.cause) {
    if (typeof e.message === 'string' && DAILY_D1_LIMIT.test(e.message)) return true;
  }
  return false;
}
export async function handle(request, env) {
  try {
    return await dispatch(request, env);
  } catch (e) {
    if (isDailyD1Limit(e)) {
      const reset = new Date((Math.floor(Date.now() / 86400000) + 1) * 86400000);
      return reply(
        {
          error: 'Cloudflare reached its account-wide daily database limit. This is not a sign-in key error.',
          code: 'D1_DAILY_QUOTA_EXCEEDED',
          retryAt: reset.toISOString(),
        },
        503,
        { 'Retry-After': reset.toUTCString() },
      );
    }
    return reply(
      { error: e.status ? e.message : 'Request could not be completed. Check the D1 binding and logs.' },
      e.status || 500,
    );
  }
}
