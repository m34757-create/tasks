// Offline app shell. Data lives in IndexedDB; this only caches the app's own files.
const V = 'tasks-v1.4.0';
const FILES = ['./', 'index.html', 'style.css', 'manifest.webmanifest', 'icons/icon-192.png', 'icons/icon-512.png',
  'js/app.js', 'js/ai.js', 'js/ai-assistant.js', 'js/ai-task-actions.js', 'js/task-title.js', 'js/drive-notes.js', 'js/drive-notes.css', 'js/markdown.js', 'js/roster-view.js', 'js/tags.js', 'js/actions.js', 'js/db.js', 'js/dialogs.js', 'js/editor.js', 'js/icons.js', 'js/merge.js', 'js/repeat.js', 'js/roster.js', 'js/seed.js', 'js/settings.js', 'js/state.js', 'js/store.js', 'js/sync.js', 'js/tz.js', 'js/util.js', 'js/views.js',
  'js/shopping.js', 'js/shopping.css', 'js/manual-backup.js', 'js/zip.js', 'backup/tasks-source.json'];
self.addEventListener('install', e => { e.waitUntil(caches.open(V).then(c => c.addAll(FILES.map(url => new Request(url, { cache: 'reload' })))).then(() => self.skipWaiting())); });
self.addEventListener('activate', e => { e.waitUntil(caches.keys().then(ks => Promise.all(ks.filter(k => k !== V).map(k => caches.delete(k)))).then(() => self.clients.claim())); });
self.addEventListener('fetch', e => {
  const u = new URL(e.request.url);
  if (e.request.method !== 'GET' || u.origin !== location.origin) return; // never cache API or AI traffic
  // Network first so updates arrive quickly; fall back to cache offline.
  e.respondWith(fetch(e.request, { cache: 'no-cache' }).then(r => { if (r.ok) { const cp = r.clone(); caches.open(V).then(c => c.put(e.request, cp)); } return r; })
    .catch(() => caches.match(e.request, { ignoreSearch: true }).then(r => r || caches.match('index.html'))));
});
self.addEventListener('notificationclick', e => {
  e.notification.close(); const url = e.notification.data?.url || './';
  e.waitUntil(self.clients.matchAll({ type: 'window' }).then(cs => { for (const c of cs) { c.navigate(url); return c.focus(); } return self.clients.openWindow(url); }));
});
