/*
 * Registers sw.js. FFmpeg needs a page that was loaded through it, so the
 * first visit reloads once as soon as the worker is running.
 * Copyright (C) 2026 Muhammad Zaini. SPDX-License-Identifier: GPL-3.0-or-later
 */
(function () {
  if (!('serviceWorker' in navigator) || !window.isSecureContext) return;
  var KEY = 'sw-reloaded';

  function reloadOnce() {
    if (window.crossOriginIsolated || sessionStorage.getItem(KEY)) return;
    sessionStorage.setItem(KEY, '1');
    location.reload();
  }

  if (window.crossOriginIsolated) sessionStorage.removeItem(KEY);
  navigator.serviceWorker.register('sw.js').then(function (registration) {
    var worker = registration.installing || registration.waiting;
    if (!worker) return reloadOnce();
    worker.addEventListener('statechange', function () {
      if (worker.state === 'activated') reloadOnce();
    });
  }).catch(function (error) {
    console.warn('Service worker not available, FFmpeg tools may not work:', error);
  });
})();
