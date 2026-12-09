import assert from 'node:assert/strict';
import { access, readFile, readdir } from 'node:fs/promises';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { escapeHtml } from '../js/html-escape.mjs';

const repository = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');

async function read(relativePath) {
  return readFile(path.join(repository, relativePath), 'utf8');
}

test('HTML escaping protects text and attribute delimiters', () => {
  assert.equal(escapeHtml(`<img src=x onerror='run()'>&"`), '&lt;img src=x onerror=&#39;run()&#39;&gt;&amp;&quot;');
});

test('homepage copies do not load the retired browser-password prototype', async () => {
  for (const page of ['site/index.html', 'docs/index.html']) {
    assert.doesNotMatch(await read(page), /admin-prototype\.js/);
  }
  for (const script of ['site/assets/admin/admin-prototype.js', 'docs/assets/admin/admin-prototype.js']) {
    const source = await read(script);
    assert.match(source, /Disabled/);
    assert.doesNotMatch(source, /PASSWORD_HASH|crypto\.subtle|function login/);
  }
});

test('tracked dashboard fixture is synthetic and local sync uses the ignored private snapshot', async () => {
  const fixture = JSON.parse(await read('Salesman_Dahsboard/data/sample-performance.json'));
  assert.equal(fixture.record_count, 1);
  assert.equal(fixture.records[0].Email_ID, 'sample@example.invalid');
  assert.match(await read('Salesman_Dahsboard/local_sync_service.py'), /data" \/ "private" \/ "sample-performance\.json/);
  assert.match(await read('.gitignore'), /Salesman_Dahsboard\/data\/private\//);
});

test('dashboard source, development, and Pages modules are synchronized', async () => {
  for (const module of [
    'admin-dashboard.js',
    'dashboard-entry.js',
    'dashboard-role.mjs',
    'firebase.js',
    'html-escape.mjs',
    'performance-data.js',
    'salesman-dashboard.js',
    'sync-status.mjs'
  ]) {
    const source = await read(`Salesman_Dahsboard/js/${module}`);
    assert.equal(await read(`site/assets/${module}`), source, `site copy differs for ${module}`);
    assert.equal(await read(`docs/assets/${module}`), source, `Pages copy differs for ${module}`);
  }
});

test('local HTML href and src references resolve in both website copies', async () => {
  const missing = [];
  for (const root of ['site', 'docs']) {
    const entries = await readdir(path.join(repository, root), { recursive: true, withFileTypes: true });
    const pages = entries
      .filter((entry) => entry.isFile() && entry.name.endsWith('.html'))
      .map((entry) => path.join(entry.parentPath, entry.name));
    for (const page of pages) {
      const html = await readFile(page, 'utf8');
      const references = html.matchAll(/\b(?:src|href)\s*=\s*["']([^"']+)["']/gi);
      for (const [, reference] of references) {
        if (/^(?:[a-z]+:|\/\/|#)/i.test(reference)) continue;
        const pathname = decodeURIComponent(reference.split(/[?#]/, 1)[0]);
        if (!pathname) continue;
        const target = pathname.startsWith('/')
          ? path.join(repository, root, pathname.slice(1))
          : path.resolve(path.dirname(page), pathname);
        try {
          await access(target);
        } catch {
          missing.push(`${path.relative(repository, page)} -> ${reference}`);
        }
      }
    }
  }
  assert.deepEqual(missing, [], 'missing local HTML references');
});
