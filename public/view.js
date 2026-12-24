const paths = {
  grid: 'M3 3h7v7H3z M14 3h7v7h-7z M3 14h7v7H3z M14 14h7v7h-7z',
  globe: 'M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0M3 12h18 M12 3c-5 5-5 13 0 18M12 3c5 5 5 13 0 18',
  layers: 'M2 7l10-5 10 5-10 5z M2 12l10 5 10-5 M2 17l10 5 10-5',
  shield: 'M12 2l8 3v6c0 5-4 9-8 11-4-2-8-6-8-11V5z M8 12l3 3 5-6',
  check: 'M5 4h14v16H5z M8 11l3 3 5-5',
  history: 'M2 5v5h5 M3 10a9 9 0 1 1 2 9M12 7v5l4 2',
  search: 'M18 10a7.5 7.5 0 1 1-15 0 7.5 7.5 0 0 1 15 0M16 16l5 5',
  sync: 'M21 4v6h-6 M3 20v-6h6 M4 9a8.6 8.6 0 0 1 15-3l2 4 M20 15a8.6 8.6 0 0 1-15 3l-2-4',
  lock: 'M5 10h14v11H5z M8 10V7a4 4 0 0 1 8 0v3 M12 14v3',
  moon: 'M20 14a8 8 0 0 1-10-10 9 9 0 1 0 10 10',
  sun: 'M17 12a5 5 0 1 1-10 0 5 5 0 0 1 10 0M12 1v2 M12 21v2 M1 12h2 M21 12h2 M4 4l1.5 1.5 M18.5 18.5 20 20 M4 20l1.5-1.5 M18.5 5.5 20 4',
  next: 'm9 6 6 6-6 6',
  close: 'M6 6l12 12M18 6 6 18',
  menu: 'M3 6h18M3 12h18M3 18h18',
  external: 'M8 5H4v15h15v-5M13 4h7v7M20 4 10 14',
  point: 'M5 3l14 10-7 1-3 7z',
  spark: 'M12 2l2.2 7.8L22 12l-7.8 2.2L12 22l-2.2-7.8L2 12l7.8-2.2z',
  pause: 'M6 4h4v16H6z M14 4h4v16h-4z',
  trend: 'M2 18 9 11l4 4 8-10M15 5h6v6',
  activity: 'M2 12h5l4-8 3 16 3-8h5',
  user: 'M16 7a4 4 0 1 1-8 0 4 4 0 0 1 8 0M4 21a8 8 0 0 1 16 0',
  download: 'M4 15v5h16v-5M12 3v12M7 10l5 5 5-5',
  plus: 'M4 12h16M12 4v16',
  arrow: 'M4 12h16m-6-6 6 6-6 6',
  warn: 'M12 3 2 21h20zM12 9v5M12 17v.2',
};
export const icon = (name, size = 18) =>
  '<svg width="' +
  size +
  '" height="' +
  size +
  '" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linejoin="round" stroke-linecap="round" aria-hidden="true"><path d="' +
  (paths[name] || paths.point) +
  '"/></svg>';
export const esc = (x) =>
  String(x ?? '').replace(
    /[&<>"']/g,
    (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c],
  );
export const fmt = (n, d = 0) =>
  Number.isFinite(n) ? n.toLocaleString('en-US', { maximumFractionDigits: d }) : '—';
export const pct = (n, d = 1) => (Number.isFinite(n) ? fmt(n, d) + '%' : '—');
export const date = (v, full = false) => {
  const d = new Date(typeof v === 'number' ? v * 1000 : v);
  return v && Number.isFinite(d.getTime())
    ? d.toLocaleDateString('en-GB', {
        day: 'numeric',
        month: 'short',
        ...(full ? { year: 'numeric' } : {}),
        timeZone: 'UTC',
      })
    : '—';
};
export const stamp = (v) =>
  v
    ? new Date(typeof v === 'number' ? v * 1000 : v).toLocaleString('en-GB', {
        dateStyle: 'medium',
        timeStyle: 'short',
      })
    : 'No observation';
export const now = () => Math.floor(Date.now() / 1000);
// An open, visible page checks for changes every two minutes; each source keeps its own refresh window.
export const STATE_EVERY = 120;
// A state answer names the parts that did not change (`keep`) and marks history as additions; the rest replaces.
export function applyState(base, { keep = [], historyAfter, ...state }) {
  for (const k of keep) state[k] = base[k];
  if (historyAfter !== undefined) state.history = [...state.history, ...base.history].slice(0, 120);
  return state;
}
// Cloudflare's daily database limit: when it lifts (ms), or 0 when the answer does not report it.
export const limitEnd = (x) => (x?.code === 'D1_DAILY_QUOTA_EXCEEDED' && Date.parse(x.retryAt)) || 0;
export const limitText = (end) =>
  'Cloudflare’s free daily database limit is used up, so this page has stopped asking until 00:00 UTC (' +
  stamp(end / 1000) +
  ' your time); Sync data still reads GitHub live, and holds, the review queue and GitHub actions return then.';
export const fresh = (d, limit = 7) => {
  const a = Math.floor(Date.now() / 86400000) - Date.parse(d) / 86400000;
  return a >= 0 && a <= limit;
};
export const badge = (s, c = 'muted') => '<span class="badge ' + c + '">' + esc(s) + '</span>';
export const external = (url, label) =>
  '<a class="out" target="_blank" rel="noopener noreferrer" href="' +
  esc(url) +
  '">' +
  esc(label) +
  icon('external', 14) +
  '</a>';
export const tag = (v) =>
  badge(
    v || 'Unknown',
    {
      success: 'good',
      active: 'good',
      failure: 'bad',
      disabled_manually: 'warn',
      queued: 'warn',
      in_progress: 'warn',
      cancelled: 'warn',
      completed: 'good',
    }[v] || 'muted',
  );
export const empty = (title, note = '') =>
  '<div class="empty"><strong>' + esc(title) + '</strong><div>' + esc(note) + '</div></div>';
export const btn = (act, label, value = '', kind = '') =>
  '<button class="btn ' +
  kind +
  '" data-act="' +
  act +
  '" data-value="' +
  esc(value) +
  '">' +
  esc(label) +
  '</button>';
export const num = (v, d = 0) => (Number.isFinite(v) ? fmt(v, d) : 'Unknown');
export const linkButton = (act, label, val = '') =>
  '<button class="link" data-act="' +
  act +
  '" data-value="' +
  esc(val) +
  '">' +
  esc(label) +
  icon('arrow', 15) +
  '</button>';
export function change(cur, prev) {
  if (!Number.isFinite(cur) || !Number.isFinite(prev)) return '<small>Prior window unavailable</small>';
  const delta = cur - prev,
    up = delta >= 0;
  if (!prev) return '<small>' + (!cur ? 'No change' : '+ ' + fmt(cur) + ' from zero') + '</small>';
  return (
    '<span class="delta ' +
    (delta ? (up ? 'green' : 'coral') : '') +
    '">' +
    (up ? '↗ ' : '↘ ') +
    pct(Math.abs((100 * delta) / prev)) +
    '</span> <small>vs prior</small>'
  );
}
export function collective(sources, core, span) {
  // Never sum different date windows or silently vary the comparison cohort.
  const current = core
    .map((s) => sources[s])
    .filter(
      (s) =>
        !s?.problem &&
        s?.value &&
        s.stamp > now() - 86400 &&
        fresh(s.value.end) &&
        s.value.windows[span].current,
    )
    .map((s) => s.value);
  const end = current
    .map((s) => s.end)
    .sort()
    .at(-1);
  const included = current.filter((s) => s.end === end);
  const comparable = included.length > 0 && included.every((s) => s.windows[span].prior);
  const metric = (k, n) =>
    included.length && ('prior' !== k || comparable)
      ? included.reduce((a, s) => a + s.windows[span][k][n], 0)
      : null;
  const series = (n) =>
    Array.from({ length: span }, (_, i) => {
      const d = new Date(Date.parse(end) + (i + 1 - span - n) * 86400000).toISOString().slice(0, 10);
      const rows = included.map((s) => s.series.find((r) => r.d === d));
      return {
        d,
        clicks: rows.reduce((a, s) => a + s.clicks, 0),
        impressions: rows.reduce((a, s) => a + s.impressions, 0),
      };
    });
  const clean = core
    .map((s) => sources[s])
    .filter((s) => !s?.problem && s?.value && s.stamp > now() - 86400)
    .map((s) => s.value);
  const covered = clean.filter((s) => fresh(s.coverage?.inspected));
  const ai = clean.filter((s) => fresh(s.visibility?.end) && Number.isFinite(s.visibility.referrals));
  const aiEnd = ai
      .map((s) => s.visibility.end)
      .sort()
      .at(-1),
    set = ai.filter((s) => s.visibility.end === aiEnd);
  return {
    end,
    n: included.length,
    names: included.map((s) => s.site),
    clicks: metric('current', 'clicks'),
    priorClicks: metric('prior', 'clicks'),
    impressions: metric('current', 'impressions'),
    priorImpressions: metric('prior', 'impressions'),
    series: included.length ? series(0) : [],
    prior: comparable ? series(span) : [],
    coverage: covered.length,
    indexed: covered.length ? covered.reduce((a, c) => a + c.coverage.indexed, 0) : null,
    total: covered.length ? covered.reduce((a, c) => a + c.coverage.total, 0) : null,
    aiEnd,
    aiCount: set.length,
    referrals: set.length ? set.reduce((a, c) => a + c.visibility.referrals, 0) : null,
  };
}
export function trend(series, prior, metric = 'clicks', small = false) {
  if (!series?.length) return empty('No complete window', 'Sync data to check source dates and coverage.');
  const w = small ? 120 : 690,
    h = small ? 34 : 230,
    left = small ? 2 : 43,
    bottom = small ? 2 : 26,
    top = small ? 3 : 12,
    right = small ? 2 : 22;
  const max = Math.max(...[...series, ...prior].map((r) => r[metric]), 1);
  const ceil = small ? max : Math.ceil(max / 4) * 4;
  const x = (i) => left + ((w - left - right) * i) / (series.length - 1);
  const y = (v) => h - bottom - ((h - bottom - top) * v) / ceil;
  const path = (rows) =>
    rows.map((r, i) => (i ? 'L' : 'M') + x(i).toFixed(1) + ' ' + y(r[metric]).toFixed(1)).join(' ');
  const p = path(series),
    end = x(series.length - 1),
    id = small ? 'sparkshade' : 'shade';
  const lines = Array.from(
    { length: 5 },
    (_, i) =>
      '<path d="M' +
      left +
      ' ' +
      y((ceil * i) / 4) +
      'H' +
      (w - right) +
      '" stroke="var(--line)" stroke-dasharray="3 4"/><text x="' +
      (left - 9) +
      '" y="' +
      (y((ceil * i) / 4) + 4) +
      '" text-anchor="end">' +
      fmt((ceil * i) / 4) +
      '</text>',
  ).join('');
  const labels = [
    0,
    Math.round((series.length - 1) / 3),
    Math.round((2 * (series.length - 1)) / 3),
    series.length - 1,
  ]
    .map(
      (i) =>
        '<text x="' + x(i) + '" y="' + (h - 5) + '" text-anchor="middle">' + date(series[i].d) + '</text>',
    )
    .join('');
  const points = series
    .map(
      (r, i) =>
        '<circle class="hoverpoint" cx="' +
        x(i) +
        '" cy="' +
        y(r[metric]) +
        '" r="5"><title>' +
        date(r.d) +
        ' · ' +
        fmt(r[metric]) +
        ' ' +
        metric +
        '</title></circle>',
    )
    .join('');
  return (
    '<svg class="' +
    (small ? 'spark' : 'graph') +
    '" viewBox="0 0 ' +
    w +
    ' ' +
    h +
    '" role="img" aria-label="' +
    esc(metric + ' by day from ' + date(series[0].d) + ' to ' + date(series.at(-1).d)) +
    '">' +
    (small
      ? ''
      : '<defs><linearGradient id="' +
        id +
        '" x1="0" x2="0" y1="0" y2="1"><stop stop-color="var(--chart)" stop-opacity=".24"/><stop offset="1" stop-color="var(--chart)" stop-opacity=".01"/></linearGradient></defs>' +
        lines +
        labels) +
    (prior.length
      ? '<path d="' +
        path(prior) +
        '" stroke="var(--prior)" fill="none" stroke-width="2" stroke-dasharray="5 6" stroke-linecap="round"/>'
      : '') +
    '<path d="' +
    p +
    ' L' +
    end +
    ' ' +
    (h - bottom) +
    ' H' +
    left +
    ' Z" fill="' +
    (small ? 'var(--pale)' : 'url(#shade)') +
    '"/><path d="' +
    p +
    '" stroke="var(--chart)" stroke-linejoin="round" stroke-linecap="round" stroke-width="' +
    (small ? 2 : 3) +
    '" fill="none"/>' +
    (small ? '' : points) +
    '<circle cx="' +
    end +
    '" cy="' +
    y(series.at(-1)[metric]) +
    '" r="' +
    (small ? 2 : 4.5) +
    '" fill="var(--chart)" stroke="var(--panel)" stroke-width="1.5"/></svg>'
  );
}
