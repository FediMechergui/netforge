import assert from 'node:assert/strict';
import { checkConsoleLabs } from './check-console-labs.mjs';

async function select(page, device) {
  const tree = page.locator('[role=treeitem][data-key="d:' + device + '"]');
  await tree.focus();
  await tree.press('Enter');
}

async function exercise(page, idle) {
  async function ping(device, destination, expected) {
    await select(page, device.toLowerCase());
    await page.getByTitle('Open a console session', { exact: true }).click();
    const terminal = page.getByRole('tabpanel', { name: 'Console on ' + device, exact: true });
    await terminal.locator('.xterm-helper-textarea').focus();
    await page.keyboard.type('ping ' + destination);
    await page.keyboard.press('Enter');
    await terminal.getByText('Sending 5 echo requests', { exact: false }).first().waitFor({ timeout: 7000 })
      .catch(async () => { throw new Error(await terminal.innerText()); });
    if (await idle.isEnabled()) await idle.click();
    await terminal.getByText('Sent 5, received ' + expected, { exact: false }).first().waitFor({ timeout: 12000 })
      .catch(async () => { throw new Error(await terminal.innerText()); });
  }
  await ping('WEB', '10.0.1.10', 0);
  await ping('DESK', '10.0.2.20', 5);
}

async function verifyInspector(page) {
  await select(page, 'edge');
  await page.getByRole('tablist', { name: 'EDGE details' }).getByRole('tab', { name: 'Processes', exact: true }).click();
  const panel = page.getByRole('region', { name: 'Zone firewall' });
  const sessions = panel.getByRole('list', { name: 'Active firewall sessions' });
  const decisions = panel.getByRole('list', { name: 'Firewall decisions' });
  await panel.waitFor({ timeout: 6000 });
  assert.match(await panel.innerText(), /5 sent · 5 replies/);
  assert.match(await sessions.innerText(), /10\.0\.1\.10 → 10\.0\.2\.20/);
  assert.match(await sessions.innerText(), /Expires in/);
  await panel.getByRole('button', { name: 'Blocked', exact: true }).click();
  assert.match(await decisions.innerText(), /No zone pair for this direction/);
  assert.doesNotMatch(await decisions.innerText(), /Matched return traffic/);
  await panel.getByLabel('Direction').selectOption('OUTBOUND');
  await panel.getByText('No matching decisions.').waitFor();
  await panel.getByRole('button', { name: 'Replies', exact: true }).focus();
  await page.keyboard.press('Enter');
  assert.equal(await decisions.getByRole('listitem').count(), 5);
  assert.match(await decisions.innerText(), /Matched return traffic/);
  assert.equal(await panel.evaluate(e => e.scrollWidth <= e.clientWidth + 1), true);
  await decisions.scrollIntoViewIfNeeded();
  assert.ok(await decisions.isVisible());
  if (process.env.NETFORGE_ZONE_PREVIEW) {
    await page.setViewportSize({width: 1440, height: 1600});
    await panel.screenshot({path: process.env.NETFORGE_ZONE_PREVIEW});
  }
}

await checkConsoleLabs([{
  course: 'P4 · defense', title: 'Open the staff portal and protect the return path',
  commands: { EDGE: [
    'zone security STAFF', 'exit', 'zone security SERVICES', 'exit',
    'class-map type inspect match-any PORTAL', 'match protocol http', 'match protocol icmp', 'exit',
    'policy-map type inspect VISITS', 'class type inspect PORTAL', 'inspect', 'exit',
    'class class-default', 'drop log', 'exit', 'exit',
    'zone-pair security OUTBOUND source STAFF destination SERVICES', 'service-policy type inspect VISITS', 'exit',
    'interface gi0/0', 'zone-member security STAFF', 'exit', 'interface gi0/1', 'zone-member security SERVICES', 'exit',
  ] },
  confirmations: { EDGE: ['show zone-pair security', 'STAFF -> SERVICES  policy VISITS'] },
  afterCommands: exercise, verifyInspector,
}]);
