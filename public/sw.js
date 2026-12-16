/*
 * Tangent offline worker.
 *
 * - The page itself: network first (so a new deploy always wins), cached copy
 *   only when the network is missing or too slow.
 * - Build assets under assets/: their file names contain a content hash, so a
 *   cached copy is always the right one. Cache first.
 * - Everything else on this origin: network first with a cached fallback.
 */
const CACHE = 'tangent-offline-v15';
const PAGE_TIMEOUT_MS = 4000;

async function precacheShell() {
  const cache = await caches.open(CACHE);
  const res = await fetch('./', { cache: 'no-cache' });
  if (!res.ok) return;
  await cache.put('./', res.clone());
  const html = await res.text();
  const urls = new Set([
    './manifest.webmanifest?v=8',
    './icon-192.png?v=8',
    './icon-512.png?v=8',
    './splash.webp?v=8',
  ]);
  const re = /(?:src|href)="([^"]+)"/g;
  let m;
  while ((m = re.exec(html))) {
    const u = m[1];
    if (/^(https?:)?\/\//.test(u) || u.startsWith('data:') || u.startsWith('#')) continue;
    urls.add(u);
  }
  const scripts = [];
  await Promise.all(
    [...urls].map((u) =>
      fetch(u)
        .then(async (r) => {
          if (!r.ok) return;
          if (/\.js(\?|$)/.test(u)) scripts.push({ url: u, text: await r.clone().text() });
          await cache.put(u, r);
        })
        .catch(() => undefined)
    )
  );
  // Table artwork the scripts load later sits next to them, under hashed names.
  const late = new Set();
  const besideRe = /new URL\("([^"]+\.(?:png|jpe?g|webp|svg|woff2?|mp3))",\s*import\.meta\.url\)/g;
  const assetRe = /assets\/[A-Za-z0-9_.\-]+\.(?:png|jpe?g|webp|svg|js|css|woff2?|mp3)/g;
  for (const { url, text } of scripts) {
    const dir = url.slice(0, url.lastIndexOf('/') + 1);
    let hit;
    while ((hit = besideRe.exec(text))) late.add(dir + hit[1]);
    for (const path of text.match(assetRe) || []) late.add('./' + path);
  }
  for (const u of urls) late.delete(u);
  await Promise.all(
    [...late].map((u) =>
      fetch(u)
        .then((r) => (r.ok ? cache.put(u, r) : undefined))
        .catch(() => undefined)
    )
  );
}

self.addEventListener('install', (event) => {
  self.skipWaiting();
  event.waitUntil(precacheShell().catch(() => undefined));
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    (async () => {
      const keys = await caches.keys();
      await Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k)));
      await self.clients.claim();
    })()
  );
});

async function networkFirst(request, fallbackKey, timeoutMs) {
  const cache = await caches.open(CACHE);
  const fromNetwork = fetch(request).then((res) => {
    if (res.ok) cache.put(fallbackKey || request, res.clone()).catch(() => undefined);
    return res;
  });
  try {
    if (!timeoutMs) return await fromNetwork;
    const cached = await cache.match(fallbackKey || request);
    if (!cached) return await fromNetwork;
    fromNetwork.catch(() => undefined);
    return await Promise.race([
      fromNetwork,
      new Promise((resolve) => setTimeout(() => resolve(cached), timeoutMs)),
    ]);
  } catch (err) {
    const cached = await cache.match(fallbackKey || request);
    if (cached) return cached;
    throw err;
  }
}

async function cacheFirst(request) {
  const cache = await caches.open(CACHE);
  const cached = await cache.match(request);
  if (cached) return cached;
  const res = await fetch(request);
  if (res.ok) cache.put(request, res.clone()).catch(() => undefined);
  return res;
}

self.addEventListener('message', (event) => {
  if (event.data && event.data.type === 'CLEAR_AND_UPDATE') {
    event.waitUntil(
      (async () => {
        const keys = await caches.keys();
        await Promise.all(keys.map((k) => caches.delete(k)));
        await self.skipWaiting();
      })()
    );
  }
});

// Android delivers Gallery shares as a form POST. Keep the photo local while
// the scanner starts, even when the app was closed or the device is offline.
async function receivePhoto(request) {
  const scope = self.registration.scope;
  let token = 'error';
  try {
    const photo = (await request.formData()).get('photo');
    if (photo instanceof Blob && photo.size && photo.type.startsWith('image/')) {
      const inbox = await caches.open('tangent-shared-photos');
      const id = crypto.randomUUID();
      // Discard abandoned handoffs if a previous launch was interrupted.
      const stale = await inbox.keys();
      await inbox.put(new URL('./shared-photo/' + id, scope), new Response(photo));
      token = id;
      await Promise.all(stale.map(key => inbox.delete(key)));
    }
  } catch {
    // Fall back to the ordinary picker without forwarding the POST.
  }
  return Response.redirect(new URL('./#photo=' + token, scope), 303);
}

self.addEventListener('fetch', (event) => {
  const request = event.request;
  if (request.method === 'POST' && request.url === new URL('./share-photo', self.registration.scope).href) {
    event.respondWith(receivePhoto(request));
    return;
  }
  if (request.method !== 'GET') return;
  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;

  // Never cache version.json so the app always sees new deploys immediately
  if (url.pathname.endsWith('/version.json')) return;

  if (request.mode === 'navigate') {
    event.respondWith(networkFirst(request, './', PAGE_TIMEOUT_MS));
    return;
  }
  if (url.pathname.includes('/assets/') || url.pathname.endsWith('/splash.webp')) {
    event.respondWith(cacheFirst(request));
    return;
  }
  event.respondWith(networkFirst(request));
});
