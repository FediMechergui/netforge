import assert from 'node:assert/strict';
import {checkConsoleLabs} from './check-console-labs.mjs';

async function afterCommands(page, idle) {
  const desk = page.locator('[role=treeitem][data-key="d:desk"]');
  await desk.focus();
  await desk.press('Enter');
  await page.getByTitle('Open a console session',{exact:true}).click();
  const terminal = page.getByRole('tabpanel',{name:'Console on DESK',exact:true});
  const send = async (line, confirmation) => {
    await terminal.locator('.xterm-helper-textarea').focus();
    await page.keyboard.type(line);
    await page.keyboard.press('Enter');
    await terminal.getByText(line.slice(0,14),{exact:false}).first().waitFor();
    await idle.click();
    await terminal.getByText(confirmation,{exact:false}).first().waitFor();
  };
  await send('ftp get 10.77.2.20 reader sample7 register.txt copy.txt','2256 bytes transferred');
  await send('ftp put 10.77.2.20 reader sample7 receipt.txt register.txt','550 File unavailable');
  await page.getByRole('tablist',{name:'DESK details'}).getByRole('tab',{name:'Desktop',exact:true}).click();
  await page.locator('button[data-app="desktop.ftp"]').click();
  const app = page.getByRole('dialog',{name:/DESK · FTP client/});
  await app.getByRole('button',{name:'Read copy.txt'}).press('Enter');
  const contents = await app.locator('pre').innerText();
  assert.match(contents,/East branch/);
  assert.match(contents,/End of register \| 80 boxes/);
  assert.equal(contents.split(/\r?\n/).filter(row => /^E\d+,/.test(row)).length,80);
  await app.locator('button.desk-close').click();
}

await checkConsoleLabs([{
  course:'P4 · defense', title:'Why does sign-in work when the download stalls',
  settleAtEntry:true, waitForPrompt:true, waitForHostPrompt:true, settleBeforeConfirmation:true, hosts:['FILES'],
  commands:{
    BRANCH:['interface Dialer1','dialer pool 1','ip address negotiated','ip tcp adjust-mss 1452','exit'],
    FILES:['service tftp off','ftp-user reader sample7 read','service ftp on'],
  },
  confirmations:{BRANCH:['show pppoe session','Local IP 10.42.0.2'], FILES:['show running-config','ip address 10.77.2.20']},
  afterCommands,
}]);
