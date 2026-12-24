import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {fileURLToPath} from 'node:url';
import {preview} from 'vite';

const {chromium} = createRequire(import.meta.url)(process.env.NETFORGE_PLAYWRIGHT_MODULE ?? 'playwright');
const machine = (id, name, n, files) => ({
  id, name, type: id === 'files' ? 'server.nfserver' : 'pc.nfpc',
  position: {logical: [n * 260, 180]}, power: true, files,
  config: 'hostname ' + name + '\n!\ninterface GigabitEthernet0\n ip address 10.77.1.' + n + ' 255.255.255.0\n!\n',
});
const network = {
  schema: 'netforge.topology/1.4', profile:'P3', seed: 725,
  devices: [machine('desk','DESK',1,[{path:'local.txt',content:'Confirmed.'}]),
    machine('files','FILES',2,[{path:'letter.txt',content:'Library returns received.'}])],
  links:[{id:'direct',a:{device:'desk',port:'GigabitEthernet0'},b:{device:'files',port:'GigabitEthernet0'},media:'auto',length_m:3}],
};

let server, browser;
try {
  let url = process.env.NETFORGE_QA_URL;
  if (!url) {
    server = await preview({root:fileURLToPath(new URL('../../',import.meta.url)),configFile:false,
      logLevel:'warn',preview:{host:'127.0.0.1',port:4196,strictPort:true}});
    url = 'http://127.0.0.1:4196';
  }
  browser = await chromium.launch({channel:process.env.NETFORGE_BROWSER_CHANNEL ?? (process.platform === 'win32' ? 'msedge' : undefined),
    headless:true,args:['--enable-unsafe-swiftshader']});
  const page = await browser.newPage({viewport:{width:1366,height:920}});
  page.setDefaultTimeout(35_000);
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  page.on('request', r => { if (r.url().startsWith('ftp:') || r.url().includes('10.77.1.2')) errors.push('External file request'); });
  await page.goto(url);
  await page.getByRole('main').getByRole('button',{name:'Open the sandbox',exact:true}).click();
  await page.locator('input[type=file][accept*=".netforge"]').setInputFiles({
    name:'branch.json',mimeType:'application/json',buffer:Buffer.from(JSON.stringify(network)),
  });
  await page.getByText('Opened branch.json: 2 devices, 1 links.', {exact:true}).waitFor();
  const idle = page.getByRole('group',{name:'Playback',exact:true}).getByRole('button',{name:'Run to idle'});
  await idle.click();
  const select = async (device, tab) => {
    const row = page.locator('[role=treeitem][data-key="d:' + device + '"]');
    await row.focus(); await row.press('Enter');
    await page.getByRole('tab',{name:tab,exact:true}).click();
  };
  await select('files','Services');
  const service = page.getByRole('region',{name:'FTP service',exact:true});
  await service.getByLabel('FTP username').fill('branch');
  await service.getByLabel('Training password').fill('sample7');
  await service.getByLabel('Allow uploads').check();
  await service.getByRole('button',{name:'Save FTP account'}).click();
  await service.getByText('Saved account branch.').waitFor();
  await service.getByRole('button',{name:'Start FTP'}).click();
  await service.getByText(/Listening on TCP 21/).waitFor();

  await select('desk','Desktop');
  await page.locator('button[data-app="desktop.ftp"]').click();
  const app = page.getByRole('dialog',{name:/DESK · FTP client/});
  await app.getByLabel('Server IPv4').fill('10.77.1.2');
  await app.getByLabel('User',{exact:true}).fill('branch');
  const secret = app.getByLabel('Training password');
  await secret.fill('sample7');
  const run = async (name, expected) => {
    await app.getByRole('button',{name,exact:true}).press('Enter');
    await idle.click();
    await app.getByRole('region',{name:'FTP result'}).getByText(expected).waitFor();
  };
  await run('List server files', /Transfer complete/);
  await app.getByRole('button',{name:'letter.txt',exact:true}).click();
  await run('Download to workstation', /Transfer complete.*25 bytes/);
  await app.getByRole('button',{name:'Read letter.txt',exact:true}).click();
  await app.getByText('Library returns received.',{exact:true}).waitFor();
  const body = app.locator('.desk-body');
  const fits = async () => assert.ok(await body.evaluate(el => el.scrollWidth <= el.clientWidth + 1), 'No horizontal scrolling in the FTP window');
  await fits();
  if (process.env.NETFORGE_FTP_PREVIEW) await app.screenshot({path:process.env.NETFORGE_FTP_PREVIEW});
  const title = app.locator('.desk-titlebar');
  for (let i = 0; i < 23; i++) await title.press('Shift+ArrowLeft');
  assert.ok((await app.boundingBox()).width <= 320);
  await fits();
  await app.getByRole('button',{name:'Read letter.txt',exact:true}).press('Enter');
  await app.getByText('Library returns received.',{exact:true}).waitFor();
  for (let i = 0; i < 23; i++) await title.press('Shift+ArrowRight');
  await app.getByRole('button',{name:/^local\.txt ·/}).click();
  await app.getByLabel('Server file',{exact:true}).fill('received.txt');
  await run('Upload to server', /Transfer complete.*10 bytes/);
  await run('List server files', /Transfer complete/);
  await app.getByRole('button',{name:'received.txt',exact:true}).waitFor();
  await app.locator('button.desk-close').click();
  await select('files','Services');
  await service.getByRole('button',{name:'Revoke branch'}).click();
  await service.getByText('Revoked branch.').waitFor();
  await select('desk','Desktop');
  await page.locator('button[data-app="desktop.ftp"]').click();
  await app.getByLabel('Server IPv4').fill('10.77.1.2');
  await app.getByLabel('User',{exact:true}).fill('branch');
  await secret.fill('sample7');
  await run('List server files', /530 Login refused/);
  assert.deepEqual(errors,[]);
  console.log('FTP account, listing, download, file preview, upload and revocation passed on ' + url);
} finally {
  await Promise.all([browser?.close(),server?.close()]);
}
