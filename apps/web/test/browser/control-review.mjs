import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { preview } from 'vite';

const require = createRequire(import.meta.url);
const { chromium } = require(process.env.NETFORGE_PLAYWRIGHT_MODULE ?? 'playwright');
const cases = JSON.parse(await readFile(new URL('../../../../packages/engine/test/fixtures/control-reviews.json', import.meta.url), 'utf8'));

let server, browser;
try {
  let url = process.env.NETFORGE_QA_URL;
  if (!url) {
    server = await preview({ root: fileURLToPath(new URL('../../', import.meta.url)), configFile: false,
      logLevel: 'warn', preview: { host: '127.0.0.1', port: 4195, strictPort: true } });
    url = 'http://127.0.0.1:4195';
  }
  browser = await chromium.launch({ channel: process.env.NETFORGE_BROWSER_CHANNEL ?? (process.platform === 'win32' ? 'msedge' : undefined),
    headless: true, args: ['--enable-unsafe-swiftshader'] });
  for (const { id, title: lesson, controls, labels, reason: note } of cases) {
    const page = await browser.newPage({ viewport: { width: 1440, height: 1000 } });
    page.setDefaultTimeout(40_000);
    const errors = [];
    page.on('pageerror', e => errors.push(e.message));
    await page.goto(url);
    const button = name => page.getByRole('button', { name, exact: true });
    await button('Start P4 · assessment').click();
    await page.getByRole('button', { name: new RegExp(lesson) }).click();
    await button('Open the lab').click();
    const check = button('Check my work');
    await check.click();
    await page.getByText('Checked: 0 of 100 points.', { exact: true }).waitFor();
    const device = page.locator('[role=treeitem][data-key="d:review"]');
    await device.focus();
    await device.press('Enter');
    await page.getByRole('tab', { name: 'Desktop', exact: true }).click();
    await page.locator('button[data-app="desktop.endpoint"]').click();
    await page.getByRole('tab', { name: 'Control review', exact: true }).click();
    assert.ok(await button('Open records').isDisabled());
    await page.getByRole('checkbox', { name: /I understand the exercise scope/ }).check();
    await button('Accept exercise scope').click();
    await button('Open records').click();
    const panel = page.getByRole('region', { name: 'Control review' });
    await panel.getByRole('heading', { name: lesson, exact: true }).waitFor();
    assert.ok(await button('Save report').isDisabled());
    const findings = panel.getByRole('combobox');
    assert.equal(await findings.count(), labels.split(',').length);
    for (const [i, option] of labels.split(',').entries()) await findings.nth(i).selectOption(option);
    for (const key of controls.split(',')) await panel.locator('input[type=checkbox][value="' + key + '"]').check();
    await button('Run retest').click();
    await panel.getByText(/Retest complete/).waitFor();
    assert.equal(await panel.evaluate(el => el.scrollWidth <= el.clientWidth + 1), true);
    if (id === 'eth-availability') {
      assert.equal(await panel.getByLabel('Delivery for Q4').innerText(), '0 → 18');
      const extra = panel.locator('input[value="uniform"]');
      await extra.check();
      assert.ok(await button('Save report').isDisabled());
      await extra.uncheck();
      await button('Run retest').click();
      await panel.getByText(/Retest complete/).waitFor();
    }
    await panel.getByRole('textbox', { name: 'Handoff to the owner' }).fill(note);
    await button('Save report').click();
    await panel.getByText(/Report saved/).waitFor();
    await button('Reopen records').click();
    await panel.getByText(/Verified the saved report/).waitFor();
    assert.equal(await panel.getByRole('textbox').inputValue(), note);
    const download = page.waitForEvent('download');
    await button('Download report').click();
    const packet = await download;
    assert.equal(packet.suggestedFilename(), id + '.retest.json');
    const { sha256, ...body } = JSON.parse(await readFile(await packet.path(), 'utf8'));
    assert.equal(sha256, createHash('sha256').update(JSON.stringify(body)).digest('hex'));
    assert.deepEqual(body.classifications, labels.split(','));
    assert.deepEqual(body.trial.controls, controls.split(','));
    assert.equal(body.study, id);
    assert.equal(body.source.title, lesson);
    assert.equal(body.sourceSha256, createHash('sha256').update(JSON.stringify(body.source)).digest('hex'));
    assert.deepEqual(body.source.observations.map(row => row.id), body.trial.rows.map(row => row.id));
    assert.equal(body.rationale, note);
    await button('Close REVIEW · Endpoint workspace').and(page.getByTitle('Close (Escape on the title bar)', { exact: true })).click();
    await page.getByRole('tab', { name: 'Labs', exact: true }).click();
    await check.click();
    await page.getByText('Checked: 100 of 100 points.', { exact: true }).waitFor();
    assert.deepEqual(errors, []);
    console.log(id + ' earned 0 to 100 points. Reopened and verified the report.');
    await page.close();
  }
} finally {
  await browser?.close();
  await server?.httpServer.close();
}
