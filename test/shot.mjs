// Launches the app and saves screenshots to test/tmp/ for a visual check.
//   node test/shot.mjs [file]
import { _electron as electron } from 'playwright-core';
import electronPath from 'electron';
import path from 'node:path';
import fs from 'node:fs';
import { ROOT, TMP, makeFixtures } from './fixtures.mjs';

const fx = makeFixtures();
const file = process.argv[2] ? path.resolve(process.argv[2]) : fx.song;
const profile = path.join(TMP, 'profile-shot');
fs.rmSync(profile, { recursive: true, force: true });

const app = await electron.launch({
  executablePath: electronPath,
  args: ['.'],
  cwd: ROOT,
  env: { ...process.env, MUSICTRAINER_USER_DATA: profile },
});
const page = await app.firstWindow();
page.on('console', (m) => console.log(`[renderer:${m.type()}]`, m.text()));
page.on('pageerror', (e) => console.log('[pageerror]', e.message));
const shot = (name) => page.screenshot({ path: path.join(TMP, `${name}.png`) });

try {
  await page.waitForFunction(() => window.app, null, { timeout: 15000 });
  await page.waitForTimeout(400);
  await shot('1-empty');

  await page.evaluate((p) => window.app.openFile(p), file);
  await page.waitForFunction(() => window.app.doc.ready, null, { timeout: 60000 });
  await page.evaluate(() => {
    const { engine } = window.app;
    engine.setVolume(0);
    engine.setRate(0.75);
    engine.setPitch(2);
    engine.setLoop(31, 42.5, true);
  });
  // markers and a saved loop through the real shortcuts
  await page.evaluate(() => window.app.engine.seek(12));
  await page.keyboard.press('m');
  await page.evaluate(() => window.app.engine.seek(55.5));
  await page.keyboard.press('m');
  await page.keyboard.press('s');
  await page.evaluate(() => window.app.engine.play(33));
  await page.waitForTimeout(1500);
  await page.mouse.move(700, 250);
  await page.waitForTimeout(200);
  await shot('2-playing-light');

  await page.click('#btnTheme');
  await page.waitForTimeout(400);
  await shot('3-playing-dark');

  await page.keyboard.press('z');
  await page.waitForTimeout(600);
  await shot('4-zoom-loop-dark');

  await page.click('#btnLang');
  await page.click('#btnTheme');
  await page.keyboard.press('Space');
  await page.click('#btnHelp');
  await page.waitForTimeout(300);
  await shot('5-help-en');
  console.log('screenshots written to', TMP);
} catch (err) {
  console.error('FAILED', err);
  await shot('error').catch(() => {});
  process.exitCode = 1;
} finally {
  await app.close();
}
