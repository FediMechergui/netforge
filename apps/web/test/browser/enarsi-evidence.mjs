import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { checkConsoleLabs } from './check-console-labs.mjs';

async function select(page, name) {
  const tree = page.locator('[role=treeitem][data-key="d:' + name.toLowerCase() + '"]');
  await tree.focus();
  await tree.press('Enter');
}

async function investigate(page, idle) {
  async function run(name, commands, confirmation) {
    await select(page, name);
    await page.getByTitle('Open a console session', { exact: true }).click();
    const terminal = page.getByRole('tabpanel', { name: 'Console on ' + name, exact: true });
    for (const command of commands) {
      await terminal.locator('.xterm-helper-textarea').focus();
      await page.keyboard.type(command);
      await page.keyboard.press('Enter');
    }
    if (name === 'DESK') {
      await terminal.getByText('Sending 5 echo requests', { exact: false }).first().waitFor({ timeout: 7000 })
        .catch(async () => { throw new Error(await terminal.innerText()); });
      if (await idle.isEnabled()) await idle.click();
    }
    await terminal.getByText(confirmation, { exact: false }).first().waitFor({ timeout: 12000 })
      .catch(async () => { throw new Error('Missing ' + confirmation + ' on ' + name + '\n' + await terminal.innerText()); });
  }
  await run('DESK', ['ping 10.44.8.40'], 'Sent 5, received 0');
  await run('EDGE', [
    'show platform packet-trace packet 1', 'show archive config differences running-config flash:service.cfg',
    'configure terminal', 'no ip route 10.44.80.0 255.255.255.0 10.17.12.2',
    'ip route 10.44.8.0 255.255.255.0 10.17.12.2', 'end', 'write memory', 'diagnostic compare show ip route 10.44.8.40',
  ], 'Compared show ip route');
  await run('DESK', ['ping 10.44.8.40'], 'Sent 5, received 5');
  await run('EDGE', ['debug platform condition stop', 'undebug all', 'show platform conditions'], '10/16 retained');
}

async function verifyInspector(page) {
  await select(page, 'EDGE');
  await page.getByRole('tablist', { name: 'EDGE details' }).getByRole('tab', { name: 'Processes', exact: true }).click();
  const region = page.getByRole('region', { name: 'Packet review' });
  const path = region.getByRole('list', { name: 'Packet path' });
  assert.match(await region.innerText(), /Stopped/);
  await region.getByRole('button', { name: 'Dropped 5' }).click();
  await region.getByLabel('Captured packet').selectOption('1');
  assert.match(await path.innerText(), /no-route/);
  assert.doesNotMatch(await path.innerText(), /transmission/);
  await region.getByRole('button', { name: 'Sent 5' }).click();
  assert.match(await path.innerText(), /GigabitEthernet0\/1/);
  assert.match(await path.innerText(), /10\.17\.12\.2/);
  assert.match(await path.innerText(), /TTL 127/);
  assert.match(await region.innerText(), /No installed route matches/);
  assert.match(await region.innerText(), /10\.44\.8\.0\/24/);
  const download = page.waitForEvent('download');
  await region.getByRole('button', { name: 'Export JSON' }).click();
  const report = JSON.parse(await readFile(await (await download).path(), 'utf8'));
  assert.equal(report.format, 'netforge.packet-review/1');
  assert.equal(report.paths.length, 10);
  assert.equal(report.comparisons[0].after.winner.prefix, '10.44.8.0/24');
  assert.equal(report.paths[0].steps.at(-1).reason, 'no-route');
  assert.equal(report.paths.at(-1).steps.at(-1).stage, 'transmit');
  assert.equal(await region.evaluate(node => node.scrollWidth <= node.clientWidth + 1), true);
  await region.getByText('Before and after', { exact: false }).first().scrollIntoViewIfNeeded();
  await region.getByText('Before and after', { exact: false }).first().click();
  assert.equal(await region.locator('.pr-new').first().isVisible(), false);
  await region.locator('summary').first().press('Enter');
  await region.locator('.pr-new').first().waitFor();
  if (process.env.NETFORGE_TRACE_PREVIEW) {
    await page.setViewportSize({ width: 1440, height: 1650 });
    await region.screenshot({ path: process.env.NETFORGE_TRACE_PREVIEW });
  }
}

await checkConsoleLabs([{
  course: 'CCNP · routing', title: 'Trace the missing orders route',
  commands: { EDGE: [
    'end', 'diagnostic baseline show ip route 10.44.8.40',
    'debug platform condition ipv4 10.17.0.10 10.44.8.40', 'debug platform condition interface gi0/0 ingress',
    'debug platform condition start', 'debug ip packet', 'configure terminal',
  ] },
  confirmations: { EDGE: ['show platform conditions', 'Packet trace running'] },
  afterCommands: investigate, verifyInspector,
}]);
