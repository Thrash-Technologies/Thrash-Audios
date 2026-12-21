/**
 * file-handler.js — file input, drag-and-drop, validation, reading.
 */
import { AppState, setState, STATUS, bytesToSize, formatTime, createObjectURL, revokeAllObjectURLs } from './core.js';

const SUPPORTED_TYPES = [
  'audio/mpeg', 'audio/mp3', 'audio/wav', 'audio/x-wav', 'audio/wave',
  'audio/aac', 'audio/x-aac', 'audio/flac', 'audio/ogg', 'audio/opus',
  'audio/mp4', 'audio/x-m4a', 'audio/aiff', 'audio/x-aiff',
];
const SUPPORTED_EXTS = ['.mp3', '.wav', '.aac', '.flac', '.ogg', '.opus', '.m4a', '.aiff', '.aif'];
const MAX_FILE_SIZE = 500 * 1024 * 1024; // 500 MB advisory

export class FileHandler {
  constructor({ onFilesChange }) {
    this.onFilesChange = onFilesChange;
    this.input = document.getElementById('file-input');
    this.browse = document.getElementById('file-browse');
    this.zone = document.getElementById('file-zone');
    this.list = document.getElementById('file-list');
    this.meta = document.getElementById('file-meta');
    this.clearBtn = document.getElementById('file-clear');
    this.tmpl = document.getElementById('tmpl-file-item');

    this.browse.addEventListener('click', () => this.input.click());
    this.input.addEventListener('change', (e) => this.handleFiles(Array.from(e.target.files)));
    this.zone.addEventListener('click', (e) => {
      if (e.target === this.zone || e.target.closest('.file-zone-hint')) this.input.click();
    });

    // drag & drop
    ['dragenter', 'dragover'].forEach(ev => {
      this.zone.addEventListener(ev, (e) => { e.preventDefault(); this.zone.classList.add('dragover'); });
    });
    ['dragleave', 'drop'].forEach(ev => {
      this.zone.addEventListener(ev, (e) => { e.preventDefault(); this.zone.classList.remove('dragover'); });
    });
    this.zone.addEventListener('drop', (e) => this.handleFiles(Array.from(e.dataTransfer.files)));

    this.clearBtn.addEventListener('click', () => this.clear());
  }

  async handleFiles(files) {
    revokeAllObjectURLs();
    const valid = [];
    const errors = [];
    for (const file of files) {
      const res = this.validate(file);
      if (res.ok) valid.push({ file, ...res });
      else errors.push({ name: file.name, reason: res.reason });
    }
    const errorMsg = errors.map(e => `${e.name}: ${e.reason}`).join('; ');
    const items = await Promise.all(valid.map(v => this.buildItem(v.file)));
    AppState.files = items;
    setState({
      files: items,
      activeFile: items[0] || null,
      status: errors.length ? STATUS.FAILED : STATUS.IDLE,
      message: errors.length ? errorMsg : '',
    });
    this.render();
    this.onFilesChange && this.onFilesChange(items);
    return items;
  }

  validate(file) {
    const ext = '.' + file.name.split('.').pop().toLowerCase();
    if (!SUPPORTED_EXTS.includes(ext)) return { ok: false, reason: 'Unsupported file type' };
    if (!SUPPORTED_TYPES.includes(file.type) && file.type !== '') {
      // allow by extension even if mime is generic
    }
    if (file.size > MAX_FILE_SIZE) return { ok: false, reason: `File exceeds ${bytesToSize(MAX_FILE_SIZE)}` };
    if (file.size === 0) return { ok: false, reason: 'Empty file' };
    return { ok: true };
  }

  async buildItem(file) {
    const url = createObjectURL(file);
    let duration = null;
    try {
      duration = await this.probeDuration(file);
    } catch (e) {
      // duration unknown
    }
    return { file, name: file.name, size: file.size, type: file.type, url, duration, ext: '.' + file.name.split('.').pop().toLowerCase() };
  }

  probeDuration(file) {
    return new Promise((resolve, reject) => {
      const audio = new Audio();
      const url = URL.createObjectURL(file);
      let timer = null;
      const cleanup = () => {
        if (timer) clearTimeout(timer);
        URL.revokeObjectURL(url);
        audio.removeEventListener('loadedmetadata', onMeta);
        audio.removeEventListener('error', onErr);
      };
      const onMeta = () => { cleanup(); resolve(audio.duration); };
      const onErr = () => { cleanup(); resolve(null); };
      audio.addEventListener('loadedmetadata', onMeta, { once: true });
      audio.addEventListener('error', onErr, { once: true });
      audio.preload = 'metadata';
      audio.src = url;
      // timeout guard
      timer = setTimeout(() => { cleanup(); resolve(null); }, 10000);
    });
  }

  render() {
    this.list.innerHTML = '';
    this.meta.textContent = '';
    this.clearBtn.style.display = AppState.files.length ? 'block' : 'none';

    AppState.files.forEach((item, i) => {
      const el = this.tmpl.content.cloneNode(true);
      const itemEl = el.firstElementChild;
      itemEl.dataset.name = item.name;
      itemEl.querySelector('.file-name').textContent = item.name;
      itemEl.querySelector('.file-size').textContent = bytesToSize(item.size) +
        (item.duration != null ? `  •  ${formatTime(item.duration)}` : '');
      itemEl.querySelector('.btn-remove').addEventListener('click', () => this.remove(i));
      this.list.appendChild(itemEl);
    });

    if (AppState.files.length) {
      const n = AppState.files.length;
      const totalSize = AppState.files.reduce((s, f) => s + f.size, 0);
      this.meta.textContent = `${n} file(s) selected • ${bytesToSize(totalSize)}`;
    }
  }

  remove(index) {
    const removed = AppState.files.splice(index, 1);
    if (!removed.length) return;
    // revoke removed item url
    try { URL.revokeObjectURL(removed[0].url); } catch (e) {}
    if (AppState.activeFile && AppState.activeFile.name === removed[0].name) {
      AppState.activeFile = AppState.files[0] || null;
    }
    setState({ files: [...AppState.files], activeFile: AppState.activeFile });
    this.render();
    this.onFilesChange && this.onFilesChange(AppState.files);
  }

  clear() {
    AppState.files.forEach(f => {
      try { URL.revokeObjectURL(f.url); } catch (e) {}
    });
    AppState.files = [];
    AppState.activeFile = null;
    setState({ files: [], activeFile: null, status: STATUS.IDLE, message: '' });
    this.input.value = '';
    this.render();
    this.onFilesChange && this.onFilesChange([]);
  }

  getActive() { return AppState.activeFile; }
  setActive(name) {
    AppState.activeFile = AppState.files.find(f => f.name === name) || null;
    setState({ activeFile: AppState.activeFile });
  }
}

