import assert from 'node:assert/strict';
import { checkConsoleLabs } from './check-console-labs.mjs';

async function verifyInspector(page) {
  const tree = page.locator('[role=treeitem][data-key="d:edge"]');
  await tree.focus();
  await tree.press('Enter');
  await page.getByRole('tablist', { name: 'EDGE details' }).getByRole('tab', { name: 'Processes', exact: true }).click();
  const control = page.getByRole('region', { name: 'Path control' });
  await control.getByText('Test a packet', { exact: true }).click();
  assert.match(await control.innerText(), /Track (?:10|20) · Up/);
  const source = control.getByLabel('Source IPv4');
  await source.fill('10.10.10.10');
  await control.getByLabel('Destination IPv4').fill('192.0.2.10');
  const decision = control.locator('[aria-live="polite"]');
  await decision.getByText('10.12.0.2 via GigabitEthernet0/1').waitFor({ timeout: 8000 });
  assert.match(await decision.innerText(), /ACL 110 permit at 10/);
  if (process.env.NETFORGE_PATH_PREVIEW) {
    const tester = control.locator('details').filter({ has: page.locator('[aria-live="polite"]') });
    await tester.scrollIntoViewIfNeeded();
    await tester.screenshot({ path: process.env.NETFORGE_PATH_PREVIEW });
  }
  await source.fill('10.10.10.20');
  assert.match(await decision.innerText(), /Normal routing \(no match\)/);
  await source.fill('10.10.10.10');
  await control.getByRole('combobox', { name: 'Protocol', exact: true }).selectOption('tcp');
  await control.getByLabel('Destination port').fill('65536');
  assert.match(await decision.innerText(), /valid port numbers/);
  await control.getByLabel('Destination port').fill('443');
  assert.match(await decision.innerText(), /10.12.0.2 via GigabitEthernet0\/1/);
  assert.match(await control.innerText(), /0 policy · 0 ordinary/);
}

const confirmations = { EDGE: ['show ip policy test gi0/0 10.10.10.10 192.0.2.10', 'Policy next hop 10.12.0.2 via GigabitEthernet0/1'] };
await checkConsoleLabs([
  {
    course: 'CCNP · core', title: 'Give the service desk a monitored express path',
    settleBeforeConfirmation: true, confirmations, verifyInspector,
    commands: { EDGE: [
      'ip sla 10', 'icmp-echo 10.24.0.2 source-interface gi0/1', 'timeout 800', 'frequency 3', 'exit',
      'ip sla schedule 10 life forever start-time now', 'track 10 ip sla 10 reachability', 'delay down 3 up 5', 'exit',
      'access-list 110 permit ip host 10.10.10.10 host 192.0.2.10', 'route-map EXPRESS permit 10', 'match ip address 110',
      'set ip next-hop verify-availability 10.12.0.2 10 track 10', 'exit', 'interface gi0/0', 'ip policy route-map EXPRESS', 'exit',
    ] },
  },
  {
    course: 'CCNP · routing', title: 'Recover both services after a distant failure',
    settleBeforeConfirmation: true, confirmations, verifyInspector,
    commands: { EDGE: [
      'ip sla 20', 'icmp-echo 10.24.0.2 source-interface gi0/1', 'exit', 'track 20 ip sla 20 reachability', 'delay down 5 up 8', 'exit',
      'no ip route 192.0.2.9 255.255.255.255 gi0/1 10.12.0.2 5 permanent', 'ip route 192.0.2.9 255.255.255.255 gi0/1 10.12.0.2 5 track 20',
      'route-map EXPRESS permit 10', 'set ip next-hop verify-availability 10.12.0.2 10 track 20', 'exit',
    ] },
  },
]);
