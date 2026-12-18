import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {readFile} from 'node:fs/promises';
import {fileURLToPath} from 'node:url';
import {preview} from 'vite';

const require = createRequire(import.meta.url);
const {chromium} = require(process.env.NETFORGE_PLAYWRIGHT_MODULE ?? 'playwright');
const title = 'Two customers, one provider path';
const cases = [
  ['Ingress', 1, 'PE-W', '104/240', 'The ingress attachment selects'],
  ['Transit', 2, 'P1', '208/240', 'P1 uses the label assigned'],
  ['Tunnel exit', 3, 'P2', '240', 'P2 removes the tunnel label'],
  ['Delivery', 4, 'PE-E', 'IP', 'At PE-E the VPN labels'],
  ['Core fault', 2, 'P1', 'DROP', 'The transit router cannot resolve'],
  ['VPN fault', 4, 'PE-E', 'DROP', 'PE-E has no entry'],
];
let server, browser, page;
let url = process.env.NETFORGE_QA_URL;
const errors = [];
try {
  if (!url) {
    server = await preview({root:fileURLToPath(new URL('../../',import.meta.url)),configFile:false,
      logLevel:'warn',preview:{host:'127.0.0.1',port:4196,strictPort:true}});
    url = 'http://127.0.0.1:4196';
  }
  browser = await chromium.launch({channel:process.env.NETFORGE_BROWSER_CHANNEL ?? (process.platform === 'win32' ? 'msedge' : undefined),
    headless:true,args:['--enable-unsafe-swiftshader']});
  page = await browser.newPage({viewport:{width:1440,height:980}, reducedMotion:'no-preference'});
  page.on('pageerror', e => errors.push(e.message));
  page.on('response', r => {if (r.status() >= 400) errors.push(r.status() + ' ' + r.url());});
  page.setDefaultTimeout(35_000);
  const button = name => page.getByRole('button', {name, exact:true});
  const text = label => page.getByText(label, {exact:true});
  const check = async n => {
    await button('Check my work').click();
    await text('Checked: ' + n + ' of 100 points.').waitFor();
    console.log('Grade ' + n);
  };
  const result = page.getByRole('textbox', {name:/Output of A/});
  const save = async (value, step) => {
    await result.fill(value);
    await button('Save evidence').click();
    await text('Saved at step ' + step + '.').waitFor();
  };
  const fits = async () => {
    assert.equal(await page.locator('.mpls').evaluate(el => el.scrollWidth <= el.clientWidth + 1), true);
    assert.equal(await page.locator('.mpls-path').count(), 2);
    const status = await page.getByLabel('Status bar', {exact:true}).boundingBox();
    assert.equal(status.y + status.height, page.viewportSize().height);
  };
  await page.goto(url);
  await button('Start CCNP · core').click();
  await page.locator('.learn-lesson').filter({has:text(title)}).click();
  await button('Open the lab').click();
  await page.getByRole('heading',{name:title,exact:true}).waitFor();
  await check(0);
  for (const [i,[name,step,router,output,why]] of cases.entries()) {
    await button(name).click();
    assert.equal(await button('Save evidence').isEnabled(), false);
    await button('Run traces').click();
    if (i === 0) {
      await button('Pause').click();
      await page.emulateMedia({reducedMotion:'reduce'});
    } else {
      await page.locator('.mpls-controls button:enabled').filter({hasText:'Play'}).waitFor();
    }
    const at = button('Step ' + step + ' at ' + router);
    await at.focus();
    await at.press('Enter');
    assert.equal(await at.getAttribute('aria-pressed'), 'true');
    if (name === 'Tunnel exit') {
      await page.locator('.mpls-path[data-action=pop-tunnel]').waitFor();
      await page.locator('.mpls-path[data-action=swap]').waitFor();
      await text('504 B').waitFor();
      await text('508 B').waitFor();
      await fits();
      const workspace = await page.locator('.mpls').boundingBox();
      for (const item of [page.locator('.mpls-path').first(), page.locator('.mpls-path').last(), button('Save evidence')]) {
        const rect = await item.boundingBox();
        assert.ok(rect.y >= workspace.y - 1 && rect.y + rect.height <= workspace.y + workspace.height + 1,
          'Both paths and the save button must be visible together on desktop');
      }
      if (process.env.NETFORGE_PROVIDER_SCREEN) await page.screenshot({path:process.env.NETFORGE_PROVIDER_SCREEN});
      await button('Step 5 at PE-E').click();
      assert.equal(await result.isEnabled(), false);
      await at.click();
    }
    await page.getByRole('radio',{name:new RegExp(why)}).check();
    if (i === 0) {
      await result.fill('104/240/360');
      assert.equal(await button('Save evidence').isEnabled(), false);
    }
    await save(output,step);
    await text((i + 1) + ' of 6 saved').waitFor();
  }
  await check(100);
  await button('Back to the topology').click();
  await page.getByLabel('Device palette', {exact:true}).waitFor();
  await page.getByLabel('Timeline', {exact:true}).waitFor();
  await button('Open MPLS explorer').click();
  await button('Reload report').click();
  await text('6 of 6 saved').waitFor();
  await button('Tunnel exit').click();
  assert.equal(await result.inputValue(), '240');
  const transfer = page.waitForEvent('download');
  await button('Export report').click();
  const file = await transfer;
  assert.equal(file.suggestedFilename(), 'provider-report.json');
  const exported = JSON.parse(await readFile(await file.path(), 'utf8'));
  assert.equal(exported.report.answers.length, 6);
  assert.equal(exported.traces.length, 6);
  for (const [i,t] of exported.traces.entries()) {
    assert.equal(t.operation, cases[i][1]);
    assert.equal(t.output, cases[i][3]);
    assert.ok(t.explanation.startsWith(cases[i][4]));
    assert.deepEqual(t.paths.map(p => p.hops[t.operation - 1]), exported.report.answers[i].evidence);
  }
  await page.setViewportSize({width:1050,height:760});
  await fits();
  await save('IP',3);
  await check(80);
  await save('240',3);
  await check(100);
  assert.deepEqual(errors, []);
  console.log('Six provider cases, keyboard selection, motion preference, reload, export and narrow layout passed on ' + url);
} catch (err) {
  if (page) console.error(errors, await page.locator('body').innerText({timeout:2000}).then(s => s.slice(0,1250)).catch(() => ''));
  throw err;
} finally {
  await Promise.all([server?.close(),browser?.close()]);
}
