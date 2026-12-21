/* Thrash Audio Tools — draggable trim range selector (two handles + movable selection) */

const STEP = 0.1; // keyboard step (seconds), Shift = 1s
const MIN_GAP = 0.1; // smallest allowed selection

export function createTrimRange(container, { format, onChange }) {
  const state = { duration: 0, start: 0, end: 0, drag: null, grabOffset: 0 };

  container.classList.add('trim-range');
  container.innerHTML = `
    <div class="trim-track" data-track role="group" aria-label="Trim range">
      <div class="trim-selected" data-selected></div>
      <div class="trim-handle trim-handle-start" data-handle="start" role="slider" tabindex="0" aria-label="Trim start"></div>
      <div class="trim-handle trim-handle-end" data-handle="end" role="slider" tabindex="0" aria-label="Trim end"></div>
    </div>
    <div class="trim-labels">
      <span data-label-start></span>
      <span class="trim-duration" data-label-duration></span>
      <span data-label-end></span>
    </div>`;

  const track = container.querySelector('[data-track]');
  const selectedEl = container.querySelector('[data-selected]');
  const startHandle = container.querySelector('[data-handle="start"]');
  const endHandle = container.querySelector('[data-handle="end"]');
  const labelStart = container.querySelector('[data-label-start]');
  const labelEnd = container.querySelector('[data-label-end]');
  const labelDuration = container.querySelector('[data-label-duration]');

  const clamp = (v, min, max) => Math.max(min, Math.min(max, v));
  const round = (v) => Math.round(v * 1000) / 1000;

  function render() {
    const d = state.duration;
    const pct = (t) => (d > 0 ? `${(clamp(t, 0, d) / d) * 100}%` : '0%');
    selectedEl.style.left = pct(state.start);
    selectedEl.style.width = d > 0 ? `${((state.end - state.start) / d) * 100}%` : '0%';
    startHandle.style.left = pct(state.start);
    endHandle.style.left = pct(state.end);

    const disabled = d <= 0;
    container.classList.toggle('disabled', disabled);
    [startHandle, endHandle].forEach((h) => {
      h.setAttribute('aria-disabled', String(disabled));
      h.tabIndex = disabled ? -1 : 0;
    });
    startHandle.setAttribute('aria-valuemin', '0');
    startHandle.setAttribute('aria-valuemax', String(state.end));
    startHandle.setAttribute('aria-valuenow', state.start.toFixed(2));
    startHandle.setAttribute('aria-valuetext', disabled ? 'No audio loaded' : format(state.start));
    endHandle.setAttribute('aria-valuemin', String(state.start));
    endHandle.setAttribute('aria-valuemax', String(d));
    endHandle.setAttribute('aria-valuenow', state.end.toFixed(2));
    endHandle.setAttribute('aria-valuetext', disabled ? 'No audio loaded' : format(state.end));

    if (disabled) {
      labelStart.textContent = '--:--.---';
      labelEnd.textContent = '--:--.---';
      labelDuration.textContent = 'Selected: --';
    } else {
      labelStart.textContent = format(state.start);
      labelEnd.textContent = format(state.end);
      labelDuration.textContent = `Selected: ${format(state.end - state.start)}`;
    }
  }

  function emit() {
    render();
    if (typeof onChange === 'function') onChange(state.start, state.end);
  }

  function timeFromX(clientX) {
    const rect = track.getBoundingClientRect();
    const ratio = rect.width > 0 ? clamp((clientX - rect.left) / rect.width, 0, 1) : 0;
    return ratio * state.duration;
  }

  track.addEventListener('pointerdown', (e) => {
    if (state.duration <= 0) return;
    if (e.button !== undefined && e.button !== 0) return;
    const t = timeFromX(e.clientX);
    let target;
    if (e.target === startHandle) target = 'start';
    else if (e.target === endHandle) target = 'end';
    else if (t > state.start && t < state.end) {
      target = 'move';
      state.grabOffset = t - state.start;
    } else target = Math.abs(t - state.start) <= Math.abs(t - state.end) ? 'start' : 'end';

    state.drag = target;
    track.setPointerCapture(e.pointerId);
    e.preventDefault();
    if (target === 'start' || target === 'end') {
      // A click on the empty track moves the nearest handle there.
      if (e.target !== startHandle && e.target !== endHandle) {
        const snapped = round(clamp(t, 0, state.duration));
        if (target === 'start') state.start = clamp(snapped, 0, state.end - MIN_GAP);
        else state.end = clamp(snapped, state.start + MIN_GAP, state.duration);
        emit();
      }
    }
    (target === 'end' ? endHandle : startHandle).focus({ preventScroll: true });
  });

  track.addEventListener('pointermove', (e) => {
    if (!state.drag || state.duration <= 0) return;
    e.preventDefault();
    const snapped = round(timeFromX(e.clientX));
    if (state.drag === 'start') {
      state.start = clamp(snapped, 0, state.end - MIN_GAP);
    } else if (state.drag === 'end') {
      state.end = clamp(snapped, state.start + MIN_GAP, state.duration);
    } else {
      const span = state.end - state.start;
      const nextStart = clamp(round(timeFromX(e.clientX) - state.grabOffset), 0, state.duration - span);
      state.start = nextStart;
      state.end = nextStart + span;
    }
    emit();
  });

  const stopDrag = (e) => {
    if (!state.drag) return;
    state.drag = null;
    try { track.releasePointerCapture(e.pointerId); } catch { /* already released */ }
  };
  track.addEventListener('pointerup', stopDrag);
  track.addEventListener('pointercancel', stopDrag);

  function onHandleKey(e, which) {
    if (state.duration <= 0) return;
    const step = e.shiftKey ? 1 : STEP;
    let handled = true;
    if (e.key === 'ArrowLeft' || e.key === 'ArrowDown') {
      if (which === 'start') state.start = clamp(round(state.start - step), 0, state.end - MIN_GAP);
      else state.end = clamp(round(state.end - step), state.start + MIN_GAP, state.duration);
    } else if (e.key === 'ArrowRight' || e.key === 'ArrowUp') {
      if (which === 'start') state.start = clamp(round(state.start + step), 0, state.end - MIN_GAP);
      else state.end = clamp(round(state.end + step), state.start + MIN_GAP, state.duration);
    } else if (e.key === 'Home') {
      if (which === 'start') state.start = 0;
      else state.end = clamp(state.start + MIN_GAP, 0, state.duration);
    } else if (e.key === 'End') {
      if (which === 'start') state.start = clamp(state.end - MIN_GAP, 0, state.duration);
      else state.end = state.duration;
    } else {
      handled = false;
    }
    if (!handled) return;
    e.preventDefault();
    emit();
  }
  startHandle.addEventListener('keydown', (e) => onHandleKey(e, 'start'));
  endHandle.addEventListener('keydown', (e) => onHandleKey(e, 'end'));

  function setDuration(duration) {
    const d = Number.isFinite(duration) && duration > 0 ? duration : 0;
    state.duration = d;
    state.start = 0;
    state.end = d;
    state.drag = null;
    render();
  }

  function setRange(start, end) {
    if (state.duration <= 0) return;
    const s = clamp(Number(start) || 0, 0, state.duration);
    const e = clamp(Number(end) || 0, 0, state.duration);
    if (e - s < 0.001) return;
    state.start = s;
    state.end = e;
    render();
  }

  setDuration(0);

  return {
    setDuration,
    setRange,
    getRange: () => ({ start: state.start, end: state.end }),
  };
}
