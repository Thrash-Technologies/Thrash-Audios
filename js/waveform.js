/**
 * waveform.js — Web Audio API waveform rendering, playback position, seeking,
 * and optional frequency spectrum.
 */
import { formatTime } from './core.js';

const CANVAS_WAVE = document.getElementById('waveform-canvas');
const CANVAS_SPEC = document.getElementById('spectrum-canvas');
const ANALYSER_WRAP = document.getElementById('analyser-wrap');

let audioCtx = null;
let analyser = null;
let source = null;
let animationId = null;
let duration = 0;
let waveformData = null; // Float32Array length = POINTS
let onSeek = null;
let currentItem = null;
let cachedBuffer = null;
let loadRequest = 0;

const POINTS = 512; // downsampled waveform points

export function ensureAudioContext() {
  if (!audioCtx) {
    const Ctx = window.AudioContext || window.webkitAudioContext;
    if (!Ctx) throw new Error('Web Audio API not supported');
    audioCtx = new Ctx();
  }
  if (audioCtx.state === 'suspended') awaitResume();
  return audioCtx;
}

async function awaitResume() {
  try { await audioCtx.resume(); } catch (e) { /* ignore */ }
}

function resumeOnGesture() {
  if (audioCtx && audioCtx.state === 'suspended') {
    audioCtx.resume().catch(() => {});
  }
}
document.addEventListener('pointerdown', resumeOnGesture, { passive: true });
document.addEventListener('keydown', resumeOnGesture);

export async function loadWaveform(fileItem, { onSeekCallback, showSpectrum = false } = {}) {
  ensureAudioContext();
  onSeek = onSeekCallback;
  const request = ++loadRequest;
  let audioBuffer = cachedBuffer;
  if (fileItem !== currentItem || !audioBuffer) {
    const arrayBuffer = await fileItem.file.arrayBuffer();
    audioBuffer = await audioCtx.decodeAudioData(arrayBuffer);
    if (request !== loadRequest) return null; // another file was picked meanwhile
    currentItem = fileItem;
    cachedBuffer = audioBuffer;
  }
  duration = audioBuffer.duration;
  waveformData = downsample(audioBuffer, POINTS);
  drawWaveform();
  if (showSpectrum) {
    if (ANALYSER_WRAP) ANALYSER_WRAP.style.display = 'block';
    CANVAS_SPEC.style.display = 'block';
    startSpectrum(audioBuffer);
  } else {
    stopSpectrum();
    if (ANALYSER_WRAP) ANALYSER_WRAP.style.display = 'none';
    CANVAS_SPEC.style.display = 'none';
  }
  return { duration, audioBuffer };
}

function downsample(buffer, points) {
  const channels = buffer.numberOfChannels;
  const len = buffer.length;
  const out = new Float32Array(points);
  const stride = len / points;
  for (let i = 0; i < points; i++) {
    const start = Math.floor(i * stride);
    const end = Math.min(len, Math.floor((i + 1) * stride));
    let max = 0;
    for (let c = 0; c < channels; c++) {
      const ch = buffer.getChannelData(c);
      for (let j = start; j < end; j++) max = Math.max(max, Math.abs(ch[j]));
    }
    out[i] = max;
  }
  return out;
}

function drawWaveform() {
  if (!waveformData) return;
  const canvas = CANVAS_WAVE;
  const ctx = canvas.getContext('2d');
  const dpr = window.devicePixelRatio || 1;
  const w = canvas.clientWidth;
  const h = canvas.clientHeight;
  canvas.width = w * dpr;
  canvas.height = h * dpr;
  ctx.scale(dpr, dpr);
  ctx.clearRect(0, 0, w, h);

  ctx.strokeStyle = '#c9a227';
  ctx.lineWidth = 1.5;
  ctx.lineCap = 'round';
  ctx.beginPath();
  const step = w / Math.max(1, waveformData.length - 1);
  const mid = h / 2;
  waveformData.forEach((v, i) => {
    const x = i * step;
    const reach = v * (mid - 10);
    ctx.moveTo(x, mid - reach);
    ctx.lineTo(x, mid + reach);
  });
  ctx.stroke();

  // center line
  ctx.strokeStyle = 'rgba(201,162,39,0.25)';
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.moveTo(0, mid); ctx.lineTo(w, mid);
  ctx.stroke();
}

export function drawPlaybackPosition(currentTime) {
  if (!waveformData || duration <= 0) return;
  drawWaveform(); // clear + redraw base waveform so no trailing position lines
  const canvas = CANVAS_WAVE;
  const ctx = canvas.getContext('2d');
  const dpr = window.devicePixelRatio || 1;
  const w = canvas.clientWidth;
  const h = canvas.clientHeight;
  const x = (currentTime / duration) * w;
  ctx.save();
  ctx.scale(dpr, dpr);
  ctx.strokeStyle = '#e0b53a';
  ctx.lineWidth = 2;
  ctx.beginPath();
  ctx.moveTo(x, 0); ctx.lineTo(x, h);
  ctx.stroke();
  ctx.restore();
}

export function clearPlaybackPosition() {
  drawWaveform();
}

CANVAS_WAVE.addEventListener('mousedown', (e) => onCanvasDown(e));
CANVAS_WAVE.addEventListener('touchstart', (e) => onCanvasDown(e.touches[0]), { passive: false });

function onCanvasDown(ev) {
  if (!onSeek || duration <= 0) return;
  const rect = CANVAS_WAVE.getBoundingClientRect();
  const x = ev.clientX - rect.left;
  const pct = Math.max(0, Math.min(1, x / rect.width));
  const time = pct * duration;
  onSeek(time);
}

// ---------- spectrum ----------

function startSpectrum(audioBuffer) {
  stopSpectrum();
  ensureAudioContext();
  analyser = audioCtx.createAnalyser();
  analyser.fftSize = 2048;
  // Analyse silently: keep the graph running through a zero-gain node so the
  // file does not auto-play when it loads.
  const silentGain = audioCtx.createGain();
  silentGain.gain.value = 0;
  source = audioCtx.createBufferSource();
  source.buffer = audioBuffer;
  source.loop = true;
  source.connect(analyser);
  analyser.connect(silentGain);
  silentGain.connect(audioCtx.destination);
  source.start(0);
  drawSpectrum();
}

function drawSpectrum() {
  if (!analyser) return;
  const canvas = CANVAS_SPEC;
  const ctx = canvas.getContext('2d');
  const dpr = window.devicePixelRatio || 1;
  const w = canvas.clientWidth;
  const h = canvas.clientHeight;
  canvas.width = w * dpr;
  canvas.height = h * dpr;
  ctx.scale(dpr, dpr);
  const bufferLength = analyser.frequencyBinCount;
  const data = new Uint8Array(bufferLength);
  analyser.getByteFrequencyData(data);

  const barW = (w / bufferLength) * 2.5;
  let x = 0;
  for (let i = 0; i < bufferLength; i++) {
    const v = data[i] / 255;
    const hgt = h * v;
    ctx.fillStyle = `rgb(${201 + Math.floor(55 * v)},${162 + Math.floor(93 * v)},${39 + Math.floor(216 * v)})`;
    ctx.fillRect(x, h - hgt, barW, hgt);
    x += barW + 1;
  }
  animationId = requestAnimationFrame(drawSpectrum);
}

export function stopSpectrum() {
  if (animationId) { cancelAnimationFrame(animationId); animationId = null; }
  try { if (source) source.stop(); } catch (e) {}
  source = null;
  analyser = null;
}

export function teardown() {
  loadRequest++;
  stopSpectrum();
  if (ANALYSER_WRAP) ANALYSER_WRAP.style.display = 'none';
  if (CANVAS_SPEC) CANVAS_SPEC.style.display = 'none';
  try { if (audioCtx && audioCtx.state !== 'closed') audioCtx.close(); } catch (e) {}
  audioCtx = null;
  source = null;
  analyser = null;
  waveformData = null;
  currentItem = null;
  cachedBuffer = null;
  duration = 0;
  onSeek = null;
  const ctx = CANVAS_WAVE.getContext('2d');
  ctx.clearRect(0, 0, CANVAS_WAVE.clientWidth, CANVAS_WAVE.clientHeight);
}
