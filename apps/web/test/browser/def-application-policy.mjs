import assert from 'node:assert/strict';
import { checkConsoleLabs } from './check-console-labs.mjs';

async function select(page, name) {
  const tree = page.locator('[role=treeitem][data-key="d:' + name + '"]');
  await tree.focus();
  await tree.press('Enter');
}

async function requests(page, idle) {
  await select(page, 'desk');
  await page.getByTitle('Open a console session', { exact: true }).click();
  const terminal = page.getByRole('tabpanel', { name: 'Console on DESK', exact: true });
  async function submit(path) {
    await terminal.locator('.xterm-helper-textarea').focus();
    await page.keyboard.type('rest GET http://10.0.2.20/catalog/' + path + ' -H "Accept: text/plain"');
    await page.keyboard.press('Enter');
    await terminal.getByText(path, { exact: false }).first().waitFor({ timeout: 7000 })
      .catch(async () => { throw new Error(await terminal.innerText()); });
    await idle.click({ timeout: 10000 });
  }
  await submit('today');
  await terminal.getByText('Stock list', { exact: false }).first().waitFor({ timeout: 12000 })
    .catch(async () => { throw new Error(await terminal.innerText()); });
  await submit('drafts');
  await select(page, 'edge');
  await page.getByTitle('Open a console session', { exact: true }).click();
  const router = page.getByRole('tabpanel', { name: 'Console on EDGE', exact: true });
  await router.locator('.xterm-helper-textarea').focus();
  await page.keyboard.type('show application-policy decisions');
  await page.keyboard.press('Enter');
  await router.getByText('deny web-read', { exact: false }).first().waitFor({ timeout: 10000 })
    .catch(async () => { throw new Error(await router.innerText()); });
}

async function verifyInspector(page) {
  await select(page, 'edge');
  await page.getByRole('tablist', { name: 'EDGE details' }).getByRole('tab', { name: 'Processes', exact: true }).click();
  const panel = page.getByRole('region', { name: 'Zone firewall' });
  const decisions = panel.getByRole('list', { name: 'Firewall decisions' });
  await panel.getByRole('button', { name: 'Applications', exact: true }).focus();
  await page.keyboard.press('Enter');
  const allowed = decisions.getByRole('listitem').filter({ hasText: '/catalog/today' });
  const blocked = decisions.getByRole('listitem').filter({ hasText: '/catalog/drafts' });
  assert.equal(await allowed.count(), 1);
  assert.match(await allowed.innerText(), /Allowed · web-read/);
  assert.match(await allowed.innerText(), /STAFF-WEB · Rule 20/);
  assert.equal(await blocked.count(), 1);
  const repeats = blocked.locator('summary');
  assert.match(await repeats.innerText(), /packets · \d+ repeats/);
  await repeats.click();
  assert.match(await blocked.locator('details div').innerText(), /s · /);
  await repeats.click();
  assert.match(await blocked.first().innerText(), /Blocked · web-read/);
  assert.match(await blocked.first().innerText(), /STAFF-WEB · Rule 10 · logged/);
  assert.doesNotMatch(await decisions.innerText(), /Matched return traffic|Accept:|Stock list/);
  await panel.getByRole('button', { name: 'Blocked', exact: true }).click();
  assert.equal(await allowed.count(), 0);
  await panel.getByLabel('Direction').selectOption('OUTBOUND');
  assert.ok(await blocked.count() > 1);
  assert.equal(await panel.evaluate(e => e.scrollWidth <= e.clientWidth + 1), true);
  if (process.env.NETFORGE_APP_PREVIEW) {
    await page.setViewportSize({width: 1440, height: 1600});
    await panel.getByRole('button', {name: 'Applications', exact: true}).click();
    await panel.screenshot({path: process.env.NETFORGE_APP_PREVIEW});
  }
}

await checkConsoleLabs([{
  waitForPrompt: true, course: 'P4 · defense', title: 'Publish a catalog without exposing drafts',
  commands: { EDGE: [
    'application-policy STAFF-WEB',
    'rule 20 permit application web-read host 10.0.2.20 path /catalog',
    'rule 10 deny application any host 10.0.2.20 path /catalog/drafts',
    'rule 30 deny application web-change host any path any',
    'rule 40 deny application restconf host any path any',
    'exit', 'zone-pair security OUTBOUND', 'service-policy type application STAFF-WEB', 'exit',
  ] },
  confirmations: {EDGE: ['show application-policy', 'zone pairs OUTBOUND']},
  afterCommands: requests, verifyInspector,
}]);
