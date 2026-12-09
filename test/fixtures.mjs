// Generates the audio files used by the automated tests into test/tmp/.
import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const TMP = path.join(ROOT, 'test', 'tmp');
export const ffmpeg = process.env.MUSICTRAINER_FFMPEG || require('ffmpeg-static');

function run(args) {
  const r = spawnSync(ffmpeg, ['-hide_banner', '-v', 'error', '-y', ...args], { encoding: 'utf8' });
  if (r.status !== 0) throw new Error(`ffmpeg ${args.join(' ')}\n${r.stderr}`);
}

/** 16-bit stereo WAV: silence with short 2 kHz bursts at the given times. */
function writeClickWav(file, { seconds, clicks, sampleRate = 48000 }) {
  const frames = seconds * sampleRate;
  const data = Buffer.alloc(frames * 4);
  for (const t of clicks) {
    const start = Math.round(t * sampleRate);
    for (let i = 0; i < 96; i++) {
      const v = Math.round(Math.sin((2 * Math.PI * 2000 * i) / sampleRate) * 26000 * (1 - i / 96));
      data.writeInt16LE(v, (start + i) * 4);
      data.writeInt16LE(v, (start + i) * 4 + 2);
    }
  }
  const header = Buffer.alloc(44);
  header.write('RIFF', 0);
  header.writeUInt32LE(36 + data.length, 4);
  header.write('WAVEfmt ', 8);
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20);
  header.writeUInt16LE(2, 22);
  header.writeUInt32LE(sampleRate, 24);
  header.writeUInt32LE(sampleRate * 4, 28);
  header.writeUInt16LE(4, 32);
  header.writeUInt16LE(16, 34);
  header.write('data', 36);
  header.writeUInt32LE(data.length, 40);
  fs.writeFileSync(file, Buffer.concat([header, data]));
}

/** Extra containers/codecs for the "opens anything" check: [file name, ffmpeg output args]. */
export const FORMATS = [
  ['f.wav', []],
  ['f.flac', []],
  ['f.ogg', ['-c:a', 'libvorbis']],
  ['f.opus', ['-c:a', 'libopus']],
  ['f.m4a', ['-c:a', 'aac']],
  ['f.wma', ['-c:a', 'wmav2']],
  ['f.aiff', []],
  ['f.wv', []],
  ['f.ac3', []],
  ['f.mp2', []],
  ['f.mka', ['-c:a', 'flac']],
  ['f.caf', []],
  ['f.au', []],
  ['f.tta', []],
  ['f.amr', ['-ar', '8000', '-ac', '1', '-c:a', 'libopencore_amrnb']],
  ['f.mono8k.wav', ['-ar', '8000', '-ac', '1']],
  ['f.6ch.flac', ['-ac', '6']],
];

export function makeFixtures() {
  fs.mkdirSync(TMP, { recursive: true });
  const tone = path.join(TMP, 'tone.mp3');
  const click = path.join(TMP, 'click.wav');
  const video = path.join(TMP, '视频 测试.mp4');
  const song = path.join(TMP, 'song.flac');

  if (!fs.existsSync(tone)) {
    run(['-f', 'lavfi', '-i', 'sine=frequency=440:duration=20', '-ac', '2', '-metadata', 'title=Test Tone',
      '-metadata', 'artist=Fixture', tone]);
  }
  if (!fs.existsSync(click)) writeClickWav(click, { seconds: 5, clicks: [1, 3] });
  if (!fs.existsSync(video)) {
    run(['-f', 'lavfi', '-i', 'testsrc=size=160x120:rate=10:duration=3', '-f', 'lavfi', '-i',
      'sine=frequency=660:duration=3', '-shortest', '-pix_fmt', 'yuv420p', video]);
  }
  if (!fs.existsSync(song)) {
    // Something waveform-shaped for screenshots: a pulsing two-note chord plus noise bursts.
    run(['-f', 'lavfi', '-i',
      "aevalsrc='0.35*sin(2*PI*220*t)*(0.55+0.45*sin(2*PI*1.7*t))+0.25*sin(2*PI*329.63*t)*(0.5+0.5*sin(2*PI*0.4*t))|" +
      "0.35*sin(2*PI*277.18*t)*(0.55+0.45*cos(2*PI*1.3*t))+0.2*sin(2*PI*440*t)*(0.5+0.5*cos(2*PI*0.3*t))':d=95:s=44100",
      song]);
  }

  const formats = [];
  for (const [name, args] of FORMATS) {
    const file = path.join(TMP, name);
    try {
      if (!fs.existsSync(file)) run(['-f', 'lavfi', '-i', 'sine=frequency=330:duration=2', '-ac', '2', ...args, file]);
      formats.push(file);
    } catch (err) {
      // The bundled ffmpeg build may lack an *encoder*; that says nothing about decoding.
      console.log(`  (skip fixture ${name}: ${String(err.message).split('\n').pop()})`);
    }
  }
  return { tone, click, video, song, formats };
}
