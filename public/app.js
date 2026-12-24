import {
  icon,
  esc,
  fmt,
  pct,
  num,
  date,
  stamp,
  now,
  fresh,
  badge,
  external,
  tag,
  empty,
  btn,
  linkButton,
  change,
  collective,
  trend,
  STATE_EVERY,
  applyState,
  limitEnd,
  limitText,
} from './view.js';
const $ = (s) => document.querySelector(s);
const PAGES = {
  overview: ['Overview', 'grid'],
  inbox: ['Inbox', 'check'],
  sites: ['Websites', 'globe'],
  engines: ['Engines', 'layers'],
  safety: ['Coordination', 'shield'],
  log: ['Activity', 'history'],
};
const title = {
  overview: 'Portfolio overview',
  inbox: 'Inbox',
  sites: 'Website performance',
  engines: 'Engine control',
  safety: 'Coordination',
  log: 'Activity log',
};
// The old review-queue address opens the Inbox, where that queue now lives.
const pageOf = (k) => (k === 'queue' ? 'inbox' : Object.hasOwn(PAGES, k) ? k : 'overview');
let data = null,
  base = null, // the last state answer as the server gave it, before this browser's own copies are merged in
  asked = 0,
  limited = 0, // until then (ms) the page asks nothing by itself: the daily database limit is used up
  page = 'overview',
  span = 28,
  metric = 'clicks',
  syncing = false,
  filter = '',
  filterStatus = 'all',
  level = 'all',
  sortKey = 'impressions',
  openType = '',
  openId = '',
  ticket = null,
  timer;
const drawer = $('#drawer');
const domain = (d) => '<span class="domain">' + esc(d) + '</span>';
const registry = (id) => data.engines.find((e) => e.id === id);
const src = (k) => data.sources[k] || {};
const val = (k) => src(k).value;
const linkData = (s) => val('links')?.report?.sites?.[s];
const gated = (k) => data.gates.some((g) => g.name === k);
const iconFor = {
  index: 'globe',
  aeo: 'spark',
  ace: 'trend',
  links: 'external',
  growth: 'activity',
  hermes: 'layers',
};
const ownerName = (id) => registry(id)?.name || id;
const engineIcon = (id) => '<span class="tile ' + id + '">' + icon(iconFor[id], 19) + '</span>';
const sourceLink = (engine, file, ref = 'main', label = 'Source') =>
  external(registry(engine).github + '/blob/' + ref + '/' + file, label);
const titleRow = (name, action = '') =>
  '<div class="panel-top"><h2>' + esc(name) + '</h2>' + action + '</div>';
const keyValue = (label, value) =>
  '<div class="kv"><span>' + esc(label) + '</span><b>' + value + '</b></div>';
const rawTime = () => Math.max(0, ...Object.values(data.sources).map((s) => s.stamp));
const activeTasks = () => data.tasks.filter((t) => ['queued', 'reviewing'].includes(t.status));
function opportunities(site) {
  const found = [];
  const urls = new Set(activeTasks().map((t) => t.url));
  for (const s of site ? [site] : data.core) {
    const state = src(s);
    if (!state.value || state.problem || state.stamp <= now() - 86400) continue;
    for (const o of state.value.opportunities || []) {
      if (!fresh(o.date) || data.tasks.some((t) => t.body.key === o.key && t.body.date === o.date)) continue;
      found.push({ ...o, site: s });
    }
  }
  return found
    .sort((a, b) => b.score - a.score || a.site.localeCompare(b.site))
    .filter((o) => {
      if (urls.has(o.url)) return false;
      urls.add(o.url);
      return true;
    });
}
function toast(message) {
  clearTimeout(timer);
  $('#toast').textContent = message;
  $('#toast').hidden = false;
  timer = setTimeout(() => ($('#toast').hidden = true), 5600);
}
function lock() {
  data = base = null;
  close();
  $('#rail').classList.remove('open');
  $('#menu').setAttribute('aria-expanded', 'false');
  $('#toast').hidden = true;
  $('#main').replaceChildren();
  $('#detail').replaceChildren();
  $('#shell').hidden = true;
  $('#login').hidden = false;
  $('#auth').hidden = false;
  $('#lock-text').textContent = 'Use your private owner key to view the workspace.';
  $('#key').value = '';
  $('#auth-error').textContent = '';
  $('#key').focus();
}
async function request(path, body) {
  const r = await fetch(
    '/api/' + path,
    body === undefined
      ? {
          cache: 'no-store',
          // The version already on this page: the server then reads and sends only what changed.
          ...(path === 'state' && base?.version ? { headers: { 'X-WCC-Have': base.version } } : {}),
        }
      : {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'X-WCC-Request': 'owner' },
          body: JSON.stringify(body),
          cache: 'no-store',
        },
  );
  const result = await r
    .json()
    .catch(() => ({ error: 'Pages Functions are unavailable. Check your build and bindings.' }));
  if (r.status === 401 && path !== 'login') lock();
  if (limitEnd(result)) {
    limited = limitEnd(result);
    if (data) render();
    throw new Error(result.error + ' Try again after ' + stamp(result.retryAt) + ' (your local time).');
  }
  if (!r.ok || result.error) throw new Error(result.error || 'Request failed.');
  return result;
}
// This browser keeps the last synced sources, so the dashboard opens instantly and keeps
// working when Cloudflare's daily database limit is reached. Cleared on sign-out.
const CACHE = 'wcc-sources-v1';
const SHARED = ['radar', 'inbox'];
const TTL = (k) => (SHARED.includes(k) ? 300 : data.engines.some((e) => e.id === k) ? 900 : 3600);
function kept() {
  try {
    return JSON.parse(localStorage.getItem(CACHE)) || {};
  } catch {
    return {};
  }
}
function keep() {
  try {
    const good = Object.fromEntries(
      Object.entries(data.sources).filter(([, v]) => v?.value && Number.isFinite(v.stamp)),
    );
    localStorage.setItem(CACHE, JSON.stringify(good));
  } catch {
    /* storage full or disabled: the dashboard still works without it */
  }
}
function merged(server, keys) {
  const out = { ...server };
  for (const [k, v] of Object.entries(kept()))
    if (keys.includes(k) && v?.value && Number.isFinite(v.stamp) && !(out[k]?.stamp >= v.stamp))
      out[k] = { stamp: v.stamp, value: v.value, problem: null, retry: 0, busy: 0 };
  return out;
}
const storageDown = () => data && data.storage && !data.storage.ok;
async function reload() {
  base = applyState(base, await request('state'));
  asked = now();
  limited = limitEnd(base.storage);
  data = {
    ...base,
    sources: merged(base.sources, [...base.engines.map((e) => e.id), ...base.core, ...SHARED]),
  };
  keep();
  $('#login').hidden = true;
  $('#shell').hidden = false;
  page = pageOf(location.hash.slice(1));
  render();
}
async function bootstrap() {
  $('#seal').innerHTML = icon('lock', 26);
  $('#menu').innerHTML = icon('menu');
  $('#quick').innerHTML = icon('search') + '<span>Find</span><kbd>/</kbd>';
  $('#logout').innerHTML = icon('lock') + 'Sign out';
  try {
    const setup = await request('setup');
    if (!setup.ready) {
      $('#lock-title').textContent = 'Finish secure setup';
      $('#lock-text').textContent = 'This site is locked until the Pages project has these settings:';
      $('#setup').innerHTML =
        setup.missing.map((s) => '<code>' + esc(s) + '</code>').join(' ') +
        '<p>Set them on the production project, then redeploy. Previews stay locked.</p>' +
        external(
          'https://github.com/douphealth/websites-command-center#deploy-on-cloudflare-pages',
          'Deployment guide',
        );
      return;
    }
    await reload();
    await (rawTime() ? freshen() : sync());
  } catch (e) {
    if ($('#auth').hidden) $('#auth-error').textContent = e.message;
  }
}
$('#auth').addEventListener('submit', async (e) => {
  e.preventDefault();
  const button = e.target.querySelector('button');
  button.disabled = true;
  try {
    const key = $('#key').value;
    $('#key').value = '';
    await request('login', { key });
    await reload();
    $('#main').focus({ preventScroll: true });
    await (rawTime() ? freshen() : sync());
  } catch (e) {
    $('#auth-error').textContent = e.message;
  } finally {
    button.disabled = false;
  }
});
// Sources past their refresh window are re-read in the background, so an open page stays current
// without a click. Each source keeps its own window (5 min to 1 hour); failed ones wait for their retry.
const allKeys = () => [...data.engines.map((e) => e.id), ...data.core, ...SHARED];
function freshen() {
  if (!data || syncing) return;
  const stale = allKeys().filter((k) => !(src(k).stamp > now() - TTL(k)) && !(src(k).retry > now()));
  if (stale.length) return sync(stale.length > 6 ? undefined : stale, true);
}
async function sync(only, quiet = false) {
  if (syncing || !data) return;
  syncing = true;
  let done = 0,
    failed = 0,
    cached = 0;
  const keys = only ? [].concat(only) : allKeys();
  const indicate = () => {
    $('#sync').disabled = true;
    $('#sync').innerHTML = icon('sync', 16) + ' ' + done + ' / ' + keys.length;
  };
  indicate();
  async function collect(key) {
    try {
      if (storageDown() && src(key).stamp > now() - TTL(key)) {
        cached++;
        return;
      }
      const r = await request('sync', { key, pin: val('aeo')?.head });
      if (r.status === 'live' && r.value) {
        data.sources[key] = { stamp: r.stamp, value: r.value, problem: null, retry: 0, busy: 0 };
        keep();
      }
      if (r.status === 'unavailable') failed++;
      if (r.status === 'cached') cached++;
    } catch {
      failed++;
    } finally {
      done++;
      indicate();
    }
  }
  try {
    // One pinned main revision is shared by the search report readers.
    if (!only) {
      keys.unshift(...keys.splice(keys.indexOf('aeo'), 1));
      await collect('aeo');
    }
    let index = only ? 0 : 1;
    async function worker() {
      while (data && index < keys.length) await collect(keys[index++]);
    }
    // Four at a time: each engine read fans out to up to 16 GitHub requests, and GitHub allows 100 concurrent.
    await Promise.all([worker(), worker(), worker(), worker()]);
    if (data) {
      await reload();
      if (!quiet || failed)
        toast(
        failed
          ? failed + ' sources unavailable. Last good observations are marked.'
          : cached === keys.length
            ? 'Sources still fresh. Engines refresh every 15 min; reports hourly.'
            : 'Sync complete. Check coverage and report dates.',
      );
    }
  } finally {
    syncing = false;
    $('#sync').disabled = false;
    $('#sync').innerHTML = icon('sync', 16) + ' Sync data';
  }
}
function render() {
  if (!data) return;
  const waiting = needsYou() + activeTasks().length;
  $('#nav').innerHTML = Object.entries(PAGES)
    .map(
      ([key, [name, glyph]]) =>
        '<a class="nav ' +
        (key === page ? 'active' : '') +
        '" href="#' +
        key +
        '" ' +
        (key === page ? 'aria-current="page"' : '') +
        '>' +
        icon(glyph) +
        name +
        (key === 'inbox' && waiting ? '<i>' + waiting + '</i>' : '') +
        '</a>',
    )
    .join('');
  $('#theme').innerHTML =
    document.documentElement.dataset.theme === 'dark'
      ? icon('sun') + 'Light theme'
      : icon('moon') + 'Dark theme';
  $('#crumb').textContent = PAGES[page][0];
  const last = rawTime();
  $('#sync-status').textContent = last ? 'Synced ' + stamp(last) : 'No sync yet';
  if (!syncing) $('#sync').innerHTML = icon('sync', 16) + ' Sync data';
  const recent = data.runners.filter((r) => r.stamp > now() - 900).length;
  $('#rail-state').innerHTML =
    '<div class="rail-note">' +
    icon('shield', 16) +
    ' Coordination</div><b>' +
    recent +
    ' of ' +
    data.engines.length +
    ' runners reporting</b><div class="segments">' +
    data.engines.map((_, i) => '<i class="' + (i < recent ? 'on' : '') + '"></i>').join('') +
    '</div><small>' +
    (gated('all') ? 'New reservations paused' : 'Heartbeat ≠ enforced writes') +
    '</small>';
  const issues = Object.values(data.sources).filter((r) => r.problem).length;
  const subtitle = {
    overview: 'Search demand, engine status and what is waiting for you.',
    inbox: 'Everything the six engines ask of you, from their own GitHub issues. Decide here; the engine does the work.',
    sites: 'Search Console windows, inspection coverage and LinkForge observations.',
    engines: 'Check code, schedules and runtime evidence separately.',
    safety: 'One owner per capability. One active writer per resolved post.',
    log: 'Owner decisions, GitHub actions and participating runner events.',
  };
  $('#main').innerHTML =
    (data.demo
      ? '<div class="callout amber">Isolated demo · all numbers are simulated · external writes disabled</div>'
      : '') +
    (Date.now() < limited || storageDown()
      ? '<div class="callout amber">' +
        icon('history', 17) +
        '<span>' +
        (Date.now() < limited
          ? limitText(limited)
          : 'The database is unavailable right now. You are seeing live GitHub data and this browser’s last copy. Holds, review queue and GitHub actions return when it resets.') +
        '</span></div>'
      : '') +
    (gated('all')
      ? '<div class="callout amber">New hub reservations are paused. Work already started and independent jobs may still run.</div>'
      : '') +
    (issues
      ? '<div class="callout amber">' +
        issues +
        ' source checks failed. Cached values are excluded from current totals. ' +
        linkButton('issues', 'Inspect') +
        '</div>'
      : '') +
    '<div class="headline"><div><h1>' +
    title[page] +
    '</h1><p>' +
    subtitle[page] +
    '</p></div>' +
    (['overview', 'sites'].includes(page)
      ? '<div class="seg" aria-label="Search comparison window">' +
        [7, 28]
          .map(
            (n) =>
              '<button data-act="span" data-value="' +
              n +
              '" aria-pressed="' +
              (span === n) +
              '">' +
              n +
              ' days</button>',
          )
          .join('') +
        '</div>'
      : '') +
    '</div>' +
    { overview, inbox, sites, engines, safety, log }[page]();
}
function kpi(label, n, glyph, sub) {
  return (
    '<div class="kpi"><div class="eyeblock">' +
    esc(label) +
    icon(glyph, 17) +
    '</div><strong>' +
    n +
    '</strong><div>' +
    sub +
    '</div></div>'
  );
}
const runLink = (engine, id, text) => external(registry(engine).github + '/actions/runs/' + id, text);
// Workflow health from the last engine sync. Older cached snapshots only carry the CI run.
const HEALTH = {
  failing: ['Failing', 'bad'],
  running: ['Running', 'warn'],
  ok: ['Passing', 'good'],
  idle: ['Skipped', 'muted'],
  none: ['No run on main', 'muted'],
  dormant: ['Old failure', 'muted'],
  disabled: ['Disabled', 'warn'],
  unknown: ['Unreadable', 'warn'],
};
const healthBadge = (h) => badge(...(HEALTH[h] || HEALTH.unknown));
function flowsOf(id) {
  const v = val(id);
  if (!v || src(id).problem) return [];
  if (Array.isArray(v.flows)) return v.flows;
  const ci = v.ci ? [{ file: registry(id).ci, name: 'CI', last: v.ci, health: v.ci.state === 'failure' ? 'failing' : 'ok' }] : [];
  return ci;
}
const failingFlows = () =>
  data.engines.flatMap((e) =>
    src(e.id).stamp >= now() - 6 * 3600
      ? flowsOf(e.id)
          .filter((f) => f.health === 'failing')
          .map((f) => ({ ...f, engine: e.id }))
      : [],
  );
function flowSummary(id) {
  const flows = flowsOf(id);
  if (!flows.length) return '—';
  const failing = flows.filter((f) => f.health === 'failing').length;
  return (
    (failing ? badge(failing + ' failing', 'bad') + ' ' : '') +
    fmt(flows.filter((f) => f.health === 'ok').length) +
    ' passing · ' +
    fmt(flows.length) +
    (val(id).discovered ? ' on main' : ' registered')
  );
}
function flowRow(id, f) {
  return (
    '<div class="rowitem"><div class="apart">' +
    external(registry(id).github + '/actions/workflows/' + f.file, f.name || f.file) +
    healthBadge(f.health) +
    '</div><p>' +
    (f.last ? runLink(id, f.last.id, stamp(f.last.date) + ' · ' + f.last.event + ' · ' + f.last.state.replace('_', ' ')) : 'No run on main') +
    (f.state && f.state !== 'active' ? ' · ' + esc(f.state.replace('_', ' ')) : '') +
    (registry(id).run?.[f.file]?.writes ? ' · writes WordPress' : '') +
    '</p>' +
    (f.reasons || []).map((r) => '<p class="reason">' + esc(r) + '</p>').join('') +
    '</div>'
  );
}
const writerName = (w) => ownerName(w.engine) + ' · ' + w.file.replace(/\.yml$/, '');
const span2 = (s) => (s < 90 ? s + ' s' : s < 5400 ? Math.round(s / 60) + ' min' : (s / 3600).toFixed(1) + ' h');
function radarState() {
  const r = val('radar');
  if (!r || src('radar').problem) return null;
  const live = r.writers.flatMap((w) => w.active.map((a) => ({ ...a, engine: w.engine, file: w.file })));
  return {
    r,
    live,
    writing: live.filter((a) => a.state === 'in_progress'),
    unguarded: r.overlaps.filter((o) => o.guarded === 'no'),
    unverified: r.overlaps.filter((o) => o.guarded === 'unverified'),
  };
}
const protection = {
  yes: ['Page locks', 'good'],
  unverified: ['Unverified', 'warn'],
  no: ['No shared lock', 'bad'],
};
function radarPanel() {
  const refresh = btn('resync', 'Check now', 'radar', 'quiet'),
    x = radarState();
  if (!x)
    return (
      '<section class="panel">' +
      titleRow('Conflict radar', refresh) +
      empty(
        src('radar').problem ? 'Radar unavailable' : 'Not checked yet',
        src('radar').problem || 'Sync data to read live GitHub runs and the shared page-lock store.',
      ) +
      '</section>'
    );
  const { r, live, writing, unguarded, unverified } = x,
    L = r.locks;
  const level =
    writing.length > 1
      ? badge('Writers running together', 'bad')
      : unguarded.length
        ? badge(unguarded.length + ' unguarded overlaps', 'bad')
        : unverified.length
          ? badge('Overlaps to verify', 'warn')
          : badge('No overlap seen', 'good');
  return (
    '<section class="panel" id="radar">' +
    titleRow('Conflict radar', '<div class="flex">' + level + refresh + '</div>') +
    '<p class="meta">AEO, Amazon Engine and Index Engine hold WordPress logins for the same sites. Evidence: GitHub run history of every writer workflow (' +
    r.window / 3600 +
    ' h) and the shared lock store amazon-optimization@ace-locks · checked ' +
    stamp(r.checked) +
    '.</p>' +
    (writing.length > 1
      ? '<div class="callout rose">' +
        icon('warn', 17) +
        '<span>' +
        esc(writing.map(writerName).join(' and ')) +
        ' are running at the same time. Pause one in Engines if they edit the same posts.</span></div>'
      : '') +
    '<div class="radar"><div><h3>Running now</h3>' +
    (live.length
      ? live
          .map(
            (a) =>
              '<div class="kv"><span>' +
              esc(writerName(a)) +
              '</span><b>' +
              runLink(a.engine, a.id, a.state.replace('_', ' ') + ' · ' + stamp(a.start)) +
              '</b></div>',
          )
          .join('')
      : '<p class="meta">No WordPress writer is queued or running.</p>') +
    '</div><div><h3>Shared page locks</h3>' +
    (L
      ? keyValue('Lock changes · 24 h', fmt(L.day)) +
        keyValue('Last lock change', L.last ? stamp(L.last) : 'None in history') +
        keyValue(
          'Lock writers · last ' + L.changes,
          esc(L.actors.map((a) => (a.name === 'github-actions[bot]' ? 'ACE' : a.name) + ' ' + a.n).join(' · ') || 'None'),
        ) +
        (L.live.length
          ? L.live
              .map((h) =>
                keyValue(
                  'Held by ' + h.engine.toUpperCase() + ' · ' + h.scopes.join(', '),
                  external(h.url, h.url.replace(/^https?:\/\//, '').slice(0, 48)) + '<small>until ' + stamp(h.expires) + '</small>',
                ),
              )
              .join('')
          : '<p class="meta">No page is locked right now.</p>')
      : '<p class="meta">Lock store unavailable.</p>') +
    '</div></div>' +
    (L && L.other === 0
      ? '<div class="callout amber">' +
        icon('warn', 17) +
        '<span><b>Only ACE takes shared page locks.</b> AEO and Index Engine saves skip the lock store, so an AEO fix can overwrite a post ACE is editing. Fix at source: add the AEO_LOCKS_URL and AEO_LOCKS_TOKEN secrets in aeo-optimization, then set its AEO_SHARED_LOCKS variable to enforce.</span>' +
        external('https://github.com/douphealth/aeo-optimization/blob/main/.github/workflows/aeo-autopilot.yml', 'AEO setting') +
        '</div>'
      : '') +
    '<h3>Overlapping writer runs</h3>' +
    (r.overlaps.length
      ? '<div class="scroll"><table><thead><tr><th>Started</th><th>Writers</th><th>Overlap</th><th>Protection</th></tr></thead><tbody>' +
        r.overlaps
          .map(
            (o) =>
              '<tr><td>' +
              stamp(o.start) +
              (o.live ? ' · live' : '') +
              '</td><td>' +
              runLink(o.a.engine, o.a.id, writerName(o.a)) +
              '<small>' +
              runLink(o.b.engine, o.b.id, writerName(o.b)) +
              '</small></td><td>' +
              span2(o.seconds) +
              '</td><td>' +
              badge(...protection[o.guarded]) +
              '</td></tr>',
          )
          .join('') +
        '</tbody></table></div>'
      : empty('No overlapping writer runs', 'Within the runs read below. Skipped runs never reach a write.')) +
    '<details><summary>Coverage</summary>' +
    r.writers
      .map((w) =>
        keyValue(
          writerName(w),
          w.ok
            ? fmt(w.ran) + ' executed runs since ' + date(w.since)
            : badge('Unavailable', 'warn'),
        ),
      )
      .join('') +
    '<p class="meta">Same-group runs are serialized by GitHub and never counted. Overlap means both processes were live, not that they edited the same post.</p></details>' +
    '</section>'
  );
}
function overview() {
  const m = collective(data.sources, data.core, span);
  const candidates = opportunities(),
    used = new Set();
  const top = candidates
    .filter((o) => {
      if (used.has(o.site)) return false;
      used.add(o.site);
      return true;
    })
    .slice(0, 3);
  const alerts = failingFlows();
  const attention = data.ops.filter(
    (o) => o.phase === 'uncertain' || (o.phase === 'committing' && o.lease_until <= now()),
  );
  const radar = radarState();
  const clash = radar
    ? [
        radar.writing.length > 1 ? radar.writing.length + ' WordPress writers running at once' : '',
        radar.unguarded.length ? radar.unguarded.length + ' unguarded writer overlaps in 72 h' : '',
        radar.r.locks?.other === 0 ? 'AEO saves skip the shared page locks' : '',
      ].filter(Boolean)
    : [];
  return (
    '<section class="kpis">' +
    kpi('Organic clicks', fmt(m.clicks), 'point', change(m.clicks, m.priorClicks)) +
    kpi('Impressions', fmt(m.impressions), 'trend', change(m.impressions, m.priorImpressions)) +
    kpi(
      'Indexed / inspected',
      fmt(m.indexed) + '<small> / ' + fmt(m.total) + '</small>',
      'globe',
      '<small>' + m.coverage + ' sites · not whole-site counts</small>',
    ) +
    kpi(
      'AI referrals',
      fmt(m.referrals),
      'spark',
      '<small>28 days · ' + m.aiCount + ' sites · not citations</small>',
    ) +
    '</section>' +
    waitingPanel() +
    handsOffPanel() +
    '<div class="two"><section class="panel">' +
    titleRow(
      'Search trend',
      '<div class="seg compact">' +
        ['clicks', 'impressions']
          .map(
            (k) =>
              '<button data-act="metric" data-value="' +
              k +
              '" aria-pressed="' +
              (k === metric) +
              '">' +
              k +
              '</button>',
          )
          .join('') +
        '</div>',
    ) +
    '<p class="meta">' +
    (m.n ? date(m.series[0].d) + ' – ' + date(m.end, true) + ' · ' : '') +
    m.n +
    ' / ' +
    data.core.length +
    ' core sites · ' +
    linkButton('coverage', 'Coverage') +
    '</p>' +
    trend(m.series, m.prior, metric) +
    '<div class="legend"><span>Current</span>' +
    (m.prior.length
      ? '<span>Previous ' + span + ' days</span>'
      : '<small>Comparable prior unavailable</small>') +
    '</div>' +
    (m.n
      ? '<details><summary>Daily data table</summary><div class="scroll"><table><thead><tr><th>Date</th><th>Clicks</th><th>Impressions</th></tr></thead><tbody>' +
        m.series
          .map(
            (d) =>
              '<tr><td>' +
              date(d.d) +
              '</td><td>' +
              fmt(d.clicks) +
              '</td><td>' +
              fmt(d.impressions) +
              '</td></tr>',
          )
          .join('') +
        '</tbody></table></div></details>'
      : '') +
    '</section><section class="panel">' +
    titleRow('Engine pulse', linkButton('goto', 'All engines', 'engines')) +
    '<p class="meta">Latest main CI and failing workflows · not a runtime health check</p><div class="engine-list">' +
    data.engines
      .map(
        (e) =>
          '<button class="engine-line" data-act="engine" data-value="' +
          e.id +
          '">' +
          engineIcon(e.id) +
          '<b>' +
          e.name +
          '</b>' +
          (alerts.some((f) => f.engine === e.id && f.file !== e.ci)
            ? badge(alerts.filter((f) => f.engine === e.id && f.file !== e.ci).length + ' failing', 'bad')
            : '') +
          ciBadge(e.id) +
          icon('next', 14) +
          '</button>',
      )
      .join('') +
    '</div></section></div>' +
    (clash.length
      ? '<div class="callout ' +
        (radar.writing.length > 1 ? 'rose' : 'amber') +
        '">' +
        icon('shield', 17) +
        '<span>' +
        esc(clash.join(' · ')) +
        '</span>' +
        linkButton('goto', 'Conflict radar', 'safety') +
        '</div>'
      : '') +
    (alerts.length
      ? '<div class="callout rose">' +
        icon('warn', 17) +
        '<span>Failing on main: ' +
        esc(
          alerts
            .slice(0, 3)
            .map((f) => ownerName(f.engine) + ' · ' + (f.name || f.file))
            .join(', ') + (alerts.length > 3 ? ' +' + (alerts.length - 3) : ''),
        ) +
        (alerts[0].reasons?.length ? '<small>' + esc(alerts[0].reasons.at(-1)) + '</small>' : '') +
        '</span>' +
        btn('engine', 'Inspect', alerts[0].engine, 'subtle') +
        '</div>'
      : '') +
    (attention.length
      ? '<div class="callout amber">' +
        icon('warn', 17) +
        '<span>' +
        attention.length +
        ' operation(s) to reconcile</span>' +
        linkButton('goto', 'Review', 'safety') +
        '</div>'
      : '') +
    (!data.readToken
      ? '<div class="callout amber">' +
        icon('lock', 17) +
        '<span>No GitHub read token. Syncs share GitHub’s anonymous 60-per-hour limit with other Cloudflare traffic and only registered workflows are checked. Add a read-only <b>GITHUB_READ_TOKEN</b> secret.</span>' +
        linkButton('settings', 'Setup') +
        '</div>'
      : '') +
    '<section class="panel"><div class="panel-top"><h2>Next decisions</h2>' +
    linkButton('goto', 'Inbox', 'inbox') +
    '</div><p class="meta">One priority per site. Evidence is dated; recommendations are not forecasts.</p>' +
    (top.length
      ? '<div class="ideas">' + top.map(idea).join('') + '</div>'
      : empty('No unreviewed suggestions', 'Incomplete, stale or already-queued evidence is not ranked.')) +
    '</section>' +
    '<section class="panel">' +
    titleRow('Websites', linkButton('goto', 'See all ' + data.sites.length, 'sites')) +
    table(siteRows(data.core).slice(0, 5)) +
    '</section>'
  );
}
// What still stops the engines from coordinating on their own. Each check reads evidence (AEO's own coordination
// report, Index Engine's workflow runs, this deployment's settings), so a step turns green only once it has landed.
const HANDS_OFF = 'https://github.com/douphealth/websites-command-center#hands-off-setup';
const HANDS_BADGE = {
  done: ['Done', 'good'],
  next: ['Your switch', 'warn'],
  wait: ['Collecting evidence', 'muted'],
  todo: ['To do', 'bad'],
  unknown: ['Unknown', 'muted'],
};
function handsOffChecks() {
  const coord = val('aeo')?.coord,
    locks = coord?.locks,
    claims = coord?.claims,
    seen = coord?.checked ? ' · AEO checked ' + coord.checked : '',
    publish = flowsOf('index').find((f) => f.file === 'coord-publish.yml');
  return [
    {
      name: 'Index Engine shares its page claims with AEO',
      state: !claims ? 'unknown' : claims.published === claims.sites ? 'done' : 'todo',
      note: !claims
        ? 'AEO’s coordination report is not loaded.'
        : claims.published +
          ' of ' +
          claims.sites +
          ' sites published' +
          seen +
          (publish?.health === 'failing' ? ' · “Publish coordination claims” is failing' : ''),
      fix: 'Setup script step 1, on the PC: stores DASHBOARD_URL and ENGINE_TOKEN from Index-Engine-Dashboard.json.',
    },
    {
      name: 'AEO takes the shared page locks before it saves',
      state: !locks
        ? 'unknown'
        : locks.mode === 'enforce' && locks.configured
          ? 'done'
          : locks.configured && locks.mode !== 'off'
            ? locks.ready
              ? 'next'
              : 'wait'
            : 'todo',
      note: !locks
        ? 'AEO’s coordination report is not loaded.'
        : locks.mode === 'off'
          ? 'Switched off by AEO_SHARED_LOCKS=off.'
          : !locks.configured
            ? 'AEO saves without page locks' + (locks.gaps[0] ? ' · ' + locks.gaps[0] : '') + seen
            : locks.mode === 'enforce'
              ? 'Enforced: AEO skips pages another engine holds' + seen
              : 'Observe: locks taken and logged, no save blocked · ' +
                (locks.ready ? 'AEO reports it is ready to enforce' : locks.gaps[0] || 'collecting evidence') +
                seen,
      fix: locks?.configured
        ? 'Setup script with -Enforce: it switches only when AEO’s report says ready.'
        : 'Setup script step 2: create the aeo-locks token; the script tests it and stores it.',
    },
    {
      name: 'The dashboard reads GitHub with its own token',
      state: data.readToken ? 'done' : 'todo',
      note: data.readToken
        ? 'Every workflow in the six repositories is checked.'
        : 'Syncs share GitHub’s anonymous 60-per-hour limit.',
      fix: 'Cloudflare: add the GITHUB_READ_TOKEN secret (guide step 3).',
    },
    {
      name: 'Inbox buttons act on GitHub',
      state: data.actions ? 'done' : 'todo',
      note: data.actions ? 'Approve, reject, undo and rebuild run from here.' : 'The buttons open GitHub instead.',
      fix: 'Cloudflare: add WCC_ENABLE_ACTIONS = yes and WCC_ACTIONS_TOKEN (guide step 3).',
    },
  ];
}
function handsOffPanel() {
  const checks = handsOffChecks(),
    done = checks.filter((c) => c.state === 'done').length;
  if (done === checks.length)
    return (
      '<div class="callout">' +
      icon('check', 17) +
      '<span>Hands-off: the engines run and coordinate on their own. Only fact checks on new content come to you, in the Inbox.</span></div>'
    );
  return (
    '<section class="panel hands-off">' +
    titleRow('Hands-off setup', external(HANDS_OFF, 'Guide')) +
    '<p class="meta">' +
    done +
    ' of ' +
    checks.length +
    ' done. Each check reads the engines’ own reports, so it turns green once the change has landed. By design, AEO drafts with new facts or on health, money and product pages still wait for your fact check.</p>' +
    checks
      .map(
        (c) =>
          '<div class="task"><div>' +
          badge(...HANDS_BADGE[c.state]) +
          '<h3>' +
          esc(c.name) +
          '</h3><small>' +
          esc(c.note + (['todo', 'next'].includes(c.state) ? ' — ' + c.fix : '')) +
          '</small></div></div>',
      )
      .join('') +
    '</section>'
  );
}
// The top of the Inbox on the overview: what needs a decision, newest first.
function waitingPanel() {
  if (!val('inbox')) return '';
  const items = inboxItems(),
    drafts = items.find((x) => x.kind === 'drafts' && x.drafts?.count),
    urgent = items.filter((x) => x.level === 'act' && x.kind !== 'drafts'),
    rows = [
      ...(drafts ? [[badge('Needs you', 'bad'), drafts.drafts.count + ' AEO drafts to approve or reject', 'AEO']] : []),
      ...urgent
        .slice(0, drafts ? 3 : 4)
        .map((x) => [badge('Needs you', 'bad'), x.title, ownerName(x.engine) + (x.summary ? ' · ' + x.summary.slice(0, 140) : '')]),
    ],
    rest = urgent.length - (rows.length - (drafts ? 1 : 0));
  return (
    '<section class="panel waiting">' +
    titleRow('Waiting for you', linkButton('goto', 'Open inbox', 'inbox')) +
    (rows.length
      ? rows
          .map(
            ([level, text, who]) =>
              '<button class="task" data-act="goto" data-value="inbox"><div>' +
              level +
              '<h3>' +
              esc(text) +
              '</h3><small>' +
              esc(who) +
              '</small></div>' +
              icon('next') +
              '</button>',
          )
          .join('') +
        (rest > 0 ? '<p class="meta">+' + rest + ' more need you · ' + items.filter((x) => x.level === 'warn').length + ' warnings</p>' : '')
      : empty('Nothing needs you right now', items.length + ' open engine notices are in the Inbox.')) +
    '</section>'
  );
}
function ciBadge(k) {
  if (src(k).problem) return badge('Unavailable', 'warn');
  if (!val(k)) return badge('Not synced');
  if (src(k).stamp < now() - 3600) return badge('Cached');
  return tag(val(k).ci?.state);
}
function idea(o) {
  return (
    '<article class="idea"><div class="apart">' +
    badge(o.confidence, o.kind === 'recovery' ? 'warn' : 'good') +
    '<small>' +
    date(o.date) +
    '</small></div><h3>' +
    esc(o.title) +
    '</h3>' +
    '<button data-act="site" data-value="' +
    esc(o.site) +
    '" class="link soft">' +
    esc(o.site) +
    '</button><p>' +
    esc(o.reason) +
    '</p>' +
    '<div class="apart">' +
    external(o.url, 'Page') +
    btn('inspect-idea', 'Review', o.site + '|' + o.key, 'subtle') +
    '</div></article>'
  );
}
function siteRows(sites) {
  return sites
    .map((s) => {
      const v = val(s),
        m = v?.windows?.[span]?.current,
        c = v?.coverage,
        ai = v?.visibility;
      const stale = !!src(s).problem || (!!v && (src(s).stamp < now() - 86400 || !fresh(v.end)));
      const status = gated('site:' + s)
        ? 'Held'
        : stale
          ? 'Stale'
          : !data.core.includes(s)
            ? 'LinkForge only'
            : !v
              ? 'Not synced'
              : c && fresh(c.inspected) && c.indexed / c.total < 0.5
                ? 'Recovery'
                : !m
                  ? 'Incomplete'
                  : 'Measured';
      return {
        s,
        status,
        m,
        c,
        ai,
        value: v,
        impressions: m?.impressions,
        clicks: m?.clicks,
        coverage: c ? c.indexed / c.total : null,
      };
    })
    .sort((a, b) =>
      sortKey === 'name'
        ? a.s.localeCompare(b.s)
        : (b[sortKey] ?? -1) - (a[sortKey] ?? -1) || a.s.localeCompare(b.s),
    );
}
function table(rows) {
  if (!rows.length) return empty('No sites match these filters.');
  return (
    '<div class="scroll"><table class="sites"><thead><tr><th>Website</th><th>Coverage</th><th>Clicks</th><th>Impressions</th><th>Position</th><th>Indexed / checked</th><th>AI visits · 28d</th><th>Live links</th></tr></thead><tbody>' +
    rows
      .map(
        ({ s, status, m, c, ai, value }) =>
          '<tr><td><button class="site-link" data-act="site" data-value="' +
          esc(s) +
          '">' +
          domain(s) +
          icon('next', 14) +
          '</button><small>' +
          esc(
            m
              ? date(m.start) + ' – ' + date(m.end)
              : linkData(s)
                ? 'LinkForge snapshot'
                : 'No complete window',
          ) +
          '</small></td><td>' +
          badge(
            status,
            ['Recovery', 'Stale', 'Held'].includes(status)
              ? 'warn'
              : status === 'Measured'
                ? 'good'
                : 'muted',
          ) +
          '</td><td>' +
          fmt(m?.clicks) +
          '</td><td>' +
          fmt(m?.impressions) +
          '</td><td>' +
          fmt(m?.position, 1) +
          '</td><td>' +
          (c ? fmt(c.indexed) + ' / ' + fmt(c.total) + (!fresh(c.inspected) ? ' · stale' : '') : '—') +
          '</td><td>' +
          fmt(ai?.referrals) +
          (ai?.end && !fresh(ai.end) ? ' · stale' : '') +
          '</td><td>' +
          fmt(linkData(s)?.live) +
          '</td></tr>',
      )
      .join('') +
    '</tbody></table></div>'
  );
}
function toolbarRows() {
  const q = filter.toLowerCase();
  return table(
    siteRows(data.sites).filter(
      (r) =>
        r.s.includes(q) &&
        (filterStatus === 'all' ||
          (filterStatus === 'core' ? data.core.includes(r.s) : r.status === filterStatus)),
    ),
  );
}
function sites() {
  return (
    '<section class="panel"><div class="filters"><input aria-label="Filter by domain" placeholder="Find a website…" id="filter" value="' +
    esc(filter) +
    '">' +
    '<select aria-label="Coverage filter" id="filterStatus">' +
    [
      ['all', 'All websites'],
      ['core', 'Core portfolio'],
      ['Recovery', 'Recovery'],
      ['Held', 'Held'],
      ['Stale', 'Stale'],
      ['Incomplete', 'Incomplete'],
      ['LinkForge only', 'LinkForge only'],
    ]
      .map(
        ([v, t]) =>
          '<option value="' + v + '" ' + (filterStatus === v ? 'selected' : '') + '>' + t + '</option>',
      )
      .join('') +
    '</select>' +
    '<select aria-label="Sort websites" id="sortKey">' +
    ['impressions', 'clicks', 'coverage', 'name']
      .map((v) => '<option value="' + v + '" ' + (sortKey === v ? 'selected' : '') + '>By ' + v + '</option>')
      .join('') +
    '</select></div><p class="meta">Nine search properties and 13 additional LinkForge sites. A dash means unknown, not zero.</p><div id="rows">' +
    toolbarRows() +
    '</div></section>'
  );
}
function reportText(e, r) {
  if (!r?.stamp) return 'No public run evidence';
  if (e.id === 'ace') return 'Breaker: ' + (r.breaker === null ? 'unknown' : r.breaker ? 'tripped' : 'clear');
  if (e.id === 'aeo') return r.label + ' · run ' + num(r.n);
  if (e.id === 'links') return num(r.published) + ' live links · ' + num(r.lost) + ' lost';
  return 'Report present';
}
function engines() {
  return (
    '<div class="callout">' +
    icon('shield') +
    '<span>' +
    (data.actions
      ? 'GitHub actions need a fresh preview and typed confirmation.'
      : 'Read-only GitHub access. Remote workflow changes are off until separately configured.') +
    '</span>' +
    linkButton('settings', 'Setup') +
    '</div>' +
    '<div class="engine-grid">' +
    data.engines
      .map((e) => {
        const v = val(e.id),
          r = v?.report,
          h = data.runners.find((x) => x.engine === e.id);
        return (
          '<section class="panel engine-card"><div class="apart"><div class="name">' +
          engineIcon(e.id) +
          '<h2>' +
          e.name +
          '</h2></div>' +
          ciBadge(e.id) +
          '</div><p>' +
          e.role +
          '</p>' +
          keyValue('Main revision', v ? external(e.github + '/commit/' + v.head, v.head.slice(0, 7)) : '—') +
          keyValue('Workflows', flowSummary(e.id)) +
          keyValue(
            'Open pull requests',
            v?.pulls ? fmt(v.pulls.length) + (v.pulls.length === 20 ? '+' : '') : '—',
          ) +
          keyValue('Runner heartbeat', h ? stamp(h.stamp) : 'Not reporting') +
          '<div class="note">' +
          esc(reportText(e, r)) +
          '<small>' +
          esc(r?.stamp ? stamp(r.stamp) : 'Deployment ≠ runtime health') +
          '</small></div>' +
          '<div class="apart">' +
          external(e.github, 'GitHub') +
          btn('engine', 'Manage', e.id, 'subtle') +
          '</div></section>'
        );
      })
      .join('') +
    '</div>'
  );
}
function gateBtn(key) {
  return btn(
    'gate',
    gated(key) ? 'Resume reservations' : 'Pause reservations',
    key,
    gated(key) ? 'subtle' : 'quiet',
  );
}
function safety() {
  const r = data.runners.filter((r) => r.stamp > now() - 900).length;
  return (
    '<section class="panel banner"><div>' +
    badge(gated('all') ? 'Hub paused' : 'Participating runners only', gated('all') ? 'warn' : 'good') +
    '<h2>' +
    r +
    ' of ' +
    data.engines.length +
    ' runners reported in the past 15 minutes</h2><p>Reservations guard clients that use this protocol. They do not stop independent schedulers, writes already started or direct WordPress edits.</p></div>' +
    gateBtn('all') +
    '</section>' +
    radarPanel() +
    '<div class="two"><section class="panel">' +
    titleRow('Active reservations') +
    (data.ops.length
      ? data.ops
          .map(
            (o) =>
              '<article class="rowitem"><div class="apart"><b>#' +
              o.fence +
              ' · ' +
              esc(ownerName(o.engine)) +
              '</b>' +
              badge(o.phase, o.phase === 'uncertain' ? 'bad' : 'warn') +
              '</div><p>' +
              esc(o.url) +
              '</p><small>' +
              esc(o.scope) +
              (o.phase === 'reserved' ? ' · expires ' + stamp(o.lease_until) : ' · held until verified') +
              '</small>' +
              (o.phase === 'uncertain' || (o.phase === 'committing' && o.lease_until <= now())
                ? btn('resolve', 'Reconcile', o.fence)
                : '') +
              '</article>',
          )
          .join('')
      : empty('No open hub reservations', 'This does not mean all external systems are idle.')) +
    '</section><section class="panel">' +
    titleRow('Holds') +
    (data.gates.length
      ? data.gates
          .map(
            (g) =>
              '<div class="rowitem"><b>' +
              esc(g.name) +
              '</b><p>' +
              esc(g.memo) +
              '</p>' +
              gateBtn(g.name) +
              '</div>',
          )
          .join('')
      : empty('No active holds', 'Pause a site from Websites or a runner from Engines.')) +
    '</section></div>' +
    '<section class="panel">' +
    titleRow('Reported overlaps', linkButton('settings', 'Protocol')) +
    '<p class="meta">AEO sibling reports. Overlap is not proof of an overwrite. Missing feeds may hide other work.</p><div class="scroll"><table><thead><tr><th>Website</th><th>Report date</th><th>Window</th><th>Edits within 3d</th><th>Inspections within 7d</th><th>Shared submissions</th><th>Index feed</th></tr></thead><tbody>' +
    data.core
      .map((s) => {
        const o = val(s)?.overlap;
        return (
          '<tr><td>' +
          domain(s) +
          '</td><td>' +
          date(o?.date) +
          (o && !fresh(o.date) ? ' · stale' : '') +
          '</td><td>' +
          fmt(o?.window) +
          'd</td><td>' +
          fmt(o?.edits) +
          '</td><td>' +
          fmt(o?.inspections) +
          '</td><td>' +
          fmt(o?.submissions) +
          '</td><td>' +
          esc(o?.indexFeed || 'Unknown') +
          '</td></tr>'
        );
      })
      .join('') +
    '</tbody></table></div></section>' +
    '<section class="panel">' +
    titleRow('Enrollment', linkButton('settings', 'Setup')) +
    '<p class="meta">This list is permission to request a reservation, not evidence that a writer is protected. Independent schedules, local jobs, retries, restores and manual saves remain monitor-only here until proven at source.</p>' +
    data.engines
      .map((e) => {
        const granted = (data.grants || []).filter((g) => g.engine === e.id);
        return (
          '<details><summary>' +
          esc(e.name) +
          ' · ' +
          (granted.length ? granted.length + ' site / scope permissions' : 'Monitor only') +
          '</summary>' +
          (granted.length
            ? granted.map((g) => keyValue(g.site, esc(g.scope))).join('')
            : '<p class="meta">No reservation access. Repository status is independent.</p>') +
          '</details>'
        );
      })
      .join('') +
    '<p class="callout amber">AEO affiliate_rel overlaps ACE affiliate compliance. Route it to ACE; do not activate two writers. Inspection, Bing and IndexNow are separate quotas owned here by Index Engine.</p></section>' +
    '<section class="panel">' +
    titleRow('Write ownership') +
    '<p class="meta">All supported WordPress changes to the same post share one reservation, even when the fields differ. GrowthPilot, LinkForge and Hermes are observation-only here.</p><div class="owners">' +
    Object.entries(data.owners)
      .map(([k, v]) => keyValue(k.replaceAll('_', ' '), esc(ownerName(v))))
      .join('') +
    '</div></section>'
  );
}
// ---- Inbox: what the engines ask of the owner, read from their own GitHub issues ----
// A decision here does exactly what the owner would do on GitHub: post AEO's one-line command
// on its issue, or start ACE's control workflow for one page. The engine does the work.
const LEVEL = { act: ['Needs you', 'bad'], warn: ['Warning', 'warn'], info: ['Info', 'muted'] };
const inboxItems = () => val('inbox')?.issues || [];
const needsYou = () => inboxItems().filter((x) => x.level === 'act').length;
const issueUrl = (x) => registry(x.engine).github + '/issues/' + x.number;
const OPS = {
  'undo-change': [
    'Undo the edit',
    'ACE restores this page from its backup taken before the engine’s edit, then purges the cache. An engine product box on the page is removed with it.',
  ],
  'rebuild-box': [
    'Rebuild the box',
    'ACE rebuilds this page’s Amazon product box with fresh product data and saves the page.',
  ],
};
const ask = (label, value, kind = 'subtle') => btn('ask', label, value, kind);
// The latest request sent from here for any of these targets replaces the buttons for a day,
// until the engine updates its issue. A refused request shows why and offers the buttons again.
function choose(targets, buttons) {
  const c = data.commands.filter((r) => targets.includes(r.target)).sort((a, b) => b.stamp - a.stamp)[0];
  if (c && ['sending', 'unknown'].includes(c.state))
    return data.actions ? btn('review-external', 'Reconcile', c.target, 'quiet') : badge('Outcome uncertain', 'warn');
  if (c && c.state !== 'rejected' && c.stamp > now() - 86400) return badge('Sent ' + stamp(c.stamp), 'good');
  return (c?.state === 'rejected' ? '<small class="refused">GitHub refused: ' + esc(c.detail) + '</small>' : '') + buttons;
}
// A switch both ways (pause and resume) keeps its buttons and shows the last request under them.
function lastRequest(targets) {
  const c = data.commands.filter((r) => targets.includes(r.target)).sort((a, b) => b.stamp - a.stamp)[0];
  if (!c) return '';
  return (
    '<p class="meta">Last request: ' +
    esc(c.target.split(':').pop() + ' · ' + c.state + ' · ') +
    stamp(c.stamp) +
    '</p>' +
    (data.actions && ['sending', 'unknown'].includes(c.state) ? btn('review-external', 'Reconcile', c.target, 'quiet') : '')
  );
}
function draftsPanel(x) {
  const d = x.drafts,
    on = (c) => 'aeo/issue/' + x.number + ':' + c,
    cmd = (c) => 'comment|' + x.number + '|' + c;
  return (
    '<section class="panel" id="drafts">' +
    titleRow('AEO drafts · ' + d.count + ' waiting', external(issueUrl(x), 'Open on GitHub')) +
    '<p class="meta">Changes AEO prepared for live pages and will not make without you. Open each before/after and check the facts, then approve or reject. AEO applies approvals through its own checks and keeps a rollback.</p>' +
    (d.items.length > 1
      ? '<div class="flex">' + choose([on('/approve-all')], ask('Approve all ' + d.items.length, cmd('/approve-all'), 'primary')) + '</div>'
      : '') +
    (d.items
      .map(
        (it) =>
          '<div class="rowitem"><div class="apart">' +
          domain(it.site) +
          '<small>' +
          esc(it.kind) +
          '</small></div><p class="break"><b>' +
          esc(it.path) +
          '</b></p>' +
          (it.why ? '<p>' + esc(it.why) + '</p>' : '') +
          '<div class="flex">' +
          (it.preview ? external(it.preview, 'Before / after') : '') +
          choose(
            [on('/approve ' + it.n), on('/reject ' + it.n), on('/approve-all')],
            ask('Approve', cmd('/approve ' + it.n)) + ask('Reject', cmd('/reject ' + it.n), 'quiet'),
          ) +
          '</div></div>',
      )
      .join('') || empty('Draft list not readable here', 'Open the issue on GitHub to decide.')) +
    '</section>'
  );
}
function notice(x) {
  const op = x.remedy && OPS[x.remedy];
  return (
    '<article class="rowitem notice">' +
    '<div class="apart"><div class="flex">' +
    badge(...LEVEL[x.level]) +
    '<small>' +
    esc(ownerName(x.engine) + (x.site ? ' · ' + x.site : '')) +
    '</small></div><small>' +
    (x.updated ? 'updated ' + date(x.updated) : '') +
    '</small></div><h3>' +
    esc(x.title) +
    '</h3>' +
    (x.summary ? '<p>' + esc(x.summary) + '</p>' : '') +
    (x.fix ? '<p class="fix"><b>Engine’s fix:</b> ' + esc(x.fix) + '</p>' : '') +
    (x.latest ? '<p class="fix"><b>Latest · ' + date(x.latest.date) + ':</b> ' + esc(x.latest.text) + '</p>' : '') +
    (x.pages.length
      ? '<details><summary>' +
        x.pages.length +
        (x.pages.length === 1 ? ' page' : ' pages') +
        (op ? ' · ' + op[0].toLowerCase() + ' from here' : '') +
        '</summary>' +
        x.pages
          .map(
            (u) =>
              '<div class="page-row">' +
              external(u, u.replace(/^https:\/\/[^/]+/, '')) +
              (op ? choose(['ace/control:' + x.remedy + ':' + u], ask(op[0], 'control|' + x.remedy + '|' + u, 'quiet')) : '') +
              '</div>',
          )
          .join('') +
        '</details>'
      : '') +
    '<div class="flex">' +
    external(issueUrl(x), x.kind === 'inbox' ? 'Answer on GitHub' : 'Open on GitHub') +
    (x.site ? btn('site', 'Site details', x.site, 'quiet') : '') +
    '</div></article>'
  );
}
function inbox() {
  const s = src('inbox'),
    items = inboxItems(),
    shown = items.filter((x) => level === 'all' || x.level === level),
    count = (l) => items.filter((x) => x.level === l).length,
    alerts = failingFlows();
  return (
    (s.problem ? '<div class="callout amber">Inbox refresh failed: ' + esc(s.problem) + '</div>' : '') +
    (!data.actions && items.length
      ? '<div class="callout">' +
        icon('lock', 17) +
        '<span>Deciding from here is off: every item links to its GitHub issue instead. To approve, reject or undo from this page, turn on GitHub actions.</span>' +
        linkButton('settings', 'How') +
        '</div>'
      : '') +
    (items
      .filter((x) => x.kind === 'drafts' && x.drafts)
      .map(draftsPanel)
      .join('')) +
    (alerts.length
      ? '<section class="panel">' +
        titleRow('Failing workflows', badge(alerts.length + ' on main', 'bad')) +
        alerts.map((f) => flowRow(f.engine, f)).join('') +
        '</section>'
      : '') +
    '<section class="panel">' +
    titleRow(
      'Engine alerts',
      '<div class="seg compact" aria-label="Show alerts">' +
        [
          ['all', 'All ' + items.filter((x) => x.kind !== 'drafts').length],
          ['act', 'Needs you ' + count('act')],
          ['warn', 'Warnings ' + count('warn')],
        ]
          .map(
            ([k, label]) =>
              '<button data-act="level" data-value="' + k + '" aria-pressed="' + (level === k) + '">' + esc(label) + '</button>',
          )
          .join('') +
        '</div>',
    ) +
    '<p class="meta">' +
    (s.stamp ? 'Open issues read ' + stamp(s.stamp) + ' · ' : 'Not synced yet · ') +
    'the engines open, update and close these themselves.' +
    (val('inbox')?.unread?.length ? ' Not readable: ' + esc(val('inbox').unread.map(ownerName).join(', ')) + '.' : '') +
    '</p>' +
    (shown.filter((x) => x.kind !== 'drafts').map(notice).join('') ||
      empty(val('inbox') ? 'Nothing here' : 'Not loaded', val('inbox') ? 'No open engine alerts at this level.' : 'Sync data to read the engines’ issues.')) +
    '</section>' +
    queue()
  );
}
function queue() {
  const candidates = opportunities();
  return (
    '<section class="panel">' +
    titleRow('Saved for review', badge(activeTasks().length + ' open')) +
    '<p class="meta">Your private review notes. Saving one changes nothing on a website.</p>' +
    (data.tasks.length
      ? data.tasks
          .map(
            (t) =>
              '<button class="task" data-act="task" data-value="' +
              t.id +
              '"><div>' +
              domain(t.domain) +
              '<h3>' +
              esc(t.body.title) +
              '</h3><small>' +
              esc(t.url) +
              '</small></div>' +
              tag(t.status) +
              icon('next') +
              '</button>',
          )
          .join('')
      : empty(
          'Nothing in review',
          'Review a suggestion below to save its baseline and assign the URL to this queue.',
        )) +
    '</section>' +
    '<section class="panel">' +
    titleRow('Evidence-backed suggestions', badge(candidates.length + ' available')) +
    '<p class="meta">Review scores are sorting rules, not predicted clicks. Low coverage puts recovery before content work.</p>' +
    (candidates.length
      ? '<div class="ideas">' + candidates.map(idea).join('') + '</div>'
      : empty('No fresh recommendations.')) +
    '</section>'
  );
}
function log() {
  return (
    '<section class="panel">' +
    titleRow('Recent events', btn('export', 'Export JSON')) +
    '<p class="meta">Newest 120 events · times in your device timezone · 180-day event retention.</p>' +
    (data.history.length
      ? '<div class="scroll"><table><thead><tr><th>Time</th><th>Actor</th><th>Action</th><th>Target</th><th>Detail</th></tr></thead><tbody>' +
        data.history
          .map(
            (r) =>
              '<tr><td>' +
              stamp(r.stamp) +
              '</td><td>' +
              esc(r.actor) +
              '</td><td>' +
              esc(r.action) +
              '</td><td>' +
              esc(r.target) +
              '</td><td>' +
              esc(r.detail) +
              '</td></tr>',
          )
          .join('') +
        '</tbody></table></div>'
      : empty('No decisions or runner events yet.')) +
    '</section>'
  );
}

function close() {
  if (drawer.open) drawer.close();
  openType = '';
  openId = '';
  ticket = null;
}
function show(type, value, heading, html) {
  openType = type;
  openId = value;
  $('#detail').innerHTML =
    '<div class="drawer-head"><h2 id="drawer-title">' +
    esc(heading) +
    '</h2><button class="square" data-act="close" aria-label="Close dialog">' +
    icon('close') +
    '</button></div><div class="drawer-content">' +
    html +
    '<p class="form-error" role="alert"></p></div>';
  if (!drawer.open) drawer.showModal();
  drawer.scrollTop = 0;
  $('#detail button').focus();
}
function queryRow(q) {
  if (!q) return '';
  return (
    '<div class="rowitem"><strong>' +
    esc(q.q) +
    '</strong><p class="break">' +
    external(q.url, new URL(q.url).pathname) +
    '</p>' +
    '<small>' +
    num(q.clicks) +
    ' clicks · ' +
    num(q.impressions) +
    ' impressions · position ' +
    num(q.position, 1) +
    '</small>' +
    (q.prior
      ? '<p class="meta">Prior 28 days: ' +
        num(q.prior.clicks) +
        ' clicks · ' +
        num(q.prior.impressions) +
        ' impressions · position ' +
        num(q.prior.position, 1) +
        '</p>'
      : '<p class="meta">No matched prior row.</p>') +
    '</div>'
  );
}
function siteView(s) {
  const v = val(s),
    m = v?.windows?.[span]?.current,
    c = v?.coverage,
    a = v?.visibility,
    b = linkData(s),
    report = val('links')?.report,
    notes = inboxItems().filter((x) => x.site === s),
    aeoInbox = inboxItems().find((x) => x.kind === 'inbox'),
    aeoCmd = (c) => 'aeo/issue/' + aeoInbox?.number + ':' + c;
  const html =
    '<div class="apart">' +
    external('https://' + s + '/', 'Open website') +
    gateBtn('site:' + s) +
    '</div>' +
    (notes.length
      ? '<h3>Open engine notices · ' +
        notes.length +
        '</h3>' +
        notes.map((x) => '<p>' + badge(...LEVEL[x.level]) + ' ' + external(issueUrl(x), x.title) + '</p>').join('') +
        linkButton('goto', 'Decide in the Inbox', 'inbox')
      : '') +
    (data.core.includes(s) && aeoInbox
      ? '<h3>AEO on this site</h3><p class="meta">Pause stops AEO’s writing on this site only, until you resume it. Sent as your comment on AEO’s inbox issue.</p><div class="flex">' +
        ask('Pause AEO here', 'comment|' + aeoInbox.number + '|/pause ' + s, 'quiet') +
        ask('Resume AEO here', 'comment|' + aeoInbox.number + '|/resume ' + s, 'quiet') +
        '</div>' +
        lastRequest([aeoCmd('/pause ' + s), aeoCmd('/resume ' + s)])
      : '') +
    (src(s).problem ? '<div class="callout amber">Refresh failed: ' + esc(src(s).problem) + '</div>' : '') +
    (v
      ? '<h3>Search Console · ' +
        span +
        ' days</h3>' +
        keyValue('Observed period', m ? date(m.start) + ' – ' + date(m.end, true) : 'Incomplete') +
        keyValue('Organic clicks', num(m?.clicks)) +
        keyValue('Impressions', num(m?.impressions)) +
        keyValue('Click-through rate', pct(m?.ctr, 2)) +
        keyValue('Average position', num(m?.position, 2)) +
        (m ? trend(v.series.slice(-span), [], 'clicks') : '') +
        '<details><summary>Leading search terms · 28 days</summary><p class="meta">Top reported landing page and query pairs by impressions. Search Console omits some queries.</p>' +
        ((v.queries || []).map(queryRow).join('') || empty('No comparable query data.')) +
        sourceLink('aeo', 'data/search/' + s + '/gsc_queries.csv', v.ref, 'Query report') +
        '</details><h3>Indexation</h3>' +
        keyValue('Indexed / inspected', num(c?.indexed) + ' / ' + num(c?.total)) +
        keyValue('Inspection date', date(c?.inspected, true)) +
        keyValue('Unknown to Google', num(c?.unknown)) +
        '<h3>AI visibility</h3>' +
        keyValue('AI referral sessions · 28d', num(a?.referrals)) +
        keyValue('GA4 period ending', date(a?.end, true)) +
        keyValue(
          'Cited answers / fresh samples',
          a?.tracked ? num(a.direct) + ' / ' + num(a.tracked) : 'Unmeasured',
        ) +
        keyValue('Crawler issues', num(a?.crawlProblems)) +
        '<p class="meta">Referral visits do not show how often an AI answer cited this site.</p>' +
        '<h3>Report sources</h3><div class="flex">' +
        sourceLink('aeo', 'data/search/' + s + '/gsc_daily.csv', v.ref, 'Daily clicks') +
        sourceLink('aeo', 'data/indexation/' + s + '.json', v.ref, 'Inspections') +
        sourceLink('aeo', 'data/geo/' + s + '.json', v.ref, 'GEO') +
        sourceLink('aeo', 'data/coord/report/' + s + '.json', v.ref, 'Overlaps') +
        '</div>' +
        (v.problems.length ? '<p class="callout amber">' + v.problems.map(esc).join(' · ') + '</p>' : '')
      : empty(
          'Search evidence not available',
          data.core.includes(s)
            ? 'Sync this property first.'
            : 'This domain is only in the LinkForge registry.',
        )) +
    '<h3>LinkForge</h3>' +
    keyValue('Live links', num(b?.live)) +
    keyValue('Links lost', num(b?.lost)) +
    keyValue('Pages fresh within 14d', num(b?.fresh) + ' / ' + num(b?.known)) +
    keyValue('Source snapshot', b ? stamp(report?.stamp) : 'Unknown') +
    '<h3>Affiliate evidence</h3>' +
    keyValue('Revenue feed', esc(val('ace')?.report?.revenue?.[s] || 'Unknown')) +
    '<h3>Review priorities</h3>' +
    (opportunities(s).map(idea).join('') || empty('No fresh recommendations.'));
  show('site', s, s, html);
}
function engineView(id) {
  const e = registry(id),
    v = val(id),
    c = v?.ci,
    r = data.runners.find((x) => x.engine === id);
  const links =
    '<div class="flex">' +
    external(e.github, 'Repository') +
    external(e.github + '/actions', 'Actions') +
    (e.dashboard ? external(e.dashboard, 'Native dashboard') : '') +
    '</div>';
  const ciCmd = data.commands.find((r) => r.target === id + '/' + e.ci);
  let html =
    links +
    '<p>' +
    esc(e.note) +
    '</p><div class="apart">' +
    gateBtn('engine:' + id) +
    btn('resync', 'Refresh status', id, 'quiet') +
    '</div>' +
    '<h3>Source and code health</h3>' +
    keyValue('Main', v ? external(e.github + '/commit/' + v.head, v.head.slice(0, 12)) : 'Unknown') +
    keyValue('Last fetched', stamp(src(id).stamp)) +
    keyValue('Latest main CI', ciBadge(id)) +
    (c
      ? keyValue(
          'CI revision',
          external(
            e.github + '/actions/runs/' + c.id,
            (c.head || 'unknown').slice(0, 8) + (c.head === v.head ? ' · current' : ' · older run'),
          ),
        )
      : '') +
    (data.actions && ['unknown', 'sending'].includes(ciCmd?.state)
      ? btn('review-external', 'Reconcile previous retry', ciCmd.target)
      : c?.state === 'failure' && c.head === v.head && c.event === 'push' && data.actions
        ? btn('preview', 'Review retry of failed CI', id + '|' + e.ci + '|retry-ci', 'subtle')
        : '') +
    keyValue('Deployment', 'Not verified here') +
    '<h3>Runtime</h3>' +
    keyValue('Heartbeat', r ? stamp(r.stamp) : 'Not reporting') +
    keyValue('Client mode', r ? esc(r.mode) + ' · ' + esc(r.version) : 'Not established') +
    keyValue('Report', esc(reportText(e, v?.report))) +
    (v?.report ? keyValue('Recorded', stamp(v.report.stamp)) : '') +
    (src(id).problem ? '<div class="callout amber">' + esc(src(id).problem) + '</div>' : '') +
    '<h3>Workflow health</h3>' +
    '<p class="meta">Latest run of each workflow on main' +
    (v && !v.discovered ? ' (registered workflows only: no read token)' : '') +
    '.</p>' +
    (flowsOf(id).length
      ? [...flowsOf(id)]
          .sort((a, b) => (a.health === 'failing' ? -1 : 0) - (b.health === 'failing' ? -1 : 0))
          .map((f) => flowRow(id, f))
          .join('')
      : empty('Not loaded')) +
    '<h3>Scheduler controls</h3>';
  for (const w of v?.jobs || []) {
    const operation = w.state === 'active' ? 'disable' : 'enable',
      key = id + '/' + w.file,
      cmd = data.commands.find((r) => r.target === key);
    const allowed =
      w.state === 'active' ||
      (w.state === 'disabled_manually' && cmd?.action === 'disable' && cmd.state === 'verified');
    html +=
      '<div class="rowitem"><div class="apart">' +
      external(e.github + '/actions/workflows/' + w.file, w.file) +
      tag(w.state) +
      '</div>' +
      '<p>' +
      (w.last
        ? runLink(id, w.last.id, stamp(w.last.date) + ' · ' + w.last.state.replace('_', ' '))
        : 'Not in recent run window') +
      (e.run?.[w.file]?.writes ? ' · writes WordPress' : '') +
      '</p>' +
      (cmd ? '<p>Last request: ' + esc(cmd.action + ' · ' + cmd.state + ' · ' + cmd.detail) + '</p>' : '') +
      (data.actions && ['unknown', 'sending'].includes(cmd?.state)
        ? btn('review-external', 'Reconcile previous request', key)
        : data.actions
          ? '<div class="flex">' +
            (w.state === 'active' && e.run?.[w.file]
              ? btn('preview', 'Review run now', id + '|' + w.file + '|dispatch', 'subtle')
              : '') +
            (allowed
              ? btn(
                  'preview',
                  operation === 'disable' ? 'Review pause' : 'Review resume',
                  id + '|' + w.file + '|' + operation,
                  'quiet',
                )
              : '') +
            '</div>'
          : '') +
      '</div>';
  }
  if (!e.jobs.length)
    html +=
      '<p class="meta">This repository has no scheduler managed from this hub. CI is separate from application controls.</p>';
  if (!data.actions)
    html +=
      '<p class="meta">Remote GitHub controls are disabled. ' + linkButton('settings', 'Configure') + '</p>';
  html +=
    '<h3>Open pull requests</h3>' +
    (v?.pulls
      ?.map(
        (p) =>
          '<p>' +
          external(e.github + '/pull/' + p.number, '#' + p.number + ' ' + p.title) +
          (p.draft ? ' · draft' : '') +
          '</p>',
      )
      .join('') || empty(v?.pulls ? 'No open pull requests' : 'Not loaded'));
  show('engine', id, e.name, html);
}
// One click confirms what the drawer shows; the server still checks the phrase, the 90-second
// ticket and the live GitHub state again. `attest` adds a required check for a live-site change.
const confirmForm = (act, text, phrase, attest = '') =>
  '<form data-form="' +
  act +
  '">' +
  (attest ? '<label class="check"><input type="checkbox" name="checked" required> ' + esc(attest) + '</label>' : '') +
  '<input type="hidden" name="confirm" value="' +
  esc(phrase) +
  '"><button type="submit" class="btn primary wide">' +
  esc(text) +
  '</button></form>';
// What a decision does, in the engine's own terms.
function decisionText(p) {
  if (p.action === 'control') return OPS[p.op][1];
  const verb = p.command.slice(1).split(' ')[0];
  return {
    'approve-all':
      'AEO reads this comment within a few minutes and records your fact check for every draft in the list. Its reply on the issue shows word for word what will change; its next writing run applies it. A draft changed since it was listed is refused.',
    approve:
      'AEO reads this comment within a few minutes and records your fact check. Its reply on the issue shows word for word what will change; its next writing run applies it. A draft changed since it was listed is refused.',
    reject: 'AEO reads this comment within a few minutes, drops the draft and replies on the issue. Nothing on the site changes.',
    pause: 'AEO stops all writing on this site until you resume it.',
    resume: 'AEO writes on this site again on its next run, under its usual checks.',
    done: 'AEO marks this item done.',
    dismiss: 'AEO dismisses this item.',
  }[verb];
}
function askView(p) {
  const repo = registry(p.engine).repo;
  const where =
    p.action === 'comment'
      ? keyValue('Repository', esc(repo)) +
        keyValue('Comment on', external(registry(p.engine).github + '/issues/' + p.issue, '#' + p.issue)) +
        keyValue('Comment', '<code>' + esc(p.command) + '</code>')
      : keyValue('Repository', esc(repo)) +
        keyValue('Workflow', 'control.yml · ' + esc(p.op)) +
        keyValue('Page', external(p.url, p.url.replace(/^https:\/\//, '')));
  const list = (p.drafts || [])
    .map((d) => '<p class="break">' + domain(d.site) + ' <b>' + esc(d.path) + '</b><br><small>' + esc(d.kind) + '</small></p>')
    .join('');
  const verb = p.action === 'comment' ? p.command.slice(1).split(' ')[0] : p.op;
  const attest = {
    approve: 'I opened the before/after and checked the facts',
    'approve-all': 'I opened every before/after in this list and checked the facts',
    'undo-change': 'I opened the page and confirmed the problem is live',
    'rebuild-box': 'I opened the page and confirmed the product box is missing',
  }[verb];
  const label = {
    approve: 'Approve',
    'approve-all': 'Approve ' + (p.drafts?.length || '') + ' drafts',
    reject: 'Reject',
    pause: 'Pause AEO on this site',
    resume: 'Resume AEO on this site',
  }[verb];
  return (
    where +
    (list ? '<h3>Drafts in this decision · read from the live issue</h3>' + list : '') +
    '<p class="callout amber">' +
    esc(decisionText(p)) +
    (p.action === 'control'
      ? ' Checked just now: AEO and Index Engine are not writing; it is checked again when you confirm. ACE takes its own page lock and checks the address against its sites first.'
      : '') +
    '</p><p class="meta">Confirmation expires in 90 seconds. The result is recorded in Activity.</p>' +
    confirmForm('execute', label || OPS[p.op]?.[0] || 'Confirm', ticket.confirm, attest)
  );
}
function reviewIdea(value) {
  const [site] = value.split('|'),
    o = opportunities(site).find((o) => site + '|' + o.key === value);
  if (!o) throw new Error('Refresh to view current recommendations.');
  show(
    'idea',
    value,
    'Review suggestion',
    '<div class="apart">' +
      badge(o.confidence) +
      '<small>' +
      date(o.date, true) +
      '</small></div><h3>' +
      esc(o.title) +
      '</h3><p>' +
      esc(o.reason) +
      '</p>' +
      '<p class="break">' +
      external(o.url, o.url) +
      '</p>' +
      keyValue('Proposed owner', esc(ownerName(o.owner))) +
      keyValue('Review priority', String(o.score) + ' / 100') +
      (o.query ? '<h3>Leading reported query · 28 days</h3>' + queryRow(o.query) : '') +
      '<p>Priority is a deterministic sorting rule, not a probability. Verify current source and page before deciding.</p>' +
      sourceLink('aeo', o.path, val(site).ref, 'Inspect the exact source revision') +
      '<div class="callout">Saving assigns this URL to your private queue. Nothing is published or sent.</div>' +
      btn('save-idea', 'Queue with baseline', value, 'primary wide'),
  );
}
function taskView(value) {
  const t = data.tasks.find((t) => t.id === value),
    o = t.body,
    b = o.baseline,
    cur = val(t.domain)?.windows?.[28]?.current;
  show(
    'task',
    value,
    'Decision record',
    tag(t.status) +
      '<h3>' +
      esc(o.title) +
      '</h3><p>' +
      esc(o.reason) +
      '</p><div class="flex">' +
      external(t.url, 'Page') +
      sourceLink('aeo', o.path, o.ref, 'Evidence') +
      '</div>' +
      '<h3>Website baseline · 28 days</h3>' +
      keyValue('Window ending', date(b?.end, true)) +
      keyValue('Clicks / impressions', num(b?.clicks) + ' / ' + num(b?.impressions)) +
      keyValue('Indexed / inspected', num(o.coverage?.indexed) + ' / ' + num(o.coverage?.total)) +
      '<h3>Current site window</h3>' +
      keyValue('Window ending', date(cur?.end, true)) +
      keyValue('Clicks / impressions', num(cur?.clicks) + ' / ' + num(cur?.impressions)) +
      '<p class="meta">These site totals may overlap. They do not prove this task caused a change.</p>' +
      (t.note ? '<p>' + esc(t.note) + '</p>' : '') +
      (['queued', 'reviewing'].includes(t.status)
        ? '<form data-form="task"><label for="state">Decision</label><select name="status" id="state">' +
          (t.status === 'queued' ? '<option value="reviewing">Start review</option>' : '') +
          '<option value="completed">Record completed work</option><option value="dismissed">Dismiss</option></select><label for="note">Evidence or reason (no secrets)</label><textarea id="note" name="note" maxlength="220"></textarea><button class="btn primary wide">Save decision</button></form>'
        : ''),
  );
}
function findEntries(q) {
  const items = [
    ...data.sites.map((s) => ['site', s, s]),
    ...data.engines.map((e) => ['engine', e.id, e.name]),
    ...Object.entries(PAGES).map(([k, [name]]) => ['goto', k, name]),
  ];
  return (
    items
      .filter((a) => a[2].toLowerCase().includes(q.toLowerCase()))
      .map(
        ([act, id, label]) =>
          '<button class="task" data-act="' +
          act +
          '" data-value="' +
          esc(id) +
          '">' +
          esc(label) +
          icon('next') +
          '</button>',
      )
      .join('') || empty('No matches.')
  );
}
async function act(type, v) {
  switch (type) {
    case 'close':
      close();
      break;
    case 'menu': {
      const on = $('#rail').classList.toggle('open');
      $('#menu').setAttribute('aria-expanded', on);
      break;
    }
    case 'goto':
      close();
      location.hash = v;
      break;
    case 'search':
      show(
        'search',
        '',
        'Find anything',
        '<input id="find" aria-label="Find anything" placeholder="Search sites, engines and views"><div id="results">' +
          findEntries('') +
          '</div>',
      );
      $('#find').focus();
      break;
    case 'theme': {
      const t = document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark';
      document.documentElement.dataset.theme = t;
      try {
        localStorage.setItem('wcc-theme', t);
      } catch {}
      render();
      break;
    }
    case 'logout':
      await request('logout', {});
      try {
        localStorage.removeItem(CACHE);
      } catch {}
      lock();
      break;
    case 'sync':
      await sync();
      break;
    case 'resync':
      await sync(v);
      if (data) engineView(v);
      break;
    case 'level':
      level = v;
      render();
      break;
    case 'span':
      span = Number(v);
      render();
      break;
    case 'metric':
      metric = v;
      render();
      break;
    case 'engine':
      engineView(v);
      break;
    case 'site':
      siteView(v);
      break;
    case 'task':
      taskView(v);
      break;
    case 'inspect-idea':
      reviewIdea(v);
      break;
    case 'save-idea': {
      const k = v.indexOf('|');
      await request('queue', { site: v.slice(0, k), key: v.slice(k + 1) });
      close();
      await reload();
      toast('Queued with source and baseline. No live change.');
      break;
    }
    case 'issues':
      show(
        'issues',
        '',
        'Source checks',
        Object.entries(data.sources)
          .filter(([, s]) => s.problem)
          .map(
            ([k, s]) =>
              '<div class="rowitem"><b>' +
              esc(k === 'radar' ? 'Conflict radar' : registry(k)?.name || k) +
              '</b><p>' +
              esc(s.problem) +
              '</p>' +
              keyValue('Last good read', stamp(s.stamp)) +
              '</div>',
          )
          .join(''),
      );
      break;
    case 'settings':
      show(
        'settings',
        '',
        'Connection guide',
        '<p>GitHub reads use six fixed repositories. Caches last 15 minutes for engine metadata and one hour for site reports. No WordPress or model credentials are required.</p>' +
          keyValue('GitHub read token', data.readToken ? 'Configured' : 'Public rate limit') +
          keyValue('Action control', data.actions ? 'Enabled' : 'Disabled') +
          (data.actions
            ? ''
            : '<h3>Turn on decisions and actions</h3><p>In Cloudflare, open the Pages project → Settings → Variables and Secrets (Production) and add:</p>' +
              keyValue('WCC_ENABLE_ACTIONS', '<code>yes</code>') +
              keyValue('WCC_ACTIONS_TOKEN', 'a new fine-grained GitHub token') +
              '<p>Create the token for <b>douphealth</b>, only the six engine repositories, with <b>Actions: Read and write</b> and <b>Issues: Read and write</b>. Then retry the latest deployment. Every action still asks you to confirm first.</p>' +
              external('https://github.com/settings/personal-access-tokens/new', 'Create the token')) +
          '<p>Each runner needs a separate key and must call the reservation service at the actual write boundary. A heartbeat alone does not provide mutual exclusion.</p><div class="flex">' +
          external(
            'https://github.com/douphealth/websites-command-center#deploy-on-cloudflare-pages',
            'Setup guide',
          ) +
          external(
            'https://github.com/douphealth/websites-command-center/blob/main/docs/coordination.md',
            'Runner protocol',
          ) +
          '</div>',
      );
      break;
    case 'coverage': {
      const m = collective(data.sources, data.core, span);
      show(
        'coverage',
        '',
        'Metric coverage',
        '<p>Search totals include only complete ' +
          span +
          '-day windows sharing the latest eligible end date. A missing day is not zero. Comparisons require the same sites. Source failures, reports older than seven days and caches older than a day are excluded.</p>' +
          data.core
            .map((d) =>
              keyValue(d, m.names.includes(d) ? badge('Included', 'good') : badge('Excluded', 'warn')),
            )
            .join('') +
          '<h3>Other windows</h3><p>Index counts use each site’s inspection snapshot. AI visits use aligned 28-day GA4 referral windows ending ' +
          date(m.aiEnd, true) +
          '. Visits are not citations. These figures are not deduplicated people.</p>',
      );
      break;
    }
    case 'gate': {
      const hold = !gated(v);
      show(
        'gate',
        v,
        (hold ? 'Pause' : 'Resume') + ' reservations',
        '<p><b>' +
          esc(v) +
          '</b></p><p>Only new grants through this hub are affected. Independently scheduled jobs and work already underway are not stopped.</p><form data-form="gate"><input type="hidden" name="hold" value="' +
          hold +
          '">' +
          (hold
            ? '<label for="memo">Why pause?</label><input id="memo" required minlength="3" maxlength="150" name="memo">'
            : '') +
          '<button class="btn primary wide">Confirm ' +
          (hold ? 'pause' : 'resume') +
          '</button></form>',
      );
      break;
    }
    case 'resolve':
      show(
        'resolve',
        v,
        'Reconcile #' + v,
        '<p>Only proceed if the original runner is stopped and you independently inspected the destination. An uncertain effect must stay blocked.</p><form data-form="resolve"><label for="outcome">Verified outcome</label><select id="outcome" name="outcome"><option value="verified">Change verified</option><option value="unchanged">No change verified</option></select><label for="proof">Read-back SHA-256</label><input id="proof" name="proof" required pattern="[0-9a-f]{64}"><label for="confirm">Type STOPPED ' +
          v +
          '</label><input id="confirm" name="confirm" required><button class="btn primary wide">Record outcome and release</button></form>',
      );
      break;
    case 'preview': {
      const [engine, file, action] = v.split('|');
      ticket = await request('preview', { engine, file, action });
      const p = ticket.plan,
        warn =
          action === 'disable'
            ? 'This disables future triggers for this workflow only. It does not stop a running job.'
            : action === 'enable'
              ? 'This re-enables all normal triggers. The next scheduled job may write live websites, submit URLs, or send messages under the source engine’s existing policies.'
              : action === 'dispatch'
                ? registry(engine).run[file].note +
                  (registry(engine).run[file].writes
                    ? ' Checked just now: no other WordPress writer is queued or running. The check repeats when you confirm.'
                    : '')
                : 'GitHub will retry failed CI jobs at the current commit. This consumes Actions minutes.';
      show(
        'preview',
        engine,
        'Confirm GitHub action',
        keyValue('Repository', esc(registry(engine).repo)) +
          keyValue('Workflow', esc(file)) +
          keyValue('Main revision', esc(p.head.slice(0, 12))) +
          (p.inputs && Object.keys(p.inputs).length
            ? keyValue(
                'Inputs',
                esc(
                  Object.entries(p.inputs)
                    .map(([k, x]) => k + '=' + x)
                    .join(' '),
                ),
              )
            : '') +
          '<p class="callout amber">' +
          esc(warn) +
          '</p><p>Confirmation expires in 90 seconds.</p>' +
          confirmForm(
            'execute',
            action === 'disable'
              ? 'Pause workflow'
              : action === 'enable'
                ? 'Resume workflow'
                : action === 'dispatch'
                  ? 'Start run'
                  : 'Retry failed CI',
            ticket.confirm,
          ),
      );
      break;
    }
    case 'ask': {
      const [kind, a, b] = v.split('|');
      if (!data.actions) {
        await act('settings');
        break;
      }
      ticket = await request(
        'preview',
        kind === 'comment'
          ? { engine: 'aeo', action: 'comment', issue: Number(a), command: b }
          : { engine: 'ace', action: 'control', op: a, url: b },
      );
      show('preview', ticket.plan.engine, 'Confirm decision', askView(ticket.plan));
      break;
    }
    case 'review-external':
      show(
        'reconcile',
        v,
        'Confirm external review',
        '<p>Inspect the result on GitHub first. This unlocks the control after an ambiguous reply; it does not repeat the action.</p>' +
          confirmForm('reconcile', 'Recheck state', 'REVIEWED ' + v, 'I checked the outcome on GitHub'),
      );
      break;
    case 'export': {
      const a = document.createElement('a');
      a.href = URL.createObjectURL(
        new Blob([JSON.stringify({ asOf: data.stamp, events: data.history }, null, 2)], {
          type: 'application/json',
        }),
      );
      a.download = 'wcc-events-' + new Date().toISOString().slice(0, 10) + '.json';
      a.click();
      setTimeout(() => URL.revokeObjectURL(a.href), 2000);
      break;
    }
  }
}
function fail(e) {
  if (drawer.open) $('#detail .form-error').textContent = e.message;
  else toast(e.message);
}
document.addEventListener('click', async (e) => {
  const button = e.target.closest('[data-act]');
  if (e.target.closest('#nav a')) {
    $('#rail').classList.remove('open');
    $('#menu').setAttribute('aria-expanded', false);
  }
  if (!button || button.disabled) return;
  button.disabled = true;
  try {
    await act(button.dataset.act, button.dataset.value);
  } catch (e) {
    fail(e);
  } finally {
    button.disabled = false;
  }
});
$('#detail').addEventListener('submit', async (e) => {
  e.preventDefault();
  const f = e.target,
    b = f.querySelector('button');
  b.disabled = true;
  const values = Object.fromEntries(new FormData(f)),
    name = f.dataset.form;
  try {
    let response, refresh;
    if (name === 'task') response = await request('decide', { task: openId, ...values });
    if (name === 'gate')
      response = await request('gate', {
        name: openId,
        hold: values.hold === 'true',
        memo: values.memo || '',
      });
    if (name === 'resolve') response = await request('resolve', { ...values, fence: Number(openId) });
    if (name === 'execute') {
      refresh = openId;
      response = await request('execute', { ticket: ticket.ticket, ...values });
    }
    if (name === 'reconcile') {
      refresh = openId.split('/')[0];
      response = await request('reconcile', { target: openId, ...values });
    }
    close();
    // A GitHub action changes the engine, possibly who is writing now, and its open issues.
    if (refresh) await sync([refresh, ...SHARED]);
    await reload();
    toast(
      response.state
        ? response.state + ': ' + (response.detail || 'External state reviewed')
        : 'Saved in the private workspace.',
    );
  } catch (e) {
    fail(e);
  } finally {
    b.disabled = false;
  }
});
document.addEventListener('input', (e) => {
  if (e.target.id === 'find') $('#results').innerHTML = findEntries(e.target.value);
  if (e.target.id === 'filter') {
    filter = e.target.value;
    $('#rows').innerHTML = toolbarRows();
  }
});
document.addEventListener('change', (e) => {
  if (e.target.id === 'filterStatus') {
    filterStatus = e.target.value;
    $('#rows').innerHTML = toolbarRows();
  }
  if (e.target.id === 'sortKey') {
    sortKey = e.target.value;
    $('#rows').innerHTML = toolbarRows();
  }
});
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') {
    $('#rail').classList.remove('open');
    $('#menu').setAttribute('aria-expanded', false);
  }
  if (
    e.key === '/' &&
    data &&
    !drawer.open &&
    !['INPUT', 'TEXTAREA', 'SELECT'].includes(document.activeElement.tagName)
  ) {
    e.preventDefault();
    act('search');
  }
});
window.addEventListener('hashchange', () => {
  if (!data) return;
  page = pageOf(location.hash.slice(1));
  close();
  render();
  window.scrollTo(0, 0);
  $('#main').focus({ preventScroll: true });
});
window.addEventListener('pageshow', (e) => {
  if (e.persisted) location.reload();
});
document.addEventListener('visibilitychange', () => {
  if (data && document.visibilityState === 'visible' && !drawer.open && Date.now() >= limited) {
    reload().catch(fail);
  }
});
// Only a visible page asks. Every minute it re-reads the sources that are due; every second minute it also checks
// the server for changes. During the daily database limit it asks nothing until 00:00 UTC, then carries on.
setInterval(() => {
  if (
    data &&
    Date.now() >= limited &&
    document.visibilityState === 'visible' &&
    !drawer.open &&
    !syncing &&
    !['INPUT', 'TEXTAREA', 'SELECT'].includes(document.activeElement.tagName)
  )
    (now() - asked >= STATE_EVERY - 5 ? reload() : Promise.resolve())
      .then(freshen)
      .catch(fail);
}, 60000);
bootstrap();
