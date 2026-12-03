// A small offline recovery shell for the retired Tasks origin. No database
// access, sync, notifications, client navigation, or private data caching.
const CACHE = 'kivsu-retirement-v1';
const SCOPE = new URL(self.registration.scope);
const ASSETS = ['index.html', 'style.css', 'retirement.js', 'recovery.js', 'zip.js'];
const URLS = ASSETS.map(path => new URL(path, SCOPE).href);
const LANDING = new URL('index.html', SCOPE).href;
const OWNED_CACHE = /^(?:tasks-v\d[\w.-]*|kivsu-retirement-v\d[\w.-]*)$/;

function withinScope(value) {
  try { const url = new URL(value); return url.origin === SCOPE.origin && url.pathname.startsWith(SCOPE.pathname); }
  catch { return false; }
}

async function clearOldShells() {
  for (const name of await caches.keys()) {
    if (name === CACHE || !OWNED_CACHE.test(name)) continue;
    const cache = await caches.open(name);
    // Cache Storage is origin-wide. Remove only entries from this old path,
    // even if a similarly named cache also contains another app's resources.
    for (const request of await cache.keys()) if (withinScope(request.url)) await cache.delete(request);
    if (!(await cache.keys()).length) await caches.delete(name);
  }
}

self.addEventListener('install', event => {
  event.waitUntil((async () => {
    const cache = await caches.open(CACHE);
    await cache.addAll(URLS.map(url => new Request(url, { cache: 'reload', credentials: 'omit', redirect: 'error' })));
    await self.skipWaiting();
  })());
});

self.addEventListener('activate', event => {
  event.waitUntil((async () => { await clearOldShells(); await self.clients.claim(); })());
});

function retired() {
  return new Response('This app has moved to Kivsu. Open the recovery landing page.', { status: 410, headers: { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' } });
}

async function asset(url) {
  const cache = await caches.open(CACHE);
  try {
    const response = await fetch(new Request(url, { cache: 'no-cache', credentials: 'omit', redirect: 'error' }));
    if (response.ok && response.type !== 'opaque') { await cache.put(url, response.clone()); return response; }
  } catch { /* Offline, unpublished origin, or unavailable static host. */ }
  return (await cache.match(url)) || new Response('Recovery is unavailable offline until this page has loaded once online.', { status: 503, headers: { 'Content-Type': 'text/plain; charset=utf-8' } });
}

self.addEventListener('fetch', event => {
  const request = event.request, url = new URL(request.url);
  if (request.mode === 'navigate') {
    // External navigation (including the private Kivsu link) is left alone.
    if (withinScope(url.href)) event.respondWith(asset(LANDING));
    return;
  }
  // Prevent an already loaded legacy client from continuing backend/AI calls
  // once this worker controls it. Its local database remains untouched.
  if (request.method !== 'GET' || !withinScope(url.href)) { event.respondWith(Promise.resolve(retired())); return; }
  const clean = new URL(url.pathname, url.origin).href;
  if (URLS.includes(clean)) event.respondWith(asset(clean));
  else event.respondWith(Promise.resolve(retired()));
});
