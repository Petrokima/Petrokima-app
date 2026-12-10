// Petrokima mobile — keeps the app shell available so it opens instantly.
// Check-ins and requests always go live to the server (never cached).
// v29 (20 Oct 2026): new version only so iPhones install a fresh worker under the corrected Cloudflare security rule —
// a worker keeps the security rule it was installed with until sw.js itself changes.
const VERSION = 'pk-mobile-v125';
const SHELL = ['./', './index.html', './manifest.webmanifest', './icon-192.png', './icon-512.png', './apple-touch-icon.png', './vendor/supabase.js?v=2.117.3', './vendor/sentry.js?v=11.7.0', './app.js?v=pk-mobile-v125', './react.js?v=pk-mobile-v125',
               './fonts/cairo.css?v=5.3.0', './fonts/cairo-arabic-400-normal.woff2', './fonts/cairo-arabic-600-normal.woff2', './fonts/cairo-arabic-700-normal.woff2', './fonts/cairo-arabic-800-normal.woff2', './fonts/cairo-latin-400-normal.woff2', './fonts/cairo-latin-600-normal.woff2', './fonts/cairo-latin-700-normal.woff2', './fonts/cairo-latin-800-normal.woff2', './fonts/cairo-latin-ext-400-normal.woff2', './fonts/cairo-latin-ext-600-normal.woff2', './fonts/cairo-latin-ext-700-normal.woff2', './fonts/cairo-latin-ext-800-normal.woff2'];
self.addEventListener('install', e => { e.waitUntil(caches.open(VERSION).then(c => c.addAll(SHELL)).then(() => self.skipWaiting())); });
self.addEventListener('activate', e => { e.waitUntil(caches.keys().then(keys => Promise.all(keys.filter(k => k !== VERSION).map(k => caches.delete(k)))).then(() => self.clients.claim())); });
// Review addendum A14 (10 Dec 2026): a hotel / site Wi-Fi that shows its own sign-in page ("captive portal") answers OUR addresses with ITS
// page. Such an answer is never kept on the phone and never shown instead of our saved page: only an answer from our own site (not
// redirected elsewhere) whose content is what was asked for counts — a script / style / font / picture of the right kind, and for the page
// itself our own page (it loads app.js?v=pk-mobile-…).
const KIND = [[/\.js$/, /javascript/], [/\.css$/, /css/], [/\.woff2$/, /font|woff|octet-stream/], [/\.(png|jpe?g|webp|svg|ico)$/, /image/], [/\.webmanifest$/, /json|manifest/]];
const isPage = (u) => /\/$|\.html?$/.test(u.pathname);
async function genuine(u, r) {
  if (!r || !r.ok || r.redirected || (r.type && r.type !== 'basic' && r.type !== 'default') || (r.url && new URL(r.url).origin !== location.origin)) return false;
  const type = (r.headers && r.headers.get('content-type')) || '';
  if (isPage(u)) { if (!/html/.test(type)) return false; try { return /src="app\.js\?v=pk-mobile-v\d+"/.test(await r.clone().text()); } catch (_) { return false; } }
  const k = KIND.find(([ext]) => ext.test(u.pathname));
  return !k || k[1].test(type);
}
self.addEventListener('fetch', e => {
  const url = new URL(e.request.url);
  if (e.request.method !== 'GET' || url.hostname.endsWith('supabase.co')) return;           // live data: never touch
  if (url.origin === location.origin) {
    const keep = (r) => genuine(url, r).then(g => { if (g) { const copy = r.clone(); caches.open(VERSION).then(c => c.put(e.request, copy)); } return g; });
    // 17 Nov 2026 (opening speed): files that carry their version (?v=…) and the fonts never change under the same name — they come
    // straight from the phone's own copy (no download at every opening); a new release has new names, so it is fetched once and kept.
    if (url.searchParams.has('v') || url.pathname.endsWith('.woff2')) {
      e.respondWith(caches.match(e.request).then(m => m || fetch(e.request).then(r => keep(r).then(() => r))));
      return;
    }
    // the page itself (and anything else): network first, so a new release is seen at once — but after 3 s without an answer (a weak
    // signal) the saved copy is shown, and the newer page is still saved for the next opening. A Wi-Fi sign-in page instead of ours: the
    // saved page is shown (when there is one).
    e.respondWith(new Promise(resolve => {
      let done = false;
      const fallback = () => caches.match(e.request).then(m => m || caches.match('./index.html'));
      const timer = setTimeout(() => fallback().then(m => { if (m && !done) { done = true; resolve(m); } }), 3000);
      fetch(e.request).then(r => keep(r).then(g => g ? r : fallback().then(m => m || r)))
        .then(r => { if (!done) { done = true; clearTimeout(timer); resolve(r); } })
        .catch(() => fallback().then(m => { if (!done) { done = true; clearTimeout(timer); resolve(m || Response.error()); } }));
    }));
  }   // libraries and fonts are served from our own site since 30 Oct 2026 (nothing from other websites)
});

// ── iPhone notifications (web push, 21 Oct 2026): show the notification and open the right tab when it is tapped ──
self.addEventListener('push', e => {
  let d = {};
  try { d = e.data ? e.data.json() : {}; } catch (_) { d = { body: e.data ? e.data.text() : '' }; }
  e.waitUntil(self.registration.showNotification(d.title || 'Petrokima', {
    body: d.body || '', icon: 'icon-192.png', badge: 'icon-192.png', lang: d.lang || 'ar', dir: d.lang === 'en' ? 'ltr' : 'rtl',
    data: { view: d.view || 'home' } }));
});
self.addEventListener('notificationclick', e => {
  e.notification.close();
  const view = (e.notification.data && e.notification.data.view) || 'home';
  e.waitUntil(self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then(list => {
    for (const c of list) { c.postMessage({ type: 'open-view', view }); return c.focus(); }
    return self.clients.openWindow('./#view=' + view);
  }));
});
