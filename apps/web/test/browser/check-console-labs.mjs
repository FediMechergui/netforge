import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { preview } from 'vite';

const require = createRequire(import.meta.url);
const { chromium } = require(process.env.NETFORGE_PLAYWRIGHT_MODULE ?? 'playwright');
export async function checkConsoleLabs(labs) {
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
      const idle = page.getByRole('group', { name: 'Playback', exact: true }).getByRole('button', { name: 'Run to idle' });
      if (lab.settleAtEntry) await idle.click();
      await check.click();
      const initial = lab.initialPoints ?? 0;
      const score = page.getByText(/^Checked: \d+ of 100 points\.$/);
      await score.waitFor();
      assert.equal(await score.innerText(), `Checked: ${initial} of 100 points.`);
      if (await idle.isEnabled()) await idle.click();
      for (const [name, commands] of Object.entries(lab.commands)) {
        const tree = page.locator(`[role=treeitem][data-key="d:${name.toLowerCase()}"]`);
        await tree.focus();
        await tree.press('Enter');
        await page.getByTitle('Open a console session', { exact: true }).click();
        const terminal = page.getByRole('tabpanel', { name: `Console on ${name}`, exact: true });
        const input = terminal.locator('.xterm-helper-textarea');
        const [show, confirmation] = lab.confirmations[name];
        async function send(command) {
          await input.focus();
          await page.keyboard.type(command);
          await page.keyboard.press('Enter');
        }
        const host = lab.hosts?.includes(name);
        const lines = host ? commands : ['enable', 'configure terminal', ...commands, 'end'];
        for (const command of lines) {
          await send(command);
          if (!lab.waitForPrompt || (host && !lab.waitForHostPrompt)) continue;
          // Keep long policy edits in step with the worker, including on a cold public site.
          // A command echo alone appears before the router has finished processing the line.
          await page.waitForFunction(({ panel, line, device, prompt }) => {
            const screen = panel.innerText.replace(/\s/g, '');
            const end = screen.lastIndexOf(line);
            if (end < 0) return false;
            const suffix = screen.slice(end + line.length);
            // Leaving configuration can print a system message before the next prompt.
            return suffix.includes(device) && suffix.endsWith(prompt);
          }, {panel: await terminal.elementHandle(), line: command.replace(/\s/g, ''), device: name, prompt: host ? '>' : '#'}, {timeout: 90_000})
            .catch(async () => { throw new Error(`${name} did not return a prompt after ${command}: ${await terminal.innerText()}`); });
        }
        if (lab.settleBeforeConfirmation) {
          if (!host || !lab.waitForHostPrompt) {
            const barrier = host ? 'ipconfig' : 'show clock';
            await send(barrier);
            await terminal.getByText(host ? barrier : name + '#' + barrier, { exact: false }).first().waitFor();
          }
          if (await idle.isEnabled()) await idle.click();
        }
        await send(show);
        await terminal.getByText(confirmation, { exact: false }).first().waitFor({ timeout: 20_000 })
          .catch(async () => { throw new Error(`${name} did not confirm its configuration: ${await terminal.innerText()}`); });
      }
      if (lab.afterCommands) await lab.afterCommands(page, idle);
      await page.getByRole('tab', { name: 'Labs', exact: true }).click();
      if (await idle.isEnabled()) await idle.click();
      await check.click();
      await page.getByText(/^Checked: \d+ of 100 points\.$/).waitFor();
      assert.match(await page.locator('.dock-panel').filter({ has: check }).innerText(), /Checked: 100 of 100 points\./);
      if (lab.verifyInspector) await lab.verifyInspector(page);
      assert.deepEqual(errors, []);
      await page.close();
      console.log(`${lab.title}: ${initial}/100 at entry, 100/100 after console configuration.`);
    }
  } finally {
    // Release Vite's listener and connected sockets even when browser cleanup is delayed.
    await Promise.all([server?.close(), browser?.close()]);
  }
}
