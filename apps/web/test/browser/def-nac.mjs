import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {checkConsoleLabs} from './check-console-labs.mjs';

async function select(page, id, processes = true) {
  const tree = page.locator('[role=treeitem][data-key="d:' + id.toLowerCase() + '"]');
  await tree.focus();
  await tree.press('Enter');
  if (processes) await page.getByRole('tablist',{name:id + ' details'}).getByRole('tab',{name:'Processes',exact:true}).click();
}

async function verifyInspector(page) {
  await select(page,'SW1');
  const panel = page.getByRole('region',{name:'Wired admission'});
  const rows = panel.getByRole('listitem');
  await panel.getByText('2 of 3 forwarding').waitFor();
  assert.match(await rows.nth(0).innerText(), /finance · VLAN 10/);
  assert.match(await rows.nth(1).innerText(), /Guest · VLAN 30/);
  assert.match(await rows.nth(2).innerText(), /retired · No access/);
  assert.equal(await panel.evaluate(el => el.scrollWidth <= el.clientWidth + 1),true);
  const filter = panel.getByRole('button',{name:'Closed only'});
  await filter.focus();
  await filter.press('Space');
  await panel.locator('button[aria-pressed="true"]').waitFor({timeout:4000})
    .catch(async () => {throw new Error('Keyboard filter did not activate: ' + await panel.innerText());});
  assert.equal(await rows.count(),1);
  const download = page.waitForEvent('download');
  await panel.getByRole('button',{name:'Export ports'}).click();
  const file = await download;
  const raw = await readFile(await file.path(),'utf8');
  assert.doesNotMatch(raw,/Desk42|Hall42|Retired42/);
  assert.deepEqual(JSON.parse(raw).ports.map(p => [p.user,p.state]),[['retired','rejected']]);
  await filter.click();

  await select(page,'DESK',false);
  await page.getByTitle('Open a console session',{exact:true}).click();
  const terminal = page.getByRole('tabpanel',{name:/Console on DESK/});
  async function posture(value) {
    await terminal.locator('.xterm-helper-textarea').focus();
    const line = 'dot1x posture ' + value;
    await page.keyboard.type(line);
    await page.keyboard.press('Enter');
    await terminal.getByText(line,{exact:false}).first().waitFor();
    await page.getByRole('group',{name:'Playback',exact:true}).getByRole('button',{name:'Run to idle'}).click();
    await select(page,'SW1');
    await panel.getByText(value === 'compliant' ? 'finance · VLAN 10' : 'finance · No access',{exact:true}).waitFor();
  }
  await posture('noncompliant');
  await select(page,'AUTH');
  const history = page.getByRole('region',{name:'Remote access evidence'});
  await history.getByRole('searchbox').fill('finance');
  await history.getByText('Dot1x · posture denied',{exact:true}).first().waitFor();
  await history.getByText('Dot1x · admitted',{exact:true}).first().waitFor();
  await posture('compliant');
  await page.getByRole('tab',{name:'Labs',exact:true}).click();
  await page.getByRole('button',{name:'Check my work',exact:true}).click();
  await page.getByText('Checked: 100 of 100 points.',{exact:true}).waitFor();
  console.log('Verified staff, silent guest, rejection, filtered export, posture loss and recovery.');
}

await checkConsoleLabs([{
  course:'P4 · defense', title:'Admit a desk without opening the staff VLAN',
  settleAtEntry:true, waitForPrompt:true, settleBeforeConfirmation:true,
  commands:{SW1:['aaa new-model','radius-server host 10.42.99.2 key Hall42','radius-server timeout 2',
    'aaa authentication dot1x default group radius','dot1x system-auth-control',
    'interface range FastEthernet0/1 - 3','authentication port-control auto','dot1x guest-vlan 30',
    'dot1x timeout reauth-period 30','exit']},
  confirmations:{SW1:['show authentication sessions','authorized']},
  verifyInspector,
}]);
