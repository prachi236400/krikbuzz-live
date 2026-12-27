const CACHE_PREFIX = 'krikbuzz-static-';
const CACHE_NAME = `${CACHE_PREFIX}v2`;
const PRECACHE_URLS = [
  '/',
  '/manifest.webmanifest',
  '/icons/icon-192.png',
  '/icons/icon-512.png',
];

function isApiOrSocket(url) {
  return url.pathname === '/api' || url.pathname.startsWith('/api/') || url.pathname === '/ws';
}

async function cacheResponse(cache, request, response) {
  if (response.ok && response.type === 'basic') {
    await cache.put(request, response.clone());
  }
}

self.addEventListener('install', (event) => {
  event.waitUntil(
    (async () => {
      const cache = await caches.open(CACHE_NAME);
      await cache.addAll(PRECACHE_URLS);

      const shellResponse = await fetch('/', { cache: 'reload' });
      if (shellResponse.ok) {
        await cache.put('/', shellResponse.clone());
        const html = await shellResponse.text();
        const assets = [
          ...html.matchAll(/(?:src|href)=["']([^"']+\.(?:js|css)(?:\?[^"']*)?)["']/g),
        ].map((match) => match[1]);
        await Promise.all(
          [...new Set(assets)].map(async (asset) => {
            const response = await fetch(asset, { cache: 'reload' });
            await cacheResponse(cache, asset, response);
          })
        );
      }

      await self.skipWaiting();
    })()
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    (async () => {
      const cacheNames = await caches.keys();
      await Promise.all(
        cacheNames
          .filter((name) => name.startsWith(CACHE_PREFIX) && name !== CACHE_NAME)
          .map((name) => caches.delete(name))
      );
      await self.clients.claim();
    })()
  );
});

self.addEventListener('fetch', (event) => {
  const request = event.request;
  const url = new URL(request.url);
  if (
    request.method !== 'GET' ||
    url.origin !== self.location.origin ||
    isApiOrSocket(url) ||
    request.headers.has('authorization') ||
    request.headers.has('cookie')
  ) {
    return;
  }

  if (request.mode === 'navigate') {
    event.respondWith(
      (async () => {
        try {
          const response = await fetch(request);
          const cache = await caches.open(CACHE_NAME);
          await cacheResponse(cache, '/', response);
          return response;
        } catch {
          const cache = await caches.open(CACHE_NAME);
          return (await cache.match(request)) || (await cache.match('/')) || Response.error();
        }
      })()
    );
    return;
  }

  event.respondWith(
    (async () => {
      const cache = await caches.open(CACHE_NAME);
      const cached = await cache.match(request);
      if (cached) return cached;

      const response = await fetch(request);
      await cacheResponse(cache, request, response);
      return response;
    })()
  );
});

self.addEventListener('push', (event) => {
  event.waitUntil(
    (async () => {
      let payload = {};
      try {
        const parsed = event.data ? event.data.json() : null;
        if (parsed && typeof parsed === 'object') payload = parsed;
      } catch {
        payload = {};
      }

      const title =
        typeof payload.title === 'string' ? payload.title : 'Krikbuzz Live wicket alert';
      const url =
        typeof payload.url === 'string' && payload.url.startsWith('/')
          ? payload.url
          : '/';
      await self.registration.showNotification(title, {
        body: typeof payload.body === 'string' ? payload.body : 'A wicket has fallen.',
        icon: '/icons/icon-192.png',
        badge: '/icons/icon-192.png',
        tag: typeof payload.tag === 'string' ? payload.tag : undefined,
        renotify: false,
        data: { url },
      });
    })()
  );
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  event.waitUntil(
    (async () => {
      const requestedPath =
        typeof event.notification.data?.url === 'string'
          ? event.notification.data.url
          : '/';
      const safePath =
        requestedPath.startsWith('/') && !requestedPath.startsWith('//')
          ? requestedPath
          : '/';
      const targetUrl = new URL(safePath, self.location.origin).href;
      const windows = await self.clients.matchAll({
        type: 'window',
        includeUncontrolled: true,
      });
      for (const client of windows) {
        if ('focus' in client && 'navigate' in client) {
          await client.navigate(targetUrl);
          await client.focus();
          return;
        }
      }
      await self.clients.openWindow(targetUrl);
    })()
  );
});
