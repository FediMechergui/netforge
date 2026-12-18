import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {readFile} from 'node:fs/promises';
import {fileURLToPath} from 'node:url';
import {preview} from 'vite';

const require = createRequire(import.meta.url);
const {chromium} = require(process.env.NETFORGE_PLAYWRIGHT_MODULE ?? 'playwright');
const labs = [
  {mode:'overlay',title:'Follow a tenant through an overlay', cases:[
    ['EVPN route',1,'resolve','192.0.2.33','The type 2 route'],
    ['Tenant ID',2,'encapsulate','5202','The ingress selects'],
    ['Isolation',4,'decapsulate','DROP','The receiving VTEP'],
    ['LISP move',1,'resolve','192.0.2.33','A new locator'],
    ['Underlay',3,'forward','DROP','Restore underlay'],
  ]},
  {mode:'fabric',title:'Find the decision in a campus fabric', cases:[
    ['Registration',1,'register','192.0.2.22','The attachment edge'],
    ['Data path',3,'encapsulate','4789','VXLAN between edges'],
    ['Access policy',6,'policy','DROP','The destination edge'],
    ['Border',6,'handoff','203.0.113.1','The border decapsulates'],
    ['Missing map',2,'resolve','DROP','The control node has'],
  ]},
];
let server, browser, page;
let url = process.env.NETFORGE_QA_URL;
const errors = [];
try {
  if (!url) {
    server = await preview({root:fileURLToPath(new URL('../../',import.meta.url)),configFile:false,
      logLevel:'warn',preview:{host:'127.0.0.1',port:4197,strictPort:true}});
    url = 'http://127.0.0.1:4197';
  }
  browser = await chromium.launch({channel:process.env.NETFORGE_BROWSER_CHANNEL ?? (process.platform === 'win32' ? 'msedge' : undefined),
    headless:true,args:['--enable-unsafe-swiftshader']});
  for (const lab of labs) await walkthrough(lab);
  assert.deepEqual(errors, []);
  console.log('Overlay and fabric changes, keyboard, motion, grading, reload, export and narrow layout passed on ' + url);
} catch (err) {
  if (page) console.error(errors, await page.locator('body').innerText({timeout:2000}).then(s => s.slice(0,1250)).catch(() => ''));
  throw err;
} finally {
  await Promise.all([server?.close(),browser?.close()]);
}
// Resolve color-mix() in the browser along with the active theme.
async function checkContrast(tool) {
  const ratios = await tool.locator('figcaption').evaluate(caption => {
    const context = document.createElement('canvas').getContext('2d', {willReadFrequently:true});
    function luminance(css) {
      context.fillStyle = css;
      context.fillRect(0,0,1,1);
      const [r,g,b] = Array.from(context.getImageData(0,0,1,1).data, byte => {
        const x = byte / 255;
        return x <= 0.04045 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4;
      });
      return 0.2126*r + 0.7152*g + 0.0722*b;
    }
    const bg = luminance(getComputedStyle(caption.closest('figure')).backgroundColor);
    return Array.from(caption.querySelectorAll('span, b, p'), node => {
      const fg = luminance(getComputedStyle(node).color);
      return (Math.max(fg,bg) + 0.05) / (Math.min(fg,bg) + 0.05);
    });
  });
  assert.equal(ratios.length,3);
  assert.ok(Math.min(...ratios) >= 4.5,'Trace caption contrast ' + ratios.join(', '));
}

async function walkthrough({mode,title,cases}) {
  console.log(mode);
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
  const tool = page.locator('.ovl');
  const result = page.getByRole('textbox',{name:/Observed value/});
  const save = async (value, step) => {
    await result.fill(value);
    await button('Save evidence').click();
    await text('Saved at step ' + step + '.').waitFor();
  };
  const fits = async () => {
    assert.equal(await tool.evaluate(el => el.scrollWidth <= el.clientWidth + 1),true);
    const status = await page.getByLabel('Status bar',{exact:true}).boundingBox();
    assert.equal(status.y + status.height,page.viewportSize().height);
  };
  await page.goto(url);
  await button('Start CCNP · core').click();
  await page.locator('.learn-lesson').filter({has:text(title)}).click();
  await button('Open the lab').click();
  await page.getByRole('heading',{name:title,exact:true}).waitFor();
  if (mode === 'fabric') await button('Toggle theme').click();
  await check(0);
  for (const [i,[name,step,action,output,why]] of cases.entries()) {
    await button(name).click();
    assert.equal(await result.isEnabled(),false);
    assert.equal(await button('Save evidence').isEnabled(),false);
    await button('Run change').click();
    if (i === 0) {
      await button('Pause').click();
      await page.emulateMedia({reducedMotion:'reduce'});
    } else await tool.locator('button:enabled').filter({hasText:'Play'}).waitFor();
    const at = button('Step ' + step + ' ' + action);
    await at.focus();
    await at.press('Enter');
    assert.equal(await at.getAttribute('aria-pressed'),'true');
    await checkContrast(tool);
    if (i === 1) {
      await page.getByRole('button',{name:/^Reference ·/}).click();
      assert.equal(await result.isEnabled(),false);
      if (mode === 'overlay') await text('5101').waitFor();
      await page.getByRole('button',{name:/^Change ·/}).click();
      if (mode === 'overlay') await text('5202').waitFor();
      assert.equal(await at.getAttribute('aria-pressed'),'true');
    }
    if (i === 2) {
      await tool.locator('figure[data-loss=true]').waitFor();
      await button('Toggle theme').click();
      await checkContrast(tool);
      await button('Toggle theme').click();
      await fits();
      const workspace = await tool.boundingBox();
      for (const item of [tool.locator('figure'),button('Save evidence')]) {
        const rect = await item.boundingBox();
        assert.ok(rect.y >= workspace.y - 1 && rect.y + rect.height <= workspace.y + workspace.height + 1,
          'The changed path and the save button must be visible together on desktop');
      }
      if (process.env.NETFORGE_OVERLAY_SCREEN) await page.screenshot({path:process.env.NETFORGE_OVERLAY_SCREEN + '-' + mode + '.png'});
    }
    await page.getByRole('radio',{name:new RegExp(why)}).check();
    if (i === 0) {
      await result.fill('256.0.0.1');
      assert.equal(await button('Save evidence').isEnabled(),false);
    }
    await save(output,step);
    await text((i+1) + ' of 5 saved').waitFor();
  }
  await check(100);
  // The other explorer may be used freely, but cannot submit to the active lab.
  const tabs = page.getByRole('group',{name:'Concept tool',exact:true});
  await tabs.getByRole('button',{name:mode === 'fabric' ? 'Overlays' : 'SD-Access',exact:true}).click();
  await tool.getByText(/Explore the model here/).waitFor();
  await button('Run change').click();
  await tool.getByRole('textbox').fill('DROP');
  assert.equal(await button('Save evidence').count(),0);
  assert.equal(await button('Export report').count(),0);
  await check(100);
  await button('Back to the topology').click();
  await page.getByLabel('Device palette',{exact:true}).waitFor();
  await page.getByLabel('Timeline',{exact:true}).waitFor();
  await button('Open ' + mode + ' explorer').click();
  await button('Reload report').click();
  await text('5 of 5 saved').waitFor();
  const [second,step,,value] = cases[1];
  await button(second).click();
  assert.equal(await result.inputValue(),value);
  const transfer = page.waitForEvent('download');
  await button('Export report').click();
  const file = await transfer;
  assert.equal(file.suggestedFilename(),mode + '-report.json');
  const exported = JSON.parse(await readFile(await file.path(),'utf8'));
  assert.equal(exported.report.mode,mode);
  assert.equal(exported.report.answers.length,5);
  assert.equal(exported.traces.length,5);
  for (const [i,t] of exported.traces.entries()) {
    assert.equal(t.operation,cases[i][1]);
    assert.equal(t.output,cases[i][3]);
    assert.ok(t.explanation.startsWith(cases[i][4]));
    assert.deepEqual(t.changed.steps[t.operation - 1],exported.report.answers[i].evidence);
    assert.notDeepEqual(t.reference,t.changed);
  }
  await page.setViewportSize({width:1050,height:760});
  await fits();
  await save(mode === 'overlay' ? '5101' : '4341',step);
  await check(80);
  await save(value,step);
  await check(100);
  await page.close();
}
