// Compare the production app, worker and lazy modules with the exact local static build.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile, readdir } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { preview } from 'vite';

const root = new URL('../../dist/', import.meta.url);
const digest = bytes => createHash('sha256').update(bytes).digest('hex');
const assets = (await readdir(new URL('assets/', root), { withFileTypes: true }))
  .filter(file => file.isFile() && /\.(js|css)$/.test(file.name))
  .map(file => 'assets/' + file.name).sort();
assert.ok(assets.some(file => file.endsWith('.js')) && assets.some(file => file.endsWith('.css')), 'Build the public web client first.');
function links(html) {
  return Array.from(html.matchAll(/\b(?:src|href)=["']\/(assets\/[^"'?#]+\.(?:js|css))["']/g), match => match[1]).sort();
}
const entry = links(await readFile(new URL('index.html', root), 'utf8'));
assert.ok(entry.some(file => file.endsWith('.js')), 'Missing module entry in the local build.');
assert.ok(entry.every(file => assets.includes(file)), 'The local entry references a missing file.');
const failures = [];
let server;
try {
  const site = process.env.NETFORGE_QA_URL ? new URL(process.env.NETFORGE_QA_URL) : new URL('http://127.0.0.1:4198/');
  if (!process.env.NETFORGE_QA_URL) server = await preview({
    root: fileURLToPath(new URL('../', root)), configFile: false, logLevel: 'warn',
    preview: { host: '127.0.0.1', port: 4198, strictPort: true },
  });
  async function get(path) {
    const request = new URL(path, site);
    const response = await fetch(request, { signal: AbortSignal.timeout(45000) });
    assert.equal(response.status, 200, request.pathname + ' returned ' + response.status);
    assert.equal(new URL(response.url).origin, site.origin, 'Unexpected host for ' + request.pathname);
    return response;
  }
  for (const path of ['/', '/classroom/']) {
    const html = await (await get(path)).text();
    assert.deepEqual(links(html), entry, path + ' does not reference the local build.');
  }
  const queue = [...assets, 'favicon.svg'];
  async function verify() {
    while (queue.length) {
      const file = queue.shift();
      try {
        const expected = digest(await readFile(new URL(file, root)));
        const actual = digest(new Uint8Array(await (await get('/' + file)).arrayBuffer()));
        assert.equal(actual, expected, file + ' has different content.');
      } catch (error) {
        failures.push(file + ' — ' + error.message);
      }
    }
  }
  await Promise.all([verify(), verify(), verify()]);
  assert.deepEqual(failures, []);
  console.log(site.origin + ' both entry points match. SHA-256 verified for ' + assets.length + ' JS and CSS files and the favicon.');
} finally {
  await server?.close();
}
