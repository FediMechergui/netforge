import assert from 'node:assert/strict';
import {checkConsoleLabs} from './check-console-labs.mjs';

async function selectDevice(page, id, tab) {
  const tree = page.locator('[role=treeitem][data-key="d:' + id + '"]');
  await tree.focus();
  await tree.press('Enter');
  await page.getByRole('tab', {name:tab, exact:true}).click();
}

async function changeWlan(page, id, mode) {
  await selectDevice(page, 'wlc1', 'Controller');
  await page.getByRole('tab', {name:'WLANs', exact:true}).click();
  const edit = page.getByRole('button', {name:'Edit WLAN ' + id, exact:true});
  await edit.click();
  const switching = page.getByRole('combobox', {name:'Switching',exact:true});
  assert.equal(await switching.inputValue(),mode === 'local' ? 'central' : 'local');
  await switching.selectOption(mode);
  await page.getByRole('button',{name:'Save the WLAN',exact:true}).click();
  const row = page.getByRole('row').filter({has:edit});
  await row.getByText(mode === 'local' ? 'Local' : 'Central',{exact:true}).waitFor();
}

await checkConsoleLabs([{
  course:'CCNP · core', title:'Keep a branch printing through controller loss', initialPoints:15,
  commands:{SW1:['interface FastEthernet0/2','switchport trunk allowed vlan 20,99']},
  confirmations:{SW1:['show interfaces trunk','20,99']},
  settleAtEntry:true, settleBeforeConfirmation:true,
  async afterCommands(page) {
    await changeWlan(page,1,'local');
  },
  async verifyInspector(page) {
    await selectDevice(page,'ap1','Overview');
    const forwarding = page.getByRole('region',{name:'Wireless forwarding',exact:true});
    for (const detail of ['BranchPrint','Local · VLAN 20','OfficeNet','Central · CAPWAP · VLAN 20'])
      await forwarding.getByText(detail,{exact:true}).waitFor();
    const idle = page.getByRole('group',{name:'Playback',exact:true}).getByRole('button',{name:'Run to idle'});
    async function grade(score) {
      await page.getByRole('tab', {name:'Labs', exact:true}).click();
      if (await idle.isEnabled()) await idle.click();
      await page.getByRole('button',{name:'Check my work',exact:true}).click();
      await page.getByText('Checked: ' + score + ' of 100 points.',{exact:true}).waitFor();
    }
    await changeWlan(page,2,'local');
    await grade(40);
    await changeWlan(page,2,'central');
    await grade(100);
    console.log('Wireless controller edits verified at 15, 100, 40 and 100 points.');
  },
}]);
