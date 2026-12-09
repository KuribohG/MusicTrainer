// Application shell: file loading, controls, shortcuts, sessions and export.

import { Engine, renderOffline, channelGains, clamp, MIN_LOOP_SECONDS } from './engine.js';
import { Peaks } from './peaks.js';
import { WaveView } from './waveform.js';
import { PianoSpectrum } from './spectrum.js';
import { t, setLang, getLang, formatTime } from './i18n.js';
import { settings, saveSettings, addRecent, removeRecent, loadSession, saveSession } from './store.js';

const mt = window.mt;
const $ = (id) => document.getElementById(id);

const SPEED_PRESETS = [50, 60, 70, 80, 90, 100];
const MAX_SAVED_LOOPS = 9;
/** Longest stretch (input or output) rendered in memory for an export. */
const MAX_RENDER_SECONDS = 30 * 60;

const engine = new Engine();
/** @type {WaveView} */ let wave;
/** @type {PianoSpectrum} */ let spectrum;

const doc = { path: null, mediaId: null, title: '', frames: 0, ready: false, markers: [], savedLoops: [] };
let loadToken = 0;
const mediaHandlers = new Map();
let saveTimer = 0;

// ---- small helpers ----------------------------------------------------------

let paletteCache = null;
function palette() {
  if (!paletteCache) {
    const cs = getComputedStyle(document.documentElement);
    const v = (name) => cs.getPropertyValue(name).trim();
    paletteCache = {
      sheet: v('--sheet'),
      deck: v('--deck'),
      ink: v('--ink'),
      inkSoft: v('--ink-soft'),
      graphite: v('--graphite'),
      faint: v('--faint'),
      rule: v('--rule'),
      highlighterFill: v('--highlighter-fill'),
      highlighterEdge: v('--highlighter-edge'),
      red: v('--red'),
      blue: v('--blue'),
      keyWhite: v('--key-white'),
      keyBlack: v('--key-black'),
      keyEdge: v('--key-edge'),
      keyLabel: v('--key-label'),
      wave: v('--wave'),
      waveDim: v('--wave-dim'),
      fontScore: v('--font-score'),
      fontUi: v('--font-ui').replace(/\s+/g, ' '),
    };
  }
  return paletteCache;
}

function redrawCanvases() {
  paletteCache = null;
  wave?.invalidate();
  spectrum?.invalidate();
}

const signed = (n) => (n > 0 ? `+${n}` : n < 0 ? `−${-n}` : '0');
const loopUsable = () => engine.loop.b - engine.loop.a >= MIN_LOOP_SECONDS;
const speedPercent = () => Math.round(engine.rate * 100);

function pitchParts() {
  const st = Math.round(engine.semitones);
  return { st, cents: Math.round((engine.semitones - st) * 100) };
}

function pitchText() {
  const { st, cents } = pitchParts();
  return cents ? `${signed(st)} ${signed(cents)}¢` : signed(st);
}

/** View interleaved PCM bytes as floats (copying only if misaligned). */
function floatsOf(u8) {
  return u8.byteOffset % 4 === 0
    ? new Float32Array(u8.buffer, u8.byteOffset, u8.byteLength >> 2)
    : new Float32Array(u8.slice().buffer);
}

let toastTimer = 0;
function toast(text, { error = false, action = null, sticky = false } = {}) {
  const el = $('toast');
  clearTimeout(toastTimer);
  el.replaceChildren(document.createTextNode(text));
  if (action) {
    const b = document.createElement('button');
    b.textContent = action.label;
    b.addEventListener('click', action.run);
    el.append(b);
  }
  el.classList.toggle('error', error);
  el.hidden = false;
  if (!sticky) toastTimer = setTimeout(hideToast, error || action ? 8000 : 3600);
}
function hideToast() {
  clearTimeout(toastTimer);
  $('toast').hidden = true;
}

function showMenu(x, y, items) {
  const el = $('menu');
  el.replaceChildren(
    ...items.map(({ label, run }) => {
      const b = document.createElement('button');
      b.textContent = label;
      b.setAttribute('role', 'menuitem');
      b.addEventListener('click', () => {
        hideMenu();
        run();
      });
      return b;
    }),
  );
  el.hidden = false;
  const r = el.getBoundingClientRect();
  el.style.left = `${Math.max(4, Math.min(x, innerWidth - r.width - 6))}px`;
  el.style.top = `${Math.max(4, Math.min(y, innerHeight - r.height - 6))}px`;
}
function hideMenu() {
  $('menu').hidden = true;
}

function promptText(title, value) {
  const dlg = $('dlgPrompt');
  const input = $('promptInput');
  $('promptTitle').textContent = title;
  input.value = value;
  dlg.returnValue = '';
  dlg.showModal();
  input.select();
  return new Promise((resolve) => {
    dlg.addEventListener('close', () => resolve(dlg.returnValue === 'ok' ? input.value.trim() : null), { once: true });
  });
}

// ---- loading a file ---------------------------------------------------------

function setLoading(progress, name = '') {
  const el = $('loading');
  if (progress === false) {
    el.hidden = true;
    return;
  }
  el.hidden = false;
  $('loadingText').textContent = `${t('decoding')} ${name}`;
  const bar = $('loadingBar');
  if (progress === null) bar.removeAttribute('value');
  else bar.value = progress;
}

function setTrack(title, meta) {
  $('trackTitle').textContent = title;
  $('trackMeta').textContent = meta;
  document.title = title ? `${title} — MusicTrainer` : 'MusicTrainer';
}

function resetDoc() {
  Object.assign(doc, { path: null, mediaId: null, title: '', frames: 0, ready: false, markers: [], savedLoops: [] });
}

async function openFile(path) {
  if (!path) return;
  persistSession();
  const token = ++loadToken;
  engine.pause();
  if (doc.mediaId) {
    mediaHandlers.delete(doc.mediaId);
    mt.mediaClose(doc.mediaId);
  }
  const id = crypto.randomUUID();
  const fileName = path.split(/[\\/]/).pop();
  resetDoc();
  Object.assign(doc, { path, mediaId: id, title: fileName });
  hideToast();
  $('empty').hidden = true;
  $('zoomBar').hidden = false;
  setLoading(null, fileName);
  setTrack(fileName, '');
  updateAll();

  await engine.reset();
  if (token !== loadToken) return;

  const sr = engine.sampleRate;
  const peaks = new Peaks();
  let left = new Float32Array(0);
  let right = new Float32Array(0);
  let frames = 0;
  let expected = 0; // total frames according to the container, 0 = unknown
  const grow = (old, size) => {
    const next = new Float32Array(size);
    next.set(old.subarray(0, frames));
    return next;
  };
  wave.fit = true;
  wave.markers = doc.markers;
  wave.setData({ peaks, duration: 0, sampleRate: sr });
  spectrum.clear();

  const finished = new Promise((resolve, reject) => {
    mediaHandlers.set(id, (msg) => {
      if (msg.type === 'chunk') {
        const f = floatsOf(msg.data);
        const n = f.length >> 1;
        if (frames + n > left.length) {
          const size = Math.max(frames + n, expected, Math.ceil(left.length * 1.5));
          try {
            left = grow(left, size);
            right = grow(right, size);
          } catch {
            reject(new Error('TOO_LONG')); // the whole track has to fit in memory
            return;
          }
        }
        const l = left.subarray(frames, frames + n);
        const r = right.subarray(frames, frames + n);
        for (let i = 0, j = 0; i < n; i++, j += 2) {
          l[i] = f[j];
          r[i] = f[j + 1];
        }
        peaks.append(l, r);
        frames += n;
        wave.setData({ peaks, duration: Math.max(expected, frames) / sr, sampleRate: sr });
        setLoading(expected ? Math.min(0.99, frames / expected) : null, fileName);
      } else if (msg.type === 'done') {
        resolve(msg);
      } else {
        reject(new Error(msg.message));
      }
    });
  });
  finished.catch(() => {}); // reported through the await below

  try {
    const info = await mt.mediaOpen({ id, path, sampleRate: sr });
    if (token !== loadToken) return;
    if (info.duration) expected = Math.ceil((info.duration + 0.25) * sr);
    doc.title = info.title || fileName.replace(/\.[^.]+$/, '');
    setTrack(doc.title, info.artist || '');

    const done = await finished;
    if (token !== loadToken) return;
    mediaHandlers.delete(id);
    doc.frames = frames;
    // One buffer per channel, moved (not copied) to the audio thread.
    await engine.setSource(left.subarray(0, frames), right.subarray(0, frames));
    if (token !== loadToken) return;

    wave.setData({ peaks, duration: engine.duration, sampleRate: sr });
    doc.ready = true;
    restoreSession(path);
    addRecent(path, doc.title);
    setLoading(false);
    updateAll();
    if (done.warning) toast(t('warnPartial', { t: formatTime(engine.duration, 0) }), { error: true });
  } catch (err) {
    if (token === loadToken) failOpen(path, err);
  }
}

function failOpen(path, err) {
  const raw = String(err?.message || err).replace(/^Error invoking remote method '[^']+': (Error: )?/, '');
  if (doc.mediaId) {
    mediaHandlers.delete(doc.mediaId);
    mt.mediaClose(doc.mediaId);
  }
  resetDoc();
  removeRecent(path);
  setLoading(false);
  setTrack('', '');
  wave.markers = doc.markers;
  wave.setData({ peaks: null, duration: 0, sampleRate: engine.sampleRate });
  $('empty').hidden = false;
  $('zoomBar').hidden = true;
  updateAll();
  const known = { NO_AUDIO: 'errNoAudio', NOT_FOUND: 'errMissing', NOT_MEDIA: 'errNotMedia', DENIED: 'errDenied', TOO_LONG: 'errTooLong' }[raw];
  const name = String(path).split(/[\\/]/).pop();
  toast(known ? t(known, { name }) : t('errOpen', { name, msg: raw }), { error: true });
}

async function chooseFile() {
  const path = await mt.openDialog();
  if (path) openFile(path);
}

// ---- per-file session -------------------------------------------------------

function restoreSession(path) {
  const s = loadSession(path) || {};
  const dur = engine.duration;
  engine.setRate(s.rate ?? 1);
  engine.setPitch(s.semitones ?? 0);
  engine.setFormant(!!s.formant);
  doc.markers = (s.markers || [])
    .filter((m) => m && m.t >= 0 && m.t <= dur)
    .map((m, i) => ({ t: m.t, name: String(m.name ?? i + 1) }));
  doc.savedLoops = (s.savedLoops || []).filter((l) => l && l.b > l.a && l.b <= dur + 0.01).slice(0, MAX_SAVED_LOOPS);
  wave.markers = doc.markers;
  if (s.loop && s.loop.b > s.loop.a) engine.setLoop(s.loop.a, s.loop.b, !!s.loop.on);
  if (s.position > 0 && s.position < dur - 1) engine.seek(s.position);
  if (s.view) wave.setView(s.view.pxPerSec, s.view.scroll);
  else wave.zoomFit();
}

function persistSession() {
  clearTimeout(saveTimer);
  if (!doc.ready || !doc.path) return;
  saveSession(doc.path, {
    rate: engine.rate,
    semitones: engine.semitones,
    formant: engine.formant,
    loop: engine.loop,
    markers: doc.markers.map(({ t: time, name }) => ({ t: time, name })),
    savedLoops: doc.savedLoops,
    position: engine.position,
    view: wave.fit ? null : { pxPerSec: wave.pxPerSec, scroll: wave.scroll },
  });
}

function scheduleSave() {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(persistSession, 600);
}

// ---- actions ----------------------------------------------------------------

function setSpeed(percent) {
  engine.setRate(clamp(Math.round(percent), 20, 200) / 100);
}

function setPitch(st, cents) {
  engine.setPitch(clamp(st, -12, 12) + clamp(cents, -50, 50) / 100);
}

function seekTo(time) {
  if (!doc.ready) return;
  engine.seek(time);
  wave.reveal(clamp(time, 0, engine.duration));
}

function setLoopStart(time = engine.position) {
  if (!doc.ready) return;
  // keep B if it is still ahead of the new A; otherwise wait for B
  engine.setLoop(time, engine.loop.b > time + MIN_LOOP_SECONDS ? engine.loop.b : time, true);
}

function setLoopEnd(time = engine.position) {
  if (!doc.ready) return;
  engine.setLoop(engine.loop.a, time, true);
}

function toggleLoop() {
  if (!doc.ready) return;
  if (!loopUsable()) {
    toast(t('needLoop'));
    return;
  }
  engine.setLoop(engine.loop.a, engine.loop.b, !engine.loop.on);
}

function clearLoop() {
  engine.setLoop(0, 0, false);
}

/** Apply a region as the active loop and bring it into view. */
function applyLoop(a, b) {
  engine.setLoop(a, b, true);
  if (!engine.playing) engine.seek(a);
  wave.reveal(a);
}

function saveLoop() {
  if (!doc.ready) return;
  if (!loopUsable()) {
    toast(t('needLoop'));
    return;
  }
  const { a, b } = engine.loop;
  let index = doc.savedLoops.findIndex((l) => Math.abs(l.a - a) < 1e-3 && Math.abs(l.b - b) < 1e-3);
  if (index < 0) {
    if (doc.savedLoops.length >= MAX_SAVED_LOOPS) doc.savedLoops.shift();
    doc.savedLoops.push({ a, b });
    index = doc.savedLoops.length - 1;
  }
  updateLoop();
  scheduleSave();
  toast(t('loopSaved', { n: index + 1 }));
}

function recallLoop(index) {
  const l = doc.savedLoops[index];
  if (doc.ready && l) applyLoop(l.a, l.b);
}

function markersChanged() {
  doc.markers.sort((m, n) => m.t - n.t);
  wave.invalidate();
  scheduleSave();
}

function addMarker(time = engine.position) {
  if (!doc.ready) return;
  const used = new Set(doc.markers.map((m) => m.name));
  let n = doc.markers.length + 1;
  while (used.has(String(n))) n++;
  doc.markers.push({ t: time, name: String(n) });
  markersChanged();
}

async function renameMarker(marker) {
  const name = await promptText(t('markerName'), marker.name);
  if (!name) return;
  marker.name = name;
  markersChanged();
}

function deleteMarker(marker) {
  const i = doc.markers.indexOf(marker);
  if (i >= 0) doc.markers.splice(i, 1);
  markersChanged();
}

function jumpMarker(direction) {
  if (!doc.ready) return;
  const pos = engine.position;
  const times = doc.markers.map((m) => m.t);
  if (direction < 0) {
    // while playing, a second press shortly after landing goes one further back
    const slack = engine.playing ? 0.5 * engine.rate : 0.01;
    seekTo(times.filter((x) => x < pos - slack).pop() ?? 0);
  } else {
    const next = times.find((x) => x > pos + 0.01);
    if (next !== undefined) seekTo(next);
  }
}

function zoomAnchor() {
  const x = (engine.position - wave.scroll) * wave.pxPerSec;
  return x >= 0 && x <= wave.width ? x : wave.width / 2;
}

function zoomToLoop() {
  if (loopUsable()) wave.zoomRange(engine.loop.a, engine.loop.b);
  else wave.zoomFit();
}

// ---- export -----------------------------------------------------------------

function showExport() {
  if (!doc.ready) return;
  const dlg = $('dlgExport');
  const usable = loopUsable();
  $('exportSummary').textContent = t('exportSummary', { speed: speedPercent(), pitch: pitchText() });
  $('exportLoopLabel').textContent = usable
    ? t('exportLoop', { a: formatTime(engine.loop.a, 1), b: formatTime(engine.loop.b, 1) })
    : t('exportNoLoop');
  $('exportRangeLoop').disabled = !usable;
  if (!usable) dlg.querySelector('input[value="all"]').checked = true;
  dlg.returnValue = '';
  dlg.showModal();
  dlg.addEventListener(
    'close',
    () => {
      if (dlg.returnValue === 'ok') runExport(dlg.querySelector('input[name="exportRange"]:checked').value);
    },
    { once: true },
  );
}

async function runExport(range) {
  const sr = engine.sampleRate;
  const rate = engine.rate;
  const semitones = engine.semitones;
  const gains = channelGains(engine.channelMode);
  const direct = rate === 1 && semitones === 0;
  const first = range === 'loop' ? Math.round(engine.loop.a * sr) : 0;
  const last = range === 'loop' ? Math.min(doc.frames, Math.round(engine.loop.b * sr)) : doc.frames;
  const count = last - first;
  if (count <= 0) return;
  if (!direct && Math.max(count, count / rate) > MAX_RENDER_SECONDS * sr) {
    toast(t('exportTooLong'), { error: true });
    return;
  }

  const safeTitle = doc.title.replace(/[\\/:*?"<>|]/g, '_');
  const tag = direct ? '' : ` (${speedPercent()}%${semitones ? `, ${pitchText()}` : ''})`;
  const outPath = await mt.saveDialog(`${safeTitle}${tag}.wav`);
  if (!outPath) return;

  const mediaId = doc.mediaId;
  const progress = (p) => toast(t('exporting', { pct: Math.round(p * 100) }), { sticky: true });
  const READ = 1 << 20;
  /** Read source frames [from, from+n) as planar arrays. */
  const readPlanar = async (from, n, left, right, offset) => {
    const f = floatsOf(await mt.mediaRead(mediaId, from, n));
    const got = f.length >> 1;
    for (let i = 0, j = 0; i < got; i++, j += 2) {
      left[offset + i] = f[j];
      right[offset + i] = f[j + 1];
    }
  };
  const interleave = (left, right, from, n, mix) => {
    const out = new Float32Array(n * 2);
    for (let i = 0, j = 0; i < n; i++, j += 2) {
      const l = left[from + i];
      const r = right[from + i];
      out[j] = mix ? clamp(l * mix[0] + r * mix[2], -1, 1) : clamp(l, -1, 1);
      out[j + 1] = mix ? clamp(l * mix[1] + r * mix[3], -1, 1) : clamp(r, -1, 1);
    }
    return new Uint8Array(out.buffer);
  };

  let exportId = null;
  try {
    progress(0);
    if (direct) {
      // Nothing to process: copy the source through, a block at a time.
      exportId = await mt.exportBegin({ path: outPath, sampleRate: sr });
      const left = new Float32Array(READ);
      const right = new Float32Array(READ);
      for (let done = 0; done < count; done += READ) {
        const n = Math.min(READ, count - done);
        await readPlanar(first + done, n, left, right, 0);
        await mt.exportWrite(exportId, interleave(left, right, 0, n, gains));
        progress((done + n) / count);
      }
    } else {
      const left = new Float32Array(count);
      const right = new Float32Array(count);
      for (let done = 0; done < count; done += READ) {
        const n = Math.min(READ, count - done);
        await readPlanar(first + done, n, left, right, done);
        progress((0.2 * (done + n)) / count);
      }
      const res = await renderOffline({ left, right, sampleRate: sr, rate, semitones, formant: engine.formant, gains });
      progress(0.6);
      const outL = res.buffer.getChannelData(0);
      const outR = res.buffer.getChannelData(1);
      exportId = await mt.exportBegin({ path: outPath, sampleRate: sr });
      const BLOCK = 1 << 18;
      for (let done = 0; done < res.frames; done += BLOCK) {
        const n = Math.min(BLOCK, res.frames - done);
        await mt.exportWrite(exportId, interleave(outL, outR, res.skipFrames + done, n, null));
        progress(0.6 + (0.4 * (done + n)) / res.frames);
      }
    }
    await mt.exportEnd(exportId);
    toast(t('exported', { name: outPath.split(/[\\/]/).pop() }), {
      action: { label: t('reveal'), run: () => mt.revealFile(outPath) },
    });
  } catch (err) {
    if (exportId !== null) await mt.exportAbort(exportId).catch(() => {});
    const msg = String(err?.message || err).replace(/^Error invoking remote method '[^']+': (Error: )?/, '');
    toast(t('exportFailed', { msg }), { error: true });
  }
}

// ---- keeping the controls in step with the state ----------------------------

let clockText = '';
function setClock(seconds) {
  const text = formatTime(seconds, 2);
  if (text === clockText) return;
  clockText = text;
  const el = $('clockNow');
  while (el.childElementCount < text.length) el.append(document.createElement('span'));
  while (el.childElementCount > text.length) el.lastElementChild.remove();
  for (let i = 0; i < text.length; i++) {
    const span = el.children[i];
    const ch = text[i];
    if (span.textContent !== ch) span.textContent = ch;
    span.className = ch === ':' || ch === '.' ? 'sep' : '';
  }
}

function updateTransport() {
  const ready = doc.ready;
  $('btnPlay').classList.toggle('playing', engine.playing);
  for (const id of ['btnPlay', 'btnReplay', 'btnMarker', 'btnSetA', 'btnSetB', 'btnExport']) $(id).disabled = !ready;
  $('clockTotal').textContent = formatTime(engine.duration, 0);
}

function updateParams() {
  const pct = speedPercent();
  $('speedValue').textContent = pct;
  $('speedSlider').value = pct;
  for (const chip of $('speedPresets').children) chip.classList.toggle('current', Number(chip.dataset.pct) === pct);
  const { st, cents } = pitchParts();
  $('pitchValue').textContent = signed(st);
  $('centsSlider').value = cents;
  $('centsValue').textContent = signed(cents);
  $('formant').checked = engine.formant;
  $('volume').value = Math.round(engine.volume * 100);
  $('volumeValue').textContent = Math.round(engine.volume * 100);
  $('channelMode').value = engine.channelMode;
}

function updateLoop() {
  const { a, b, on } = engine.loop;
  const usable = loopUsable();
  const any = usable || on;
  $('loopA').textContent = any ? formatTime(a, 2) : '–';
  $('loopB').textContent = usable ? formatTime(b, 2) : '–';
  const toggle = $('btnLoopToggle');
  toggle.setAttribute('aria-pressed', String(usable && on));
  toggle.disabled = !doc.ready || !usable;
  $('btnLoopClear').disabled = !doc.ready || !any;
  $('btnLoopSave').disabled = !doc.ready || !usable;

  $('savedLoops').replaceChildren(
    ...doc.savedLoops.map((l, i) => {
      const chip = document.createElement('span');
      chip.className = 'chip';
      if (usable && Math.abs(l.a - a) < 1e-3 && Math.abs(l.b - b) < 1e-3) chip.classList.add('current');
      const main = document.createElement('button');
      main.className = 'chip-main';
      const index = document.createElement('span');
      index.className = 'index';
      index.textContent = i + 1;
      main.append(index, `${formatTime(l.a, 1)}–${formatTime(l.b, 1)}`);
      main.addEventListener('click', () => recallLoop(i));
      const remove = document.createElement('button');
      remove.className = 'remove';
      remove.textContent = '×';
      remove.title = t('delete');
      remove.addEventListener('click', () => {
        doc.savedLoops.splice(i, 1);
        updateLoop();
        scheduleSave();
      });
      chip.append(main, remove);
      return chip;
    }),
  );

  if (wave) {
    wave.loop = engine.loop;
    wave.invalidate();
  }
}

function renderRecent() {
  const box = $('recent');
  const items = settings.recent.slice(0, 6);
  box.hidden = !items.length;
  box.replaceChildren(
    box.firstElementChild,
    ...items.map(({ path, title }) => {
      const b = document.createElement('button');
      b.textContent = title || path;
      b.title = path;
      b.addEventListener('click', () => openFile(path));
      return b;
    }),
  );
}

function renderHelp() {
  $('helpKeys').replaceChildren(
    ...t('keys').flatMap(([keys, what]) => {
      const dt = document.createElement('dt');
      dt.textContent = keys;
      const dd = document.createElement('dd');
      dd.textContent = what;
      return [dt, dd];
    }),
  );
}

function updateAll() {
  updateTransport();
  updateParams();
  updateLoop();
  renderRecent();
}

function applyTheme(theme) {
  document.documentElement.dataset.theme = theme;
  redrawCanvases();
}

function applyLanguage(lang) {
  setLang(lang);
  $('btnLang').textContent = t('langButton');
  mt.setLanguage(getLang());
  renderHelp();
  updateAll();
}

// ---- wiring -----------------------------------------------------------------

function bindControls() {
  $('btnOpen').addEventListener('click', chooseFile);
  $('btnOpenEmpty').addEventListener('click', chooseFile);
  $('btnExport').addEventListener('click', showExport);
  $('btnHelp').addEventListener('click', () => $('dlgHelp').showModal());
  $('btnTheme').addEventListener('click', () => {
    settings.theme = document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark';
    saveSettings();
    applyTheme(settings.theme);
  });
  $('btnLang').addEventListener('click', () => {
    settings.lang = getLang() === 'zh' ? 'en' : 'zh';
    saveSettings();
    applyLanguage(settings.lang);
  });

  $('btnPlay').addEventListener('click', () => engine.toggle());
  $('btnReplay').addEventListener('click', () => engine.replay());
  $('btnMarker').addEventListener('click', () => addMarker());

  for (const pct of SPEED_PRESETS) {
    const chip = document.createElement('button');
    chip.className = 'chip';
    chip.dataset.pct = pct;
    chip.textContent = pct;
    chip.addEventListener('click', () => setSpeed(pct));
    $('speedPresets').append(chip);
  }
  $('speedSlider').addEventListener('input', (e) => setSpeed(Number(e.target.value)));
  $('btnSpeedDown').addEventListener('click', () => setSpeed(speedPercent() - 5));
  $('btnSpeedUp').addEventListener('click', () => setSpeed(speedPercent() + 5));
  $('speedReadout').addEventListener('dblclick', () => setSpeed(100));

  $('btnPitchDown').addEventListener('click', () => setPitch(pitchParts().st - 1, pitchParts().cents));
  $('btnPitchUp').addEventListener('click', () => setPitch(pitchParts().st + 1, pitchParts().cents));
  $('centsSlider').addEventListener('input', (e) => setPitch(pitchParts().st, Number(e.target.value)));
  $('pitchReadout').addEventListener('dblclick', () => setPitch(0, 0));
  $('formant').addEventListener('change', (e) => engine.setFormant(e.target.checked));

  $('btnSetA').addEventListener('click', () => setLoopStart());
  $('btnSetB').addEventListener('click', () => setLoopEnd());
  $('btnLoopToggle').addEventListener('click', toggleLoop);
  $('btnLoopClear').addEventListener('click', clearLoop);
  $('btnLoopSave').addEventListener('click', saveLoop);

  const ramp = settings.ramp;
  $('rampOn').checked = ramp.on;
  $('rampStep').value = ramp.step;
  $('rampTarget').value = ramp.target;
  const readRamp = () => {
    ramp.on = $('rampOn').checked;
    ramp.step = clamp(Number($('rampStep').value) || 5, 1, 50);
    ramp.target = clamp(Number($('rampTarget').value) || 100, 20, 200);
    saveSettings();
  };
  for (const id of ['rampOn', 'rampStep', 'rampTarget']) $(id).addEventListener('change', readRamp);
  for (const id of ['rampStep', 'rampTarget']) {
    $(id).addEventListener('keydown', (e) => {
      if (e.key === 'Enter' || e.key === 'Escape') e.target.blur();
    });
  }

  $('volume').addEventListener('input', (e) => {
    engine.setVolume(Number(e.target.value) / 100);
    settings.volume = engine.volume;
    saveSettings();
  });
  $('channelMode').addEventListener('change', (e) => {
    engine.setChannelMode(e.target.value);
    settings.channelMode = engine.channelMode;
    saveSettings();
    e.target.blur();
  });

  $('btnZoomOut').addEventListener('click', () => wave.zoomBy(1 / 1.6, zoomAnchor()));
  $('btnZoomIn').addEventListener('click', () => wave.zoomBy(1.6, zoomAnchor()));
  $('btnZoomFit').addEventListener('click', () => wave.zoomFit());
  $('btnZoomLoop').addEventListener('click', zoomToLoop);

  for (const cancel of document.querySelectorAll('dialog button[value="cancel"]')) {
    cancel.type = 'button';
    cancel.addEventListener('click', () => cancel.closest('dialog').close('cancel'));
  }

  // After a mouse click, hand the keyboard back to the shortcuts.
  document.addEventListener('pointerup', () => {
    const el = document.activeElement;
    if (el?.matches('button, input[type="range"], input[type="checkbox"]') && !el.closest('dialog')) el.blur();
  });
  document.addEventListener(
    'pointerdown',
    (e) => {
      if (!$('menu').hidden && !$('menu').contains(e.target)) hideMenu();
    },
    true,
  );
  window.addEventListener('blur', hideMenu);
  window.addEventListener('beforeunload', persistSession);

  // drag a file anywhere onto the window
  window.addEventListener('dragover', (e) => {
    e.preventDefault();
    e.dataTransfer.dropEffect = 'copy';
    document.body.classList.add('dragover');
  });
  window.addEventListener('dragleave', (e) => {
    if (!e.relatedTarget) document.body.classList.remove('dragover');
  });
  window.addEventListener('drop', (e) => {
    e.preventDefault();
    document.body.classList.remove('dragover');
    const file = e.dataTransfer.files[0];
    if (file) openFile(mt.pathForFile(file));
  });
}

function bindEngine() {
  engine.addEventListener('state', () => {
    updateTransport();
    if (engine.playing) wave.follow = true;
    else scheduleSave();
  });
  engine.addEventListener('params', () => {
    updateParams();
    scheduleSave();
  });
  engine.addEventListener('loop', () => {
    updateLoop();
    scheduleSave();
  });
  engine.addEventListener('seek', () => {
    wave.follow = true;
    // a frozen spectrum belongs to the place playback stopped at
    if (!engine.playing) spectrum.clear();
    scheduleSave();
  });
  engine.addEventListener('looped', () => {
    const { on, step, target } = settings.ramp;
    if (on && engine.rate < target / 100 - 1e-6) engine.setRate(Math.min(target / 100, engine.rate + step / 100));
  });
}

function bindKeyboard() {
  document.addEventListener('keydown', (e) => {
    if (document.querySelector('dialog[open]')) return;
    if (!$('menu').hidden) {
      if (e.key === 'Escape') hideMenu();
      return;
    }
    if (e.altKey) return;
    const el = document.activeElement;
    const tag = el?.tagName;
    const kind = tag === 'INPUT' ? el.type : '';
    if (tag === 'SELECT' || tag === 'TEXTAREA' || kind === 'number' || kind === 'text') return;
    // A control reached with Tab keeps its own keys.
    const ownsKey =
      ((tag === 'BUTTON' || kind === 'checkbox') && (e.key === ' ' || e.key === 'Enter')) ||
      (kind === 'range' && e.key.startsWith('Arrow'));
    if (ownsKey) return;

    const mod = e.ctrlKey || e.metaKey;
    const key = e.key.length === 1 ? e.key.toLowerCase() : e.key;
    let handled = true;
    if (mod) {
      if (key === '=' || key === '+') wave.zoomBy(1.6, zoomAnchor());
      else if (key === '-') wave.zoomBy(1 / 1.6, zoomAnchor());
      else if (key === '0') wave.zoomFit();
      else if (key === 'ArrowLeft') jumpMarker(-1);
      else if (key === 'ArrowRight') jumpMarker(1);
      else handled = false;
    } else if (key === ' ') engine.toggle();
    else if (key === 'Enter') engine.replay();
    else if (key === 'Home') seekTo(0);
    else if (key === 'ArrowLeft') seekTo(engine.position - (e.shiftKey ? 10 : 2));
    else if (key === 'ArrowRight') seekTo(engine.position + (e.shiftKey ? 10 : 2));
    else if (key === 'ArrowUp') setSpeed(speedPercent() + (e.shiftKey ? 1 : 5));
    else if (key === 'ArrowDown') setSpeed(speedPercent() - (e.shiftKey ? 1 : 5));
    else if (key === '=' || key === '+') setPitch(pitchParts().st + 1, pitchParts().cents);
    else if (key === '-' || key === '_') setPitch(pitchParts().st - 1, pitchParts().cents);
    else if (key === 'a') setLoopStart();
    else if (key === 'b') setLoopEnd();
    else if (key === 'l') toggleLoop();
    else if (key === 'c') clearLoop();
    else if (key === 's') saveLoop();
    else if (key === 'm') addMarker();
    else if (key === 'z') zoomToLoop();
    else if (key >= '1' && key <= '9') recallLoop(Number(key) - 1);
    else handled = false;
    if (handled) e.preventDefault();
  });
}

function onContextMenu({ clientX, clientY, time, marker }) {
  const items = marker
    ? [
        { label: t('rename'), run: () => renameMarker(marker) },
        { label: t('delete'), run: () => deleteMarker(marker) },
      ]
    : [
        { label: t('addMarkerHere'), run: () => addMarker(time) },
        { label: t('setAHere'), run: () => setLoopStart(time) },
        { label: t('setBHere'), run: () => setLoopEnd(time) },
      ];
  showMenu(clientX, clientY, items);
}

function frame() {
  const pos = engine.position;
  wave.cue = engine.cue;
  wave.frame(pos, engine.playing);
  spectrum.frame(engine.playing);
  setClock(pos);
  requestAnimationFrame(frame);
}

async function main() {
  const boot = await mt.appReady();
  applyTheme(settings.theme ?? (matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light'));
  setLang(settings.lang ?? (boot.locale.toLowerCase().startsWith('zh') ? 'zh' : 'en'));

  await engine.init();
  engine.setVolume(settings.volume);
  engine.setChannelMode(settings.channelMode);

  wave = new WaveView({
    base: $('waveBase'),
    overlay: $('waveOverlay'),
    overview: $('overview'),
    palette,
    on: {
      seek: (time) => engine.seek(time),
      loop: (a, b, on) => {
        engine.setLoop(a, b, on);
        if (!engine.playing) engine.seek(a);
      },
      markersChanged,
      markerRename: renameMarker,
      contextMenu: onContextMenu,
      viewChanged: scheduleSave,
    },
  });
  spectrum = new PianoSpectrum({
    canvas: $('piano'),
    analyser: engine.analyser,
    sampleRate: engine.sampleRate,
    palette,
    onNote: (midi) => engine.playNote(midi),
  });

  bindControls();
  bindEngine();
  bindKeyboard();
  applyLanguage(getLang());
  setClock(0);

  mt.onMedia((msg) => mediaHandlers.get(msg.id)?.(msg));
  mt.onCommand((command, arg) => {
    if (command === 'open') chooseFile();
    else if (command === 'open-file') openFile(arg);
    else if (command === 'export') showExport();
    else if (command === 'help') $('dlgHelp').showModal();
  });

  // Canvas text needs the score face before the first paint.
  document.fonts.load("13px 'Old Standard'").then(redrawCanvases, () => {});
  requestAnimationFrame(frame);

  // Handles for the automated tests.
  window.app = { engine, wave, spectrum, doc, openFile, runExport, settings };

  if (boot.openFile) openFile(boot.openFile);
}

main().catch((err) => {
  console.error(err);
  toast(String(err?.message || err), { error: true, sticky: true });
});
