import assert from 'node:assert/strict';
import {checkConsoleLabs} from './check-console-labs.mjs';

async function afterCommands(page,idle) {
  const network = [];
  page.on('request',r=>{
    if (/^https?:\/\/(?:192\.0\.2\.|10\.83\.4\.|remote\.library)/i.test(r.url())) network.push(r.url());
  });
  const select = async (id,tab)=>{
    const tree = page.locator('[role=treeitem][data-key="d:'+id+'"]');
    await tree.focus();
    await tree.press('Enter');
    await page.getByRole('tab',{name:tab,exact:true}).click();
  };
  const openBrowser = async ()=>{
    await select('home','Desktop');
    await page.locator('button[data-app="desktop.web-browser"]').press('Enter');
    const app = page.getByRole('dialog',{name:/HOME · Web browser/});
    const mode = app.getByRole('button',{name:'Web VPN',exact:true});
    if (await mode.getAttribute('aria-pressed') !== 'true') await mode.press('Enter');
    return app;
  };
  const app = await openBrowser();
  const panel = app.getByRole('region',{name:'Web VPN client'});
  const run = async (title,answer)=>{
    await panel.getByRole('button',{name:title,exact:true}).press('Enter');
    if (await idle.isEnabled()) await idle.click();
    await panel.locator('.vpn-outcome').getByText(answer,{exact:true}).waitFor({timeout:16000})
      .catch(async ()=>{throw new Error('Expected '+answer+' after '+title+'. '+await panel.innerText());});
  };
  const login = async (user,code,answer)=>{
    await panel.getByLabel('Portal address').fill('192.0.2.10');
    await panel.getByLabel('Training account').fill(user);
    await panel.getByLabel('Training code').fill(code);
    await run('Connect',answer);
  };
  const visit = async (ip,path,answer)=>{
    await panel.getByRole('button',{name:new RegExp(ip)}).press('Enter');
    await panel.getByLabel('Page path').fill(path);
    await run('Open page',answer);
  };
  await login('mei','demo7','Connected as mei via simulated TLS');
  await visit('10.83.4.12','/holds','Four holds ready');
  await visit('10.83.4.12','/staff','Access denied');
  const title = app.locator('.desk-titlebar');
  for (let i=0;i<23;i++) await title.press('Shift+ArrowLeft');
  assert.ok((await app.boundingBox()).width <= 320);
  assert.ok(await app.locator('.desk-body').evaluate(el=>el.scrollWidth<=el.clientWidth+1),'VPN panel overflows at 320 pixels');
  await run('Disconnect','Disconnected');
  await visit('192.0.2.15','/hours','Saturday 9 to 1');
  await login('temp','demo8','Connected as temp via simulated TLS');
  await visit('10.83.4.12','/holds','Four holds ready');
  await app.locator('button.desk-close').click();

  await select('portal','Services');
  const service = page.getByRole('region',{name:'Remote access service'});
  await service.locator('summary').first().press('Enter');
  await service.getByText('temp · 192.0.2.11',{exact:true}).waitFor();
  await service.getByRole('button',{name:'Edit temp'}).press('Enter');
  await service.getByLabel('Account code').fill('demo8');
  await service.getByRole('button',{name:'Save account'}).press('Enter');
  await service.getByText('Account temp revoked.',{exact:true}).waitFor();
  await idle.click();
  await service.getByText('Open sessions (0)',{exact:true}).waitFor();
  await openBrowser();
  await panel.getByText('Account revoked',{exact:true}).waitFor();
  assert.equal(await panel.getByText('Four holds ready',{exact:true}).count(),0);
  await visit('10.83.4.12','/holds','Private route closed. Connect first');
  await login('temp','demo8','Account revoked');
  await app.locator('button.desk-close').click();
  assert.deepEqual(network,[]);
}

await checkConsoleLabs([{
  course:'P4 · defense',title:'Which library pages belong on the VPN',
  hosts:['HOME','PORTAL'],settleAtEntry:true,waitForPrompt:true,waitForHostPrompt:true,settleBeforeConfirmation:true,
  commands:{
    HOME:['vpn trust remote.library branch-ca','vpn route 10.83.4.12 tunnel','vpn route 192.0.2.15 direct'],
    PORTAL:['vpn publish 10.83.4.12 /holds allow','vpn publish 10.83.4.12 /staff deny'],
  },
  confirmations:{HOME:['vpn status','Trust remote.library from branch-ca'],PORTAL:['vpn status','10.83.4.12/staff deny']},
  afterCommands,
}]);
