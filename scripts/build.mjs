import { mkdir, readFile, writeFile, readdir, lstat } from 'node:fs/promises';
import { resolve } from 'node:path';
import assert from 'node:assert/strict';
import { onRequest } from '../functions/api/[[path]].js';

assert.equal(typeof onRequest, 'function');
const files = [
  'index.html',
  'app.js',
  'style.css',
  'view.js',
  'theme.js',
  'mark.svg',
  '_routes.json',
  '_headers',
  'robots.txt',
];
const PUBLIC = resolve('public'),
  OUT = resolve('dist');
await mkdir(OUT, { recursive: true });
for (const dir of [PUBLIC, OUT]) {
  assert.ok(!(await lstat(dir)).isSymbolicLink());
  for (const e of await readdir(dir, { withFileTypes: true })) {
    assert.ok(files.includes(e.name) && e.isFile(), 'Unexpected file in static tree: ' + e.name);
  }
}
for (const f of files) {
  const contents = await readFile(resolve(PUBLIC, f));
  if (f === '_routes.json') assert.deepEqual(JSON.parse(contents).include, ['/api/*']);
  if (f === 'index.html')
    assert.ok(!/https?:\/\/[^\s]+\.js/.test(contents.toString()), 'Unexpected hosted dependency');
  if (f === '_headers') assert.ok(contents.toString().includes('Content-Security-Policy'));
  await writeFile(resolve(OUT, f), contents);
}
console.log(
  'Cloudflare Pages: ' +
    files.length +
    ' static files → dist. API entry: functions/api/[[path]].js (outside dist).',
);
