import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { checkConsoleLabs } from './check-console-labs.mjs';

async function select(page, id) {
  const tree = page.locator('[role=treeitem][data-key="d:' + id + '"]');
  await tree.focus();
  await tree.press('Enter');
}

async function useOperator(page) {
  await select(page, 'desk');
  await page.getByTitle('Open a console session', {exact: true}).click();
  const terminal = page.getByRole('tabpanel', {name: /Console on DESK/});
  const playback = page.getByRole('group', {name: 'Playback'});
  const play = playback.getByRole('button', {name: 'Play', exact: true});
  const pause = playback.getByRole('button', {name: 'Pause', exact: true});
  async function send(line, expected) {
    await terminal.locator('.xterm-helper-textarea').focus();
    await page.keyboard.type(line);
    await page.keyboard.press('Enter');
    if (await play.isVisible()) await play.click();
    await terminal.getByText(expected, {exact: false}).first().waitFor({timeout: 26000}).catch(async () => {
      throw new Error('Missing ' + expected + ' on DESK. ' + (await terminal.innerText()).replaceAll('Read41', '***'));
    });
  }
  await send('ssh -l observer 10.41.1.1', 'Password:');
  await send('Read41', 'EDGE>');
  await send('enable', 'AAA authorization denied');
  await send('exit', 'closed');
  if (await pause.isVisible()) await pause.click();
  assert.doesNotMatch(await terminal.innerText(), /Read41/);
  await select(page, 'auth');
}

async function checkRecords(page) {
  await page.getByRole('tablist', {name: 'AUTH details'}).getByRole('tab', {name: 'Processes', exact: true}).click();
  const panel = page.getByRole('region', {name: 'Remote access evidence'});
  await panel.getByRole('button', {name: 'Accounting', exact: true}).click();
  await panel.getByText('Paired with start', {exact: false}).waitFor();
  const rows = panel.getByRole('listitem');
  assert.equal(await rows.count(), 2);
  assert.match(await rows.first().innerText(), /Stop · recorded/);
  assert.match(await rows.last().innerText(), /Start · recorded/);
  await panel.getByRole('searchbox').fill('lead');
  assert.equal(await rows.count(), 0);
  await panel.getByRole('searchbox').fill('observer');
  assert.equal(await rows.count(), 2);
  assert.equal(await panel.evaluate(el => el.scrollWidth <= el.clientWidth + 1), true);
  if (process.env.NETFORGE_AAA_SCREEN) await panel.screenshot({path: process.env.NETFORGE_AAA_SCREEN});
  const pending = page.waitForEvent('download');
  await panel.getByRole('button', {name: 'Export records'}).click();
  const file = await pending;
  const text = await readFile(await file.path(), 'utf8');
  assert.doesNotMatch(text, /Read41|Campus41|Local41/);
  const saved = JSON.parse(text);
  assert.deepEqual(saved.records.map(r => r.operation), ['Start', 'Stop']);
  assert.equal(saved.records[0].session, saved.records[1].session);
  assert.equal(saved.device, 'AUTH');
}

await checkConsoleLabs([{
  waitForPrompt: true, course: 'P4 · defense', title: 'Keep recovery access without overriding a rejection',
  commands: {
    AUTH: ['radius-server client 10.41.2.1 key Campus41'],
    EDGE: ['radius-server host 10.41.2.2 key Campus41', 'radius-server timeout 2', 'aaa new-model',
      'aaa authentication login default group radius local', 'aaa accounting exec default start-stop group radius'],
  },
  confirmations: {AUTH: ['show aaa servers', '10.41.2.1'], EDGE: ['show aaa servers', 'radius then local']},
  afterCommands: useOperator, verifyInspector: checkRecords,
}]);
