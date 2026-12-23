/**
 * app.js — main application wiring.
 */
import { AppState, setStatus, STATUS, onStateChange, formatTime, parseTime, bytesToSize } from './core.js';
import { FileHandler } from './file-handler.js';
import { AudioPreview } from './audio-preview.js';
import * as Waveform from './waveform.js';
import { Operations, cancel, decodeFile, sniffSampleRate } from './audio-operations.js';
import { MetadataHandler, canWriteTags } from './metadata-handler.js';
import { FFmpegEngine } from './ffmpeg-engine.js';
import { createTrimRange } from './trim-range.js';

// ---------- UI refs ----------
const navBtns = document.querySelectorAll('.nav-btn');
const panels = document.querySelectorAll('.feature-panel');
const fileCard = document.querySelector('.file-card');

const statusCard = document.getElementById('status-card');
const statusValue = document.getElementById('status-value');
const progressValue = document.getElementById('progress-value');
const progressFill = document.getElementById('progress-fill');
const statusMsg = document.getElementById('status-msg');
const btnCancel = document.getElementById('btn-cancel');
const btnReset = document.getElementById('btn-reset-engine');

// instances
const preview = new AudioPreview();
const metadata = new MetadataHandler();
let currentPanel = 'preview';
let activeFileItem = null;
let allFileItems = [];
let batchAborted = false;
let volumePreview = null; // { ctx, gain } while the volume preview plays

// ---------- remembered settings ----------
const STORE_KEY = 'thrash-audios:ui';
function readSaved() {
  try { return JSON.parse(localStorage.getItem(STORE_KEY) || '{}') || {}; } catch { return {}; }
}
function writeSaved(patch) {
  try { localStorage.setItem(STORE_KEY, JSON.stringify({ ...readSaved(), ...patch })); } catch { /* storage blocked */ }
}
const savedUi = readSaved();

// ---------- navigation ----------
function showPanel(name) {
  currentPanel = name;
  writeSaved({ panel: name });
  navBtns.forEach(b => {
    b.classList.toggle('active', b.dataset.feature === name);
  });
  panels.forEach(p => {
    p.classList.toggle('active', p.id === `panel-${name}`);
  });
  // move file card: only show for features needing files
  fileCard.style.display = 'block';
  // merge panel has its own inline list
  if (name === 'merge') renderMergeList();
  if (name !== 'volume') stopVolumePreview();
  if (name === 'metadata') loadMetadataFor(activeFileItem);
  if (name === 'preview' && activeFileItem) {
    preview.load(activeFileItem);
    loadWaveformFor(activeFileItem, true);
  } else {
    Waveform.stopSpectrum();
  }
  if (name === 'trim' && activeFileItem && (!trimStart.value || !trimEnd.value)) {
    updateTrimRangeUI();
  }
  clearStatus();
}

navBtns.forEach(b => b.addEventListener('click', () => showPanel(b.dataset.feature)));

// ---------- file handling ----------
const fileHandler = new FileHandler({
  onFilesChange: (items) => {
    allFileItems = items;
    const previous = activeFileItem;
    activeFileItem = AppState.activeFile;
    if (activeFileItem && activeFileItem === previous) {
      // The list changed but the file in use did not: keep its settings.
    } else if (activeFileItem) {
      stopVolumePreview();
      preview.load(activeFileItem);
      loadWaveformFor(activeFileItem, currentPanel === 'preview');
      updateFileMetaDisplay();
      updateTrimRangeUI();
      if (currentPanel === 'metadata') loadMetadataFor(activeFileItem);
    } else {
      stopVolumePreview();
      updateTrimRangeUI();
      loadMetadataFor(null);
      document.getElementById('preview-meta').innerHTML = '';
      preview.unload();
      Waveform.teardown();
      updateFileMetaDisplay();
    }
    if (currentPanel === 'merge') renderMergeList();
  },
});

function updateFileMetaDisplay() {
  const el = document.getElementById('file-meta');
  if (!activeFileItem) { el.textContent = ''; return; }
  if (allFileItems.length > 1) {
    el.textContent = `Using ${activeFileItem.name}. Click another file to switch.`;
    return;
  }
  const d = activeFileItem.duration != null ? ` • ${formatTime(activeFileItem.duration)}` : '';
  el.textContent = `${activeFileItem.name} • ${bytesToSize(activeFileItem.size)}${d}`;
}

// ---------- waveform ----------
async function loadWaveformFor(item, spectrum) {
  if (!item) return;
  try {
    const loaded = await Waveform.loadWaveform(item, { onSeekCallback: (t) => previewSeek(t), showSpectrum: spectrum });
    if (!loaded || item !== activeFileItem) return;
    if (item.duration == null) { // the browser could not tell from the header
      item.duration = loaded.duration;
      updateFileMetaDisplay();
      updateTrimRangeUI();
    }
    showProperties(item, loaded.audioBuffer);
    Waveform.drawPlaybackPosition(preview.audio.currentTime);
  } catch (e) {
    console.warn('Waveform load failed', e);
  }
}

async function showProperties(item, buffer) {
  const rate = sniffSampleRate(new DataView(await item.file.arrayBuffer()));
  if (item !== activeFileItem) return;
  const el = document.getElementById('preview-meta');
  el.innerHTML = '';
  const channels = { 1: 'Mono', 2: 'Stereo' }[buffer.numberOfChannels] || String(buffer.numberOfChannels);
  [['Format', item.ext.slice(1).toUpperCase()], ['Duration', formatTime(item.duration)],
    ['Sample rate', rate ? `${rate} Hz` : 'Unknown'], ['Channels', channels],
    ['Size', bytesToSize(item.size)]].forEach(([label, value]) => {
    const cell = document.createElement('div');
    const name = document.createElement('span');
    name.className = 'status-label';
    name.textContent = `${label}: `;
    cell.append(name, value);
    el.appendChild(cell);
  });
}

function previewSeek(time) {
  preview.audio.currentTime = time;
}

preview.audio.addEventListener('timeupdate', () => {
  Waveform.drawPlaybackPosition(preview.audio.currentTime);
});

// ---------- status ----------
const isWorking = () => AppState.status === STATUS.PROCESSING || AppState.status === STATUS.LOADING;

function clearStatus() {
  if (!isWorking()) setStatus(STATUS.IDLE, '', 0);
}

function showStatus(status, message, progress) {
  statusCard.style.display = status === STATUS.IDLE && !message ? 'none' : 'block';
  statusValue.textContent = status;
  progressValue.textContent = progress != null ? `${progress}%` : '';
  if (progress != null) progressFill.style.width = `${progress}%`;
  statusMsg.textContent = message;
  btnCancel.style.display = status === STATUS.PROCESSING ? 'block' : 'none';
  btnReset.style.display = status === STATUS.FAILED ? 'block' : 'none';
}

btnCancel.addEventListener('click', () => {
  batchAborted = true;
  cancel();
});

btnReset.addEventListener('click', () => {
  FFmpegEngine.reset();
});

onStateChange((state) => {
  showStatus(state.status, state.message, state.progress);
});

// ---------- one operation at a time ----------
let busy = false;
const actionButtons = ['btn-trim', 'btn-convert', 'btn-volume', 'btn-merge'].map((id) => document.getElementById(id));

function onAction(id, work) {
  document.getElementById(id).addEventListener('click', async () => {
    if (busy) return;
    busy = true;
    actionButtons.forEach((b) => { b.disabled = true; });
    try {
      await work();
    } finally {
      busy = false;
      actionButtons.forEach((b) => { b.disabled = false; });
    }
  });
}

function requireActiveFile(resultId) {
  if (activeFileItem) return true;
  showResult(resultId, { ok: false, message: 'Select an audio file first' });
  return false;
}

// ---------- results ----------
function resetResultArea(el) {
  if (el._urls) {
    el._urls.forEach((u) => URL.revokeObjectURL(u));
    el._urls = [];
  }
  el.innerHTML = '';
}

function showResult(containerId, { ok, message, blob, filename }) {
  const el = document.getElementById(containerId);
  el.style.display = 'block';
  el.className = 'result-area ' + (ok ? 'ok' : 'err');
  resetResultArea(el);
  const p = document.createElement('p');
  p.textContent = message;
  el.appendChild(p);
  if (blob && filename) {
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    el._urls = [a.href];
    a.download = filename;
    a.textContent = `Download ${filename}`;
    a.className = 'btn btn-primary';
    a.style.marginTop = '8px';
    el.appendChild(a);
    // preview link
    const pl = document.createElement('a');
    pl.href = a.href;
    pl.textContent = 'Preview output';
    pl.style.marginLeft = '8px';
    pl.style.fontSize = '0.85rem';
    pl.style.color = '#c9a227';
    el.appendChild(pl);
  }
}

function showBatchResult(containerId, results, failed) {
  const el = document.getElementById(containerId);
  el.style.display = 'block';
  el.className = 'result-area ' + (results.length ? 'ok' : 'err');
  resetResultArea(el);
  el._urls = [];
  const p = document.createElement('p');
  p.textContent = results.length
    ? `Converted ${results.length} file(s)${failed.length ? `; ${failed.length} failed` : ''}.`
    : 'No files were converted.';
  el.appendChild(p);
  results.forEach(({ blob, filename }) => {
    const row = document.createElement('div');
    row.style.marginTop = '8px';
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    el._urls.push(a.href);
    a.download = filename;
    a.textContent = `Download ${filename}`;
    a.className = 'btn btn-primary';
    row.appendChild(a);
    const pl = document.createElement('a');
    pl.href = a.href;
    pl.textContent = 'Preview output';
    pl.style.marginLeft = '8px';
    pl.style.fontSize = '0.85rem';
    pl.style.color = '#c9a227';
    row.appendChild(pl);
    el.appendChild(row);
  });
  if (failed.length) {
    const err = document.createElement('p');
    err.style.marginTop = '8px';
    err.textContent = `Failed: ${failed.join(', ')}`;
    el.appendChild(err);
  }
}

// ---------- feature: trim ----------
const trimStart = document.getElementById('trim-start');
const trimEnd = document.getElementById('trim-end');
const trimDurationEl = document.getElementById('trim-duration');
let trimDuration = 0;

const trimRange = createTrimRange(document.getElementById('trim-range'), {
  format: formatTime,
  onChange: (start, end) => {
    trimStart.value = formatTime(start);
    trimEnd.value = formatTime(end);
    trimDurationEl.textContent = formatTime(end - start);
  },
});

function syncTrimFromInputs() {
  if (!activeFileItem || trimDuration <= 0) return;
  const s = parseTime(trimStart.value);
  const e = parseTime(trimEnd.value);
  if (s == null || e == null || s < 0 || s >= e || e > trimDuration + 0.0005) return;
  const clampedEnd = Math.min(e, trimDuration);
  trimRange.setRange(s, clampedEnd);
  trimDurationEl.textContent = formatTime(clampedEnd - s);
}
trimStart.addEventListener('input', syncTrimFromInputs);
trimEnd.addEventListener('input', syncTrimFromInputs);

function updateTrimRangeUI() {
  if (!activeFileItem) {
    trimDuration = 0;
    trimRange.setDuration(0);
    return;
  }
  const dur = activeFileItem.duration || 0;
  trimDuration = dur;
  trimRange.setDuration(dur);
  trimStart.value = formatTime(0);
  trimEnd.value = formatTime(dur);
  trimDurationEl.textContent = formatTime(dur);
}
updateTrimRangeUI();

function validateTrim() {
  const s = parseTime(trimStart.value);
  const e = parseTime(trimEnd.value);
  if (s == null || e == null) throw new Error('Enter valid start and end times (e.g. 0:00.000)');
  if (s >= e) throw new Error('Start time must be earlier than end time');
  const dur = activeFileItem.duration || 0;
  if (s < 0 || (dur && e > dur + 0.05)) throw new Error(`End time exceeds audio duration (${formatTime(dur)})`);
  return { s, e: dur ? Math.min(e, dur) : e };
}

document.getElementById('btn-trim-preview').addEventListener('click', async () => {
  if (!requireActiveFile('trim-result')) return;
  try {
    const { s, e } = validateTrim();
    await preview.playSegment(s, e);
  } catch (e) { showResult('trim-result', { ok: false, message: e.message }); }
});

onAction('btn-trim', async () => {
  if (!requireActiveFile('trim-result')) return;
  try {
    validateTrim();
    const res = await Operations.trim({
      fileItem: activeFileItem,
      start: trimStart.value,
      end: trimEnd.value,
    });
    if (res) showResult('trim-result', { ok: true, message: 'Segment exported', blob: res.blob, filename: res.filename });
  } catch (e) {
    showResult('trim-result', { ok: false, message: e.message });
    setStatus(STATUS.FAILED, e.message);
  }
});

// ---------- feature: convert ----------
const convertFormat = document.getElementById('convert-format');
const convertAllEl = document.getElementById('convert-all');
onAction('btn-convert', async () => {
  if (!requireActiveFile('convert-result')) return;
  const opts = {
    format: convertFormat.value,
    bitrate: document.getElementById('convert-bitrate').value,
    rate: document.getElementById('convert-rate').value,
    channels: document.getElementById('convert-channels').value,
  };
  const useBatch = convertAllEl && convertAllEl.checked && allFileItems.length > 1;
  batchAborted = false;

  if (!useBatch) {
    try {
      const res = await Operations.convert({
        fileItem: activeFileItem,
        ...opts,
        onProgress: (p) => setStatus(STATUS.PROCESSING, 'Converting...', p),
      });
      if (res) showResult('convert-result', { ok: true, message: 'Conversion complete', blob: res.blob, filename: res.filename });
    } catch (e) {
      showResult('convert-result', { ok: false, message: e.message });
      setStatus(STATUS.FAILED, e.message);
    }
    return;
  }

  const results = [];
  const failed = [];
  const queue = [...allFileItems];
  for (let i = 0; i < queue.length; i++) {
    if (batchAborted) break;
    const item = queue[i];
    const label = `Converting ${i + 1} of ${queue.length}: ${item.name}`;
    setStatus(STATUS.PROCESSING, label, 0);
    try {
      const res = await Operations.convert({
        fileItem: item,
        ...opts,
        onProgress: (p) => setStatus(STATUS.PROCESSING, label, p),
      });
      if (batchAborted) break;
      if (res) results.push(res);
    } catch (e) {
      failed.push(`${item.name} (${e.message})`);
    }
  }
  showBatchResult('convert-result', results, failed);
  if (batchAborted) {
    setStatus(STATUS.CANCELLED, 'Conversion cancelled');
  } else if (results.length) {
    setStatus(STATUS.COMPLETED, 'Conversion complete', 100);
  } else {
    setStatus(STATUS.FAILED, 'No files were converted');
  }
});

// ---------- feature: volume ----------
const volumePct = document.getElementById('volume-pct');
const volumePctVal = document.getElementById('volume-pct-val');
const volumeCustom = document.getElementById('volume-custom');
const volumeClip = document.getElementById('volume-clip');
const volumePresets = document.getElementById('volume-presets');

[25, 50, 75, 100, 125, 150, 200].forEach(p => {
  const btn = document.createElement('button');
  btn.type = 'button';
  btn.className = 'preset-btn';
  btn.textContent = p + '%';
  btn.dataset.percent = p;
  btn.addEventListener('click', () => {
    volumePct.value = p;
    volumePct.dispatchEvent(new Event('input'));
  });
  volumePresets.appendChild(btn);
});
// The number field holds the exact value; the slider only covers 0 to 300.
function volumePercent() {
  return Math.max(0, Math.min(1000, parseInt(volumeCustom.value, 10) || 0));
}
function updateVolumeUI() {
  const v = volumePercent();
  volumePctVal.textContent = v + '%';
  volumeClip.style.display = v > 100 ? 'block' : 'none';
  volumePresets.querySelectorAll('.preset-btn').forEach(b => b.classList.toggle('active', Number(b.dataset.percent) === v));
  if (volumePreview) volumePreview.gain.gain.value = v / 100;
}

volumePct.addEventListener('input', () => {
  volumeCustom.value = volumePct.value;
  updateVolumeUI();
});
volumeCustom.addEventListener('input', () => {
  volumePct.value = volumePercent();
  updateVolumeUI();
});

// Plays the file with the chosen gain; the slider changes it while it plays.
const btnVolumePreview = document.getElementById('btn-volume-preview');

function stopVolumePreview() {
  if (volumePreview) volumePreview.ctx.close();
  volumePreview = null;
  btnVolumePreview.textContent = 'Preview';
}

btnVolumePreview.addEventListener('click', async () => {
  if (volumePreview) { stopVolumePreview(); return; }
  if (!requireActiveFile('volume-result')) return;
  const item = activeFileItem;
  const ctx = new (window.AudioContext || window.webkitAudioContext)();
  const gain = ctx.createGain();
  gain.gain.value = volumePercent() / 100;
  gain.connect(ctx.destination);
  const current = volumePreview = { ctx, gain };
  btnVolumePreview.textContent = 'Stop preview';
  preview.pause();
  try {
    const buffer = await decodeFile(item);
    if (volumePreview !== current) return; // stopped while decoding
    const source = ctx.createBufferSource();
    source.buffer = buffer;
    source.connect(gain);
    source.onended = () => { if (volumePreview === current) stopVolumePreview(); };
    source.start();
  } catch (e) {
    if (volumePreview === current) stopVolumePreview();
    showResult('volume-result', { ok: false, message: e.message });
  }
});

onAction('btn-volume', async () => {
  if (!requireActiveFile('volume-result')) return;
  try {
    const res = await Operations.volume({
      fileItem: activeFileItem,
      percent: volumePercent(),
    });
    if (res) {
      const msg = res.clipped ? 'Volume adjusted. Some peaks went above the maximum level and were clipped.' : 'Volume adjusted';
      showResult('volume-result', { ok: true, message: msg, blob: res.blob, filename: res.filename });
    }
  } catch (e) {
    showResult('volume-result', { ok: false, message: e.message });
    setStatus(STATUS.FAILED, e.message);
  }
});

// ---------- feature: merge ----------
const mergeList = document.getElementById('merge-list');
const mergeDuration = document.getElementById('merge-duration');

function renderMergeList() {
  mergeList.innerHTML = '';
  allFileItems.forEach((item, i) => {
    const tmpl = document.getElementById('tmpl-merge-item');
    const el = tmpl.content.cloneNode(true).firstElementChild;
    el.dataset.name = item.name;
    el.querySelector('.merge-name').textContent = item.name;
    el.querySelector('.merge-dur').textContent = item.duration != null ? formatTime(item.duration) : '–';
    el.querySelector('.btn-remove').addEventListener('click', () => {
      fileHandler.remove(i);
    });
    el.querySelector('.btn-move[data-dir="up"]').addEventListener('click', () => moveMerge(i, i - 1));
    el.querySelector('.btn-move[data-dir="down"]').addEventListener('click', () => moveMerge(i, i + 1));
    mergeList.appendChild(el);
  });
  updateMergeDuration();
}

function moveMerge(i, j) {
  if (j < 0 || j >= allFileItems.length) return;
  const [moved] = allFileItems.splice(i, 1);
  allFileItems.splice(j, 0, moved);
  // preserve activeFile selection
  fileHandler.render();
  renderMergeList();
}

function updateMergeDuration() {
  let total = 0;
  let any = false;
  for (const it of allFileItems) { if (it.duration != null) { total += it.duration; any = true; } }
  mergeDuration.textContent = any ? `Combined duration: ${formatTime(total)}` : 'Combined duration: –';
}

onAction('btn-merge', async () => {
  if (allFileItems.length < 2) {
    showResult('merge-result', { ok: false, message: 'Add at least two audio files' });
    return;
  }
  try {
    const res = await Operations.merge({
      fileItems: allFileItems,
      onProgress: (p) => setStatus(STATUS.PROCESSING, 'Merging...', p),
    });
    if (res) showResult('merge-result', { ok: true, message: 'Files merged', blob: res.blob, filename: res.filename });
  } catch (e) {
    showResult('merge-result', { ok: false, message: e.message });
    setStatus(STATUS.FAILED, e.message);
  }
});

// ---------- feature: metadata ----------
const metaFields = document.getElementById('metadata-fields');
const metaArtwork = document.getElementById('metadata-artwork');
const metaArtworkFile = document.getElementById('metadata-artwork-file');
const metaArtworkPrev = document.getElementById('metadata-artwork-preview');
const metaReadOnly = document.getElementById('metadata-readonly');
const btnMetaSave = document.getElementById('btn-metadata-save');
let artworkUrl = null;

function renderMetaForm() {
  metaFields.innerHTML = '';
  const editable = !!activeFileItem && canWriteTags(activeFileItem.ext);
  btnMetaSave.disabled = !editable;
  metaReadOnly.style.display = activeFileItem && !editable ? 'block' : 'none';
  metaArtworkFile.style.display = editable ? '' : 'none';
  const order = ['title', 'artist', 'album', 'album-artist', 'genre', 'track-number', 'disc-number', 'release-year', 'composer', 'comment'];
  const labels = {
    title: 'Title', artist: 'Artist', album: 'Album', 'album-artist': 'Album Artist',
    genre: 'Genre', 'track-number': 'Track Number', 'disc-number': 'Disc Number',
    'release-year': 'Release Year', composer: 'Composer', comment: 'Comment',
  };
  order.forEach(key => {
    const wrap = document.createElement('div');
    wrap.className = 'meta-field';
    const lab = document.createElement('label');
    lab.textContent = labels[key];
    const inp = document.createElement('input');
    inp.type = 'text';
    inp.id = `meta-${key}`;
    lab.htmlFor = inp.id;
    inp.readOnly = !editable;
    inp.value = metadata.fields[key] || '';
    inp.addEventListener('input', () => metadata.setField(key, inp.value));
    wrap.appendChild(lab);
    wrap.appendChild(inp);
    metaFields.appendChild(wrap);
  });
  metaArtwork.style.display = editable || metadata.artwork ? 'block' : 'none';
}

function showArtwork() {
  if (artworkUrl) URL.revokeObjectURL(artworkUrl);
  artworkUrl = null;
  metaArtworkPrev.innerHTML = '';
  if (!metadata.artwork) return;
  artworkUrl = URL.createObjectURL(new Blob([metadata.artwork.data], { type: metadata.artwork.type }));
  const img = document.createElement('img');
  img.src = artworkUrl;
  img.alt = 'Album artwork';
  img.style.cssText = 'display:block; max-width:120px; max-height:120px; border:1px solid var(--border); border-radius:6px;';
  metaArtworkPrev.appendChild(img);
}

metaArtworkFile.addEventListener('change', async (e) => {
  const file = e.target.files[0];
  if (!file) return;
  btnMetaSave.disabled = true; // until the image is read
  await metadata.setArtwork(file);
  btnMetaSave.disabled = false;
  showArtwork();
});

async function loadMetadataFor(item) {
  if (item && metadata.item === item) return; // keep unsaved edits when switching tabs
  metadata.clear();
  metaArtworkFile.value = '';
  renderMetaForm();
  showArtwork();
  if (!item) return;
  btnMetaSave.disabled = true; // until the current tags are read
  try {
    await metadata.read(item);
  } catch (e) {
    console.warn('metadata read failed', e);
    showResult('metadata-result', { ok: false, message: 'The existing tags could not be read.' });
  }
  if (item !== activeFileItem) { metadata.clear(); return; }
  renderMetaForm();
  showArtwork();
}

document.getElementById('metadata-form').addEventListener('submit', (e) => e.preventDefault());

btnMetaSave.addEventListener('click', async () => {
  if (!activeFileItem) {
    showResult('metadata-result', { ok: false, message: 'Select an audio file first' });
    return;
  }
  try {
    const blob = await metadata.write(activeFileItem);
    const ext = activeFileItem.ext || '.mp3';
    const name = activeFileItem.name.replace(/\.[^/.]+$/, '') + '_tagged' + ext;
    showResult('metadata-result', { ok: true, message: 'Metadata saved', blob, filename: name });
  } catch (e) {
    showResult('metadata-result', { ok: false, message: e.message });
    setStatus(STATUS.FAILED, e.message);
  }
});

// ---------- init ----------
// Restore saved option values (selects, ranges, numbers) — file selections are never stored.
const rememberControls = document.querySelectorAll('.feature-panel select[id], .feature-panel input[type="range"][id], .feature-panel input[type="number"][id]');
function saveOptions() {
  const options = {};
  rememberControls.forEach((el) => { options[el.id] = el.value; });
  writeSaved({ options });
}
rememberControls.forEach((el) => {
  const v = savedUi.options ? savedUi.options[el.id] : undefined;
  if (v !== undefined) {
    if (el.tagName === 'SELECT') {
      if ([...el.options].some((o) => o.value === String(v))) el.value = v;
    } else {
      el.value = v;
    }
  }
  el.addEventListener('change', saveOptions);
  el.addEventListener('input', saveOptions);
});
// Refresh dependent UI after restoring values.
volumeCustom.dispatchEvent(new Event('input'));

// Ctrl/Cmd+Enter runs the primary action of the active panel.
document.addEventListener('keydown', (e) => {
  if (!(e.ctrlKey || e.metaKey) || e.key !== 'Enter') return;
  const target = e.target;
  if (target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.isContentEditable)) {
    if (!(target.tagName === 'INPUT' && target.type === 'file')) return;
  }
  const panel = document.querySelector('.feature-panel.active');
  if (!panel) return;
  const btn = panel.querySelector('.btn-primary');
  if (!btn || btn.disabled) return;
  e.preventDefault();
  btn.click();
});

const initialPanel = savedUi.panel && document.getElementById('panel-' + savedUi.panel) ? savedUi.panel : 'preview';
showPanel(initialPanel);
