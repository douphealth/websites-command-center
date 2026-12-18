import { CORE, DAY, check, clip, finite, int, publicUrl } from './registry.js';

// No spreadsheet inference: blank cells, invalid numbers and omitted dates stay unknown.
// Rows as arrays plus their header, so large exports need no per-row objects. null if unparseable.
function table(text) {
  if (typeof text !== 'string') return null;
  const records = [],
    row = [];
  let cell = '',
    quoted = false;
  for (let i = 0; i <= text.length; i++) {
    // Fast path: a record with no quote character is split in one step. Building cells one
    // character at a time cost several ms of CPU on large Search Console exports.
    if (!quoted && !cell && !row.length) {
      let end = text.indexOf('\n', i);
      if (end < 0) end = text.length;
      let line = text.slice(i, end);
      if (!line.includes('"')) {
        if (line.endsWith('\r')) line = line.slice(0, -1);
        const cells = line.split(',');
        if (line.includes('\r')) for (let k = 0; k < cells.length; k++) cells[k] = cells[k].replace(/\r$/, '');
        if (cells.some(Boolean)) records.push(cells);
        i = end;
        continue;
      }
    }
    const c = text[i] ?? '\n';
    if (c === '"' && quoted && text[i + 1] === '"') {
      cell += '"';
      i++;
      continue;
    }
    if (c === '"') {
      quoted = !quoted;
      continue;
    }
    if (!quoted && (c === ',' || c === '\n')) {
      row.push(cell.replace(/\r$/, ''));
      cell = '';
      if (c === '\n') {
        if (row.some(Boolean)) records.push(row.slice());
        row.length = 0;
      }
    } else cell += c;
  }
  if (quoted) return null;
  const header = records.shift()?.map((s) => s.trim().replace(/^\uFEFF/, '')) || [];
  if (new Set(header).size !== header.length) return null;
  return { header, rows: records.filter((r) => r.length === header.length) };
}
export function csv(text) {
  const t = table(text);
  return t ? t.rows.map((r) => Object.fromEntries(t.header.map((h, i) => [h, r[i]]))) : [];
}
const num = (v) => (typeof v === 'string' && /^\d+(?:\.\d+)?$/.test(v) ? finite(Number(v)) : null);
const count = (v) => int(num(v));
const isDay = (d) =>
  /^\d{4}-\d{2}-\d{2}$/.test(d) && Number.isFinite(Date.parse(d)) && new Date(d).toISOString().slice(0, 10) === d;
// Reports repeat the same few hundred dates thousands of times: each is checked once.
const days = new Map();
export const day = (d) => {
  if (typeof d !== 'string' || d.length !== 10) return null;
  let ok = days.get(d);
  if (ok === undefined) {
    if (days.size >= 4096) days.clear();
    days.set(d, (ok = isDay(d)));
  }
  return ok ? d : null;
};
export const dateAt = (d, offset = 0) =>
  new Date(Date.parse(d) + offset * 86400000).toISOString().slice(0, 10);
export const age = (d, t) => (day(d) ? Math.floor(t / DAY) - Date.parse(d) / 86400000 : Infinity);
export const fresh = (d, t, limit = 7) => age(d, t) >= 0 && age(d, t) <= limit;
export function parseDaily(raw, end) {
  if (!day(end)) return [];
  const byDate = new Map();
  for (const row of csv(raw)) {
    const d = day(row.date);
    if (!d || d > end || d < dateAt(end, -55)) continue;
    const clicks = count(row.clicks),
      impressions = count(row.impressions),
      position = num(row.position);
    if (byDate.has(d) || clicks === null || impressions === null || clicks > impressions) byDate.set(d, null);
    else byDate.set(d, { d, clicks, impressions, position: position > 0 ? position : null });
  }
  return [...byDate.values()].filter(Boolean).sort((a, b) => a.d.localeCompare(b.d));
}
export function windowOf(rows, end, n) {
  if (!day(end)) return null;
  const start = dateAt(end, 1 - n),
    selected = rows.filter((r) => r.d >= start && r.d <= end);
  if (selected.length !== n) return null;
  const sum = (k) => selected.reduce((a, r) => a + r[k], 0);
  const clicks = sum('clicks'),
    impressions = sum('impressions');
  return {
    start,
    end,
    clicks,
    impressions,
    ctr: impressions ? (100 * clicks) / impressions : null,
    position:
      impressions && selected.every((r) => !r.impressions || r.position !== null)
        ? selected.reduce((a, r) => a + r.position * r.impressions, 0) / impressions
        : null,
  };
}
// Compare only an identical canonical landing-page / query pair across adjacent windows.
// Excluded or anonymised rows cannot be treated as zero impressions or clicks.
export function matchQueries(raw, priorRaw, site, limit = 8) {
  // Thousands of query rows share a few hundred pages: canonicalize each page once. Parsing every
  // row's URL again took ~40 ms of CPU on the largest site, four times a free Worker's limit.
  const urls = new Map();
  const urlOf = (page) => {
    let u = urls.get(page);
    if (u === undefined) urls.set(page, (u = publicUrl(page, site)));
    return u;
  };
  // `wanted` (query → pages) limits the prior window to the pairs that are shown.
  const grouped = (raw, wanted = null) => {
    const unique = new Map(),
      t = table(raw);
    if (!t) return unique;
    const [page, query, shown, clicked, rank] = ['page', 'query', 'impressions', 'clicks', 'position'].map((h) =>
      t.header.indexOf(h),
    );
    for (const r of t.rows) {
      const text = r[query],
        q = clip(text, 160).trim();
      if (!q || text.length > 160 || (wanted && !wanted.has(q))) continue;
      const url = urlOf(r[page]);
      if (!url) continue;
      // Neither part can contain a newline: clip() blanks control characters in the query.
      const k = url + '\n' + q;
      if (wanted && !wanted.get(q).has(url)) continue;
      const impressions = count(r[shown]),
        clicks = count(r[clicked]),
        position = num(r[rank]);
      if (!impressions || clicks === null || clicks > impressions || !(position > 0)) continue;
      unique.set(k, unique.has(k) ? null : { url, q, impressions, clicks, position });
    }
    return unique;
  };
  // The `limit` largest pairs by impressions, then clicks; ties keep file order (a stable sort).
  const top = [];
  for (const entry of grouped(raw)) {
    const r = entry[1];
    if (!r) continue;
    let i = top.length;
    while (
      i > 0 &&
      (r.impressions > top[i - 1][1].impressions ||
        (r.impressions === top[i - 1][1].impressions && r.clicks > top[i - 1][1].clicks))
    )
      i--;
    if (i < limit) {
      top.splice(i, 0, entry);
      if (top.length > limit) top.pop();
    }
  }
  const wanted = new Map();
  for (const [, r] of top) wanted.set(r.q, (wanted.get(r.q) || new Set()).add(r.url));
  const previous = grouped(priorRaw, wanted);
  return top.map(([k, r]) => {
    const p = previous.get(k);
    return { ...r, prior: p ? { clicks: p.clicks, impressions: p.impressions, position: p.position } : null };
  });
}
export function summary(data, site, t) {
  check(CORE.includes(site));
  const { meta = {}, daily, pages, index, geo, overlap } = data;
  const g = meta?.gsc;
  const valid =
    g &&
    (g.property === 'sc-domain:' + site ||
      g.property === 'https://' + site + '/' ||
      g.property === 'https://www.' + site + '/') &&
    day(g.start) &&
    day(g.end) &&
    g.end === dateAt(g.start, 27);
  const end = valid ? g.end : null,
    series = parseDaily(daily, end);
  const windows = Object.fromEntries(
    [7, 28].map((n) => [
      n,
      { current: windowOf(series, end, n), prior: windowOf(series, end ? dateAt(end, -n) : null, n) },
    ]),
  );
  const priorProven = end && g.prior_start === dateAt(end, -55) && g.prior_end === dateAt(end, -28);
  const queries =
    valid && windows[28].current
      ? matchQueries(data.queries, priorProven ? data.priorQueries : null, site, 30)
      : [];
  const indexed = int(index?.indexed),
    total = int(index?.total);
  const indexOk =
    (!index?.site || index.site === site) &&
    (!index?.domain || index.domain === site) &&
    day(index?.inspected) &&
    total > 0 &&
    indexed !== null &&
    indexed <= total &&
    index?.source &&
    index.source !== 'none';
  const coverage = indexOk
    ? {
        indexed,
        total,
        inspected: index.inspected,
        source: clip(index.source, 30),
        unknown: int(index?.counts?.unknown),
        crawled: int(index?.counts?.crawled),
      }
    : null;
  const same = geo?.site === site,
    ai = same ? geo.ai_visibility : null,
    access = same ? geo.ai_access : null;
  const a = ai?.period,
    referralProof = geo?.sources?.ga4;
  const aiValid =
    referralProof?.status === 'ok' &&
    !referralProof?.stale &&
    day(a?.start) &&
    day(a?.end) &&
    a.end === dateAt(a.start, 27) &&
    a.start >= referralProof.start &&
    a.end <= referralProof.end;
  const tracker = geo?.citation_evidence?.tracker;
  const visibility = same
    ? {
        date: day(geo.updated),
        end: aiValid ? a.end : null,
        referrals: aiValid ? int(ai.sessions) : null,
        direct: tracker?.fresh > 0 && tracker.status !== 'missing' ? int(tracker.cited_answers) : null,
        tracked: tracker?.fresh > 0 ? int(tracker.fresh) : null,
        crawlProblems: access?.status === 'measured' ? int(access.problems) : null,
      }
    : null;
  const ov = overlap?.domain === site && day(overlap.day) ? overlap.overlaps : null;
  const overlapStats = ov
    ? {
        date: overlap.day,
        window: int(ov.window_days),
        inspections: int(ov.inspected_by_both_7d),
        edits: int(ov.posts_edited_by_both_3d),
        submissions: int(ov.submitted_by_both),
        indexFeed: clip(overlap.siblings?.['douphealth/index-engine']?.state, 24) || null,
      }
    : null;
  const opportunities = [];
  const add = (kind, owner, url, title, reason, score, confidence, date, path) => {
    const u = publicUrl(url, site);
    if (!u || !fresh(date, t)) return;
    if (opportunities.some((p) => p.url === u && p.kind === kind)) return;
    opportunities.push({
      query: queries.find((q) => q.url === u) || null,
      key: kind + ':' + u,
      kind,
      owner,
      url: u,
      title,
      reason,
      score,
      confidence,
      date,
      path,
    });
  };
  if (coverage && fresh(coverage.inspected, t)) {
    const thin = indexed / total < 0.5;
    const pagesForIndex = Array.isArray(index.pages) ? index.pages : [];
    const recover = pagesForIndex
      .filter(
        (p) =>
          ['unknown', 'crawled', 'discovered'].includes(p.bucket) &&
          fresh(p.inspected, t, 14) &&
          publicUrl(p.url, site),
      )
      .sort((a, b) => (b.inlinks || 0) - (a.inlinks || 0));
    for (const p of recover.slice(0, 2)) {
      add(
        'recovery',
        'index',
        p.url,
        'Check discovery and canonical signals',
        indexed +
          ' / ' +
          total +
          ' inspected URLs indexed. Last inspection: ' +
          clip(p.coverage || p.bucket, 95) +
          '. Check live robots, canonical and internal links before edits.',
        thin ? 97 : 76,
        'Inspection',
        p.inspected,
        'data/indexation/' + site + '.json',
      );
    }
    // Severe coverage loss is not evidence that a title rewrite is needed.
    if (thin) return finish();
  }
  const indexedPages = new Set(
    (coverage && Array.isArray(index?.pages) ? index.pages : [])
      .filter((p) => p.bucket === 'indexed' && fresh(p.inspected, t, 14))
      .map((p) => publicUrl(p.url, site)),
  );
  const measurable = valid && fresh(end, t) && windows[28].current;
  if (measurable) {
    const checked = csv(pages)
      .map((p) => ({
        url: publicUrl(p.page, site),
        i: count(p.impressions),
        c: count(p.clicks),
        pos: num(p.position),
      }))
      .filter(
        (p) =>
          p.url && p.c !== null && p.c <= p.i && p.i >= 75 && p.c / p.i < 0.015 && p.pos >= 3 && p.pos <= 18,
      )
      .sort((a, b) => b.i - a.i);
    for (const p of checked.slice(0, 3)) {
      const confirmed = indexedPages.has(p.url);
      add(
        'search',
        'aeo',
        p.url,
        confirmed ? 'Review query intent and snippet' : 'Confirm index status before snippet work',
        p.i +
          ' impressions · ' +
          p.c +
          ' clicks · mean position ' +
          p.pos.toFixed(1) +
          ' over 28 days. Inspect the leading queries and device mix; this is not a forecast.',
        Math.min(93, 52 + Math.round(Math.log2(p.i) * 3) + (confirmed ? 4 : 0)),
        'Search data',
        end,
        'data/search/' + site + '/gsc_pages.csv',
      );
    }
  }
  if (same && fresh(geo.updated, t) && geo.sources?.audit?.status === 'ok' && !geo.sources.audit.stale) {
    for (const a of (Array.isArray(geo.actions) ? geo.actions : [])
      .filter((a) => ['new', 'open'].includes(a.status))
      .slice(0, 4)) {
      add(
        'answer',
        'aeo',
        a.page,
        'Check answer quality and original evidence',
        clip(a.evidence, 180) ||
          'Review this page against the cited source. No AI citation has been inferred.',
        48,
        'Heuristic',
        geo.updated,
        'data/geo/' + site + '.json',
      );
    }
  }
  return finish();
  function finish() {
    const problems = [];
    if (!valid) problems.push('Unverified search property or dates');
    else if (!fresh(end, t)) problems.push('Stale search window');
    else if (!windows[28].current) problems.push('Incomplete 28-day search history');
    if (!coverage || !fresh(coverage.inspected, t)) problems.push('Inspection data missing or stale');
    if (!same) problems.push('No GEO report');
    if (!overlapStats) problems.push('No overlap report');
    return {
      site,
      end,
      series,
      windows,
      queries: queries.slice(0, 8),
      coverage,
      visibility,
      overlap: overlapStats,
      problems,
      opportunities: opportunities.sort((a, b) => b.score - a.score).slice(0, 6),
    };
  }
}
