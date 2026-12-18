// Exercise the actual learner workflow, including the evidence instant and verified report.
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { preview } from 'vite';

const require = createRequire(import.meta.url);
const { chromium } = require(process.env.NETFORGE_PLAYWRIGHT_MODULE ?? 'playwright');
const title = 'When does the service survive?';
const cases = [
  ['Switch stack', 'B leads but the client is cut off', 'Control can move to B', 6],
  ['Virtual chassis', 'Both chassis claim the same identity', 'A lost peer link cannot tell B', 6],
  ['Forwarding', 'No traffic on the cleared path', 'A helper keeps the adjacency', 4],
  ['Topology change', 'The helper exits early', 'A relevant topology change', 5],
  ['Grace timer', 'Normal withdrawal before relearning', 'The neighbor stops advertising', 9],
];
const errors = [];
let server, browser, page;
let url = process.env.NETFORGE_QA_URL;
try {
  if (!url) {
    server = await preview({root: fileURLToPath(new URL('../../', import.meta.url)), configFile: false,
      logLevel: 'warn', preview: {host: '127.0.0.1', port: 4195, strictPort: true}});
    url = 'http://127.0.0.1:4195';
  }
  browser = await chromium.launch({
    channel: process.env.NETFORGE_BROWSER_CHANNEL ?? (process.platform === 'win32' ? 'msedge' : undefined),
    headless: true, args: ['--enable-unsafe-swiftshader'],
  });
  page = await browser.newPage({viewport: {width: 1440, height: 980}});
  page.on('pageerror', error => errors.push(error.message));
  page.setDefaultTimeout(25_000);
  const button = name => page.getByRole('button', {name, exact: true});
  const check = async points => {
    await button('Check my work').click();
    await page.getByText('Checked: ' + points + ' of 100 points.', {exact: true}).waitFor();
    console.log('Grade ' + points);
  };
  const time = page.getByRole('slider', {name: 'Model second'});
  const save = async second => {
    await time.fill(String(second));
    await button('Save decision').click();
    await page.getByText('Decision saved at ' + second + ' s.', {exact: true}).waitFor();
  };
  await page.goto(url);
  await button('Start CCNP · core').click();
  await page.locator('.learn-lesson').filter({has: page.getByText(title, {exact: true})}).click();
  await button('Open the lab').click();
  await page.getByRole('heading', {name: title, exact: true}).waitFor();
  await check(0);
  for (const [i, [name, result, why, second]] of cases.entries()) {
    await button(name).click();
    assert.equal(await button('Save decision').isEnabled(), false);
    await button('Run comparison').click();
    if (i === 0) {
      await button('Pause').click();
      await button('4 s').click();
      await page.locator('.ha-figure[data-path="lost"]').waitFor();
      await page.locator('.ha-figure[data-path="b"]').waitFor();
      const frames = await page.locator('.ha-figure').evaluateAll(items => items.map(el => {
        const {top, bottom} = el.getBoundingClientRect();
        return {top, bottom};
      }));
      const pane = await page.locator('.ha').boundingBox();
      assert.ok(frames.every(f => f.top >= pane.y && f.bottom <= pane.y + pane.height), 'Both designs should fit beside the choices');
      const status = await page.getByLabel('Status bar', {exact: true}).boundingBox();
      assert.equal(status.width, page.viewportSize().width);
      assert.equal(status.y + status.height, page.viewportSize().height);
      if (process.env.NETFORGE_HA_SCREEN) await page.screenshot({path: process.env.NETFORGE_HA_SCREEN});
      await page.emulateMedia({reducedMotion: 'reduce'});
    } else {
      await page.locator('.ha-controls button:enabled').filter({hasText: 'Play'}).waitFor();
    }
    await page.getByRole('radio', {name: result, exact: true}).check();
    await page.getByRole('radio', {name: why}).check();
    await save(second);
    await page.getByText((i + 1) + ' of 5 saved', {exact: true}).waitFor();
    console.log('Recorded ' + name);
  }
  await check(100);
  await button('Back to the topology').click();
  await button('Open availability model').click();
  await button('Reload saved decisions').click();
  await page.getByText('5 of 5 saved', {exact: true}).waitFor();
  await button('Grace timer').click();
  assert.equal(await time.inputValue(), '9');
  const transfer = page.waitForEvent('download');
  await button('Export report').click();
  const file = await transfer;
  assert.equal(file.suggestedFilename(), 'availability-report.json');
  const exported = JSON.parse(await readFile(await file.path(), 'utf8'));
  assert.equal(exported.report.answers.length, 5);
  for (const [i, c] of exported.comparisons.entries()) {
    assert.equal(c.selected, cases[i][1]);
    assert.equal(c.evidenceSecond, cases[i][3]);
    assert.equal(c.timeline.length, 15);
    assert.deepEqual(c.timeline[c.evidenceSecond].baseline, exported.report.answers[i].observed);
    assert.deepEqual(c.timeline[c.evidenceSecond].alternative, exported.report.answers[i].compared);
  }
  await page.setViewportSize({width: 1050, height: 760});
  const panel = page.locator('.ha');
  assert.equal(await panel.evaluate(el => el.scrollWidth <= el.clientWidth + 1), true);
  await save(1);
  await check(80);
  await save(9);
  await check(100);
  assert.deepEqual(errors, []);
  console.log('Five comparisons, pause and seek, reload, export, narrow workspace and grading passed on ' + url);
} catch (error) {
  if (page) console.error(errors, await page.locator('body').innerText({timeout: 2000}).then(s => s.slice(0, 1100)).catch(() => ''));
  throw error;
} finally {
  await browser?.close();
  await server?.httpServer.close();
}
