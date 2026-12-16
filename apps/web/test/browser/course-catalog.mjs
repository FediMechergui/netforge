// Check each lesson through the published course UI, including the first grading request.
// NETFORGE_QA_URL can point at Compose or a hosted build. The default is the local web build.
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { preview } from 'vite';

const require = createRequire(import.meta.url);
const { chromium } = require(process.env.NETFORGE_PLAYWRIGHT_MODULE ?? 'playwright');
const group = process.env.NETFORGE_QA_CATALOG ?? 'all';
assert.ok(['all', 'advanced', 'ccna'].includes(group), 'Choose all, advanced or ccna');

// Read the expected course, lesson and lab titles from this checkout. A stale site must
// fail a check when a lesson or a lab is missing. Never feed answers to the running app.
const manifest = await build({
  stdin: {
    resolveDir: fileURLToPath(new URL('../../../../packages/engine/src/', import.meta.url)),
    contents: "export { COURSES } from './curriculum/index.ts'; export { SCENARIOS } from './sim/scenarios.ts';",
  },
  bundle: true, write: false, platform: 'node', format: 'esm',
});
const { COURSES, SCENARIOS } = await import('data:text/javascript;base64,' + Buffer.from(manifest.outputFiles[0].contents).toString('base64'));
const labs = new Map(SCENARIOS.map(lab => [lab.name, lab]));
const courses = COURSES.filter(course => group === 'all' || course.id.startsWith('ccna') === (group === 'ccna'));
const lessons = courses.flatMap(course => course.modules.flatMap(unit =>
  unit.lessons.filter(lesson => lesson.lab).map(lesson => ({ course, lesson }))));
assert.ok(lessons.length > 0);
assert.equal(new Set(lessons.map(({ lesson }) => lesson.lab)).size, lessons.length, 'Duplicate lab link');

const errors = [];
let server, browser;
let url = process.env.NETFORGE_QA_URL;
let passed = 0;
const queue = [...lessons];
async function walk() {
  while (queue.length) {
    const { course, lesson } = queue.shift();
    const page = await browser.newPage({ viewport: { width: 1320, height: 960 } });
    page.setDefaultTimeout(45_000);
    page.on('pageerror', error => errors.push(lesson.lab + ' — ' + error.message));
    try {
      const lab = labs.get(lesson.lab);
      assert.ok(lab?.tasks?.length, 'Missing scenario or gradeable tasks');
      const points = lab.tasks.reduce((sum, task) => sum + task.points, 0);
      await page.goto(url);
      await page.getByRole('button', { name: 'Start ' + course.level, exact: true }).click();
      await page.locator('.learn-lesson').filter({ has: page.getByText(lesson.title, { exact: true }) }).click();
      await page.getByRole('button', { name: 'Open the lab', exact: true }).click();
      await page.getByRole('heading', { name: lab.title, exact: true }).waitFor();
      await page.getByRole('button', { name: 'Check my work', exact: true }).click();
      const scorePattern = /^Checked: (\d+) of (\d+) points\.$/;
      const score = await page.getByText(scorePattern).textContent();
      const [, earned, total] = scorePattern.exec(score);
      assert.equal(Number(total), points, 'Published grading scale differs from the scenario');
      assert.ok(Number(earned) < points, 'The untouched lab already earns full credit');
      passed++;
    } catch (error) {
      errors.push(lesson.lab + ' — ' + String(error).slice(0, 350));
    } finally {
      await page.close();
    }
  }
}

try {
  if (!url) {
    server = await preview({ root: fileURLToPath(new URL('../../', import.meta.url)), configFile: false,
      logLevel: 'warn', preview: { host: '127.0.0.1', port: 4197, strictPort: true } });
    url = 'http://127.0.0.1:4197';
  }
  browser = await chromium.launch({
    channel: process.env.NETFORGE_BROWSER_CHANNEL ?? (process.platform === 'win32' ? 'msedge' : undefined),
    headless: true, args: ['--enable-unsafe-swiftshader'],
  });
  await Promise.all([walk(), walk()]);
  console.log(passed + '/' + lessons.length + ' lesson labs opened and graded on ' + url);
  assert.deepEqual(errors, []);
  assert.equal(passed, lessons.length);
} finally {
  await browser?.close();
  await server?.httpServer.close();
}
