/**
 * 行動版的 Service Worker (規格 §5.2):**只快取 app shell,API 一律走網路**。
 * 所以 fetch 只接 /mobile/ 底下的 GET,其餘 (含 /api/lyrics、Spotify 的兩支 API)
 * 直接不 respondWith,讓瀏覽器照常送出去。
 */

const CACHE = 'kanaric-mobile-v35';   // 改 shell 檔案時把版號往上加,activate 會清掉舊的
// karaoke.js / scroll-zone.js 刻意放在 /js/ 而不是複製一份進來 —— 逐字填色與自動捲動判定
// 都是多個端共用的,各留一份就是靜默失效的來源。代價是 shell 多兩個不在 /mobile/ 底下的
// 路徑,下面的 fetch 條件要跟著放行它們,否則離線時抓不到。
// 字型是桌面那幾支自架檔 (/vendor/fonts),理由相同:不複製第二份。
// **這份清單在 server.js 的 MOBILE_SHELL_EXTRA 與 tests/test_cloud_guard.js 各有一份,三邊一起改**
const EXTRA_PATHS = ['/js/karaoke.js', '/js/scroll-zone.js', '/js/romaji-input.js', '/js/spotify-map.js',
  '/vendor/fonts/outfit-400-latin.woff2', '/vendor/fonts/poppins-400-latin.woff2', '/vendor/fonts/poppins-700-latin.woff2'];
const SHELL_EXTRA = EXTRA_PATHS.map((p) => `..${p}`);
const SHELL = ['./', './index.html', './pkce.js', './playback.js', './lyrics.js',
               './color.js', './manifest.json', ...SHELL_EXTRA];

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(SHELL)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', (e) => {
  e.waitUntil(caches.keys()
    .then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k))))
    .then(() => self.clients.claim()));
});

self.addEventListener('fetch', (e) => {
  const url = new URL(e.request.url);
  if (e.request.method !== 'GET' || url.origin !== location.origin) return;
  if (!url.pathname.startsWith('/mobile/') && !EXTRA_PATHS.includes(url.pathname)) return;
  // 帶 query 的一律走網路:index.html 進場的喚醒 ping (manifest.json?wake=1) 就是靠這條
  // 才真的碰得到 server。走下面那段的話它會被 shell 快取接走,喚醒等於沒做。
  if (url.search) return;

  // cache-first + 背景更新:離線開得起來,有網路時下一次開就是新版
  e.respondWith(caches.match(e.request).then((hit) => {
    const net = fetch(e.request).then((resp) => {
      if (resp.ok) {
        const copy = resp.clone();   // 要在這裡就複製:等快取打開才複製時,頁面可能已經把內容讀走了
        caches.open(CACHE).then((c) => c.put(e.request, copy));
      }
      return resp;
    }).catch((err) => hit || Promise.reject(err));   // 離線時沒接住會變成未處理的 rejection
    return hit || net;
  }));
});
