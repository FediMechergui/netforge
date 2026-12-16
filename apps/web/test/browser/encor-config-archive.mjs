import assert from 'node:assert/strict';
import { checkConsoleLabs } from './check-console-labs.mjs';

async function verifyInspector(page) {
  const tree = page.locator('[role=treeitem][data-key="d:edge"]');
  await tree.focus();
  await tree.press('Enter');
  await page.getByRole('tablist', { name: 'EDGE details' }).getByRole('tab', { name: 'Config', exact: true }).click();
  const archive = page.getByRole('region', { name: 'Configuration archive' });
  assert.match(await archive.innerText(), /Startup matches running/);
  assert.match(await archive.innerText(), /2 of 3 versions/);
  assert.match(await archive.innerText(), /usbflash0:edge-1/);
  assert.match(await archive.innerText(), /usbflash0:edge-2/);
  await archive.getByRole('button', { name: 'Apply 0' }).click();
  await archive.getByText('No changes in this filter.').waitFor();
  await archive.getByRole('button', { name: 'Remove 2' }).click();
  const changes = archive.locator('.recovery-changes');
  assert.match(await changes.innerText(), /192\.0\.2\.40 255\.255\.255\.255 10\.1\.12\.99/);
  assert.match(await changes.innerText(), /198\.51\.100\.0 255\.255\.255\.0 10\.1\.12\.2/);
  if (process.env.NETFORGE_ARCHIVE_PREVIEW) await archive.screenshot({ path: process.env.NETFORGE_ARCHIVE_PREVIEW });
  await archive.getByText(/^Change history/).click();
  for (const action of ['reverted', 'confirmed']) assert.match(await archive.innerText(), new RegExp(action, 'i'));
}

await checkConsoleLabs([{
  course: 'CCNP · core', title: 'Recover the dispatch desk without reopening payroll',
  verifyInspector, settleBeforeConfirmation: true,
  commands: { EDGE: [
    'archive', 'path usbflash0:edge', 'maximum 3', 'exit', 'end',
    'archive config', 'show archive config differences running-config flash:approved.cfg',
    'configure replace flash:approved.cfg force time 2', 'show archive config rollback timer', 'configure revert now',
    'configure replace flash:approved.cfg force time 2', 'show ip route 192.0.2.40', 'configure confirm',
    'archive config', 'write memory', 'configure terminal',
  ] },
  confirmations: { EDGE: ['show archive', 'usbflash0:edge-2'] },
}]);
