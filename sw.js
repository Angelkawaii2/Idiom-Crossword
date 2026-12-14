// 成语打江山 PWA Service Worker（自动检测更新 + 离线缓存）
const CACHE_NAME = 'chengyu-pwa-v19';
const APP_SHELL = [
  './',
  './index.html',
  './style.css',
  './app.js',
  './generator.js',
  './manifest.json',
  './icon-192.png',
  './icon-512.png'
];
const IDIOM_DATA_URL = './idioms-data.js';

self.addEventListener('install', event => {
  event.waitUntil(
    caches.open(CACHE_NAME).then(cache => cache.addAll([...APP_SHELL, IDIOM_DATA_URL]))
  );
  // 新版本安装后立即激活，触发页面自动更新
  self.skipWaiting();
});

self.addEventListener('activate', event => {
  event.waitUntil(
    caches.keys().then(keys =>
      Promise.all(keys.filter(k => k !== CACHE_NAME).map(k => caches.delete(k)))
    ).then(() => self.clients.claim())
  );
});

self.addEventListener('message', event => {
  if (event.data && event.data.type === 'SKIP_WAITING') {
    self.skipWaiting();
  }
});

self.addEventListener('fetch', event => {
  const req = event.request;
  if (req.method !== 'GET') return;

  const url = new URL(req.url);
  // API 与健康检查始终走网络，不缓存
  if (url.pathname.startsWith('/api/') || url.pathname === '/health') {
    return;
  }

  // 787KB 成语库采用 Cache-First，秒开且离线可用
  if (url.pathname.endsWith('/idioms-data.js')) {
    event.respondWith(
      caches.match(req).then(cached => {
        if (cached) return cached;
        return fetch(req).then(resp => {
          if (resp && resp.ok) {
            const clone = resp.clone();
            caches.open(CACHE_NAME).then(c => c.put(req, clone));
          }
          return resp;
        });
      })
    );
    return;
  }

  // 核心页面与脚本采用 Network-First，在线立即获取最新版，离线自动回退缓存
  event.respondWith(
    fetch(req, { cache: 'no-cache' })
      .then(resp => {
        if (resp && resp.ok) {
          const clone = resp.clone();
          caches.open(CACHE_NAME).then(c => c.put(req, clone));
        }
        return resp;
      })
      .catch(() => caches.match(req).then(cached => cached || caches.match('./index.html')))
  );
});
