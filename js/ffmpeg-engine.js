/**
 * ffmpeg-engine.js — lazy FFmpeg.wasm engine (Web Worker isolation).
 *
 * Expects FFmpeg core assets under assets/ffmpeg/:
 *   core.js  (ffmpeg-core.js script)
 *   core.wasm
 *
 * Place the real @ffmpeg/core build there. Operations that need format
 * conversion beyond WAV will report a clear error until the core is present.
 */

import { setStatus, STATUS } from './core.js';

const CORE_JS = 'assets/ffmpeg/ffmpeg-core.js';
const CORE_WASM = 'assets/ffmpeg/core.wasm';

let FFmpeg = null;
let ffmpeg = null;
let loading = false;
let ready = false;
let initError = null;

export const FFmpegEngine = {
  get ready() { return ready; },
  get error() { return initError; },

  async load() {
    if (ready) return ffmpeg;
    if (loading) return waitForLoad();
    loading = true;
    setStatus(STATUS.LOADING, 'Loading FFmpeg.wasm engine...');

    try {
      // Dynamically import the ffmpeg-core script (exposes createFFmpeg globally or as module)
      await importScript(CORE_JS);
      const ffmpegModule = await loadFFmpegModule();
      FFmpeg = ffmpegModule.createFFmpeg || ffmpegModule.default;
      if (!FFmpeg) throw new Error('createFFmpeg not found in core bundle');

      ffmpeg = FFmpeg({
        log: true,
        corePath: CORE_WASM,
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
    }
  },

  async run(args, inputs = {}, outputs = ['output']) {
    if (!ready) await this.load();
    // clean previous files
    try { ffmpeg.FS('unlink', 'output'); } catch (e) {}
    Object.keys(inputs).forEach(name => {
      const { data } = inputs[name];
      ffmpeg.FS('writeFile', name, data);
    });
    await ffmpeg.run(...args);
    const data = ffmpeg.FS('readFile', 'output');
    // cleanup
    try { ffmpeg.FS('unlink', 'output'); } catch (e) {}
    Object.keys(inputs).forEach(name => {
      try { ffmpeg.FS('unlink', name); } catch (e) {}
    });
    return data;
  },

  reset() {
    ready = false;
    ffmpeg = null;
    initError = null;
    setStatus(STATUS.IDLE, 'Engine reset');
  },
};

function waitForLoad() {
  return new Promise((resolve, reject) => {
    const tick = () => {
      if (ready) resolve(ffmpeg);
      else if (initError) reject(initError);
      else if (loading) setTimeout(tick, 100);
      else reject(new Error('Engine load stopped'));
    };
    tick();
  });
}

async function importScript(url) {
  return new Promise((resolve, reject) => {
    const s = document.createElement('script');
    s.src = url;
    s.onload = resolve;
    s.onerror = () => reject(new Error(`Failed to load ${url}`));
    document.head.appendChild(s);
  });
}

async function loadFFmpegModule() {
  // If a global createFFmpeg was exposed by the script:
  if (window.createFFmpeg) return { createFFmpeg: window.createFFmpeg };
  // Otherwise attempt dynamic import if the core exposes ESM
  try {
    const mod = await import(CORE_JS);
    return mod;
  } catch (e) {
    throw new Error('FFmpeg core module not available. Add @ffmpeg/core assets to assets/ffmpeg/.');
  }
}
