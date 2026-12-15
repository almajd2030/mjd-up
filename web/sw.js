/* Wisaal service worker: offline shell + incoming-call / message notifications */
const CACHE = 'wisaal-v2';
const SHELL = ['/', '/style.css', '/app.js', '/manifest.webmanifest', '/icons/icon-192.png'];

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(SHELL)).then(() => self.skipWaiting()));
});
self.addEventListener('activate', (e) => {
  e.waitUntil(caches.keys().then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k)))).then(() => self.clients.claim()));
});
self.addEventListener('fetch', (e) => {
  const url = new URL(e.request.url);
  if (e.request.method !== 'GET' || url.pathname.startsWith('/api/') || url.pathname === '/ws') return;
  // network first, so a new build reaches the phone on the next load; the cache is the offline fallback
  e.respondWith(fetch(e.request).then((res) => {
    const copy = res.clone();
    caches.open(CACHE).then((c) => c.put(e.request, copy)).catch(() => {});
    return res;
  }).catch(() => caches.match(e.request).then((hit) => hit || caches.match('/'))));
});

self.addEventListener('push', (e) => {
  let data = {};
  try { data = e.data ? e.data.json() : {}; } catch { data = { body: e.data ? e.data.text() : '' }; }
  const isCall = data.kind === 'incoming-call';
  const title = data.title || 'MJD Up';
  const body = data.body || 'رسالة جديدة';
  const url = isCall
    ? '/?call=' + encodeURIComponent(data.callId || '') + '&from=' + encodeURIComponent(data.from || '')
    : (data.conversationId ? '/?conv=' + encodeURIComponent(data.conversationId) : '/');
  const opts = {
    body,
    tag: data.tag || (isCall ? 'call' : 'msg'),
    renotify: true,
    requireInteraction: !!isCall,
    vibrate: isCall ? [900, 400, 900, 400, 900] : [200, 100, 200],
    icon: '/icons/icon-192.png',
    badge: '/icons/icon-192.png',
    data: { callId: data.callId || null, from: data.from || null, conversationId: data.conversationId || null, url },
  };
  if (isCall) {
    opts.actions = [
      { action: 'answer', title: 'رد' },
      { action: 'decline', title: 'رفض' },
    ];
  }
  e.waitUntil(self.registration.showNotification(title, opts));
});

self.addEventListener('notificationclick', (e) => {
  e.notification.close();
  const d = e.notification.data || {};
  let target = d.url || '/';
  if (e.action === 'answer') target = target + (target.indexOf('?') >= 0 ? '&' : '?') + 'answer=1';
  else if (e.action === 'decline') target = target + (target.indexOf('?') >= 0 ? '&' : '?') + 'decline=1';
  e.waitUntil(self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((list) => {
    for (const c of list) {
      if ('focus' in c) {
        if ('navigate' in c) return c.navigate(target).then(() => c.focus());
        return c.focus();
      }
    }
    return self.clients.openWindow(target);
  }));
});

self.addEventListener('pushsubscriptionchange', (e) => {
  e.waitUntil(self.registration.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: e.oldSubscription && e.oldSubscription.options ? e.oldSubscription.options.applicationServerKey : undefined }).catch(() => null));
});
