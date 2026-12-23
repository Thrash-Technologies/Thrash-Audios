/**
 * ffmpeg-engine.js — lazy FFmpeg.wasm engine.
 *
 * All assets are bundled locally under assets/ffmpeg/ so the app keeps
 * working on GitHub Pages (and offline) without any CDN:
 *   ffmpeg.min.js         @ffmpeg/ffmpeg 0.11.6 loader (exposes window.FFmpeg)
 *   ffmpeg-core.js        @ffmpeg/core 0.11.0 Emscripten core
 *   ffmpeg-core.wasm
 *   ffmpeg-core.worker.js
 *   046d...js             loader web-worker chunk (path is fixed inside the build)
 */

import { setStatus, STATUS } from './core.js';

const LOADER_JS = 'assets/ffmpeg/ffmpeg.min.js?v=2';
const CORE_JS = 'assets/ffmpeg/ffmpeg-core.js?v=2';

let ffmpeg = null;
let loading = false;
let ready = false;
let initError = null;
let loadPromise = null;
let rejectRun = null; // set while a command is running
const logLines = [];  // recent FFmpeg output, used to explain a failed run

function absolute(path) {
  return new URL(path, document.baseURI).href;
}

function loadScript(src) {
  return new Promise((resolve, reject) => {
    const s = document.createElement('script');
    s.src = src;
    s.async = true;
    s.onload = () => resolve();
    s.onerror = () => reject(new Error(`Failed to load ${src}`));
    document.head.appendChild(s);
  });
}

// FFmpeg.wasm does not report an exit code, so explain a missing output from its log.
function explainFailure() {
  const log = logLines.join('\n');
  if (/Invalid data found|could not find codec parameters|failed to read frame size|misdetection possible/i.test(log)) {
    return new Error('This file could not be read as audio. It may be damaged or in an unsupported format.');
  }
  if (/matches no streams|does not contain any stream/i.test(log)) return new Error('This file has no audio track.');
  if (/Error (initializing output stream|while opening encoder)|encoder setup failed/i.test(log)) {
    return new Error('This combination of format, bitrate, sample rate and channels is not supported. Try another bitrate or sample rate.');
  }
  return new Error('FFmpeg could not convert this file.');
}

export const FFmpegEngine = {
  get ready() { return ready; },
  get error() { return initError; },

  load() {
    if (ready) return Promise.resolve(ffmpeg);
    if (loadPromise) return loadPromise;

    loadPromise = (async () => {
      loading = true;
      setStatus(STATUS.LOADING, 'Loading FFmpeg.wasm engine...');
      try {
        if (!window.FFmpeg || !window.FFmpeg.createFFmpeg) {
          await loadScript(absolute(LOADER_JS));
        }
        const createFFmpeg = window.FFmpeg && window.FFmpeg.createFFmpeg;
        if (typeof createFFmpeg !== 'function') {
          throw new Error('FFmpeg loader did not expose createFFmpeg');
        }

        ffmpeg = createFFmpeg({
          log: false,
          corePath: absolute(CORE_JS),
        });
        ffmpeg.setLogger(({ message }) => {
          logLines.push(String(message));
          if (logLines.length > 200) logLines.shift();
        });
        await ffmpeg.load();

        ready = true;
        initError = null;
        return ffmpeg;
      } catch (e) {
        initError = e;
        ready = false;
        setStatus(STATUS.FAILED, `FFmpeg engine failed: ${e.message}`);
        throw e;
      } finally {
        loading = false;
        if (!ready) loadPromise = null;
      }
    })();

    return loadPromise;
  },

  async run(args, inputs, outputName) {
    await this.load();
    const ff = ffmpeg;
    const unlink = (name) => { try { ff.FS('unlink', name); } catch (e) { /* not there */ } };
    logLines.length = 0;
    unlink(outputName);
    Object.entries(inputs).forEach(([name, { data }]) => ff.FS('writeFile', name, data));
    try {
      // ffmpeg.run() never settles after exit(), so cancel() rejects this promise itself.
      await new Promise((resolve, reject) => {
        rejectRun = reject;
        ff.run(...args).then(resolve, reject);
      });
      if (!ff.FS('readdir', '.').includes(outputName)) throw explainFailure();
      const data = ff.FS('readFile', outputName);
      if (!data.length) throw explainFailure();
      return data;
    } finally {
      rejectRun = null;
      if (ff === ffmpeg) [outputName, ...Object.keys(inputs)].forEach(unlink);
    }
  },

  // Stop the running command. The engine is loaded again on the next use.
  cancel() {
    if (!rejectRun) return;
    const reject = rejectRun;
    const ff = ffmpeg;
    ready = false;
    ffmpeg = null;
    loadPromise = null;
    try { ff.exit(); } catch (e) { /* exit() reports its own status by throwing */ }
    reject(new Error('Cancelled'));
  },

  reset() {
    ready = false;
    ffmpeg = null;
    initError = null;
    loadPromise = null;
    loading = false;
    setStatus(STATUS.IDLE, 'Engine reset');
  },
};
