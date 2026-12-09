/**
 * app.js — main application wiring.
 */
import { AppState, setState, setStatus, STATUS, onStateChange, formatTime, bytesToSize, revokeAllObjectURLs } from './core.js';
import { FileHandler } from './file-handler.js';
import { AudioPreview } from './audio-preview.js';
import * as Waveform from './waveform.js';
import { Operations, cancel } from './audio-operations.js';
import { MetadataHandler } from './metadata-handler.js';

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

// ---------- navigation ----------
function showPanel(name) {
  currentPanel = name;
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
  if (name === 'metadata' && activeFileItem) {
    renderMetaForm();
    loadMetadataFor(activeFileItem);
  }
  if (name === 'preview' && activeFileItem) {
    preview.load(activeFileItem);
    loadWaveformFor(activeFileItem, false);
  }
  clearStatus();
}

navBtns.forEach(b => b.addEventListener('click', () => showPanel(b.dataset.feature)));

// ---------- file handling ----------
const fileHandler = new FileHandler({
  onFilesChange: (items) => {
    allFileItems = items;
    activeFileItem = items[0] || null;
    if (currentPanel === 'preview' || currentPanel === 'trim' || currentPanel === 'convert' ||
        currentPanel === 'volume' || currentPanel === 'metadata') {
      if (activeFileItem) {
        preview.load(activeFileItem);
        loadWaveformFor(activeFileItem, currentPanel === 'preview');
      }
      updateFileMetaDisplay();
    }
    if (currentPanel === 'merge') renderMergeList();
  },
});

function updateFileMetaDisplay() {
  const el = document.getElementById('file-meta');
  if (!activeFileItem) { el.textContent = ''; return; }
  const d = activeFileItem.duration != null ? ` • ${formatTime(activeFileItem.duration)}` : '';
  el.textContent = `${activeFileItem.name} • ${bytesToSize(activeFileItem.size)}${d}`;
}

// ---------- waveform ----------
async function loadWaveformFor(item, spectrum) {
  if (!item) return;
  try {
    await Waveform.loadWaveform(item, { onSeekCallback: (t) => previewSeek(t), showSpectrum: spectrum });
    Waveform.drawPlaybackPosition(preview.audio.currentTime);
  } catch (e) {
    console.warn('Waveform load failed', e);
  }
}

function previewSeek(time) {
  preview.audio.currentTime = time;
}

preview.audio.addEventListener('timeupdate', () => {
  Waveform.drawPlaybackPosition(preview.audio.currentTime);
});

// ---------- status ----------
function clearStatus() {
  statusCard.style.display = 'none';
  setStatus(STATUS.IDLE, '');
}

function showStatus(status, message, progress) {
  statusCard.style.display = 'block';
  statusValue.textContent = status;
  progressValue.textContent = progress != null ? `${progress}%` : '';
  if (progress != null) progressFill.style.width = `${progress}%`;
  statusMsg.textContent = message;
  btnCancel.style.display = status === STATUS.PROCESSING ? 'block' : 'none';
  btnReset.style.display = status === STATUS.FAILED ? 'block' : 'none';
}

btnCancel.addEventListener('click', () => {
  cancel();
  preview.pause();
  setStatus(STATUS.CANCELLED, 'Cancelled by user');
  statusCard.style.display = 'none';
});

onStateChange((state) => {
  showStatus(state.status, state.message, state.progress);
});

// ---------- results ----------
function showResult(containerId, { ok, message, blob, filename }) {
  const el = document.getElementById(containerId);
  el.style.display = 'block';
  el.className = 'result-area ' + (ok ? 'ok' : 'err');
  el.innerHTML = '';
  const p = document.createElement('p');
  p.textContent = message;
  el.appendChild(p);
  if (blob && filename) {
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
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

// ---------- feature: trim ----------
const trimStart = document.getElementById('trim-start');
const trimEnd = document.getElementById('trim-end');
const trimFormat = document.getElementById('trim-format');
const trimDurationEl = document.getElementById('trim-duration');
const trimRange = document.getElementById('trim-range');
const rangeMin = document.getElementById('range-min-label');
const rangeMax = document.getElementById('range-max-label');

function updateTrimRangeUI() {
  if (!activeFileItem) return;
  const dur = activeFileItem.duration || 0;
  rangeMin.textContent = formatTime(0);
  rangeMax.textContent = formatTime(dur);
  trimRange.max = 1000;
  trimRange.value = 1000;
  trimStart.value = formatTime(0);
  trimEnd.value = formatTime(dur);
  trimDurationEl.textContent = formatTime(dur);
}
updateTrimRangeUI();
onStateChange(() => { if (currentPanel === 'trim') updateTrimRangeUI(); });

trimRange.addEventListener('input', () => {
  if (!activeFileItem) return;
  const dur = activeFileItem.duration || 0;
  const v = parseFloat(trimRange.value) / 1000;
  trimStart.value = formatTime(0);
  trimEnd.value = formatTime(dur * v);
  trimDurationEl.textContent = formatTime(dur * v);
});

function validateTrim() {
  const s = parseTime(trimStart.value);
  const e = parseTime(trimEnd.value);
  if (s == null || e == null) throw new Error('Enter valid start and end times (e.g. 0:00.000)');
  if (s >= e) throw new Error('Start time must be earlier than end time');
  const dur = activeFileItem.duration || 0;
  if (e > dur) throw new Error(`End time exceeds audio duration (${formatTime(dur)})`);
  return { s, e };
}

document.getElementById('btn-trim-preview').addEventListener('click', async () => {
  try {
    const { s, e } = validateTrim();
    previewSeek(s);
    preview.audio.currentTime = s;
    await preview.play();
    setTimeout(() => { preview.pause(); preview.audio.currentTime = s; }, (e - s) * 1000);
  } catch (e) { showResult('trim-result', { ok: false, message: e.message }); }
});

document.getElementById('btn-trim').addEventListener('click', async () => {
  if (!activeFileItem) return;
  try {
    const res = await Operations.trim({
      fileItem: activeFileItem,
      start: trimStart.value,
      end: trimEnd.value,
      format: trimFormat.value,
      onProgress: (p) => setStatus(STATUS.PROCESSING, 'Trimming...', p),
    });
    if (res) showResult('trim-result', { ok: true, message: 'Segment exported', blob: res.blob, filename: res.filename });
  } catch (e) {
    showResult('trim-result', { ok: false, message: e.message });
    setStatus(STATUS.FAILED, e.message);
  }
});

// ---------- feature: convert ----------
const convertFormat = document.getElementById('convert-format');
document.getElementById('btn-convert').addEventListener('click', async () => {
  if (!activeFileItem) return;
  try {
    const res = await Operations.convert({
      fileItem: activeFileItem,
      format: convertFormat.value,
      bitrate: document.getElementById('convert-bitrate').value,
      rate: document.getElementById('convert-rate').value,
      channels: document.getElementById('convert-channels').value,
      onProgress: (p) => setStatus(STATUS.PROCESSING, 'Converting...', p),
    });
    if (res) showResult('convert-result', { ok: true, message: 'Conversion complete', blob: res.blob, filename: res.filename });
  } catch (e) {
    showResult('convert-result', { ok: false, message: e.message });
    setStatus(STATUS.FAILED, e.message);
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
  btn.addEventListener('click', () => {
    volumePct.value = p;
    volumePctVal.textContent = p + '%';
    volumeCustom.value = p;
    updatePresetUI(btn);
    volumePct.dispatchEvent(new Event('input'));
  });
  volumePresets.appendChild(btn);
});
function updatePresetUI(active) {
  volumePresets.querySelectorAll('.preset-btn').forEach(b => b.classList.toggle('active', b === active));
}

volumePct.addEventListener('input', () => {
  volumePctVal.textContent = volumePct.value + '%';
  volumeCustom.value = volumePct.value;
  volumeClip.style.display = volumePct.value > 100 ? 'block' : 'none';
});
volumeCustom.addEventListener('input', () => {
  const v = Math.max(0, Math.min(1000, parseInt(volumeCustom.value, 10) || 0));
  volumePct.value = v;
  volumePctVal.textContent = v + '%';
  volumeClip.style.display = v > 100 ? 'block' : 'none';
});

document.getElementById('btn-volume-preview').addEventListener('click', async () => {
  if (!activeFileItem) return;
  // preview just plays original; full preview needs offline render (skip for brevity)
  previewSeek(0);
  await preview.play();
});

document.getElementById('btn-volume').addEventListener('click', async () => {
  if (!activeFileItem) return;
  try {
    const res = await Operations.volume({
      fileItem: activeFileItem,
      percent: parseInt(volumePct.value, 10),
      onProgress: (p) => setStatus(STATUS.PROCESSING, 'Adjusting volume...', p),
    });
    if (res) {
      const msg = res.clipped ? 'Adjusted (clipping may occur above 0 dB)' : 'Volume adjusted';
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
      fileHandler.remove(allFileItems.findIndex(f => f.name === item.name));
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

document.getElementById('btn-merge').addEventListener('click', async () => {
  if (allFileItems.length < 2) {
    showResult('merge-result', { ok: false, message: 'Add at least two audio files' });
    return;
  }
  try {
    const res = await Operations.merge({
      fileItems: allFileItems,
      format: 'wav',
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

function renderMetaForm() {
  metaFields.innerHTML = '';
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
    inp.value = metadata.fields[key] || '';
    inp.addEventListener('input', () => metadata.setField(key, inp.value));
    wrap.appendChild(lab);
    wrap.appendChild(inp);
    metaFields.appendChild(wrap);
  });
  metaArtwork.style.display = activeFileItem ? 'block' : 'none';
}

metaArtworkFile.addEventListener('change', (e) => {
  if (!e.target.files[0]) return;
  metadata.setArtwork(e.target.files[0]);
  metaArtworkPrev.innerHTML = '';
  const img = document.createElement('img');
  img.src = URL.createObjectURL(e.target.files[0]);
  metaArtworkPrev.appendChild(img);
});

async function loadMetadataFor(item) {
  if (!item) return;
  try {
    await metadata.read(item);
    renderMetaForm();
    metaArtwork.style.display = ['.mp3', '.ogg', '.flac', '.m4a'].includes(item.ext) ? 'block' : 'none';
    metaArtworkPrev.innerHTML = '';
    if (metadata.artwork && metadata.artwork.data) {
      const img = document.createElement('img');
      img.src = URL.createObjectURL(new Blob([metadata.artwork.data], { type: metadata.artwork.type }));
      img.style.maxWidth = '120px';
      img.style.maxHeight = '120px';
      img.style.border = '1px solid var(--border)';
      img.style.borderRadius = '6px';
      img.style.display = 'block';
      metaArtworkPrev.appendChild(img);
    }
  } catch (e) {
    console.warn('metadata read failed', e);
  }
}

document.getElementById('metadata-form').addEventListener('submit', (e) => e.preventDefault());

document.getElementById('btn-metadata-save').addEventListener('click', async () => {
  if (!activeFileItem) {
    showResult('metadata-result', { ok: false, message: 'Select an audio file first' });
    return;
  }
  try {
    const blob = await metadata.write(activeFileItem);
    const name = activeFileItem.name.replace(/\.[^/.]+$/, '') + '_tagged.mp3';
    showResult('metadata-result', { ok: true, message: 'Metadata saved', blob, filename: name });
  } catch (e) {
    showResult('metadata-result', { ok: false, message: e.message });
    setStatus(STATUS.FAILED, e.message);
  }
});

// ---------- init ----------
fileHandler.onFilesChange = (items) => {
  allFileItems = items;
  activeFileItem = items[0] || null;
  if (activeFileItem) {
    preview.load(activeFileItem);
    loadWaveformFor(activeFileItem, currentPanel === 'preview');
    updateFileMetaDisplay();
    if (currentPanel === 'metadata') {
      renderMetaForm();
      loadMetadataFor(activeFileItem);
    }
  } else {
    preview.unload();
    Waveform.teardown();
    updateFileMetaDisplay();
  }
  if (currentPanel === 'merge') renderMergeList();
};

// kick off with any pre-selected files (none on fresh load)
showPanel('preview');
