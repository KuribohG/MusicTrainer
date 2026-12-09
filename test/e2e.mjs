// End-to-end check of the real app: launches Electron, drives it with keyboard
// and mouse, and measures the audio it produces.   node test/e2e.mjs
import { _electron as electron } from 'playwright-core';
import electronPath from 'electron';
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import fs from 'node:fs';
import { ROOT, TMP, ffmpeg, makeFixtures } from './fixtures.mjs';

const fx = makeFixtures();
const profile = path.join(TMP, 'profile-e2e');
fs.rmSync(profile, { recursive: true, force: true });

let failures = 0;
function check(name, ok, detail = '') {
  if (!ok) failures++;
  console.log(`${ok ? '  ok  ' : '  FAIL'}  ${name}${detail ? `  (${detail})` : ''}`);
}
const near = (a, b, tol) => Math.abs(a - b) <= tol;
const fmt = (n) => (typeof n === 'number' ? n.toFixed(3) : String(n));

async function launch(args = []) {
  const app = await electron.launch({
    executablePath: electronPath,
    args: ['.', ...args],
    cwd: ROOT,
    env: { ...process.env, MUSICTRAINER_USER_DATA: profile },
  });
  const page = await app.firstWindow();
  page.on('pageerror', (e) => {
    failures++;
    console.log('  FAIL  page error:', e.message);
  });
  page.on('console', (m) => {
    if (m.type() === 'error') console.log('  [console.error]', m.text());
  });
  await page.waitForFunction(() => window.app, null, { timeout: 20000 });
  return { app, page };
}

const ready = (page) => page.waitForFunction(() => window.app.doc.ready, null, { timeout: 60000 });
const state = (page) =>
  page.evaluate(() => {
    const { engine, doc, wave } = window.app;
    return {
      pos: engine.position, playing: engine.playing, rate: engine.rate, semitones: engine.semitones,
      loop: engine.loop, duration: engine.duration, markers: doc.markers.map((m) => ({ ...m })),
      savedLoops: doc.savedLoops.length, title: doc.title, scroll: wave.scroll, pxPerSec: wave.pxPerSec,
    };
  });

/** Playback speed (source seconds per wall second) and loudest frequency over one second. */
const measure = (page) =>
  page.evaluate(async () => {
    const e = window.app.engine;
    const p1 = e.position;
    const t1 = performance.now();
    await new Promise((r) => setTimeout(r, 1000));
    const p2 = e.position;
    const t2 = performance.now();
    const d = new Float32Array(e.analyser.frequencyBinCount);
    e.analyser.getFloatFrequencyData(d);
    let bi = 1;
    for (let i = 1; i < d.length; i++) if (d[i] > d[bi]) bi = i;
    // parabolic interpolation around the peak bin
    const off = (0.5 * (d[bi - 1] - d[bi + 1])) / (d[bi - 1] - 2 * d[bi] + d[bi + 1]);
    return { speed: (p2 - p1) / ((t2 - t1) / 1000), hz: ((bi + off) * e.sampleRate) / e.analyser.fftSize };
  });

/** Page x coordinate of a time on the waveform, and a y inside the wave area. */
async function waveXY(page, time) {
  const box = await page.locator('#waveOverlay').boundingBox();
  const { scroll, pxPerSec } = await state(page);
  return { x: box.x + (time - scroll) * pxPerSec, y: box.y + box.height * 0.6, top: box.y };
}

async function drag(page, from, to, y) {
  await page.mouse.move(from, y);
  await page.mouse.down();
  await page.mouse.move((from + to) / 2, y, { steps: 4 });
  await page.mouse.move(to, y, { steps: 4 });
  await page.mouse.up();
}

/** Decode a file to mono float PCM with ffmpeg and estimate duration + dominant frequency. */
function analyseFile(file) {
  const r = spawnSync(ffmpeg, ['-v', 'error', '-i', file, '-ac', '1', '-ar', '48000', '-f', 'f32le', 'pipe:1'], {
    maxBuffer: 1 << 28,
  });
  if (r.status !== 0) return { error: String(r.stderr) };
  const f = new Float32Array(r.stdout.buffer, r.stdout.byteOffset, r.stdout.byteLength >> 2);
  // zero crossings in the middle half
  let crossings = 0;
  const a = Math.floor(f.length * 0.25);
  const b = Math.floor(f.length * 0.75);
  for (let i = a + 1; i < b; i++) if (f[i - 1] < 0 !== f[i] < 0) crossings++;
  let peak = 0;
  for (const v of f) peak = Math.max(peak, Math.abs(v));
  return { seconds: f.length / 48000, hz: crossings / 2 / ((b - a) / 48000), peak };
}

// =============================================================================
console.log('\n1. Open from the command line, transport, speed, pitch');
let { app, page } = await launch([fx.tone]);
try {
  await ready(page);
  await page.evaluate(() => window.app.engine.setVolume(0)); // silent run; the analyser taps before the volume
  let s = await state(page);
  check('file given on the command line is loaded', s.title === 'Test Tone', s.title);
  check('duration matches the file', near(s.duration, 20, 0.2), fmt(s.duration));
  check('artist tag shown', (await page.textContent('#trackMeta')) === 'Fixture');
  check('total time shown', (await page.textContent('#clockTotal')) === '0:20');

  await page.keyboard.press('Space');
  await page.waitForTimeout(700);
  let m = await measure(page);
  check('Space starts playback at 100%', (await state(page)).playing && near(m.speed, 1, 0.03), fmt(m.speed));
  check('unshifted pitch is 440 Hz', near(m.hz, 440, 1), fmt(m.hz));

  for (let i = 0; i < 5; i++) await page.keyboard.press('ArrowDown');
  await page.waitForTimeout(400);
  m = await measure(page);
  check('ArrowDown x5 slows to 75%', near(m.speed, 0.75, 0.03) && (await page.textContent('#speedValue')) === '75', fmt(m.speed));
  check('slowing down keeps the pitch', near(m.hz, 440, 1), fmt(m.hz));

  for (let i = 0; i < 3; i++) await page.keyboard.press('=');
  await page.waitForTimeout(900);
  m = await measure(page);
  const up3 = 440 * 2 ** (3 / 12);
  check('= x3 raises pitch three semitones', near(m.hz, up3, 2), `${fmt(m.hz)} vs ${fmt(up3)}`);
  check('pitch change keeps the speed', near(m.speed, 0.75, 0.03), fmt(m.speed));
  check('pitch readout shows +3', (await page.textContent('#pitchValue')) === '+3');

  await page.locator('#centsSlider').fill('-50');
  await page.waitForTimeout(900);
  m = await measure(page);
  const fine = 440 * 2 ** (2.5 / 12);
  check('fine tune -50 cents', near(m.hz, fine, 2), `${fmt(m.hz)} vs ${fmt(fine)}`);
  await page.dblclick('#pitchReadout');
  check('double-click resets pitch', (await state(page)).semitones === 0);

  await page.click('.chip[data-pct="50"]');
  await page.waitForTimeout(300);
  m = await measure(page);
  check('speed preset 50', near(m.speed, 0.5, 0.03), fmt(m.speed));

  await page.keyboard.press('Space');
  const p1 = (await state(page)).pos;
  await page.waitForTimeout(500);
  s = await state(page);
  check('Space pauses and the position holds', !s.playing && s.pos === p1, fmt(s.pos));

  // ---------------------------------------------------------------------------
  console.log('\n2. Waveform: seek, drag a loop, adjust it, markers');
  let xy = await waveXY(page, 12);
  await page.mouse.click(xy.x, xy.y);
  s = await state(page);
  check('click seeks', near(s.pos, 12, 0.05), fmt(s.pos));

  const from = await waveXY(page, 5);
  const to = await waveXY(page, 7);
  await drag(page, from.x, to.x, from.y);
  s = await state(page);
  check('dragging marks an A-B loop', s.loop.on && near(s.loop.a, 5, 0.05) && near(s.loop.b, 7, 0.05), JSON.stringify(s.loop));
  check('paused: playhead moves to A', near(s.pos, s.loop.a, 0.001), fmt(s.pos));
  check('loop times shown', (await page.textContent('#loopA')).startsWith('0:0') && (await page.textContent('#loopB')).startsWith('0:0'));

  await page.click('.chip[data-pct="100"]');
  await page.keyboard.press('Space');
  const seen = await page.evaluate(async () => {
    const e = window.app.engine;
    let looped = 0;
    e.addEventListener('looped', () => looped++);
    const out = [];
    const end = performance.now() + 4600;
    while (performance.now() < end) {
      out.push(e.position);
      await new Promise((r) => setTimeout(r, 20));
    }
    return { min: Math.min(...out), max: Math.max(...out), looped };
  });
  s = await state(page);
  check('playback stays inside the loop', seen.min >= s.loop.a - 0.001 && seen.max <= s.loop.b + 0.001, `${fmt(seen.min)}..${fmt(seen.max)}`);
  check('the loop repeats', seen.looped >= 2, `${seen.looped} passes`);

  // drag the B edge from 7 s to 8 s
  const edge = await waveXY(page, s.loop.b);
  const edgeTo = await waveXY(page, 8);
  await drag(page, edge.x - 1, edgeTo.x, edge.y);
  s = await state(page);
  check('dragging the B edge moves it', near(s.loop.b, 8, 0.06) && near(s.loop.a, 5, 0.05), JSON.stringify(s.loop));

  await page.keyboard.press('l');
  check('L turns the loop off', !(await state(page)).loop.on && (await page.getAttribute('#btnLoopToggle', 'aria-pressed')) === 'false');
  await page.keyboard.press('l');
  check('L turns it back on', (await state(page)).loop.on);
  await page.keyboard.press('s');
  check('S saves the loop as a chip', (await page.locator('#savedLoops .chip').count()) === 1);
  await page.keyboard.press('c');
  s = await state(page);
  check('C clears the loop', !s.loop.on && s.loop.b === 0);
  await page.keyboard.press('1');
  s = await state(page);
  check('1 recalls the saved loop', s.loop.on && near(s.loop.a, 5, 0.05) && near(s.loop.b, 8, 0.06), JSON.stringify(s.loop));
  await page.keyboard.press('Space'); // pause
  await page.keyboard.press('c');

  // A / B keys
  await page.evaluate(() => window.app.engine.seek(3));
  await page.keyboard.press('a');
  await page.evaluate(() => window.app.engine.seek(4.5));
  await page.keyboard.press('b');
  s = await state(page);
  check('A and B keys set the loop', s.loop.on && near(s.loop.a, 3, 0.001) && near(s.loop.b, 4.5, 0.001), JSON.stringify(s.loop));
  check('paused: the playhead returns to A, ready to play the loop', near(s.pos, 3, 0.001), fmt(s.pos));
  await page.keyboard.press('Space');
  await page.waitForTimeout(2300); // a 1.5 s loop: it must have wrapped once and still be inside
  s = await state(page);
  check('Space then plays the loop round', s.playing && s.pos >= 3 && s.pos < 4.5, fmt(s.pos));
  await page.keyboard.press('Space');
  await page.keyboard.press('c');

  // markers
  await page.evaluate(() => window.app.engine.seek(10));
  await page.keyboard.press('m');
  await page.evaluate(() => window.app.engine.seek(15));
  await page.keyboard.press('m');
  s = await state(page);
  check('M adds markers', s.markers.length === 2 && near(s.markers[0].t, 10, 0.001) && s.markers[1].name === '2', JSON.stringify(s.markers));

  xy = await waveXY(page, 10);
  await page.mouse.dblclick(xy.x + 6, xy.top + 27);
  await page.waitForSelector('#dlgPrompt[open]', { timeout: 3000 });
  await page.keyboard.type('副歌 chorus');
  await page.keyboard.press('Enter');
  // the new name is applied when the dialog has closed
  await page.waitForFunction(() => !document.getElementById('dlgPrompt').open && window.app.doc.markers[0].name !== '1', null, { timeout: 3000 }).catch(() => {});
  s = await state(page);
  check('double-click a flag renames the marker', s.markers[0].name === '副歌 chorus', s.markers[0].name);

  await page.evaluate(() => window.app.engine.seek(18));
  await page.keyboard.press('Control+ArrowLeft');
  check('Ctrl+Left jumps to the previous marker', near((await state(page)).pos, 15, 0.001));

  // double-click between the markers selects that section
  xy = await waveXY(page, 12.5);
  await page.mouse.dblclick(xy.x, xy.y);
  s = await state(page);
  check('double-click between markers loops that section', s.loop.on && near(s.loop.a, 10, 0.001) && near(s.loop.b, 15, 0.001), JSON.stringify(s.loop));
  await page.keyboard.press('c');

  xy = await waveXY(page, 15);
  await page.mouse.click(xy.x + 5, xy.top + 27, { button: 'right' });
  await page.waitForSelector('#menu:not([hidden])', { timeout: 3000 });
  await page.locator('#menu button').nth(1).click();
  s = await state(page);
  check('context menu deletes a marker', s.markers.length === 1, JSON.stringify(s.markers));

  // zoom
  const fitPx = s.pxPerSec;
  xy = await waveXY(page, 10);
  await page.mouse.move(xy.x, xy.y);
  await page.mouse.wheel(0, -300);
  s = await state(page);
  const after = await waveXY(page, 10);
  check('wheel zooms around the pointer', s.pxPerSec > fitPx * 1.4 && near(after.x, xy.x, 1.5), `${fmt(fitPx)} -> ${fmt(s.pxPerSec)}`);
  await page.keyboard.press('Control+0');
  check('Ctrl+0 shows the whole track', near((await state(page)).pxPerSec, fitPx, 0.001));

  // ---------------------------------------------------------------------------
  console.log('\n3. Practice ramp, end of track');
  await page.evaluate(() => window.app.engine.setLoop(2, 2.6, true));
  await page.click('.chip[data-pct="50"]');
  await page.locator('#rampStep').fill('10');
  await page.locator('#rampStep').blur();
  await page.locator('#rampTarget').fill('70');
  await page.locator('#rampTarget').blur();
  await page.check('#rampOn');
  await page.keyboard.press('Space');
  await page.waitForTimeout(4200);
  s = await state(page);
  check('each pass speeds up until the target', near(s.rate, 0.7, 1e-6), fmt(s.rate));
  await page.uncheck('#rampOn');
  await page.keyboard.press('Space');
  await page.keyboard.press('c');
  await page.click('.chip[data-pct="100"]');

  await page.evaluate(() => window.app.engine.seek(19.2));
  await page.keyboard.press('Space');
  await page.waitForTimeout(1500);
  s = await state(page);
  check('playback stops at the end', !s.playing && near(s.pos, s.duration, 0.001), fmt(s.pos));
  await page.keyboard.press('Space');
  await page.waitForTimeout(500);
  s = await state(page);
  check('Space at the end starts over', s.playing && s.pos < 1, fmt(s.pos));
  await page.keyboard.press('Space');

  // ---------------------------------------------------------------------------
  console.log('\n4. Export');
  const outLoop = path.join(TMP, 'export-loop.flac');
  const outAll = path.join(TMP, 'export-all.mp3');
  fs.rmSync(outLoop, { force: true });
  fs.rmSync(outAll, { force: true });
  const answerSaveDialog = (file) =>
    app.evaluate(({ dialog }, f) => {
      dialog.showSaveDialog = async () => ({ canceled: false, filePath: f });
    }, file);

  await page.evaluate(() => {
    const e = window.app.engine;
    e.setLoop(2, 4, true);
    e.setRate(0.5);
    e.setPitch(3);
  });
  await answerSaveDialog(outLoop);
  await page.click('#btnExport');
  await page.check('#exportRangeLoop');
  await page.click('#dlgExport button[value="ok"]');
  await page.waitForFunction(() => /export-loop\.flac/.test(document.getElementById('toast').textContent), null, { timeout: 60000 });
  let a = analyseFile(outLoop);
  check('loop exported at 50% lasts twice as long', near(a.seconds, 4, 0.03), fmt(a.seconds));
  check('exported pitch is +3 semitones', near(a.hz, up3, 2), `${fmt(a.hz)} vs ${fmt(up3)}`);
  check('exported level is sane', a.peak > 0.08 && a.peak < 0.3, fmt(a.peak));

  await page.evaluate(() => {
    const e = window.app.engine;
    e.setRate(1);
    e.setPitch(0);
  });
  await answerSaveDialog(outAll);
  await page.click('#btnExport');
  await page.check('#dlgExport input[value="all"]');
  await page.click('#dlgExport button[value="ok"]');
  await page.waitForFunction(() => /export-all\.mp3/.test(document.getElementById('toast').textContent), null, { timeout: 60000 });
  a = analyseFile(outAll);
  check('whole track exported unprocessed to MP3', near(a.seconds, 20, 0.15) && near(a.hz, 440, 1), `${fmt(a.seconds)} s, ${fmt(a.hz)} Hz`);

  // ---------------------------------------------------------------------------
  console.log('\n5. Settings and session survive a restart');
  await page.evaluate(() => {
    const e = window.app.engine;
    e.setRate(0.8);
    e.setPitch(-2);
    e.setLoop(6, 9, true);
  });
  const langBefore = await page.evaluate(() => document.documentElement.lang);
  await page.click('#btnLang');
  const langAfter = await page.evaluate(() => document.documentElement.lang);
  check('language button switches language', langBefore !== langAfter, `${langBefore} -> ${langAfter}`);
  const themeBefore = await page.evaluate(() => document.documentElement.dataset.theme);
  await page.click('#btnTheme');
  await app.close();

  ({ app, page } = await launch());
  check('starts empty without a file', await page.isVisible('#empty'));
  check('language is remembered', (await page.evaluate(() => document.documentElement.lang)) === langAfter);
  check('theme is remembered', (await page.evaluate(() => document.documentElement.dataset.theme)) !== themeBefore);
  check('recent file is listed', (await page.locator('#recent button').count()) === 1);
  await page.locator('#recent button').first().click();
  await ready(page);
  await page.evaluate(() => window.app.engine.setVolume(0));
  s = await state(page);
  check('speed and pitch restored', near(s.rate, 0.8, 1e-9) && s.semitones === -2, `${s.rate}, ${s.semitones}`);
  check('loop restored', s.loop.on && s.loop.a === 6 && s.loop.b === 9, JSON.stringify(s.loop));
  check('markers and saved loops restored', s.markers.length === 1 && s.markers[0].name === '副歌 chorus' && s.savedLoops === 1, JSON.stringify(s.markers));

  // ---------------------------------------------------------------------------
  console.log('\n6. Formats');
  for (const file of [...fx.formats, fx.video]) {
    const name = path.basename(file);
    const want = file === fx.video ? 3 : 2;
    await page.evaluate((p) => window.app.openFile(p), file);
    try {
      await page.waitForFunction((p) => window.app.doc.ready && window.app.doc.path === p, file, { timeout: 30000 });
      const d = (await state(page)).duration;
      check(`opens ${name}`, near(d, want, 0.2), `${fmt(d)} s`);
    } catch {
      check(`opens ${name}`, false, (await page.textContent('#toast')) || 'timed out');
    }
  }

  console.log('\n7. Errors');
  await page.evaluate((p) => window.app.openFile(p), path.join(ROOT, 'package.json'));
  await page.waitForSelector('#toast.error:not([hidden])', { timeout: 15000 });
  check('a non-media file is refused with a message', await page.isVisible('#empty'), await page.textContent('#toast'));
  await page.evaluate((p) => window.app.openFile(p), path.join(TMP, 'does-not-exist.mp3'));
  await page.waitForFunction(() => /does-not-exist/.test(document.getElementById('toast').textContent), null, { timeout: 15000 });
  check('a missing file is reported', true, await page.textContent('#toast'));
  await page.evaluate((p) => window.app.openFile(p), fx.tone);
  await ready(page);
  check('opening works again after an error', near((await state(page)).duration, 20, 0.2));
} catch (err) {
  failures++;
  console.error('\nABORTED:', err);
  await page.screenshot({ path: path.join(TMP, 'e2e-failure.png') }).catch(() => {});
} finally {
  await app.close().catch(() => {});
}

// =============================================================================
console.log('\n8. Tuning: pure tones rendered through the stretcher');
({ app, page } = await launch());
try {
  const cents = await page.evaluate(async () => {
    const { renderOffline } = await import('./engine.js');
    const sr = 48000;
    const run = async (hz, rate, semitones) => {
      const tone = () => Float32Array.from({ length: sr * 5 }, (_, i) => 0.3 * Math.sin((2 * Math.PI * hz * i) / sr));
      const { buffer, skipFrames, frames } = await renderOffline({ left: tone(), right: tone(), sampleRate: sr, rate, semitones, formant: false });
      const ch = buffer.getChannelData(0);
      const times = []; // interpolated upward zero crossings, away from both ends
      for (let i = skipFrames + sr; i < skipFrames + frames - sr; i++) {
        if (ch[i - 1] < 0 && ch[i] >= 0) times.push(i - 1 - ch[i - 1] / (ch[i] - ch[i - 1]));
      }
      const got = ((times.length - 1) * sr) / (times.at(-1) - times[0]);
      return 1200 * Math.log2(got / (hz * 2 ** (semitones / 12)));
    };
    return {
      slowBass: await run(110, 0.5, 0),
      slowA: await run(440, 0.75, 0),
      fast: await run(220, 1.5, 0),
      shiftUp: await run(440, 1, 3),
      shiftDown: await run(440, 0.5, -5),
    };
  });
  const c = (v) => `${v.toFixed(2)} cents`;
  check('110 Hz at 50% speed stays in tune', Math.abs(cents.slowBass) < 0.5, c(cents.slowBass));
  check('440 Hz at 75% speed stays in tune', Math.abs(cents.slowA) < 0.5, c(cents.slowA));
  check('220 Hz at 150% speed stays in tune', Math.abs(cents.fast) < 0.5, c(cents.fast));
  check('440 Hz up 3 semitones lands within 4 cents', Math.abs(cents.shiftUp) < 4, c(cents.shiftUp));
  check('440 Hz down 5 semitones at 50% lands within 4 cents', Math.abs(cents.shiftDown) < 4, c(cents.shiftDown));
} catch (err) {
  failures++;
  console.error('\nABORTED:', err);
} finally {
  await app.close().catch(() => {});
}

console.log(failures ? `\n${failures} check(s) failed` : '\nAll checks passed');
process.exit(failures ? 1 : 0);
