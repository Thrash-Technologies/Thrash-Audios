/*
 * Thrash Audio Tools: service worker.
 *
 *  1. Adds the headers that FFmpeg needs (SharedArrayBuffer only exists on
 *     isolated pages, and GitHub Pages cannot send these headers itself).
 *  2. Keeps a copy of the app for offline use. App files come from the network
 *     first, so a new version is used at once. FFmpeg is about 25 MB: it is
 *     stored the first time a tool needs it and then read from the cache.
 *
 * Your media files are never stored here.
 * Copyright (C) 2026 Muhammad Zaini. SPDX-License-Identifier: GPL-3.0-or-later
 */
const APP = 'thrash-audios-app';
const ENGINE = 'thrash-audios-ffmpeg-0.11.0'; // change this when assets/ffmpeg changes

self.addEventListener('install', () => self.skipWaiting());

self.addEventListener('activate', (event) => {
  event.waitUntil((async () => {
    // Every project shares the thrash-technologies.github.io caches: only touch our own.
    const old = (await caches.keys()).filter((k) => k.startsWith('thrash-audios-') && k !== APP && k !== ENGINE);
    await Promise.all(old.map((k) => caches.delete(k)));
    await self.clients.claim();
  })());
});

function isolated(response) {
  if (response.status === 0) return response;
  const headers = new Headers(response.headers);
  headers.set('Cross-Origin-Opener-Policy', 'same-origin');
  headers.set('Cross-Origin-Embedder-Policy', 'require-corp');
  headers.set('Cross-Origin-Resource-Policy', 'cross-origin');
  return new Response(response.body, { status: response.status, statusText: response.statusText, headers });
}

async function fetchAndStore(event, cacheName) {
  const response = await fetch(event.request);
  if (response.status === 200 && response.type === 'basic') {
    const copy = response.clone();
    event.waitUntil(caches.open(cacheName).then((cache) => cache.put(event.request, copy)).catch(() => {}));
  }
  return response;
}

async function answer(event) {
  const { request } = event;
  if (new URL(request.url).pathname.includes('/assets/ffmpeg/')) {
    const stored = await (await caches.open(ENGINE)).match(request);
    return isolated(stored || await fetchAndStore(event, ENGINE));
  }
  try {
    return isolated(await fetchAndStore(event, APP));
  } catch (error) {
    const cache = await caches.open(APP);
    const stored = await cache.match(request, { ignoreSearch: true }) ||
      (request.mode === 'navigate' && await cache.match(self.registration.scope));
    if (stored) return isolated(stored);
    throw error;
  }
}

self.addEventListener('fetch', (event) => {
  const { request } = event;
  if (request.method !== 'GET' || new URL(request.url).origin !== self.location.origin) return;
  if (request.cache === 'only-if-cached' && request.mode !== 'same-origin') return;
  event.respondWith(answer(event));
});
