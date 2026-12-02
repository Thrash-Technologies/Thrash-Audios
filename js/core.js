/**
 * core.js — shared state, processing feedback, utilities, WAV encoder.
 */

export const STATUS = {
  IDLE: 'Idle',
  PREPARING: 'Preparing',
  LOADING: 'Loading processing engine',
  PROCESSING: 'Processing',
  COMPLETED: 'Completed',
  FAILED: 'Failed',
  CANCELLED: 'Cancelled',
};

export const AppState = {
  files: [],           // { file, name, size, type, url, duration, arrayBuffer }
  activeFile: null,
  status: STATUS.IDLE,
  progress: 0,
  message: '',
  cancelled: false,
  engineReady: false,
  engineError: null,
};

let listeners = [];

export function onStateChange(cb) {
  listeners.push(cb);
  return () => { listeners = listeners.filter(l => l !== cb); };
}

export function setState(patch) {
  Object.assign(AppState, patch);
  listeners.forEach(cb => cb(AppState));
}

export function setStatus(status, message = '', progress = null) {
  setState({ status, message, progress: progress === null ? AppState.progress : progress });
}

// ---------- formatting ----------

export function formatTime(seconds) {
  if (!Number.isFinite(seconds) || seconds < 0) return '0:00.000';
  const h = Math.floor(seconds / 3600);
  const m = Math.floor((seconds % 3600) / 60);
  const s = Math.floor(seconds % 60);
  const ms = Math.floor((seconds % 1) * 1000);
  const parts = [];
  if (h > 0) parts.push(`${h}:${String(m).padStart(2, '0')}`);
  else parts.push(String(m).padStart(2, '0'));
  parts.push(`${String(s).padStart(2, '0')}.${String(ms).padStart(3, '0')}`);
  return parts.join(':');
}

export function parseTime(str) {
  if (str == null || str === '') return null;
  const s = String(str).trim();
  if (s === '') return null;
  // accept H:MM:SS.mmm, MM:SS.mmm, SS.mmm, SS
  const neg = s.startsWith('-');
  const clean = neg ? s.slice(1) : s;
  const parts = clean.split(':').map(Number);
  if (parts.some(p => !Number.isFinite(p))) return null;
  let total = 0;
  if (parts.length === 3) total = parts[0] * 3600 + parts[1] * 60 + parts[2];
  else if (parts.length === 2) total = parts[0] * 60 + parts[1];
  else if (parts.length === 1) total = parts[0];
  else return null;
  return neg ? -total : total;
}

export function bytesToSize(bytes) {
  if (!Number.isFinite(bytes) || bytes === 0) return '0 B';
  const k = 1024;
  const sizes = ['B', 'KB', 'MB', 'GB'];
  const i = Math.floor(Math.log(bytes) / Math.log(k));
  return `${parseFloat((bytes / Math.pow(k, i)).toFixed(2))} ${sizes[i]}`;
}

// ---------- WAV encoding (native, no FFmpeg) ----------

function writeString(view, offset, str) {
  for (let i = 0; i < str.length; i++) view.setUint8(offset + i, str.charCodeAt(i));
}

export function encodeWAV(audioBuffer, sampleRate = null, channels = null) {
  const numChannels = channels || audioBuffer.numberOfChannels;
  const rate = sampleRate || audioBuffer.sampleRate;
  const bytesPerSample = 2; // 16-bit PCM
  const blockAlign = numChannels * bytesPerSample;
  const dataSize = audioBuffer.length * blockAlign;
  const byteRate = rate * blockAlign;
  const buffer = new ArrayBuffer(44 + dataSize);
  const view = new DataView(buffer);

  writeString(view, 0, 'RIFF');
  view.setUint32(4, 36 + dataSize, true);
  writeString(view, 8, 'WAVE');
  writeString(view, 12, 'fmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);      // PCM
  view.setUint16(22, numChannels, true);
  view.setUint32(24, rate, true);
  view.setUint32(28, byteRate, true);
  view.setUint16(32, blockAlign, true);
  view.setUint16(34, 16, true);    // bits per sample
  writeString(view, 36, 'data');
  view.setUint32(40, dataSize, true);

  // interleave channels
  const channelData = [];
  for (let c = 0; c < numChannels; c++) channelData.push(audioBuffer.getChannelData(c));
  let offset = 44;
  for (let i = 0; i < audioBuffer.length; i++) {
    for (let c = 0; c < numChannels; c++) {
      let sample = channelData[c][i];
      sample = Math.max(-1, Math.min(1, sample));
      view.setInt16(offset, sample * 0x7FFF, true);
      offset += 2;
    }
  }
  return buffer;
}

// ---------- download ----------

let activeObjectURLs = [];

export function createObjectURL(blob) {
  const url = URL.createObjectURL(blob);
  activeObjectURLs.push(url);
  return url;
}

export function revokeAllObjectURLs() {
  activeObjectURLs.forEach(u => URL.revokeObjectURL(u));
  activeObjectURLs = [];
}

export function downloadBlob(blob, filename) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  setTimeout(() => URL.revokeObjectURL(url), 100);
}

// ---------- array buffer helpers ----------

export function arrayBufferToBase64(buffer) {
  let binary = '';
  const bytes = new Uint8Array(buffer);
  for (let i = 0; i < bytes.byteLength; i++) binary += String.fromCharCode(bytes[i]);
  return btoa(binary);
}

// progress wrapper for a readable stream / fetch
export function wrapProgress(promise, onProgress) {
  return promise;
}
