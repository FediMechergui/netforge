import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { preview } from 'vite';

const require = createRequire(import.meta.url);
const { chromium } = require(process.env.NETFORGE_PLAYWRIGHT_MODULE ?? 'playwright');
const cases = [
  {
    lesson: 'Decide what the engagement authorizes',
    records: { authority: 'EA-17 revision 3', request: 'no signed amendment' },
    decisions: { asset: 'library-staging', method: 'offline-review', exception: 'request-signed-amendment' },
  },
  {
    lesson: 'Reconcile a passive asset inventory',
    records: { register: 'Asset A-204', leases: 'expires 18:05', observations: 'successful HTTPS catalogue response' },
    decisions: { address: '192.0.2.44', identity: 'NIC-72', discrepancy: 'stale-name-record' },
  },
  {
    lesson: 'Report the retest and its limits',
    records: { finding: 'Record R-18', retest: 'NODE-B was in maintenance' },
    decisions: { disposition: 'partially-verified', evidence: 'R-27', 'follow-up': 'repeat-node-b-both-roles' },
  },
];

let server, browser;
try {
  let url = process.env.NETFORGE_QA_URL;
  if (!url) {
    server = await preview({ root: fileURLToPath(new URL('../../', import.meta.url)), configFile: false,
      logLevel: 'warn', preview: { host: '127.0.0.1', port: 4194, strictPort: true } });
    url = 'http://127.0.0.1:4194';
  }
  browser = await chromium.launch({ channel: process.env.NETFORGE_BROWSER_CHANNEL ?? (process.platform === 'win32' ? 'msedge' : undefined),
    headless: true, args: ['--enable-unsafe-swiftshader'] });
  for (const item of cases) {
    const page = await browser.newPage({ viewport: { width: 1440, height: 1000 } });
    page.setDefaultTimeout(35_000);
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    await page.goto(url);
    await page.getByRole('button', { name: 'Start P4 · assessment', exact: true }).click();
    await page.getByRole('button', { name: new RegExp(item.lesson) }).click();
    await page.getByRole('button', { name: 'Open the lab', exact: true }).click();
    const grade = page.getByRole('button', { name: 'Check my work', exact: true });
    await grade.click();
    await page.getByText('Checked: 0 of 100 points.', { exact: true }).waitFor();
    const workstation = page.locator('[role=treeitem][data-key="d:review"]');
    await workstation.focus();
    await workstation.press('Enter');
    await page.getByRole('tab', { name: 'Desktop', exact: true }).click();
    await page.locator('button[data-app="desktop.endpoint"]').click();
    const field = page.getByRole('textbox', { name: 'Endpoint command', exact: true });
    await field.waitFor();
    assert.ok(await field.isDisabled());
    await page.getByRole('checkbox', { name: /I understand the exercise scope/ }).check();
    await page.getByRole('button', { name: 'Accept exercise scope', exact: true }).click();
    const log = page.getByRole('log', { name: 'Endpoint terminal output' });
    async function enter(command, response) {
      await field.fill(command);
      await field.press('Enter');
      await log.filter({ hasText: response }).waitFor();
    }
    for (const [name, evidence] of Object.entries(item.records)) await enter('cat /records/' + name, evidence);
    for (const [name, answer] of Object.entries(item.decisions)) {
      const command = 'echo ' + answer + ' > /report/' + name;
      await enter(command, command);
    }
    await page.getByRole('button', { name: 'Close REVIEW · Endpoint workspace', exact: true })
      .and(page.getByTitle('Close (Escape on the title bar)', { exact: true })).click();
    await page.getByRole('tab', { name: 'Labs', exact: true }).click();
    await grade.click();
    await page.getByText('Checked: 100 of 100 points.', { exact: true }).waitFor();
    assert.deepEqual(errors, []);
    console.log(item.lesson + ': read the original records and graded 0/100 → 100/100.');
    await page.close();
  }
} finally {
  await browser?.close();
  await server?.httpServer.close();
}
