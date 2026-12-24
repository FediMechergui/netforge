import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { checkConsoleLabs } from './check-console-labs.mjs';

async function recover(page) {
  const ops = page.locator('[role=treeitem][data-key="d:ops"]');
  await ops.focus();
  await ops.press('Enter');
  await page.getByRole('tab', {name: 'Desktop', exact: true}).click();
  await page.locator('button[data-app="desktop.endpoint"]').click();
  const field = page.getByLabel('Endpoint command', {exact: true});
  await field.waitFor();
  assert.equal(await field.isDisabled(), true);
  await page.getByRole('checkbox', {name: /I understand the exercise scope/}).check();
  await page.getByRole('button', {name: 'Accept exercise scope', exact: true}).click();
  const log = page.getByRole('log', {name: 'Endpoint terminal output'});
  for (const command of ['policy protection on', 'policy allowlist add /bin/audit', 'policy allowlist add /bin/sync',
    'policy allowlist on', 'scan', 'systemctl start sync', 'netstat']) {
    await field.fill(command);
    await field.press('Enter');
    await log.getByText('$ ' + command, {exact: false}).waitFor();
  }
  assert.match(await log.innerText(), /8080/);
  assert.match(await log.innerText(), /8443/);
  await page.getByRole('dialog', {name: /OPS · Endpoint workspace/}).locator('button.desk-close').click();
}

async function inspect(page) {
  const report = page.getByRole('region', {name: 'Traffic report'});
  assert.match(await report.innerText(), /3 of 3 drill requests blocked/);
  await report.locator('summary').press('Enter');
  const rows = report.getByRole('listitem');
  assert.equal(await rows.count(), 8);
  await report.getByRole('button', {name: 'Drill', exact: true}).press('Space');
  assert.equal(await rows.count(), 3);
  assert.equal(await report.locator('[data-outcome="blocked"]').count(), 3);
  await report.getByRole('button', {name: 'Service', exact: true}).press('Enter');
  assert.equal(await rows.count(), 5);
  assert.equal(await report.locator('[data-outcome="served"]').count(), 5);
  await report.getByRole('button', {name: 'Unverified', exact: true}).click();
  assert.match(await report.innerText(), /No requests match/);
  await report.getByRole('button', {name: 'All', exact: true}).click();
  const [download] = await Promise.all([page.waitForEvent('download'),
    report.getByRole('button', {name: 'Export traffic report'}).click()]);
  assert.equal(download.suggestedFilename(), 'branch-traffic.json');
  const raw = await readFile(await download.path(), 'utf8');
  const {baseline, latest} = JSON.parse(raw);
  assert.deepEqual([baseline.redPoints, baseline.bluePoints, baseline.served, baseline.trials.length], [3, 0, 5, 8]);
  assert.deepEqual([latest.redPoints, latest.bluePoints, latest.served, latest.trials.length], [0, 100, 5, 8]);
  assert.doesNotMatch(raw, /solution|misconception|operator|\/queue\/041|Current loans/);
  await report.evaluate(el => { el.style.maxWidth = '320px'; });
  assert.ok(await report.evaluate(el => el.scrollWidth <= el.clientWidth + 1));
}

await checkConsoleLabs([{
  course: 'P4 · defense', title: 'Reopen the library returns desk', waitForPrompt: true,
  settleAtEntry: true, settleBeforeConfirmation: true,
  commands: {EDGE: ['application-policy LIBRARY', 'no rule 5',
    'rule 10 deny application any host 10.72.2.20 path /loans/internal',
    'rule 20 permit application web-read host 10.72.2.20 path /loans',
    'rule 30 permit application web-read host 10.72.2.20 path /status',
    'exit', 'zone-pair security READERS',
    'sensor signature 10 block method GET path /loans/import tag drill',
    'sensor signature 20 alert method GET path /loans/import tag review', 'sensor mode inline', 'exit']},
  confirmations: {EDGE: ['show zone-pair security alerts', 'sensor inline']},
  afterCommands: recover, verifyInspector: inspect,
}]);
