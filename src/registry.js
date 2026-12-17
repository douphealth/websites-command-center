// Closed installation: browser and runners cannot supply GitHub hosts, branches or file paths.
export const OWNER = 'douphealth';
export const ALL = [
  [
    'index',
    'Index Engine',
    'index-engine',
    'Crawl & recovery',
    'ci',
    ['hosted-runner'],
    'https://index-engine-dashboard.papalexios.workers.dev/',
    'The Windows runner and dashboard are separate from this hosted schedule.',
  ],
  [
    'aeo',
    'AEO Engine',
    'aeo-optimization',
    'Answers & content',
    'tests',
    ['aeo-autopilot', 'aeo-tick'],
    'https://aeo-optimization.pages.dev/',
    'Check both the main workflow and its wake-up job.',
  ],
  [
    'ace',
    'Amazon Engine',
    'amazon-optimization',
    'Affiliate integrity',
    'tests',
    ['weekly-audit', 'daily-boxes', 'expiry-guard'],
    'https://amazon-optimization.pages.dev/',
    'Manual controls and recovery jobs are separate. Never infer earnings from clicks.',
  ],
  [
    'links',
    'LinkForge',
    'backlink-command-center',
    'Backlinks & outreach',
    'ci',
    ['autopilot', 'autopilot-waker'],
    'https://backlink-command-center.pages.dev/',
    'The vault remains with LinkForge. A scheduled run may send email.',
  ],
  [
    'growth',
    'GrowthPilot',
    'growthpilot-ai',
    'Distribution',
    'ci',
    [],
    'https://growthpilot-ai.papalexios001.workers.dev/',
    'Runtime autopilot is managed by GrowthPilot, not GitHub Actions.',
  ],
  [
    'hermes',
    'Hermes',
    'alexios-hermes-control-plane',
    'Evidence & decisions',
    'ci',
    [],
    null,
    'Temporal and the operator gateway are independent of GitHub CI.',
  ],
].map(([id, name, repo, role, ci, jobs, dashboard, note]) => ({
  id,
  name,
  repo,
  role,
  ci: ci + '.yml',
  jobs: jobs.map((j) => j + '.yml'),
  dashboard,
  note,
  github: 'https://github.com/' + OWNER + '/' + repo,
}));
export const byId = Object.fromEntries(ALL.map((item) => [item.id, item]));
// Workflows that hold WordPress credentials for the same core sites, with their GitHub
// concurrency group. GitHub serializes runs that share a group; different groups can overlap.
// ACE writers take page locks in amazon-optimization@ace-locks and make no live write without it.
export const WRITERS = [
  ['aeo', 'aeo-autopilot.yml', 'aeo-engine', null],
  ['ace', 'daily-boxes.yml', 'wordpress-writes', 'ace'],
  ['ace', 'weekly-audit.yml', 'wordpress-writes', 'ace'],
  ['ace', 'expiry-guard.yml', 'ace-expiry-guard', 'ace'],
  ['ace', 'control.yml', null, 'ace'],
  ['index', 'hosted-runner.yml', 'hosted-runner', null],
].map(([engine, file, group, locks]) => ({ engine, file, group, locks }));
export const isWriter = (engine, file) => WRITERS.some((w) => w.engine === engine && w.file === file);
// "Run now" is limited to these scheduler workflows, with fixed inputs. Each run does what a
// scheduled run does under that engine's own gates, quotas and approvals. No free-form inputs.
export const RUN = {
  'index/hosted-runner.yml': {
    note: 'Starts one hosted engine tick. It only acts when the HOSTED_RUNNER repository variable is set, and the dashboard lease keeps it from running beside the Windows runner.',
  },
  'aeo/aeo-autopilot.yml': {
    inputs: { wake: 'true' },
    note: 'Same as a scheduled wake-up: AEO runs only what is due now (morning chain or publish slot) and applies pending owner decisions. The fixer may save to WordPress.',
  },
  'aeo/aeo-tick.yml': { note: 'Re-arms AEO’s own wake-up clock. It changes no website.' },
  'ace/daily-boxes.yml': {
    note: 'Refreshes affiliate product boxes on WordPress under ACE page locks and its circuit breaker.',
  },
  'ace/weekly-audit.yml': {
    note: 'Full affiliate audit. With WordPress logins it saves fixes and submits changed pages to IndexNow.',
  },
  'ace/expiry-guard.yml': {
    note: 'Checks expiring affiliate placements and may update WordPress under ACE page locks.',
  },
  'links/autopilot.yml': {
    note: 'One LinkForge autopilot pass. It may send outreach email within LinkForge’s own quotas, deduplication and approvals.',
  },
  'links/autopilot-waker.yml': { note: 'Wakes the LinkForge chain. It sends nothing itself.' },
};
for (const e of ALL)
  e.run = Object.fromEntries(
    e.jobs
      .filter((file) => RUN[e.id + '/' + file])
      .map((file) => [file, { note: RUN[e.id + '/' + file].note, writes: isWriter(e.id, file) }]),
  );
export const CORE = [
  'gearuptofit.com',
  'plantastichaven.com',
  'micegoneguide.com',
  'gearuptogrow.com',
  'affiliatemarketingforsuccess.com',
  'frenchyfab.com',
  'mysticaldigits.com',
  'outdoormisting.com',
  'efficientgptprompts.com',
];
export const SITES = [
  ...CORE,
  'openclaw-skillshub.com',
  'imagealchemy.app',
  'tenderatlas.shop',
  'signalroom.store',
  'stainsolver.shop',
  'borderwise.online',
  'checkthetag.shop',
  'solarpayback.shop',
  'stopthat.shop',
  'buyonce.site',
  'cabinvolt.shop',
  'bordercover.shop',
  'fixorrefund.shop',
];
// Conservative ownership. All post mutations conflict, even across scopes.
export const OWNER_FOR = {
  inspect: 'index',
  indexnow: 'index',
  bing: 'index',
  recovery: 'index',
  content: 'aeo',
  metadata: 'aeo',
  internal_links: 'aeo',
  affiliate_links: 'ace',
  product_boxes: 'ace',
  affiliate_compliance: 'ace',
};
export const REUSE = { inspect: 86400, indexnow: 86400, bing: 86400 };
export const COMMITTING = ['committing', 'uncertain'];
export const DAY = 86400;
export const now = () => Math.floor(Date.now() / 1000);
export const safeEngine = (id) => typeof id === 'string' && Object.hasOwn(byId, id);
export const validSite = (domain) => SITES.includes(domain);
export function error(status, message) {
  let e = new Error(message);
  e.status = status;
  throw e;
}
export function check(ok, status = 400, message = 'Invalid request') {
  if (!ok) error(status, message);
}
export function canonical(raw, site) {
  check(validSite(site) && typeof raw === 'string' && raw.length <= 600);
  let u;
  try {
    u = new URL(raw);
  } catch {
    error(400, 'Enter a full URL on the registered site.');
  }
  check(
    ['https:', 'http:'].includes(u.protocol) &&
      !u.port &&
      !u.username &&
      !u.password &&
      [site, 'www.' + site].includes(u.hostname),
    400,
    'Page is outside the registered site.',
  );
  check(
    [...u.searchParams.keys()].every((k) => /^(utm_\w+|gclid|fbclid|msclkid)$/i.test(k)),
    400,
    'Resolve query-based URLs to their canonical permalink first.',
  );
  check(!/%(2f|5c|00|3f|23|25)/i.test(u.pathname), 400, 'Use an unambiguous canonical permalink.');
  return 'https://' + site + (u.pathname.replace(/\/{2,}/g, '/').replace(/\/+$/, '') || '/');
}
export function publicUrl(raw, site) {
  try {
    return canonical(raw, site);
  } catch {
    return null;
  }
}
export const int = (n) => (Number.isSafeInteger(n) && n >= 0 ? n : null);
export const finite = (n) => (typeof n === 'number' && Number.isFinite(n) && n >= 0 ? n : null);
export const clip = (s, n = 160) =>
  typeof s === 'string' ? s.replace(/[\u0000-\u001f]/g, ' ').slice(0, n) : '';
export const id = () => crypto.randomUUID();
export async function hash(s) {
  const bytes = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s));
  return [...new Uint8Array(bytes)].map((b) => b.toString(16).padStart(2, '0')).join('');
}
export async function sameSecret(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string' || b.length < 32 || a.length > 512) return false;
  const [x, y] = await Promise.all([hash(a), hash(b)]);
  let z = 0;
  for (let i = 0; i < x.length; i++) z |= x.charCodeAt(i) ^ y.charCodeAt(i);
  return z === 0;
}
