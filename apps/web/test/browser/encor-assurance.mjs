import assert from 'node:assert/strict';
import { checkConsoleLabs } from './check-console-labs.mjs';

async function verifyInspector(page) {
  async function processes(id) {
    const tree = page.locator('[role=treeitem][data-key="d:' + id + '"]');
    await tree.focus();
    await tree.press('Enter');
    const tabs = page.getByRole('tablist', { name: id.toUpperCase() + ' details' });
    await tabs.getByRole('tab', { name: 'Processes', exact: true }).click();
  }
  await processes('clock');
  const auth = page.getByRole('region', { name: 'Time authentication' });
  assert.match(await auth.innerText(), /Verified requests [1-9]/);
  const comparison = page.getByRole('region', { name: 'Flow and log comparison' });
  assert.match(await comparison.getByRole('status').innerText(), /Matching permit · exporter time verified with key 17/);
  assert.match(await comparison.innerText(), /1100 ms/);
  assert.match(await comparison.innerText(), /1920/);
  await comparison.getByText('Read the permit', { exact: true }).click();
  assert.match(await comparison.innerText(), /permitted udp 10\.0\.1\.10\(\d+\) -> 10\.0\.23\.20\(17001\)/);
  if (process.env.NETFORGE_ASSURANCE_PREVIEW) await comparison.screenshot({ path: process.env.NETFORGE_ASSURANCE_PREVIEW });
  await processes('edge');
  assert.match(await auth.innerText(), /10\.0\.12\.2 · Verified/);
  assert.match(await auth.innerText(), /Key 17 · cmac-aes-128 · trusted/);
  assert.doesNotMatch(await auth.innerText(), /ClassTimeLab2026/);
}

await checkConsoleLabs([{
  course: 'CCNP · core', title: 'Reconcile a burst with the collector clock',
  settleBeforeConfirmation: true, hosts: ['DESK'], verifyInspector,
  commands: {
    CLOCK: ['ipfix collector'],
    EDGE: [
      'ntp authenticate', 'ntp authentication-key 17 cmac-aes-128 ClassTimeLab2026',
      'ntp trusted-key 17', 'ntp server 10.0.12.2 key 17',
      'flow exporter AUDIT destination 10.0.12.2 port 4739 observation-domain 524',
      'flow monitor BURST exporter AUDIT sample-one-in 1 idle-timeout 1',
      'service timestamps log datetime msec', 'logging host 10.0.23.20', 'logging trap informational',
      'access-list 114 permit udp host 10.0.1.10 host 10.0.23.20 eq 17001 log', 'access-list 114 permit ip any any',
      'interface gi0/0', 'ip flow monitor BURST input', 'ip access-group 114 in', 'exit',
    ],
    DESK: ['flow start 10.0.23.20 pps 10 size 160 port 17001 count 12'],
  },
  confirmations: {
    CLOCK: ['show ipfix collector', 'IPFIX collector: UDP port 4739'],
    EDGE: ['show ntp authentication', '10.0.12.2 verified using key 17'],
    DESK: ['flow show', 'ended'],
  },
}]);
