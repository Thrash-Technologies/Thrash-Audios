/**
 * audio-preview.js — native HTML audio preview.
 */
import { formatTime } from './core.js';

export class AudioPreview {
  constructor() {
    this.audio = document.getElementById('preview-audio');
    this.seek = document.getElementById('playback-seek');
    this.currentEl = document.getElementById('playback-current');
    this.durEl = document.getElementById('playback-duration');
    this.currentUrl = null;
    this.duration = 0;
    this._boundTimeUpdate = () => this.onTimeUpdate();
    this._boundEnded = () => this.onEnded();
    this.audio.addEventListener('timeupdate', this._boundTimeUpdate);
    this.audio.addEventListener('ended', this._boundEnded);
    this.seek.addEventListener('input', () => this.onSeekInput());
    this.seek.addEventListener('change', () => this.onSeekChange());
  }

  load(fileItem) {
    this.unload();
    if (!fileItem) return;
    this.currentUrl = URL.createObjectURL(fileItem.file);
    this.audio.src = this.currentUrl;
    this.duration = fileItem.duration || 0;
    this.durEl.textContent = this.duration > 0 ? formatTime(this.duration) : '0:00';
    this.seek.max = 1000;
    this.seek.value = 0;
    this.currentEl.textContent = '0:00';
    this.audio.load();
  }

  play() { return this.audio.play(); }
  pause() { this.audio.pause(); }

  // Play from start to end, then return to the start. Pausing cancels the stop.
  async playSegment(start, end) {
    this.pause();
    if (this._segment) this.audio.removeEventListener('timeupdate', this._segment);
    this.audio.currentTime = start;
    const check = this._segment = () => {
      const done = this.audio.currentTime >= end;
      if (!done && !this.audio.paused) return;
      this.audio.removeEventListener('timeupdate', check);
      if (done) { this.pause(); this.audio.currentTime = start; }
    };
    await this.audio.play();
    this.audio.addEventListener('timeupdate', check);
  }

  unload() {
    this.pause();
    if (this.currentUrl) {
      try { URL.revokeObjectURL(this.currentUrl); } catch (e) {}
      this.currentUrl = null;
    }
    this.audio.removeAttribute('src');
    this.audio.load();
    this.duration = 0;
    this.durEl.textContent = '0:00';
    this.currentEl.textContent = '0:00';
    this.seek.value = 0;
  }

  onTimeUpdate() {
    if (Number.isFinite(this.audio.duration)) this.duration = this.audio.duration;
    const pct = this.duration > 0 ? (this.audio.currentTime / this.duration) * 1000 : 0;
    this.seek.value = pct;
    this.currentEl.textContent = formatTime(this.audio.currentTime);
  }

  onEnded() { this.seek.value = 0; this.currentEl.textContent = '0:00'; }

  onSeekInput() {
    this.currentEl.textContent = formatTime((this.seek.value / 1000) * this.duration);
  }
  onSeekChange() {
    this.audio.currentTime = (this.seek.value / 1000) * this.duration;
  }

  setVolume(v) { this.audio.volume = Math.max(0, Math.min(1, v)); }

  destroy() {
    this.audio.removeEventListener('timeupdate', this._boundTimeUpdate);
    this.audio.removeEventListener('ended', this._boundEnded);
    this.unload();
  }
}
