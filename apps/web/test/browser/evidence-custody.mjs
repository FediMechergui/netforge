import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { preview } from 'vite';

const { chromium } = createRequire(import.meta.url)(process.env.NETFORGE_PLAYWRIGHT_MODULE ?? 'playwright');
const receipt = '393c1b6c29e09699dd3abb612b9acfb1254d2c93cbd96e21522edbe6bba8f706';
let browser, server;
try {
  let url = process.env.NETFORGE_QA_URL;
  if (!url) {
    server = await preview({ root: fileURLToPath(new URL('../../', import.meta.url)), configFile: false,
      logLevel: 'warn', preview: { host: '127.0.0.1', port: 4195, strictPort: true } });
    url = 'http://127.0.0.1:4195';
  }
  browser = await chromium.launch({ channel: process.env.NETFORGE_BROWSER_CHANNEL ?? (process.platform === 'win32' ? 'msedge' : undefined), headless: true });
  const page = await browser.newPage({ viewport: { width: 1440, height: 1000 } });
  page.setDefaultTimeout(35_000);
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.goto(url);
  await page.getByRole('button', { name: 'Start P4 · operations', exact: true }).click();
  await page.getByRole('button', { name: /Preserve a log across a custody handoff/ }).click();
  await page.getByRole('button', { name: 'Open the lab', exact: true }).click();
  const grade = page.getByRole('button', { name: 'Check my work', exact: true });
  await grade.click();
  await page.getByText('Checked: 0 of 100 points.', { exact: true }).waitFor();
  const review = page.locator('[role=treeitem][data-key="d:review"]');
  await review.focus();
  await review.press('Enter');
  await page.getByRole('tab', { name: 'Desktop', exact: true }).click();
  await page.locator('button[data-app="desktop.endpoint"]').click();
  const account = page.getByRole('combobox', { name: 'Simulated account', exact: true });
  const terminal = page.getByRole('log', { name: 'Endpoint terminal output' });
  const field = page.getByRole('textbox', { name: 'Endpoint command', exact: true });
  async function run(command, result) {
    await field.fill(command);
    await field.press('Enter');
    await terminal.filter({ hasText: result }).waitFor();
  }
  await account.selectOption('analyst');
  await run('sha256sum /records/incident.log', receipt);
  await run('evidence collect /records/incident.log', 'Collected /records/incident.log');
  await run('evidence note /records/incident.log "IR-19 library log from service owner"', 'Recorded custody note.');
  await run('evidence handoff /records/incident.log archivist', 'Custody transferred to archivist.');
  await account.selectOption('archivist');
  await page.getByText('archivist@review:/$', { exact: true }).waitFor();
  await run('evidence export /records/incident.log /exports/IR-19.evidence.json', 'with 3 custody entries.');
  await run('evidence verify /exports/IR-19.evidence.json', 'Verified SHA-256');
  await page.getByRole('tab', { name: 'Files', exact: true }).click();
  const download = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Download evidence', exact: true }).click();
  const received = await download;
  assert.equal(received.suggestedFilename(), 'IR-19.evidence.json');
  const packet = JSON.parse(await readFile(await received.path(), 'utf8'));
  assert.equal(createHash('sha256').update(packet.content, 'utf8').digest('hex'), receipt);
  assert.equal(packet.sha256, receipt);
  assert.deepEqual(packet.custody.map(entry => entry.action), ['collect', 'note', 'handoff']);
  assert.equal(packet.exportedBy, 'archivist');
  await page.getByRole('button', { name: 'Close REVIEW · Endpoint workspace', exact: true })
    .and(page.getByTitle('Close (Escape on the title bar)', { exact: true })).click();
  await page.getByRole('tab', { name: 'Labs', exact: true }).click();
  await grade.click();
  await page.getByText('Checked: 100 of 100 points.', { exact: true }).waitFor();
  assert.deepEqual(errors, []);
  console.log('Evidence custody: 0/100 → 100/100, both accounts and downloaded original verified.');
} finally {
  await browser?.close();
  await server?.httpServer.close();
}
