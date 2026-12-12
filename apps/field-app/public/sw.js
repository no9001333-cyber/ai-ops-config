// 앱 껍데기만 저장해 두고(오프라인에서도 열림), 자료(/api)는 항상 서버에서 받는다. 알림 받기·알림에서 바로 Go/Stop.
const CACHE = 'shell-v2';
const SHELL = ['/', '/js/core.js', '/js/login.js', '/js/field.js', '/js/as.js', '/js/views.js', '/js/push.js', '/lib/rules.js', '/app.css', '/manifest.webmanifest', '/icon.svg', '/icon-192.png'];
self.addEventListener('install', (e) => { e.waitUntil(caches.open(CACHE).then((c) => c.addAll(SHELL)).then(() => self.skipWaiting())); });
self.addEventListener('activate', (e) => { e.waitUntil(caches.keys().then((ks) => Promise.all(ks.filter((k) => k !== CACHE).map((k) => caches.delete(k)))).then(() => self.clients.claim())); });
self.addEventListener('fetch', (e) => {
  const u = new URL(e.request.url);
  if (e.request.method !== 'GET' || u.origin !== location.origin || u.pathname.startsWith('/api/')) return;
  e.respondWith(fetch(e.request).then((r) => { if (r.ok) { const cp = r.clone(); caches.open(CACHE).then((c) => c.put(u.pathname === '/index.html' ? '/' : e.request, cp)); } return r; })
    .catch(() => caches.match(e.request).then((m) => m || caches.match('/'))));
});

self.addEventListener('push', (e) => {
  let m = {};
  try { m = e.data ? e.data.json() : {}; } catch { m = { title: '알림', body: e.data ? e.data.text() : '' }; }
  const opt = { body: m.body || '', tag: m.tag, renotify: !!m.urgent, requireInteraction: !!(m.urgent || m.decisionId), data: { url: m.url || '/', decisionId: m.decisionId }, icon: '/icon-192.png', badge: '/icon-192.png' };
  if (m.decisionId) opt.actions = [{ action: 'go', title: 'Go' }, { action: 'stop', title: 'Stop' }];
  e.waitUntil(self.registration.showNotification(m.title || '현장일보', opt));
});

self.addEventListener('notificationclick', (e) => {
  const n = e.notification; n.close();
  const { url, decisionId } = n.data || {};
  if (decisionId && (e.action === 'go' || e.action === 'stop')) {
    e.waitUntil(fetch(`/api/decisions/${decisionId}/decide`, { method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ status: e.action, comment: '알림에서 결정' }) })
      .then((r) => self.registration.showNotification(r.ok ? `${e.action === 'go' ? 'Go' : 'Stop'} 기록했습니다` : '기록하지 못했습니다. 앱에서 다시 눌러 주세요.', { body: n.title, tag: 'done-' + decisionId }))
      .catch(() => self.registration.showNotification('연결이 없어 기록하지 못했습니다', { body: '앱을 열어 다시 눌러 주세요.' })));
    return;
  }
  e.waitUntil(self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((cs) => {
    const c = cs.find((x) => new URL(x.url).origin === location.origin);
    if (c) { c.navigate(url || '/'); return c.focus(); }
    return self.clients.openWindow(url || '/');
  }));
});
