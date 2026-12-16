import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { preview } from 'vite';

const { chromium } = createRequire(import.meta.url)(process.env.NETFORGE_PLAYWRIGHT_MODULE ?? 'playwright');
const school = process.env.NETFORGE_QA_CLASSROOM === 'school';
let url = process.env.NETFORGE_QA_URL;
let server, browser;
try {
  if (!url) {
    assert.ok(!school, 'Point NETFORGE_QA_URL at the school service');
    const html = path => readFile(new URL('../../dist/' + path, import.meta.url), 'utf8');
    assert.equal(await html('classroom/index.html'), await html('index.html'));
    server = await preview({ root: fileURLToPath(new URL('../../', import.meta.url)), configFile: false,
      logLevel: 'warn', preview: { host: '127.0.0.1', port: 4196, strictPort: true } });
    url = 'http://127.0.0.1:4196';
  }
  browser = await chromium.launch({ channel: process.env.NETFORGE_BROWSER_CHANNEL ?? (process.platform === 'win32' ? 'msedge' : undefined),
    headless: true, args: ['--enable-unsafe-swiftshader'] });
  const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
  page.setDefaultTimeout(45_000);
  const failures = [], requests = [];
  page.on('pageerror', error => failures.push(error.message));
  page.on('request', request => {
    const path = new URL(request.url()).pathname;
    if (path.startsWith('/api/')) requests.push(path);
  });
  const heading = page.getByRole('heading', { name: school ? 'Sign in to your classroom' : 'Join your school classroom', exact: true });
  for (const path of ['/classroom', '/classroom/']) {
    const response = await page.goto(new URL(path, url).href);
    assert.equal(response.status(), 200, path);
    await heading.waitFor();
    assert.equal((await page.reload()).status(), 200);
    await heading.waitFor();
  }
  if (school) {
    assert.ok(requests.some(path => path.endsWith('/session/options')));
  } else {
    await page.setViewportSize({ width: 390, height: 844 });
    assert.ok(await page.locator('.school-shell').evaluate(el => el.scrollWidth <= el.clientWidth + 1));
    await page.getByRole('link', { name: 'Return to courses and the simulator' }).click();
    await page.setViewportSize({ width: 1280, height: 900 });
    await page.getByRole('link', { name: 'How to join your school classroom' }).click();
    await heading.waitFor();
    await page.goBack();
    await page.getByRole('main').getByRole('button', { name: 'Open the sandbox', exact: true }).waitFor();
    assert.deepEqual(requests, [], 'The public simulator must not query the school API');
  }
  assert.deepEqual(failures, []);
  console.log(url, school ? 'School sign-in available.' : 'Public classroom guide reachable without API requests.');
} finally {
  await browser?.close();
  await server?.httpServer.close();
}
