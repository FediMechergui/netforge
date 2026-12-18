import assert from 'node:assert/strict';
import { checkConsoleLabs } from './check-console-labs.mjs';

async function sendRequests(page, idle) {
  const tree = page.locator('[role=treeitem][data-key="d:desk"]');
  await tree.focus();
  await tree.press('Enter');
  await page.getByTitle('Open a console session', {exact: true}).click();
  const desk = page.getByRole('tabpanel', {name: 'Console on DESK', exact: true});
  for (const tag of ['review', 'drill']) {
    await desk.locator('.xterm-helper-textarea').focus();
    await page.keyboard.type('rest GET http://10.7.2.20/imports -H "Accept: text/plain" -H "X-Lab-Tag: ' + tag + '"');
    await page.keyboard.press('Enter');
    await desk.getByText(tag, {exact: false}).first().waitFor();
    await idle.click({timeout: 45_000});
    if (tag === 'review') await desk.getByText('Import queue', {exact: false}).first().waitFor();
  }
  const edge = page.locator('[role=treeitem][data-key="d:edge"]');
  await edge.focus();
  await edge.press('Enter');
}

async function checkAlerts(page) {
  await page.getByRole('tablist', {name: 'EDGE details'}).getByRole('tab', {name: 'Processes', exact: true}).click();
  const panel = page.getByRole('region', {name: 'Zone firewall'});
  const button = panel.getByRole('button', {name: 'Alerts', exact: true});
  await button.focus();
  await page.keyboard.press('Enter');
  const rows = panel.getByRole('list', {name: 'Firewall decisions'}).getByRole('listitem');
  assert.equal(await rows.count(), 2);
  assert.match(await rows.first().innerText(), /Blocked · web-read[\s\S]+Signature 10 · inline · blocked/);
  assert.match(await rows.last().innerText(), /Alert · web-read[\s\S]+Signature 20 · inline · forwarded/);
  const repeats = rows.first().locator('summary');
  assert.match(await repeats.innerText(), /repeats/);
  await repeats.click();
  assert.ok(await rows.first().locator('details div').isVisible());
  assert.doesNotMatch(await panel.innerText(), /X-Lab-Tag|Import queue/);
  assert.equal(await panel.evaluate(el => el.scrollWidth <= el.clientWidth + 1), true);
  if (process.env.NETFORGE_SENSOR_PREVIEW) {
    await page.setViewportSize({width: 1440, height: 1500});
    await panel.screenshot({path: process.env.NETFORGE_SENSOR_PREVIEW});
  }
}

await checkConsoleLabs([{
  waitForPrompt: true, course: 'P4 · defense', title: 'Tune a sensor for the import queue',
  commands: { EDGE: ['zone-pair security PUBLISH',
    'sensor signature 10 block method GET path /imports tag drill',
    'sensor signature 20 alert method GET path /imports tag review',
    'sensor mode inline', 'exit'] },
  confirmations: {EDGE: ['show zone-pair security alerts', 'sensor inline']},
  afterCommands: sendRequests, verifyInspector: checkAlerts,
}]);
