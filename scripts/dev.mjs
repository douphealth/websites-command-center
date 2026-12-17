import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { randomBytes } from 'node:crypto';
import { localD1 } from './local-d1.mjs';
import { handle } from '../src/api.js';
import { seed } from './demo.mjs';

const host = '127.0.0.1',
  port = Number(process.env.PORT || 8788),
  base = 'http://' + host + ':' + port;
const demo = process.argv.includes('--demo'),
  DB = localD1();
const key = process.env.LOCAL_WCC_KEY || randomBytes(24).toString('hex');
const env = { DB, WCC_ORIGIN: base, WCC_ADMIN_KEY: key };
// Optional local read token (never a deployment secret here): avoids the 60/hour public limit.
if (!demo && process.env.GITHUB_READ_TOKEN) env.GITHUB_READ_TOKEN = process.env.GITHUB_READ_TOKEN;
if (demo) await seed(DB);
// `--d1-quota` rehearses Cloudflare's spent free-tier quota: every D1 call fails as it does in production.
if (process.argv.includes('--d1-quota')) {
  const fail = async () => {
    throw new Error('D1_ERROR', { cause: new Error("Your account has exceeded D1's free tier daily row read limit") });
  };
  const statement = { bind: () => statement, first: fail, all: fail, run: fail };
  env.DB = { prepare: () => statement, batch: fail };
}
// `--rehearse-actions` (with a read token) shows the decision and action flows on real data. The
// actions token is a dummy and every GitHub write is refused here, so nothing reaches a repository.
if (process.argv.includes('--rehearse-actions') && env.GITHUB_READ_TOKEN) {
  Object.assign(env, { WCC_ENABLE_ACTIONS: 'yes', WCC_ACTIONS_TOKEN: 'rehearsal-' + randomBytes(16).toString('hex') });
  const real = globalThis.fetch;
  globalThis.fetch = (url, init = {}) =>
    (init.method || 'GET') === 'GET'
      ? real(url, init)
      : Promise.resolve(Response.json({ message: 'Local rehearsal: GitHub writes are blocked.' }, { status: 403 }));
}
const formats = {
  html: 'text/html',
  js: 'text/javascript',
  svg: 'image/svg+xml',
  css: 'text/css',
  txt: 'text/plain',
};
const headers = Object.fromEntries(
  (await readFile('public/_headers', 'utf8'))
    .split('\n')
    .filter((l) => /^\s+[\w-]+:/.test(l))
    .map((l) => [l.slice(0, l.indexOf(':')).trim(), l.slice(l.indexOf(':') + 1).trim()]),
);
createServer(async (req, res) => {
  try {
    if (req.headers.host !== host + ':' + port) {
      res.writeHead(403);
      return res.end();
    }
    const u = new URL(req.url, base);
    if (u.origin !== base) {
      res.writeHead(400);
      return res.end();
    }
    if (u.pathname.startsWith('/api/')) {
      const request = new Request(u.href, {
        method: req.method,
        headers: req.headers,
        ...(req.method === 'POST' ? { body: req, duplex: 'half' } : {}),
      });
      if (demo && u.pathname === '/api/sync') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        return res.end('{"status":"cached"}');
      }
      const response = await handle(request, env);
      const body = await response.json();
      if (demo && response.ok && u.pathname === '/api/state') body.demo = true;
      res.writeHead(response.status, Object.fromEntries(response.headers));
      return res.end(JSON.stringify(body));
    }
    const file = u.pathname === '/' ? 'index.html' : u.pathname.slice(1),
      ext = file.split('.').at(-1);
    if (
      !['index.html', 'mark.svg', 'theme.js', 'view.js', 'app.js', 'style.css', 'robots.txt'].includes(file)
    ) {
      res.writeHead(404);
      return res.end();
    }
    const data = await readFile('public/' + file);
    res.writeHead(200, { ...headers, 'Content-Type': formats[ext] + '; charset=utf-8' });
    res.end(data);
  } catch {
    res.writeHead(500);
    res.end('Preview server error');
  }
}).listen(port, host, () => {
  console.log(
    base +
      ' · ' +
      (demo ? 'Synthetic demo. No live operations.' : 'Read-only GitHub preview. In-memory database.'),
  );
  if (!process.env.LOCAL_WCC_KEY) console.log('Ephemeral local key (not a deployment secret): ' + key);
});
