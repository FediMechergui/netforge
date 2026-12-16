import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { preview } from 'vite';

const { chromium } = createRequire(import.meta.url)(process.env.NETFORGE_PLAYWRIGHT_MODULE ?? 'playwright');
const shifts = JSON.parse(await readFile(new URL('../../../../packages/engine/test/fixtures/soc-shifts.json', import.meta.url), 'utf8'));
let browser, server;
try {
  let url = process.env.NETFORGE_QA_URL;
  if (!url) {
    server = await preview({ root: fileURLToPath(new URL('../../', import.meta.url)), configFile: false,
      logLevel: 'warn', preview: { host: '127.0.0.1', port: 4197, strictPort: true } });
    url = 'http://127.0.0.1:4197';
  }
  browser = await chromium.launch({ channel: process.env.NETFORGE_BROWSER_CHANNEL ?? (process.platform === 'win32' ? 'msedge' : undefined), headless: true });
  const errors = [];
  for (const row of shifts) {
    const page = await browser.newPage({ viewport: { width: 1440, height: 980 } });
    page.setDefaultTimeout(25_000);
    page.on('pageerror', error => errors.push(error.message));
    const button = name => page.getByRole('button', { name, exact: true });
    const field = name => page.getByLabel(name, { exact: true });
    const combo = name => page.getByRole('combobox', { name, exact: true });
    const tab = name => page.getByRole('tablist', { name: 'Endpoint tools' }).getByRole('tab', { name, exact: true });
    async function check(score) {
      await button('Check my work').click();
      await page.getByText('Checked: ' + score + ' of 100 points.', { exact: true }).waitFor();
    }
    async function evidence(ids) {
      const expected = ids.split(',');
      for (const box of await page.getByRole('checkbox', { name: /^Include / }).all()) {
        const name = (await box.getAttribute('aria-label')).slice(8);
        await box.setChecked(expected.includes(name));
      }
      for (const id of expected) assert.ok(await field('Include ' + id).isChecked());
    }
    async function review(state, confidence, finding, note, revision) {
      await combo('Disposition').selectOption(state);
      await combo('Confidence').selectOption(confidence);
      await field('Finding code').fill(finding);
      await field('Reason for decision').fill(note);
      await button('Save review').click();
      await button(row.key + ' · ' + state + ' · v' + revision).waitFor();
    }
    try {
      await page.goto(url);
      await button('Start P4 · operations').click();
      await page.getByRole('button', { name: new RegExp(row.title) }).click();
      await button('Open the lab').click();
      await check(0);
      assert.doesNotMatch(await page.locator('body').innerText(), /Expression: /);
      const station = page.locator('[role=treeitem][data-key="d:review"]');
      await station.focus();
      await station.press('Enter');
      await page.getByRole('tab', { name: 'Desktop', exact: true }).click();
      await page.locator('button[data-app="desktop.endpoint"]').click();
      if (row.lab === 'soc-capstone') {
        await page.getByRole('checkbox', { name: /I understand the exercise scope/ }).check();
        await button('Accept exercise scope').click();
      } else await combo('Simulated account').selectOption('analyst');
      await tab('Incident desk').click();
      await button('Load timeline').click();
      await page.getByRole('region', { name: 'Event timeline' }).waitFor();
      if (row.rule) {
        const [kind, ...args] = row.rule.split(' ');
        await combo('Rule type').selectOption(kind);
        if (kind === 'window') {
          await combo('Group by').selectOption(args.shift());
          await field('Threshold').fill(args.shift());
          await field('Window (seconds)').fill(args.shift());
        }
        await field('Rule criteria').fill(args.join(' '));
        await button('Test rule').click();
        await page.getByText('Triggered by ' + row.alerts.join(', '), { exact: false }).waitFor();
        for (const id of row.initial.split(',')) assert.ok(await field('Include ' + id).isChecked());
      } else await evidence(row.initial);
      await field('Case ID').fill(row.key);
      await button('Open case').click();
      await review('investigating', 'high', row.first, 'Verified these observations against the shift baseline.', 2);
      if (row.commands) {
        await tab('Terminal').click();
        const input = field('Endpoint command');
        for (const command of row.commands) {
          await input.fill(command);
          await input.press('Enter');
          await page.getByRole('log', { name: 'Endpoint terminal output' }).filter({ hasText: command }).waitFor();
        }
        await tab('Incident desk').click();
        await button('Load timeline').click();
        await button(row.key + ' · investigating · v2').click();
      }
      await evidence(row.ids);
      await review(row.decision, row.confidence, row.final, row.note, 3);
      const downloading = page.waitForEvent('download');
      await button('Download case report').click();
      const download = await downloading;
      assert.equal(download.suggestedFilename(), row.key + '-v3.incident.json');
      const { reportSha256, ...packet } = JSON.parse(await readFile(await download.path(), 'utf8'));
      assert.equal(reportSha256, createHash('sha256').update(JSON.stringify(packet)).digest('hex'));
      assert.equal(packet.incident.history.at(-1).note, row.note);
      assert.deepEqual(packet.records.map(record => record.id), row.ids.split(','));
      await tab('Activity').click();
      await tab('Incident desk').click();
      await button('Load timeline').click();
      await button(row.key + ' · ' + row.decision + ' · v3').click();
      await button('Review history').click();
      const compare = field('Compare a saved report');
      await compare.setInputFiles(await download.path());
      await page.getByText('Verified against this case revision and its original records.').waitFor();
      packet.incident.history[1].note = 'A different interpretation of the same evidence.';
      const changed = { ...packet, reportSha256: createHash('sha256').update(JSON.stringify(packet)).digest('hex') };
      await compare.setInputFiles({ name: 'edited.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(changed)) });
      await page.getByText(/This file differs from the selected case revision/).waitFor();
      await button('Close REVIEW · Endpoint workspace').and(page.getByTitle('Close (Escape on the title bar)', { exact: true })).click();
      await page.getByRole('tab', { name: 'Labs', exact: true }).click();
      await check(100);
      console.log(row.lab + ' · grade 0 → 100 · report verified');
      await page.close();
    } catch (error) {
      console.error(row.lab, errors, (await page.locator('body').innerText()).slice(-1400));
      throw error;
    }
  }
  assert.deepEqual(errors, []);
} finally {
  await browser?.close();
  await server?.httpServer.close();
}
