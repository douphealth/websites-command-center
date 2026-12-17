// Everything the six engines ask of the owner, read from their own GitHub issues: ACE and LinkForge
// alerts, AEO's drafts and inbox. The engines open, update and close these issues themselves.
import { ALL, byId, SITES, clip, int, publicUrl } from './registry.js';
import { github } from './sources.js';

const iso = (s) => (typeof s === 'string' && Number.isFinite(Date.parse(s)) ? new Date(s).toISOString() : null);
const escaped = (d) => d.replace(/\./g, '\\.');
const DOMAINS = SITES.map((d) => [d, new RegExp('(^|[^a-z0-9.-])(www\\.)?' + escaped(d) + '(?![a-z0-9-])', 'i')]);
export const siteOf = (text) => DOMAINS.find(([, re]) => re.test(text || ''))?.[0] || null;
// Markdown to one plain line: no links, emphasis, code marks or hidden comments.
export function plain(md, n = 400) {
  return clip(
    String(md || '')
      .replace(/<!--[\s\S]*?-->/g, ' ')
      .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
      .replace(/[*_`#>]+/g, '')
      .replace(/\s+/g, ' ')
      .trim(),
    n,
  );
}
const paragraphs = (body) =>
  String(body || '')
    .replace(/<!--[\s\S]*?-->/g, '')
    .split(/\n\s*\n/)
    .map((p) => p.trim())
    .filter(Boolean);
const LEVELS = { critical: 'act', action: 'act', error: 'act', warning: 'warn', info: 'info', notice: 'info' };

// The page addresses an alert lists ("- https://site/page/ (...)") on the alert's own site, kept as
// the engine wrote them (host and trailing slash) because the engine's page actions match them exactly.
function pagesOf(body, site) {
  if (!site) return [];
  const out = new Set();
  for (const m of String(body || '').matchAll(/^\s*[-*]\s+<?(https?:\/\/[^\s)>]+)/gm)) {
    if (!publicUrl(m[1], site)) continue;
    const u = new URL(m[1]);
    out.add('https://' + u.hostname + u.pathname);
    if (out.size >= 60) break;
  }
  return [...out];
}
// What the engine itself suggests for the listed pages, mapped to ACE's own control actions.
function remedy(engine, title) {
  if (engine !== 'ace') return null;
  if (/did worse after an edit/i.test(title)) return 'undo-change';
  if (/lost (all their )?Amazon links/i.test(title)) return 'rebuild-box';
  return null;
}
// AEO's "AEO drafts <date>" list: "**1.** site · `path` · kind", then "- id `r-…`", "- why: …", "- before/after: url".
export function drafts(body) {
  const count = int(Number(/\*\*(\d+) drafts? wait/i.exec(body || '')?.[1]));
  const items = [];
  for (const block of String(body || '').split(/^\*\*(?=\d+\.\*\*)/m).slice(1)) {
    const head = /^(\d+)\.\*\*\s+([^\s·]+)\s+·\s+`([^`]+)`\s+·\s+(.+)$/m.exec(block);
    if (!head || !SITES.includes(head[2])) continue;
    const preview = /before\/after:\s+(https:\/\/aeo-optimization\.pages\.dev\/[^\s)]+)/.exec(block)?.[1] || null;
    items.push({
      n: Number(head[1]),
      site: head[2],
      path: clip(head[3], 200),
      kind: plain(head[4], 140),
      id: /id `(r-[a-z0-9-]{3,80})`/.exec(block)?.[1] || null,
      why: plain(/^\s*-\s+why:\s+(.+)$/m.exec(block)?.[1], 320),
      preview,
    });
    if (items.length >= 40) break;
  }
  return { count: count ?? items.length, items };
}
export function issueItem(engine, x) {
  const labels = (Array.isArray(x.labels) ? x.labels : []).map((l) => clip(l?.name, 40)).filter(Boolean);
  const title = clip(x.title, 200),
    body = String(x.body || '').slice(0, 60000);
  const kind = labels.includes('aeo-drafts')
    ? 'drafts'
    : labels.includes('aeo-inbox')
      ? 'inbox'
      : labels.some((l) => /-alert$/.test(l))
        ? 'alert'
        : 'issue';
  // A portfolio-wide alert names several sites in its body: only a single named site is assigned.
  const named = DOMAINS.filter(([, re]) => re.test(body.slice(0, 2000))).map(([d]) => d);
  const site = siteOf(title) || (named.length === 1 ? named[0] : null);
  const hidden = /"level"\s*:\s*"(\w+)"/.exec(body)?.[1] || /^\*\*(Critical|Warning|Info|Notice|Action)\*\*/m.exec(body)?.[1];
  const level = kind === 'drafts' ? 'act' : LEVELS[String(hidden || '').toLowerCase()] || (kind === 'inbox' ? 'act' : 'info');
  const parts = paragraphs(body).filter((p) => !/^\*\*(Critical|Warning|Info|Notice|Action)\*\*\s*·/i.test(p));
  const fix = parts.find((p) => /^\*\*Fix:\*\*/.test(p));
  const item = {
    engine,
    number: x.number,
    title,
    labels,
    kind,
    level,
    site,
    summary: plain(parts.find((p) => p !== fix && !/^_Opened|^---$/.test(p)), 420),
    fix: fix ? plain(fix.replace(/^\*\*Fix:\*\*/, ''), 300) : null,
    pages: kind === 'alert' ? pagesOf(body, site) : [],
    remedy: remedy(engine, title),
    since: iso(x.created_at),
    updated: iso(x.updated_at),
    comments: int(x.comments) ?? 0,
  };
  if (kind === 'drafts') item.drafts = drafts(body);
  return item;
}
const ORDER = { act: 0, warn: 1, info: 2 };
export async function inboxData(env, t) {
  const lists = await Promise.all(
    ALL.map((e) =>
      github(env, e, 'issues?state=open&per_page=40&sort=updated&direction=desc')
        .then((r) => (Array.isArray(r) ? r : null))
        .catch(() => null),
    ),
  );
  if (!lists.some(Boolean)) {
    const e = new Error('GitHub issues could not be read.');
    e.status = 502;
    throw e;
  }
  const issues = lists.flatMap((r, i) =>
    (r || []).filter((x) => int(x?.number) && !x.pull_request).map((x) => issueItem(ALL[i].id, x)),
  );
  // AEO's inbox issue carries one comment per run that needs the owner: show the latest.
  const inbox = issues.find((x) => x.kind === 'inbox');
  if (inbox) {
    // Repository-wide comments can be sorted newest first; one issue's comments cannot.
    const comments = await github(env, byId.aeo, 'issues/comments?sort=created&direction=desc&per_page=30').catch(
      () => null,
    );
    const last = Array.isArray(comments)
      ? comments.find((c) => String(c?.issue_url || '').endsWith('/issues/' + inbox.number))
      : null;
    if (last?.body) inbox.latest = { date: iso(last.created_at), text: plain(last.body, 700) };
  }
  issues.sort((a, b) => ORDER[a.level] - ORDER[b.level] || String(b.updated).localeCompare(String(a.updated)));
  return { checked: t, unread: lists.map((r, i) => (r ? null : ALL[i].id)).filter(Boolean), issues: issues.slice(0, 80) };
}
