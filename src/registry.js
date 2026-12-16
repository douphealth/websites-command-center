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
    ['weekly-audit', 'daily-boxes'],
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
