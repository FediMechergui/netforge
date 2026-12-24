// Follow the CCNA 3 links in both directions, including the course context on return.
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {fileURLToPath} from 'node:url';
import {preview} from 'vite';

const require = createRequire(import.meta.url);
const {chromium} = require(process.env.NETFORGE_PLAYWRIGHT_MODULE ?? 'playwright');
const topics = [
  ['More than one area', 'Recover a partner route across an NSSA'],
  ['EIGRP and its metric', 'Share a branch summary across unequal links'],
  ['Editing and reading ACLs', 'Allow return traffic for sessions clients opened'],
  ['Watching the network', 'Export sampled router flows to a collector'],
  ['Watching the network', 'Observe a branch from the operations room'],
  ['Layers of defence', 'Keep recovery access without overriding a rejection'],
  ['Layers of defence', 'Admit a desk without opening the staff VLAN'],
];
let url = process.env.NETFORGE_QA_URL;
let browser, server;
try {
  if (!url) {
    server = await preview({root:fileURLToPath(new URL('../../',import.meta.url)),configFile:false,
      logLevel:'warn',preview:{host:'127.0.0.1',port:4197,strictPort:true}});
    url = 'http://127.0.0.1:4197/';
  }
  browser = await chromium.launch({channel:process.env.NETFORGE_BROWSER_CHANNEL ?? (process.platform === 'win32' ? 'msedge' : undefined),
    headless:true,args:['--enable-unsafe-swiftshader']});
  const page = await browser.newPage({viewport:{width:1240,height:860},reducedMotion:'reduce'});
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  const heading = title => page.getByRole('heading',{level:1,name:title,exact:true});
  const crumb = page.getByRole('navigation',{name:'Where you are'}).getByRole('button',{name:'CCNA 3',exact:true});
  const section = name => page.getByRole('region',{name,exact:true});
  const link = (name,title) => section(name).getByRole('button').filter({has:page.getByText(title,{exact:true})});
  await page.goto(url);
  await page.getByRole('button',{name:'Start CCNA 3',exact:true}).click();
  for (const [source,target] of topics) {
    await page.locator('.learn-module .learn-lesson-title').filter({hasText:source}).click();
    await heading(source).waitFor();
    const practice = link('Advanced practice',target);
    await practice.focus();
    await practice.press('Enter');
    await heading(target).waitFor();
    assert.equal(await crumb.count(),0);
    await page.getByRole('button',{name:'Open the lab',exact:true}).waitFor();
    await page.setViewportSize({width:390,height:820});
    const back = link('Review the basics',source);
    assert.ok(await back.evaluate(el => el.scrollWidth <= el.clientWidth + 1));
    await back.focus();
    await back.press('Space');
    await heading(source).waitFor();
    assert.ok(await practice.evaluate(el => el.scrollWidth <= el.clientWidth + 1));
    await page.setViewportSize({width:1240,height:860});
    if (target !== topics.at(-1)[1]) await crumb.click();
  }
  await link('Advanced practice',topics.at(-1)[1]).click();
  await page.getByRole('button',{name:'Open the lab',exact:true}).click();
  await page.getByRole('button',{name:'Check my work',exact:true}).click();
  await page.getByText('Checked: 0 of 100 points.',{exact:true}).waitFor();
  assert.deepEqual(errors,[]);
  console.log('Verified ' + topics.length + ' practice and review links, keyboard navigation, narrow layout and wired admission lab on ' + url);
} finally {
  await browser?.close();
  await server?.httpServer.close();
}
