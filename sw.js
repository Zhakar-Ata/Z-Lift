/* Z Lift — Service Worker (offline-first PWA)
   Strategy:
     • navigations  → network-first with a 4s timeout, fall back to the cached shell
       (guarantees a fresh app right after deploy, still works fully offline)
       plus B6: once a navigation fails, the next ones are answered from the cache
       INSTANTLY and revalidated in the background — deep in a machine room the
       network is not coming back in 4 s, and paying that timeout on every launch
       is seconds of blank screen each time. The flag resets as soon as a network
       attempt succeeds, and when the window reports it is online again.
     • same-origin static assets → network-first with cached offline fallback
     • /api/ GETs → network-first, cached copy as offline fallback
     (defensive only: Z Lift has no backend today — all data is local; this branch
     exists so a future optional sync endpoint keeps working offline)
   Bump CACHE on every release so old shells are evicted. */
const CACHE = 'zlift-pwa-v54';
const CORE = [
  './',
  './index.html',
  './manifest.json',
  './css/app.css',
  './assets/fonts/Vazirmatn-var.woff2',
  './js/app.js',
  './js/router.js',
  './js/pwa.js',
  './js/core/app-core.js',
  './js/core/jalali.js',
  './js/core/share.js',
  './js/auth/auth.js',
  './js/data/translations.js',
  './js/data/checklist-data.js',
  './js/data/diagnostics-data.js',
  './js/data/knowledge.js',
  './js/data/calculator-data.js',
  './js/data/calc-categories.js',
  './js/data/measurement-fields.js',
  './js/data/vvvf-data.js',
  './js/database/structured-db.js',
  './js/database/photo-store.js',
  './js/database/offline-layer.js',
  './js/database/api-local.js',
  './js/database/elevator-migration.js',
  './js/database/backup.js',
  './js/modules/dashboard.js',
  './js/modules/finance.js',
  './js/modules/workshop.js',
  './js/modules/projects.js',
  './js/modules/services.js',
  './js/modules/calendar.js',
  './js/modules/inventory.js',
  './js/modules/checklists.js',
  './js/modules/calculations.js',
  './js/modules/diagnostics.js',
  './js/modules/knowledge.js',
  './js/modules/standards.js',
  './js/modules/notes.js',
  './js/modules/vvvf.js',
  './js/modules/issues.js',
  './js/modules/tools.js',
  './js/modules/analytics.js',
  './js/modules/measurements.js',
  './js/modules/settings.js',
  './js/engineering/measurement-engine.js',
  './js/reports/monthly-report.js',
  './js/components/qrcode.js',
  './js/components/jdate-picker.js',
  './icons/icon-192.png',
  './icons/icon-512.png',
  './icons/maskable-512.png',
  './icons/splash-logo.png'
];
const NAV_TIMEOUT = 4000;
/* One stalled asset (flaky 3G right after a deploy) must never block the whole
   install or freeze the UI: every fetch that can fall back to the cache gets a
   deadline. */
const ASSET_TIMEOUT = 6000;

/* B6: is the network still reachable? Set by the outcome of navigation fetches.
   Lives in the worker instance, so a fresh worker starts optimistic (one slow
   open at worst) and every handled navigation re-learns the truth. */
let navNetworkHealthy = true;
function markNavResult(ok) { navNetworkHealthy = !!ok; }

function withTimeout(promise, ms, fallback) {
  return Promise.race([promise, new Promise(resolve => setTimeout(() => resolve(fallback), ms))]);
}
/* bypass the HTTP cache so a new CACHE_VERSION really stores the new files */
function fetchFresh(input) {
  try { return fetch(input, { cache: 'reload' }); } catch (err) { return fetch(input); }
}
async function precacheOne(url) {
  const res = await withTimeout(fetchFresh(url), ASSET_TIMEOUT, null);
  if (!res || res.status !== 200) throw new Error('precache:' + url);
  const c = await caches.open(CACHE);
  await c.put(url, res);
}

self.addEventListener('message', e => {
  if (e.data === 'SKIP_WAITING') self.skipWaiting();
  /* the window heard `online` before we did: trust the network again at once
     instead of waiting for the next background revalidation */
  if (e.data === 'NET_ONLINE' || (e.data && e.data.type === 'NET_ONLINE')) markNavResult(true);
});

self.addEventListener('install', e => {
  e.waitUntil(
    /* Precache is atomic: activating a release with a missing required module
       is worse than keeping the previous complete offline shell. Each asset has
       its own deadline, so a single hanging request fails the install fast and
       the browser retries on the next load instead of stalling forever. */
    Promise.all(CORE.map(precacheOne))
      .then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', e => {
  e.waitUntil(
    caches.keys()
      .then(keys => Promise.all(keys.filter(k => k !== CACHE).map(k => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

function putInCache(request, response) {
  // only cache complete, basic/cors 200 responses (never partial 206 or opaque errors)
  if (!response || response.status !== 200 || response.type === 'opaqueredirect') return;
  const copy = response.clone();
  caches.open(CACHE).then(c => c.put(request, copy)).catch(() => {});
}

function shellFromCache() {
  return caches.match('./index.html').then(hit => hit || caches.match('./'));
}
/* background revalidation: never blocks the response, only heals the flag */
function revalidateNavigation(req) {
  let attempt;
  try { attempt = fetch(req); } catch (err) { markNavResult(false); return; }
  attempt.then(res => {
    if (!res || res.status !== 200) return;
    putInCache('./index.html', res);
    markNavResult(true);
  }).catch(() => markNavResult(false));
}
function navigationResponse(req) {
  /* network already known to be down: answer from the cache immediately and
     revalidate behind the technician's back (B6) */
  if (!navNetworkHealthy) {
    return shellFromCache().then(hit => {
      revalidateNavigation(req);
      if (hit) return hit;
      return fetch(req).then(res => { putInCache('./index.html', res); markNavResult(true); return res; })
        .catch(() => Response.error());
    });
  }
  return Promise.race([
    fetch(req).then(res => { putInCache('./index.html', res); markNavResult(true); return res; }),
    new Promise(resolve => setTimeout(() => resolve(null), NAV_TIMEOUT))
  ])
    .then(res => {
      if (res) return res;
      markNavResult(false);                       // timed out: assume still offline
      /* the shell is precached, so a miss here means a broken cache — failing
         fast beats retrying a network that just missed its deadline */
      return shellFromCache().then(hit => hit || Response.error());
    })
    .catch(() => {
      markNavResult(false);
      return shellFromCache().then(hit => hit || Response.error());
    });
}

self.addEventListener('fetch', e => {
  const req = e.request;
  if (req.method !== 'GET') return;                 // writes always go to the network
  let url;
  try { url = new URL(req.url); } catch (err) { return; }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return;

  const sameOrigin = url.origin === self.location.origin;

  /* app shell: network-first so a new release shows up immediately */
  if (req.mode === 'navigate') {
    e.respondWith(navigationResponse(req));
    return;
  }

  /* API GETs: fresh data first, cached copy when offline */
  if (url.pathname.includes('/api/')) {
    e.respondWith(
      fetch(req)
        .then(res => { putInCache(req, res); return res; })
        .catch(() => caches.match(req).then(hit => hit || Response.error()))
    );
    return;
  }

  if (!sameOrigin) return;                         // do not cache external fonts/CDNs; they may fail without breaking the app

  /* static assets: network-first for same-origin files to avoid old HTML/new JS
     mismatches after deploy; cached entries keep the PWA usable offline.
     Two behaviours matter on a hanging network (B6, found by qa/device-run.js):
       • once the network is known to hang, the cache is not a fallback but the
         answer — otherwise each of the ~44 scripts waits out ASSET_TIMEOUT before
         its cached copy is used and the app needs tens of seconds to boot;
       • a cache miss must fail fast. The old "fallback of a fallback" retried the
         network and could keep the parser blocked forever. */
  if (!navNetworkHealthy) {
    e.respondWith(
      caches.match(req).then(hit => {
        if (!hit) return withTimeout(fetch(req).then(res => { putInCache(req, res); markNavResult(true); return res; }), ASSET_TIMEOUT, null)
          .then(res => res || Response.error())
          .catch(() => Response.error());
        /* cached copy now, refresh quietly for the next launch */
        withTimeout(fetch(req).then(res => { putInCache(req, res); markNavResult(true); return res; }), ASSET_TIMEOUT, null)
          .catch(() => {});
        return hit;
      })
    );
    return;
  }
  e.respondWith(
    withTimeout(fetch(req).then(res => { putInCache(req, res); markNavResult(true); return res; }), ASSET_TIMEOUT, null)
      .then(res => {
        if (res) return res;
        markNavResult(false);                       // an asset deadline blown = network is hanging
        return caches.match(req).then(hit => hit || Response.error());
      })
      .catch(() => {
        markNavResult(false);
        return caches.match(req).then(hit => hit || Response.error());
      })
  );
});
