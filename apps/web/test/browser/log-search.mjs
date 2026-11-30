import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { preview } from 'vite';

const { chromium } = createRequire(import.meta.url)(process.env.NETFORGE_PLAYWRIGHT_MODULE ?? 'playwright');
const refusals = 'source=identity host=catalog-2 result=denied from=2026-02-03T09:00:00Z until=2026-02-03T09:05:00Z';
let browser, server;
try {
  let url = process.env.NETFORGE_QA_URL;
  if (!url) {
    server = await preview({ root: fileURLToPath(new URL('../../', import.meta.url)), configFile: false,
      logLevel: 'warn', preview: { host: '127.0.0.1', port: 4196, strictPort: true } });
    url = 'http://127.0.0.1:4196';
  }
  browser = await chromium.launch({ channel: process.env.NETFORGE_BROWSER_CHANNEL ?? (process.platform === 'win32' ? 'msedge' : undefined), headless: true });
  const errors = [];
  for (const title of ['Save a search for refused sign-ins', 'Reconstruct a four-source timeline']) {
    const page = await browser.newPage({ viewport: { width: 1440, height: 980 } });
    page.setDefaultTimeout(35_000);
    page.on('pageerror', error => errors.push(error.message));
    await page.goto(url);
    await page.getByRole('button', { name: 'Start P4 · operations', exact: true }).click();
    await page.getByRole('button', { name: new RegExp(title) }).click();
    await page.getByRole('button', { name: 'Open the lab', exact: true }).click();
    const grade = page.getByRole('button', { name: 'Check my work', exact: true });
    await grade.click();
    await page.getByText('Checked: 0 of 100 points.', { exact: true }).waitFor();
    const station = page.locator('[role=treeitem][data-key="d:review"]');
    await station.focus();
    await station.press('Enter');
    await page.getByRole('tab', { name: 'Desktop', exact: true }).click();
    await page.locator('button[data-app="desktop.endpoint"]').click();
    await page.getByRole('combobox', { name: 'Simulated account', exact: true }).selectOption('analyst');
    await page.getByRole('tab', { name: 'Log search', exact: true }).click();
    const results = page.getByRole('log', { name: 'Search results' });
    async function search(filters, expected) {
      await page.getByLabel('Search filters', { exact: true }).fill(filters);
      await page.getByRole('button', { name: 'Run search', exact: true }).click();
      await results.filter({ hasText: expected }).waitFor();
      return results.innerText();
    }
    let notes;
    if (title.startsWith('Save')) {
      const wide = await search('source=identity result=denied', '5 matching records');
      assert.ok(wide.includes('catalog-1'));
      const narrowed = await search(refusals, '2 matching records');
      assert.ok(narrowed.indexOf('I-12') < narrowed.indexOf('I-15') && !narrowed.includes('I-16'));
      await page.getByLabel('Saved search path', { exact: true }).fill('/work/refusals.search');
      await page.getByRole('button', { name: 'Save search', exact: true }).click();
      await results.filter({ hasText: 'Saved /work/refusals.search' }).waitFor();
      await page.getByRole('button', { name: 'Run /work/refusals.search', exact: true }).click();
      await page.waitForFunction(() => document.querySelector('[aria-label="Search results"]')?.textContent?.startsWith('2 matching'));
      notes = ['echo mira > /work/account', 'echo I-12,I-15 > /work/records'];
    } else {
      await search('session=s-42', 'P-51');
      await search('process=p-8d', 'D-16');
      const joined = await search('host=desk-7 peer=192.0.2.45', 'F-23');
      assert.ok(joined.includes('D-16') && !joined.includes('F-24'));
      notes = ['echo L-14,P-51,D-16,F-23 > /work/timeline', 'echo metadata-only > /work/conclusion'];
    }
    await page.getByRole('tablist', { name: 'Endpoint tools' }).getByRole('tab', { name: 'Terminal', exact: true }).click();
    const command = page.getByRole('textbox', { name: 'Endpoint command', exact: true });
    for (const note of notes) {
      await command.fill(note);
      await command.press('Enter');
      await page.getByRole('log', { name: 'Endpoint terminal output' }).filter({ hasText: note }).waitFor();
    }
    await page.getByRole('button', { name: 'Close REVIEW · Endpoint workspace', exact: true })
      .and(page.getByTitle('Close (Escape on the title bar)', { exact: true })).click();
    await page.getByRole('tab', { name: 'Labs', exact: true }).click();
    await grade.click();
    await page.getByText('Checked: 100 of 100 points.', { exact: true }).waitFor();
    console.log(title + ' · grade 0 → 100');
    await page.close();
  }
  assert.deepEqual(errors, []);
} finally {
  await browser?.close();
  await server?.httpServer.close();
}
