/**
 * audio-operations.js — trim, convert, volume, merge.
 * Uses the native Web Audio API for WAV output, and FFmpeg.wasm only when
 * another output format is requested.
 */
import { setStatus, STATUS, encodeWAV, parseTime } from './core.js';
import { FFmpegEngine } from './ffmpeg-engine.js';

const OfflineCtx = window.OfflineAudioContext || window.webkitOfflineAudioContext;

let abort = false;

export function cancel() {
  abort = true;
  FFmpegEngine.cancel();
}

const baseName = (name) => name.replace(/\.[^/.]+$/, '');

// Run one operation with shared cancel handling. Resolves to null when cancelled.
async function runOperation(doneMessage, work) {
  abort = false;
  try {
    const result = await work();
    if (!abort) {
      setStatus(STATUS.COMPLETED, doneMessage, 100);
      return result;
    }
  } catch (e) {
    if (!abort) throw e;
  }
  setStatus(STATUS.CANCELLED, 'Cancelled');
  return null;
}

export const Operations = {
  trim({ fileItem, start, end }) {
    return runOperation('Trim complete', async () => {
      const startSec = parseTime(start);
      const endSec = parseTime(end);
      if (startSec == null || endSec == null || startSec < 0) throw new Error('Invalid time range');
      if (startSec >= endSec) throw new Error('Start time must be before end time');
      setStatus(STATUS.PROCESSING, 'Decoding audio...', 30);
      const buffer = await decodeFile(fileItem);
      // Decoders disagree by a few milliseconds about the exact length, so allow a little slack.
      if (endSec > buffer.duration + 0.1) throw new Error('End time exceeds audio duration');
      setStatus(STATUS.PROCESSING, 'Extracting segment...', 70);
      return { blob: trimNative(buffer, startSec, endSec), filename: `${baseName(fileItem.name)}_trimmed.wav` };
    });
  },

  convert({ fileItem, format, bitrate, rate, channels, onProgress }) {
    return runOperation('Conversion complete', async () => {
      let blob;
      if (format === 'wav') {
        setStatus(STATUS.PROCESSING, 'Decoding audio...', 30);
        const buffer = await decodeFile(fileItem);
        setStatus(STATUS.PROCESSING, 'Encoding WAV...', 75);
        blob = encodeWAVBlob(await renderBuffer(buffer, {
          sampleRate: rate === 'original' ? buffer.sampleRate : parseInt(rate, 10),
          channels: channels === 'original' ? buffer.numberOfChannels : parseInt(channels, 10),
        }));
      } else {
        blob = await convertFFmpeg(fileItem, format, bitrate, rate, channels, onProgress);
      }
      return { blob, filename: `${baseName(fileItem.name)}_converted.${format}` };
    });
  },

  volume({ fileItem, percent }) {
    return runOperation('Volume adjusted', async () => {
      setStatus(STATUS.PROCESSING, 'Decoding audio...', 30);
      const buffer = await decodeFile(fileItem);
      setStatus(STATUS.PROCESSING, 'Applying gain...', 60);
      const processed = await renderBuffer(buffer, { gain: percent / 100 });
      return {
        blob: encodeWAVBlob(processed),
        filename: `${baseName(fileItem.name)}_volume_${percent}pct.wav`,
        clipped: peakLevel(processed) > 1,
      };
    });
  },

  merge({ fileItems, onProgress }) {
    return runOperation('Merge complete', async () => {
      if (fileItems.length < 2) throw new Error('Add at least two files to merge');
      return mergeNative([...fileItems], onProgress);
    });
  },
};

// ---------- native helpers ----------

// decodeAudioData resamples to the context's rate, so the context is created with
// the file's own rate where it can be read. "Original" then really means original.
export async function decodeFile(fileItem) {
  const data = await fileItem.file.arrayBuffer();
  const make = (rate) => new OfflineCtx(1, 1, rate);
  let ctx;
  try { ctx = make(sniffSampleRate(new DataView(data)) || 44100); } catch { ctx = make(44100); }
  try {
    return await ctx.decodeAudioData(data);
  } catch {
    throw new Error(`${fileItem.name} could not be decoded. It may be damaged or in a format this browser does not support.`);
  }
}

export function sniffSampleRate(view) {
  const len = view.byteLength;
  const ascii = (o, n) => {
    let s = '';
    for (let i = 0; i < n && o + i < len; i++) s += String.fromCharCode(view.getUint8(o + i));
    return s;
  };
  const magic = ascii(0, 4);
  if (magic === 'RIFF') {
    for (let p = 12; p + 16 <= len; p += 8 + view.getUint32(p + 4, true) + (view.getUint32(p + 4, true) % 2)) {
      if (ascii(p, 4) === 'fmt ') return view.getUint32(p + 12, true);
    }
    return 0;
  }
  if (magic === 'fLaC' && len > 22) return (view.getUint32(18, false) >>> 12);
  if (magic === 'OggS' && len > 48) {
    const start = 27 + view.getUint8(26);
    if (ascii(start, 7) === '\x01vorbis') return view.getUint32(start + 12, true);
    if (ascii(start, 8) === 'OpusHead') return 48000;
    return 0;
  }
  // MP3: skip an ID3v2 tag, then read the first frame header.
  let p = 0;
  if (magic.startsWith('ID3') && len > 10) {
    p = 10 + ((view.getUint8(6) & 127) << 21 | (view.getUint8(7) & 127) << 14 | (view.getUint8(8) & 127) << 7 | (view.getUint8(9) & 127));
  }
  for (const stop = Math.min(len - 4, p + 4096); p < stop; p++) {
    if (view.getUint8(p) !== 0xff || (view.getUint8(p + 1) & 0xe6) !== 0xe2) continue; // sync + layer III
    const version = (view.getUint8(p + 1) >> 3) & 3; // 3 = MPEG 1, 2 = MPEG 2, 0 = MPEG 2.5
    const index = (view.getUint8(p + 2) >> 2) & 3;
    if (version === 1 || index === 3) continue;
    return [44100, 48000, 32000][index] / (version === 3 ? 1 : version === 2 ? 2 : 4);
  }
  return 0;
}

// Render a buffer with another sample rate, channel count or gain. The browser
// takes care of resampling and of mixing mono and stereo.
async function renderBuffer(buffer, { sampleRate = buffer.sampleRate, channels = buffer.numberOfChannels, gain = 1 } = {}) {
  if (sampleRate === buffer.sampleRate && channels === buffer.numberOfChannels && gain === 1) return buffer;
  const frames = Math.max(1, Math.round(buffer.duration * sampleRate));
  const offline = new OfflineCtx(channels, frames, sampleRate);
  const src = offline.createBufferSource();
  src.buffer = buffer;
  const gainNode = offline.createGain();
  gainNode.gain.setValueAtTime(gain, 0);
  src.connect(gainNode).connect(offline.destination);
  src.start(0);
  return offline.startRendering();
}

function trimNative(buffer, start, end) {
  const startFrame = Math.min(buffer.length - 1, Math.floor(start * buffer.sampleRate));
  const endFrame = Math.min(buffer.length, Math.floor(end * buffer.sampleRate));
  const length = Math.max(1, endFrame - startFrame);
  const out = new AudioBuffer({ numberOfChannels: buffer.numberOfChannels, length, sampleRate: buffer.sampleRate });
  for (let c = 0; c < buffer.numberOfChannels; c++) {
    out.copyToChannel(buffer.getChannelData(c).subarray(startFrame, startFrame + length), c);
  }
  return encodeWAVBlob(out);
}

async function mergeNative(fileItems, onProgress) {
  const decoded = [];
  for (const item of fileItems) {
    if (abort) return null;
    decoded.push(await decodeFile(item));
    onProgress && onProgress(Math.round(10 + (decoded.length / fileItems.length) * 50));
  }
  const sampleRate = decoded[0].sampleRate;
  const channels = Math.max(...decoded.map((b) => b.numberOfChannels));
  const parts = [];
  for (const buffer of decoded) {
    if (abort) return null;
    parts.push(await renderBuffer(buffer, { sampleRate, channels }));
    onProgress && onProgress(Math.round(60 + (parts.length / decoded.length) * 25));
  }
  const length = parts.reduce((sum, b) => sum + b.length, 0);
  const out = new AudioBuffer({ numberOfChannels: channels, length, sampleRate });
  let offset = 0;
  for (const buffer of parts) {
    for (let c = 0; c < channels; c++) out.copyToChannel(buffer.getChannelData(c), c, offset);
    offset += buffer.length;
  }
  // Long lists would create a file name the operating system rejects.
  const names = fileItems.map((f) => baseName(f.name));
  const label = names.length > 3 ? `${names[0]}_and_${names.length - 1}_more` : names.join('_');
  return { blob: encodeWAVBlob(out), filename: `${label.slice(0, 150)}_merged.wav` };
}

function encodeWAVBlob(buffer) {
  return new Blob([encodeWAV(buffer)], { type: 'audio/wav' });
}

function peakLevel(buffer) {
  let max = 0;
  for (let c = 0; c < buffer.numberOfChannels; c++) {
    const ch = buffer.getChannelData(c);
    for (let i = 0; i < ch.length; i++) max = Math.max(max, Math.abs(ch[i]));
  }
  return max;
}

// ---------- FFmpeg (only for output formats other than WAV) ----------

const CODECS = {
  mp3: { codec: 'libmp3lame', mime: 'audio/mpeg' },
  aac: { codec: 'aac', mime: 'audio/aac' },
  m4a: { codec: 'aac', mime: 'audio/mp4' },
  ogg: { codec: 'libvorbis', mime: 'audio/ogg' },
  opus: { codec: 'libopus', mime: 'audio/opus' },
  flac: { codec: 'flac', mime: 'audio/flac', lossless: true },
};

async function convertFFmpeg(fileItem, format, bitrate, rate, channels, onProgress) {
  const { codec, mime, lossless } = CODECS[format];
  await FFmpegEngine.load();
  if (abort) return null;
  onProgress && onProgress(30);
  const inputName = 'input' + fileItem.ext;
  const outputName = 'output.' + format;
  // -vn: embedded cover art is a video stream that some of these containers reject.
  const args = ['-i', inputName, '-vn', '-c:a', codec];
  if (!lossless) args.push('-b:a', bitrate);
  if (format === 'opus') {
    // Opus only supports 48, 24, 16, 12 and 8 kHz.
    args.push('-ar', rate === '22050' ? '24000' : '48000');
  } else if (rate !== 'original') {
    args.push('-ar', rate);
  }
  if (channels !== 'original') args.push('-ac', channels);
  args.push(outputName);

  const data = new Uint8Array(await fileItem.file.arrayBuffer());
  const result = await FFmpegEngine.run(args, { [inputName]: { data } }, outputName);
  onProgress && onProgress(95);
  return new Blob([result], { type: mime });
}
