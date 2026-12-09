'use strict';
// ffmpeg plumbing: probe a media file, decode it to raw PCM, and encode exports.
// PCM everywhere in this app is interleaved stereo float32 little-endian.

const { spawn } = require('node:child_process');
const fs = require('node:fs');
const fsp = require('node:fs/promises');
const path = require('node:path');

const BYTES_PER_FRAME = 8;

function resolveFfmpeg() {
  if (process.env.MUSICTRAINER_FFMPEG) return process.env.MUSICTRAINER_FFMPEG;
  try {
    // Inside a packaged app the binary lives in app.asar.unpacked (see "asarUnpack").
    const bundled = require('ffmpeg-static');
    if (bundled) {
      const p = bundled.replace('app.asar', 'app.asar.unpacked');
      if (fs.existsSync(p)) return p;
    }
  } catch {
    // fall through to PATH
  }
  return 'ffmpeg';
}

const FFMPEG = resolveFfmpeg();

function lastLines(text, n = 3) {
  return text.trim().split(/\r?\n/).slice(-n).join('\n');
}

/**
 * Why a file could not be opened, as a code the UI has wording for
 * (NOT_FOUND, DENIED, NOT_MEDIA) or, failing that, ffmpeg's own reason.
 */
function openFailure(file, text) {
  try {
    fs.accessSync(file, fs.constants.R_OK);
  } catch (err) {
    return err.code === 'ENOENT' ? 'NOT_FOUND' : 'DENIED';
  }
  // e.g. "Error opening input files: Invalid data found when processing input"
  const reason = lastLines(text, 1).replace(/^.*:\s*(?=\S)/, '');
  if (/invalid data found|invalid argument|end of file/i.test(reason)) return 'NOT_MEDIA';
  if (/permission denied/i.test(reason)) return 'DENIED';
  return reason || 'unreadable file';
}

function parseProbe(text) {
  const info = { duration: null, format: null, title: null, artist: null, album: null, audio: [] };

  const input = /Input #0, (.+?), from /.exec(text);
  if (input) info.format = input[1];

  const dur = /Duration: (\d+):(\d\d):(\d\d(?:\.\d+)?)/.exec(text);
  if (dur) info.duration = Number(dur[1]) * 3600 + Number(dur[2]) * 60 + parseFloat(dur[3]);

  // Container-level tags are printed before "Duration:"; some formats (Ogg) only
  // have per-stream tags, so fall back to the whole text.
  const head = dur ? text.slice(0, dur.index) : text;
  const tag = (name) => {
    const re = new RegExp(`^\\s+${name}\\s*:\\s*(.+?)\\s*$`, 'mi');
    const m = re.exec(head) || re.exec(text);
    return m ? m[1] : null;
  };
  info.title = tag('title');
  info.artist = tag('artist') || tag('album_artist');
  info.album = tag('album');

  const streamRe = /Stream #0:(\d+)(?:\[[^\]]*\])?(?:\(([^)]*)\))?: Audio: ([^\r\n]+)/g;
  let m;
  while ((m = streamRe.exec(text))) {
    const desc = m[3];
    const rate = /(\d+) Hz/.exec(desc);
    const layout = /\d+ Hz, ([^,]+)/.exec(desc);
    info.audio.push({
      index: info.audio.length,
      language: m[2] || null,
      codec: desc.split(/[ ,]/)[0],
      sampleRate: rate ? Number(rate[1]) : null,
      channels: layout ? layout[1].trim() : null,
    });
  }
  return info;
}

/** Read container/stream info by running `ffmpeg -i file` and parsing its banner. */
function probe(file) {
  return new Promise((resolve, reject) => {
    const proc = spawn(FFMPEG, ['-hide_banner', '-nostdin', '-i', file], {
      windowsHide: true,
      stdio: ['ignore', 'ignore', 'pipe'],
    });
    let text = '';
    proc.stderr.setEncoding('utf8');
    proc.stderr.on('data', (d) => {
      if (text.length < 1 << 20) text += d;
    });
    proc.on('error', (err) => reject(new Error(`ffmpeg: ${err.message}`)));
    proc.on('close', () => {
      const info = parseProbe(text);
      if (!info.audio.length) {
        reject(new Error(info.format ? 'NO_AUDIO' : openFailure(file, text)));
        return;
      }
      resolve(info);
    });
  });
}

/**
 * Decode `file` to stereo float32 PCM at `sampleRate`.
 * The PCM is written to `tmpPath` (for later random access) and also handed to
 * `onChunk` in frame-aligned blocks of `chunkFrames`.
 */
function startDecode({ file, sampleRate, audioIndex = 0, tmpPath, chunkFrames, onChunk, onDone, onError }) {
  const args = [
    '-hide_banner', '-nostdin', '-v', 'error',
    '-i', file,
    '-map', `0:a:${audioIndex}`, '-vn', '-sn', '-dn',
    '-ac', '2', '-ar', String(sampleRate),
    '-f', 'f32le', '-acodec', 'pcm_f32le', 'pipe:1',
  ];
  const proc = spawn(FFMPEG, args, { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
  const out = fs.createWriteStream(tmpPath);
  const chunkBytes = chunkFrames * BYTES_PER_FRAME;

  let pending = [];
  let pendingBytes = 0;
  let frames = 0;
  let stderr = '';
  let cancelled = false;
  let failed = null;

  const emit = (final) => {
    while (pendingBytes >= chunkBytes || (final && pendingBytes >= BYTES_PER_FRAME)) {
      const all = pending.length === 1 ? pending[0] : Buffer.concat(pending, pendingBytes);
      let take = Math.min(chunkBytes, all.length);
      take -= take % BYTES_PER_FRAME;
      // Copy into an exact-size buffer: IPC serialises the whole backing store of a view.
      const chunk = Uint8Array.prototype.slice.call(all, 0, take);
      const rest = all.subarray(take);
      pending = rest.length ? [rest] : [];
      pendingBytes = rest.length;
      frames += take / BYTES_PER_FRAME;
      onChunk(chunk, frames);
    }
  };

  proc.stdout.on('data', (data) => {
    if (cancelled) return;
    if (!out.write(data)) {
      proc.stdout.pause();
      out.once('drain', () => proc.stdout.resume());
    }
    pending.push(data);
    pendingBytes += data.length;
    emit(false);
  });
  proc.stderr.setEncoding('utf8');
  proc.stderr.on('data', (d) => {
    if (stderr.length < 1 << 16) stderr += d;
  });
  out.on('error', (err) => {
    failed = err;
    proc.kill();
  });
  proc.on('error', (err) => {
    failed = new Error(`ffmpeg: ${err.message}`);
  });
  proc.on('close', (code) => {
    if (cancelled) {
      out.destroy();
      fsp.rm(tmpPath, { force: true }).catch(() => {});
      return;
    }
    if (!failed) emit(true);
    out.end(() => {
      if (failed) onError(failed);
      // A damaged file can fail part-way through; whatever was decoded is still usable.
      else if (frames > 0) onDone({ frames, warning: code !== 0 ? lastLines(stderr) : null });
      else onError(new Error(lastLines(stderr) || `ffmpeg exited with code ${code}`));
    });
  });

  return {
    cancel() {
      cancelled = true;
      proc.kill();
    },
  };
}

/** Read `frameCount` frames starting at `frameStart` from a decoded PCM temp file. */
async function readPcm(tmpPath, frameStart, frameCount) {
  const fh = await fsp.open(tmpPath, 'r');
  try {
    const buf = Buffer.alloc(frameCount * BYTES_PER_FRAME);
    const { bytesRead } = await fh.read(buf, 0, buf.length, frameStart * BYTES_PER_FRAME);
    const usable = bytesRead - (bytesRead % BYTES_PER_FRAME);
    return usable === buf.length ? buf : Uint8Array.prototype.slice.call(buf, 0, usable);
  } finally {
    await fh.close();
  }
}

const ENCODER_ARGS = {
  '.wav': ['-c:a', 'pcm_s16le'],
  '.flac': ['-c:a', 'flac'],
  '.mp3': ['-c:a', 'libmp3lame', '-q:a', '2'],
  '.m4a': ['-c:a', 'aac', '-b:a', '256k'],
  '.ogg': ['-c:a', 'libvorbis', '-q:a', '6'],
  '.opus': ['-c:a', 'libopus', '-b:a', '160k'],
};

/** Encode PCM pushed through `write()` into `outPath`; the format follows the extension. */
function startEncode({ outPath, sampleRate }) {
  const codec = ENCODER_ARGS[path.extname(outPath).toLowerCase()] || [];
  const args = [
    '-hide_banner', '-nostdin', '-v', 'error', '-y',
    '-f', 'f32le', '-ar', String(sampleRate), '-ac', '2', '-i', 'pipe:0',
    ...codec, outPath,
  ];
  const proc = spawn(FFMPEG, args, { windowsHide: true, stdio: ['pipe', 'ignore', 'pipe'] });
  let stderr = '';
  let spawnError = null;
  proc.stderr.setEncoding('utf8');
  proc.stderr.on('data', (d) => {
    if (stderr.length < 1 << 16) stderr += d;
  });
  proc.stdin.on('error', () => {}); // surfaced through the exit code instead
  proc.on('error', (err) => {
    spawnError = err;
  });
  const closed = new Promise((resolve) => proc.on('close', resolve));

  return {
    write(chunk) {
      return new Promise((resolve, reject) => {
        if (proc.exitCode !== null || spawnError) {
          reject(new Error(lastLines(stderr) || 'encoder stopped'));
          return;
        }
        proc.stdin.write(chunk, (err) => (err ? reject(new Error(lastLines(stderr) || err.message)) : resolve()));
      });
    },
    async end() {
      proc.stdin.end();
      const code = await closed;
      if (spawnError) throw new Error(`ffmpeg: ${spawnError.message}`);
      if (code !== 0) throw new Error(lastLines(stderr) || `ffmpeg exited with code ${code}`);
    },
    async abort() {
      proc.kill();
      await closed;
      await fsp.rm(outPath, { force: true }).catch(() => {});
    },
  };
}

module.exports = { FFMPEG, BYTES_PER_FRAME, parseProbe, probe, startDecode, readPcm, startEncode };
