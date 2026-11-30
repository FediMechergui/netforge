import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { preview } from 'vite';

const require = createRequire(import.meta.url);
const { chromium } = require(process.env.NETFORGE_PLAYWRIGHT_MODULE ?? 'playwright');
const confirmations = {
  R2: ['show ipfix collector', 'IPFIX collector: UDP port 4739'],
  R1: ['show ipfix exporter', 'Input GigabitEthernet0/1: monitor LAB-MONITOR'],
  EDGE: ['show monitor session 1', 'Session 1: active'],
  TRANSIT: ['show vlan id 911', 'Remote SPAN transport enabled'],
  SOC: ['show monitor session 2', 'Session 2: active'],
};
const labs = [
  {
    course: 'P4 · operations', title: 'Export sampled router flows to a collector',
    commands: {
      R2: ['ip http server', 'ip http page /incident CASE-OPS-73: approved inventory heartbeat; workstation PC1', 'ipfix collector'],
      R1: ['flow exporter LAB-EXPORTER destination 10.0.12.2 port 4739 observation-domain 42008',
        'flow monitor LAB-MONITOR exporter LAB-EXPORTER sample-one-in 2 idle-timeout 1',
        'interface Gi0/0', 'ip flow monitor LAB-MONITOR input', 'exit', 'interface Gi0/1', 'ip flow monitor LAB-MONITOR input'],
    },
  },
  {
    course: 'P4 · defense', title: 'Observe a branch from the operations room',
    commands: {
      EDGE: ['vlan 911', 'remote-span', 'exit', 'monitor session 1 source interface Fa0/1 both', 'monitor session 1 destination remote vlan 911'],
      TRANSIT: ['vlan 911', 'remote-span'],
      SOC: ['vlan 911', 'remote-span', 'exit', 'monitor session 2 source remote vlan 911', 'monitor session 2 destination interface Fa0/24'],
    },
  },
];

let server, browser;
try {
  let url = process.env.NETFORGE_QA_URL;
  if (!url) {
    server = await preview({ root: fileURLToPath(new URL('../../', import.meta.url)), configFile: false,
      logLevel: 'warn', preview: { host: '127.0.0.1', port: 4193, strictPort: true } });
    url = 'http://127.0.0.1:4193';
  }
  browser = await chromium.launch({ channel: process.env.NETFORGE_BROWSER_CHANNEL ?? (process.platform === 'win32' ? 'msedge' : undefined),
    headless: true, args: ['--enable-unsafe-swiftshader'] });
  for (const lab of labs) {
    const page = await browser.newPage({ viewport: { width: 1440, height: 1000 } });
    page.setDefaultTimeout(45_000);
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    page.on('response', response => { if (response.status() >= 400) errors.push(`${response.status()} ${response.url()}`); });
    await page.goto(url);
    await page.getByRole('button', { name: `Start ${lab.course}`, exact: true }).click();
    await page.getByRole('button', { name: new RegExp(lab.title, 'i') }).click();
    await page.getByRole('button', { name: 'Open the lab', exact: true }).click();
    const check = page.getByRole('button', { name: 'Check my work', exact: true });
    await check.click();
    await page.getByText('Checked: 0 of 100 points.', { exact: true }).waitFor();
    const idle = page.getByRole('group', { name: 'Playback', exact: true }).getByRole('button', { name: 'Run to idle' });
    if (await idle.isEnabled()) await idle.click();
    for (const [name, commands] of Object.entries(lab.commands)) {
      const tree = page.locator(`[role=treeitem][data-key="d:${name.toLowerCase()}"]`);
      await tree.focus();
      await tree.press('Enter');
      await page.getByTitle('Open a console session', { exact: true }).click();
      const terminal = page.getByRole('tabpanel', { name: `Console on ${name}`, exact: true });
      const input = terminal.locator('.xterm-helper-textarea');
      const [show, confirmation] = confirmations[name];
      for (const command of ['enable', 'configure terminal', ...commands, 'end', show]) {
        await input.focus();
        await page.keyboard.type(command);
        await page.keyboard.press('Enter');
      }
      await terminal.getByText(confirmation, { exact: false }).first().waitFor({ timeout: 20_000 })
        .catch(async () => { throw new Error(`${name} did not confirm its configuration: ${await terminal.innerText()}`); });
    }
    await page.getByRole('tab', { name: 'Labs', exact: true }).click();
    if (await idle.isEnabled()) await idle.click();
    await check.click();
    await page.getByText(/^Checked: \d+ of 100 points\.$/).waitFor();
    assert.match(await page.locator('.dock-panel').filter({ has: check }).innerText(), /Checked: 100 of 100 points\./);
    assert.deepEqual(errors, []);
    console.log(`${lab.title}: 0/100 at entry, 100/100 after console configuration.`);
    await page.close();
  }
} finally {
  await browser?.close();
  await server?.httpServer.close();
}
