/**
 * audio-operations.js — trim, convert, volume, merge.
 * Prefers native Web Audio API (no FFmpeg) for WAV output; uses FFmpeg.wasm
 * only when a non-WAV output format is requested.
 */
import { AppState, setStatus, STATUS, encodeWAV, downloadBlob, formatTime, parseTime } from './core.js';
import { FFmpegEngine } from './ffmpeg-engine.js';

const Ctx = window.AudioContext || window.webkitAudioContext;
const OfflineCtx = window.OfflineAudioContext || window.webkitOfflineAudioContext;

let abort = false;

export function cancel() { abort = true; }

export const Operations = {
  async trim({ fileItem, start, end, format, onProgress }) {
    abort = false;
    setStatus(STATUS.PROCESSING, 'Trimming audio...', 10);
    const arrayBuffer = await fileItem.file.arrayBuffer();
    setStatus(STATUS.PROCESSING, 'Decoding audio...', 40);

    const Ctx = window.AudioContext || window.webkitAudioContext;
    const ctx = new Ctx();
    const audioBuffer = await ctx.decodeAudioData(arrayBuffer);
    ctx.close();

    const startSec = parseTime(start);
    const endSec = parseTime(end);
    if (startSec == null || endSec == null) throw new Error('Invalid time range');
    if (startSec >= endSec) throw new Error('Start time must be before end time');
    if (endSec > audioBuffer.duration) throw new Error('End time exceeds audio duration');

    setStatus(STATUS.PROCESSING, 'Extracting segment...', 70);

    let blob;
    if (format === 'wav') {
      blob = trimNative(audioBuffer, startSec, endSec);
    } else {
      blob = await trimFFmpeg(fileItem, startSec, endSec, format, onProgress);
    }
    if (abort) { setStatus(STATUS.CANCELLED, 'Trim cancelled'); return null; }

    setStatus(STATUS.COMPLETED, 'Trim complete', 100);
    return { blob, filename: `${fileItem.name.replace(/\.[^/.]+$/, '')}_trimmed.${format}` };
  },

  async convert({ fileItem, format, bitrate, rate, channels, onProgress }) {
    abort = false;
    setStatus(STATUS.PROCESSING, 'Converting audio...', 10);
    const arrayBuffer = await fileItem.file.arrayBuffer();
    setStatus(STATUS.PROCESSING, 'Decoding audio...', 40);

    const Ctx = window.AudioContext || window.webkitAudioContext;
    const ctx = new Ctx();
    const audioBuffer = await ctx.decodeAudioData(arrayBuffer);
    ctx.close();

    let blob;
    if (format === 'wav') {
      const outChannels = channels === 'original' ? audioBuffer.numberOfChannels : parseInt(channels, 10);
      const outRate = rate === 'original' ? audioBuffer.sampleRate : parseInt(rate, 10);
      setStatus(STATUS.PROCESSING, 'Encoding WAV...', 75);
      blob = encodeWAVBlob(audioBuffer, outRate, outChannels);
    } else {
      blob = await convertFFmpeg(fileItem, format, bitrate, rate, channels, onProgress);
    }
    if (abort) { setStatus(STATUS.CANCELLED, 'Conversion cancelled'); return null; }

    setStatus(STATUS.COMPLETED, 'Conversion complete', 100);
    const ext = format === 'm4a' ? 'm4a' : format;
    return { blob, filename: `${fileItem.name.replace(/\.[^/.]+$/, '')}_converted.${ext}` };
  },

  async volume({ fileItem, percent, onProgress }) {
    abort = false;
    const gain = percent / 100;
    if (gain > 1) {
      setStatus(STATUS.PROCESSING, 'Warning: amplification may clip', 0);
    }
    setStatus(STATUS.PROCESSING, 'Adjusting volume...', 10);

    const arrayBuffer = await fileItem.file.arrayBuffer();
    setStatus(STATUS.PROCESSING, 'Decoding audio...', 30);

    const Ctx = window.AudioContext || window.webkitAudioContext;
    const ctx = new Ctx();
    const audioBuffer = await ctx.decodeAudioData(arrayBuffer);

    setStatus(STATUS.PROCESSING, 'Applying gain...', 60);
    const offline = new OfflineCtx(audioBuffer.numberOfChannels, audioBuffer.length, audioBuffer.sampleRate);
    const src = offline.createBufferSource();
    src.buffer = audioBuffer;
    const gainNode = offline.createGain();
    gainNode.gain.setValueAtTime(gain, 0);
    src.connect(gainNode);
    gainNode.connect(offline.destination);
    src.start(0);

    const processed = await offline.startRendering();
    ctx.close();

    const clipped = detectClipping(processed);
    setStatus(STATUS.PROCESSING, 'Encoding WAV...', 85);
    const blob = encodeWAVBlob(processed, processed.sampleRate, processed.numberOfChannels);
    if (abort) { setStatus(STATUS.CANCELLED, 'Volume cancelled'); return null; }

    setStatus(STATUS.COMPLETED, 'Volume adjusted', 100);
    return {
      blob,
      filename: `${fileItem.name.replace(/\.[^/.]+$/, '')}_volume_${percent}pct.wav`,
      clipped,
    };
  },

  async merge({ fileItems, format, onProgress }) {
    abort = false;
    if (fileItems.length < 2) throw new Error('Add at least two files to merge');
    setStatus(STATUS.PROCESSING, 'Merging audio...', 10);

    if (format === 'wav') {
      return mergeNative(fileItems, onProgress);
    }
    return mergeFFmpeg(fileItems, format, onProgress);
  },
};

// ---------- native helpers ----------

function trimNative(buffer, start, end) {
  const startFrame = Math.floor(start * buffer.sampleRate);
  const endFrame = Math.floor(end * buffer.sampleRate);
  const length = endFrame - startFrame;
  const channels = buffer.numberOfChannels;
  const offline = new OfflineCtx(channels, length, buffer.sampleRate);
  const out = offline.createBuffer(channels, length, buffer.sampleRate);
  for (let c = 0; c < channels; c++) {
    out.copyToChannel(buffer.getChannelData(c).subarray(startFrame, endFrame), c);
  }
  return encodeWAVBlob(out, out.sampleRate, out.numberOfChannels);
}

async function resampleBuffer(buf, targetRate) {
  if (buf.sampleRate === targetRate) return buf;
  const frameCount = Math.max(1, Math.ceil(buf.duration * targetRate));
  const offline = new OfflineCtx(buf.numberOfChannels, frameCount, targetRate);
  const src = offline.createBufferSource();
  src.buffer = buf;
  src.connect(offline.destination);
  src.start(0);
  return offline.startRendering();
}

function mergeNative(fileItems, onProgress) {
  return new Promise(async (resolve, reject) => {
    try {
      const Ctx = window.AudioContext || window.webkitAudioContext;
      const decoded = [];
      for (const item of fileItems) {
        if (abort) { resolve(null); return; }
        const ab = await item.file.arrayBuffer();
        const ctx = new Ctx();
        const buf = await ctx.decodeAudioData(ab);
        await ctx.close();
        decoded.push(buf);
        onProgress && onProgress(decoded.length / fileItems.length * 50 + 10);
      }

      const targetRate = decoded[0].sampleRate || 44100;
      const buffers = [];
      let totalLength = 0;
      let channels = 1;
      for (let i = 0; i < decoded.length; i++) {
        if (abort) { resolve(null); return; }
        const resampled = await resampleBuffer(decoded[i], targetRate);
        buffers.push(resampled);
        totalLength += resampled.length;
        channels = Math.max(channels, resampled.numberOfChannels);
        onProgress && onProgress(60 + ((i + 1) / decoded.length) * 25);
      }

      const offline = new OfflineCtx(channels, totalLength, targetRate);
      const out = offline.createBuffer(channels, totalLength, targetRate);
      let offset = 0;
      for (const buf of buffers) {
        for (let c = 0; c < channels; c++) {
          const src = c < buf.numberOfChannels ? buf.getChannelData(c) : buf.getChannelData(0);
          out.copyToChannel(src, c, offset);
        }
        offset += buf.length;
      }

      const blob = encodeWAVBlob(out, out.sampleRate, out.numberOfChannels);
      setStatus(STATUS.COMPLETED, 'Merge complete', 100);
      const name = fileItems.map(f => f.name.replace(/\.[^/.]+$/, '')).join('_') + '_merged.wav';
      resolve({ blob, filename: name });
    } catch (e) {
      reject(e);
    }
  });
}

function encodeWAVBlob(buffer, sampleRate, channels) {
  const arrayBuffer = encodeWAV(buffer, sampleRate, channels);
  return new Blob([arrayBuffer], { type: 'audio/wav' });
}

function detectClipping(buffer) {
  let max = 0;
  for (let c = 0; c < buffer.numberOfChannels; c++) {
    const ch = buffer.getChannelData(c);
    for (let i = 0; i < ch.length; i++) max = Math.max(max, Math.abs(ch[i]));
  }
  return max >= 0.99;
}

// ---------- FFmpeg wrappers (only when non-WAV needed) ----------

async function trimFFmpeg(fileItem, start, end, format, onProgress) {
  const ffmpeg = await FFmpegEngine.load();
  const inputName = 'input' + fileItem.ext;
  const outputName = 'output.' + format;
  const arrayBuffer = await fileItem.file.arrayBuffer();
  const data = new Uint8Array(arrayBuffer);
  onProgress && onProgress(30);
  const result = await FFmpegEngine.run(
    ['-ss', String(start), '-i', inputName, '-t', String(end - start), outputName],
    { [inputName]: { data } },
    [outputName]
  );
  onProgress && onProgress(90);
  return new Blob([result], { type: format === 'mp3' ? 'audio/mpeg' : 'application/octet-stream' });
}

async function convertFFmpeg(fileItem, format, bitrate, rate, channels, onProgress) {
  const ffmpeg = await FFmpegEngine.load();
  const inputName = 'input' + fileItem.ext;
  const arrayBuffer = await fileItem.file.arrayBuffer();
  const data = new Uint8Array(arrayBuffer);

  const args = ['-i', inputName];
  if (format === 'mp3' || format === 'aac') {
    args.push('-codec:a', format === 'mp3' ? 'libmp3lame' : 'aac', '-b:a', bitrate);
  }
  if (rate !== 'original') args.push('-ar', rate);
  if (channels !== 'original') args.push('-ac', channels);
  const outputName = 'output.' + format;
  args.push(outputName);

  const result = await FFmpegEngine.run(args, { [inputName]: { data } }, [outputName]);
  onProgress && onProgress(90);
  const mime = format === 'mp3' ? 'audio/mpeg' : format === 'aac' ? 'audio/aac' :
    format === 'flac' ? 'audio/flac' : format === 'ogg' ? 'audio/ogg' :
    format === 'opus' ? 'audio/opus' : format === 'm4a' ? 'audio/mp4' : 'application/octet-stream';
  return new Blob([result], { type: mime });
}

async function mergeFFmpeg(fileItems, format, onProgress) {
  const ffmpeg = await FFmpegEngine.load();
  const inputs = {};
  const args = [];
  for (let i = 0; i < fileItems.length; i++) {
    const item = fileItems[i];
    const name = `in${i}${item.ext}`;
    inputs[name] = { data: new Uint8Array(await item.file.arrayBuffer()) };
    args.push('-i', name);
  }
  const outputName = 'output.' + format;
  args.push('-filter_complex', `concat=n=${fileItems.length}:v=0:a=1`, outputName);
  const result = await FFmpegEngine.run(args, inputs, [outputName]);
  onProgress && onProgress(90);
  return new Blob([result], { type: 'application/octet-stream' });
}
