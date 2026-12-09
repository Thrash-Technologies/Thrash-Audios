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
        await ffmpeg.load();

        ready = true;
        initError = null;
        setStatus(STATUS.IDLE, 'FFmpeg engine ready');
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

  async run(args, inputs = {}, outputs = ['output']) {
    if (!ready) await this.load();
    const outputName = outputs[0] || 'output';

    Object.keys(inputs).forEach((name) => {
      const { data } = inputs[name];
      try { ffmpeg.FS('unlink', name); } catch (e) {}
      ffmpeg.FS('writeFile', name, data);
    });
    try { ffmpeg.FS('unlink', outputName); } catch (e) {}

    await ffmpeg.run(...args);

    const data = ffmpeg.FS('readFile', outputName);

    try { ffmpeg.FS('unlink', outputName); } catch (e) {}
    Object.keys(inputs).forEach((name) => {
      try { ffmpeg.FS('unlink', name); } catch (e) {}
    });
    return data;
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
