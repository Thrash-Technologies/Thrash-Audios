<div align="left">

# Thrash Audio Tools

**Local-first browser audio utilities — trim, convert, adjust volume, merge, visualize, and edit metadata, all on your device.**

![GitHub Pages](https://img.shields.io/badge/GitHub_Pages-fed001?logo=githubpages&logoColor=1a1a00)
![HTML5](https://img.shields.io/badge/HTML5-2d2d2d?logo=html5&logoColor=fed001)
![JavaScript](https://img.shields.io/badge/JavaScript-fed001?logo=javascript&logoColor=1a1a00)
![Web_Audio_API](https://img.shields.io/badge/Web_Audio_API-2d2d2d)
![FFmpeg_wasm](https://img.shields.io/badge/FFmpeg_wasm-fed001)
![GPL-3.0](https://img.shields.io/badge/GPL-3.0-2d2d2d)

</div>

## Preview

<p align="center">
  <img src="assets/screenshots/01-home.png" width="48%" alt="Thrash Audio Tools home screen with tool navigation">
  <img src="assets/screenshots/02-preview.png" width="48%" alt="Audio visualizer with waveform, spectrum and playback position">
</p>

<p align="center">
  <img src="assets/screenshots/04-convert.png" width="48%" alt="Audio converter with format, bitrate and channel options">
  <img src="assets/screenshots/08-mobile-preview.png" width="24%" alt="Mobile layout of the audio visualizer">
</p>

> Every panel runs on the visitor's device — open a file, adjust, export. No uploads.

## Features
- **Audio Visualizer:** decode samples locally — render waveform, spectrum, playback position, and format metadata without uploading.
- **Audio Trimmer:** drag the start/end handles (or move the selected range) to pick a segment, or type exact times — the result is a WAV file.
- **Audio Converter:** switch between WAV, MP3, AAC, FLAC, OGG, Opus, M4A — bitrate, sample rate, and channels respected. Turn on "Convert all loaded files" to convert the whole queue in one pass, with a download link for each result. When several files are loaded, click one to use it in the single-file tools.
- **Volume Adjuster:** from 0% to 1000%, with a preview at the chosen level and a warning when peaks were clipped.
- **Audio Merger:** join multiple files in chosen order — combined duration shown, originals untouched. Files with different sample rates and channel layouts are converted to a common format.
- **Metadata Editor:** read tags from MP3 (ID3v2), FLAC/OGG/Opus (Vorbis comments), M4A/AAC (MP4 atoms) and WAV (INFO); edit and save ID3v2.4 tags for MP3. Tags of other formats are read-only, and MP3 tags the editor does not show are kept.

## Runs fully in the browser

All processing happens on your device. FFmpeg.wasm is bundled under `assets/ffmpeg/` (loader, core and WASM), so no CDN or server is used. On the first visit the service worker `sw.js` is installed and the page reloads once: FFmpeg needs `SharedArrayBuffer`, which is only available on pages with the headers that `sw.js` adds.

The app also works offline after the first visit. FFmpeg (about 25 MB) is stored the first time a tool needs it, so run one conversion online before you need it offline. Your files are never cached.

## Installation
```bash
# 1. Clone the repo
git clone https://github.com/Thrash-Technologies/Thrash-Audios.git
# 2. Enter the project
cd Thrash-Audios
# 3. Serve locally
python3 -m http.server 8000
# 4. Open http://localhost:8000
```

## Usage
```bash
# 1. Drop audio files into the input zone
# 2. Pick a utility from the nav
# 3. Set start/end, format, or gain
# 4. Download the local output
```

Options and the active tool are remembered in local storage. Drop files anywhere on the page or paste them.

| Shortcut | Action |
| --- | --- |
| `Ctrl+O` | Choose files |
| `Ctrl+V` | Paste copied files or a screenshot |
| `Ctrl+Enter` | Run the active tool, also while typing in a field |

On macOS use `Cmd` instead of `Ctrl`.

## FFmpeg.wasm core
| Type | Content | Fields |
|---|---|---|
| Required for non-WAV output | FFmpeg core bundle | ffmpeg-core.js, core.wasm |
| Build | single-threaded baseline | assets/ffmpeg/ |

> The core is already included in assets/ffmpeg/. Conversion to MP3/AAC/FLAC/OGG/Opus/M4A uses it.

## Project structure
```
thrash-audio-tools/
├── index.html        # app shell   #
├── css/style.css     # dark styles #
├── css/trim-range.css# drag trim range styles #
├── css/shell.css    # header, tabs and drop zone, shared #
├── sw.js            # FFmpeg headers and offline copy #
├── js/register-sw.js# installs sw.js #
├── js/shell.js      # page-wide drop, paste and shortcuts, shared #
├── js/app.js         # feature wiring #
├── js/trim-range.js  # drag trim range selector #
├── js/core.js        # state, status, WAV encoder #
├── js/file-handler.js# file input and validation #
├── js/audio-preview.js# native playback #
├── js/waveform.js    # Web Audio API rendering #
├── js/ffmpeg-engine.js# lazy FFmpeg.wasm loader #
├── js/audio-operations.js# trim/convert/volume/merge #
├── js/metadata-handler.js# ID3/Vorbis tags #
├── manifest.json     # PWA manifest #
├── LICENSE           # GPL-3.0 #
└── README.md         # this file #
```

> Processing stays on your device — no audio leaves the browser.

## License
GPL-3.0. See LICENSE.

## Privacy
No uploads, no accounts, no tracking, no analytics.

## Connect
[![Thrash Tech](https://img.shields.io/badge/Thrash_Tech-fed001?logo=github&logoColor=1a1a00)](https://github.com/Thrash-Technologies)
