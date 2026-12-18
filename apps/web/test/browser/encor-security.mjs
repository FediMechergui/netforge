import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { checkConsoleLabs } from './check-console-labs.mjs';

async function verifyInspector(page) {
  const tree = page.locator('[role=treeitem][data-key="d:edge"]');
  await tree.focus();
  await tree.press('Enter');
  await page.getByRole('tablist', {name: 'EDGE details'}).getByRole('tab', {name: 'Processes', exact: true}).click();
  const protection = page.getByRole('region', {name: 'Login protection'});
  assert.match(await protection.innerText(), /0 of 2 failures in 20 s/);
  assert.match(await protection.innerText(), /ACL 11/);
  const panel = page.getByRole('region', {name: 'Control plane input'});
  const status = panel.getByRole('listitem').filter({hasText: 'STATUS'});
  await status.getByText('10 matched · 5000 B', {exact: true}).waitFor();
  assert.match(await status.innerText(), /3 accepted/);
  assert.match(await status.innerText(), /7 dropped/);
  assert.match(await status.innerText(), /3 conform · 7 exceed/);
  assert.ok(await panel.evaluate(el => el.scrollWidth <= el.clientWidth + 1));
  if (process.env.NETFORGE_COPP_SCREEN) await panel.screenshot({path: process.env.NETFORGE_COPP_SCREEN});

  await panel.getByRole('button', {name: 'Set baseline'}).click();
  await status.getByText('0 matched · 0 B', {exact: true}).waitFor();
  const pending = page.waitForEvent('download');
  await panel.getByRole('button', {name: 'Export counters'}).click();
  const file = await pending;
  const text = await readFile(await file.path(), 'utf8');
  assert.doesNotMatch(text, /School52|Shift52/);
  const data = JSON.parse(text);
  assert.equal(data.device, 'EDGE');
  assert.equal(data.guard.except, '11');
  assert.equal(data.policy.policy, 'GUARD');
  assert.equal(data.baseline.classes[0].dropped, 7);
  assert.equal(data.changes[0].matched, 0);
  await panel.getByRole('button', {name: 'Show totals'}).click();
  await status.getByText('7 dropped', {exact:true}).waitFor();
}

await checkConsoleLabs([{
  course: 'CCNP · core', title: 'Protect the router and keep the portal open',
  waitForPrompt: true, settleBeforeConfirmation: true, hosts: ['GUEST'], verifyInspector,
  commands: {
    EDGE: [
      'radius-server host 10.52.1.2 key School52', 'aaa new-model', 'aaa authentication login default group radius',
      'aaa accounting exec default start-stop group radius',
      'access-list 10 permit host 10.52.1.10', 'access-list 10 permit host 10.52.1.11',
      'line vty 0 4', 'access-class 10 in', 'exit', 'access-list 11 permit host 10.52.1.11',
      'login block-for 20 attempts 2 within 20', 'login quiet-mode access-class 11',
      'access-list 115 permit udp any any eq 17052', 'class-map match-all STATUS', 'match access-group 115', 'exit',
      'policy-map GUARD', 'class STATUS', 'police 8000 1500', 'exit', 'exit',
      'control-plane', 'service-policy input GUARD', 'exit',
      'access-list 114 deny ip 10.52.2.0 0.0.0.255 host 10.52.1.2', 'access-list 114 permit ip any any',
      'interface GigabitEthernet0/1', 'ip access-group 114 in', 'exit',
    ],
    GUEST: ['flow start 10.52.2.1 pps 20 size 500 port 17052 count 10',
      'flow start 10.52.1.40 pps 20 size 500 port 17052 count 10'],
  },
  confirmations: {EDGE: ['show policy-map control-plane input', 'Control plane input policy GUARD'], GUEST: ['flow show', 'ended']},
}]);
