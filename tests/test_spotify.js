// web-app/lib/spotify.js 的回歸測試:登入流程 (state 守門)、URI 白名單、錯誤碼對應。
// 把 global.fetch 換成假貨,不打真的 Spotify。
// 執行: node tests/test_spotify.js  (repo 根目錄;找不到 express 時加 NODE_PATH=web-app/node_modules)
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const express = require('express');
const { createSpotify, URI_RE } = require('../web-app/lib/spotify');

let fails = 0;
const check = (name, ok, extra = '') => { console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${extra ? ': ' + extra : ''}`); if (!ok) fails++; };

// 假 Spotify:記下最後一次請求,回應由 next 決定
const calls = [];
let next = {};
const realFetch = global.fetch;
global.fetch = async (url, opts = {}) => {
  if (String(url).startsWith('http://127.0.0.1')) return realFetch(url, opts);   // 打我們自己的測試 server
  calls.push({ url: String(url), opts });
  const key = Object.keys(next).find((k) => String(url).includes(k));
  const { status = 200, body = {} } = key ? next[key] : {};
  return new Response(status === 204 ? null : JSON.stringify(body), { status });
};

(async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kanaric-spotify-'));
  const broadcasts = [];
  const app = express();
  app.use(express.json());
  const sp = createSpotify({ dataDir: dir, broadcast: (m) => broadcasts.push(m) });
  sp.register(app);
  const server = http.createServer(app).listen(0, '127.0.0.1');
  await new Promise((r) => server.once('listening', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  const get = (p) => realFetch(base + p);
  const post = (p, body) => realFetch(base + p, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body || {}) });

  // URI 白名單
  check('URI_RE 收 track', URI_RE.test('spotify:track:4uLU6hMCjMI75M1A2tKUQC'));
  check('URI_RE 擋任意協定', !URI_RE.test('file:///C:/Windows/system32/calc.exe'));
  check('URI_RE 擋多帶東西', !URI_RE.test('spotify:track:4uLU6hMCjMI75M1A2tKUQC?x=1'));

  let st = await (await get('/api/spotify/status')).json();
  check('初始未登入', st.loggedIn === false);
  check('redirect URI 是 127.0.0.1 + 實際 port', st.redirectUri === `${base}/spotify/callback`, st.redirectUri);

  check('Client ID 格式錯 → 400', (await post('/api/spotify/login', { clientId: 'abc' })).status === 400);
  check('未登入代理 → 401', (await get('/api/spotify/get?path=' + encodeURIComponent('/search?q=x&type=track'))).status === 401);

  const CID = 'a'.repeat(32);
  const { url } = await (await post('/api/spotify/login', { clientId: CID })).json();
  const q = new URL(url).searchParams;
  check('授權網址帶 PKCE S256', q.get('code_challenge_method') === 'S256' && q.get('code_challenge').length === 43);
  check('授權網址的 redirect_uri 正確', q.get('redirect_uri') === `${base}/spotify/callback`);

  // state 不對 → 不交換 code
  calls.length = 0;
  let html = await (await get('/spotify/callback?code=c&state=wrong')).text();
  check('state 不對就拒絕', /無效/.test(html) && calls.length === 0);

  // 錯誤的 state 在比對時就 return,不會作廢進行中的登入流程
  next = { '/api/token': { body: { access_token: 'AT', refresh_token: 'RT', expires_in: 3600 } } };
  html = await (await get(`/spotify/callback?code=c&state=${q.get('state')}`)).text();
  const tokenCall = calls.find((c) => c.url.includes('/api/token'));
  check('callback 成功頁', /已連接/.test(html), html.slice(-60));
  check('交換時送了 code_verifier', tokenCall && new URLSearchParams(tokenCall.opts.body).get('code_verifier').length === 64);
  check('有廣播 spotify_status', broadcasts.some((b) => b.type === 'spotify_status' && b.loggedIn));
  check('refresh token 存進 spotify.json', JSON.parse(fs.readFileSync(path.join(dir, 'spotify.json'), 'utf8')).refreshToken === 'RT');
  check('同一個 state 不能用第二次', /無效/.test(await (await get(`/spotify/callback?code=c&state=${q.get('state')}`)).text()));

  // 唯讀代理:白名單 + search limit 夾到 10 (Development Mode 上限) + 原樣回傳
  const px = (p) => get('/api/spotify/get?path=' + encodeURIComponent(p));
  next = { '/search': { body: { tracks: { items: [{ uri: 'spotify:track:4uLU6hMCjMI75M1A2tKUQC', name: '春泥棒' }] } } } };
  const sr = await (await px('/search?q=x&type=track&limit=50')).json();
  const searchCall = calls[calls.length - 1];
  check('search 的 limit 夾到 10', new URL(searchCall.url).searchParams.get('limit') === '10');
  check('帶 Bearer token', searchCall.opts.headers.Authorization === 'Bearer AT');
  check('代理原樣回傳', sr.tracks.items[0].name === '春泥棒');
  next = { '/me/top/artists': { body: { items: [] } } };
  check('白名單:/me/top/artists 帶 query', (await px('/me/top/artists?time_range=short_term')).status === 200
    && calls[calls.length - 1].url.endsWith('/me/top/artists?time_range=short_term'));
  check('白名單:/playlists/{22碼}/items', (await px('/playlists/37i9dQZF1DXcBWIGoYBM5M/items')).status === 200);
  calls.length = 0;
  for (const bad of ['/me/player/play', '/playlists/abc', '/playlists/37i9dQZF1DXcBWIGoYBM5M/../../me/player', 'https://evil.example/me', '//evil.example/me', '/users/x']) {
    check(`白名單擋 ${bad}`, (await px(bad)).status === 400);
  }
  check('被擋的完全沒打出去', calls.length === 0);
  check('代理不收 POST', (await post('/api/spotify/get?path=/me')).status === 404);

  // 佇列:白名單 + 錯誤碼
  check('佇列擋非 track', (await post('/api/spotify/queue', { uri: 'spotify:album:4uLU6hMCjMI75M1A2tKUQC' })).status === 400);
  next = { '/me/player/queue': { status: 403, body: { error: { status: 403, message: 'Player command failed: Premium required', reason: 'PREMIUM_REQUIRED' } } } };
  let r = await (await post('/api/spotify/queue', { uri: 'spotify:track:4uLU6hMCjMI75M1A2tKUQC' })).json();
  check('PREMIUM_REQUIRED → premium', r.error === 'premium', JSON.stringify(r));
  next = { '/me/player/queue': { status: 403, body: { error: { status: 403, message: 'Player command failed: Restriction violated', reason: 'UNKNOWN' } } } };
  r = await (await post('/api/spotify/queue', { uri: 'spotify:track:4uLU6hMCjMI75M1A2tKUQC' })).json();
  check('其他 403 不當成 premium', r.error === 'api', JSON.stringify(r));
  next = { '/me/player/play': { status: 404, body: { error: { status: 404, message: 'No active device found', reason: 'NO_ACTIVE_DEVICE' } } } };
  r = await (await post('/api/spotify/play', { uri: 'spotify:playlist:37i9dQZF1DXcBWIGoYBM5M' })).json();
  check('NO_ACTIVE_DEVICE → no_device', r.error === 'no_device');
  const playCall = calls[calls.length - 1];
  check('清單用 context_uri 播', JSON.parse(playCall.opts.body).context_uri === 'spotify:playlist:37i9dQZF1DXcBWIGoYBM5M');
  next = {};
  await post('/api/spotify/play', { context: 'spotify:album:4uLU6hMCjMI75M1A2tKUQC', track: 'spotify:track:4uLU6hMCjMI75M1A2tKUQC' });
  const ob = JSON.parse(calls[calls.length - 1].opts.body);
  check('專輯 + 曲目 → offset', ob.context_uri === 'spotify:album:4uLU6hMCjMI75M1A2tKUQC' && ob.offset.uri === 'spotify:track:4uLU6hMCjMI75M1A2tKUQC');
  check('play 擋假 track', (await post('/api/spotify/play', { context: 'spotify:album:4uLU6hMCjMI75M1A2tKUQC', track: 'spotify:album:4uLU6hMCjMI75M1A2tKUQC' })).status === 400);

  // 收藏 (愛心):2026-02 起走 /me/library?uris=,收藏 PUT、取消 DELETE
  const T = 'spotify:track:4uLU6hMCjMI75M1A2tKUQC';
  await post('/api/spotify/save', { uri: T, on: true });
  let sc = calls[calls.length - 1];
  check('收藏 → PUT /me/library?uris=', sc.opts.method === 'PUT' && new URL(sc.url).pathname === '/v1/me/library'
    && new URL(sc.url).searchParams.get('uris') === T, sc.url);
  await post('/api/spotify/save', { uri: T, on: false });
  check('取消收藏 → DELETE', calls[calls.length - 1].opts.method === 'DELETE');
  const before = calls.length;
  check('收藏擋非 track', (await post('/api/spotify/save', { uri: 'spotify:album:4uLU6hMCjMI75M1A2tKUQC', on: true })).status === 400
    && calls.length === before);
  check('白名單:/me/library/contains', (await px('/me/library/contains?uris=' + encodeURIComponent(T))).status === 200);

  // nowPlaying:歌手名要用日文問 (Accept-Language: ja),沒在播 (204) 回 null
  next = { '/me/player/currently-playing': { body: { item: { id: 'x', name: '新宝島' } } } };
  const np = await sp.nowPlaying();
  check('nowPlaying 回 item', np && np.name === '新宝島');
  check('nowPlaying 帶 Accept-Language: ja', calls[calls.length - 1].opts.headers['Accept-Language'] === 'ja');
  next = { '/me/player/currently-playing': { status: 204 } };
  check('沒在播 → null', (await sp.nowPlaying()) === null);
  next = {};

  // 換發 token:並行只換一次、斷線/5xx 不登出、只有 invalid_grant 才登出
  { const f = path.join(dir, 'spotify.json'), saved = fs.readFileSync(f, 'utf8');
    const fresh = () => createSpotify({ dataDir: dir });
    const codeOf = (p) => p.then(() => 'none', (e) => e.code);
    next = { '/api/token': { body: { access_token: 'AT2', refresh_token: 'RT2', expires_in: 3600 } } };
    calls.length = 0;
    let s2 = fresh();
    await Promise.all([1, 2, 3, 4, 5].map(() => s2.nowPlaying()));
    check('並行只換一次 token', calls.filter((c) => c.url.includes('/api/token')).length === 1);
    next = { '/api/token': { status: 503 } };
    s2 = fresh();
    check('token 5xx → offline,登入還在', await codeOf(s2.nowPlaying()) === 'offline' && s2.loggedIn());
    next = { '/api/token': { status: 400, body: { error: 'invalid_request' } } };
    check('其他 400 不登出', await codeOf(fresh().nowPlaying()) === 'offline' && s2.loggedIn());
    next = { '/api/token': { status: 400, body: { error: 'invalid_grant' } } };
    check('invalid_grant → 登出', await codeOf(fresh().nowPlaying()) === 'login' && !s2.loggedIn());
    fs.writeFileSync(f, saved); }
  next = { '/playlists/': { status: 404 } };
  check('清單 404 → not_found', (await (await px('/playlists/37i9dQZF1DXcBWIGoYBM5M')).json()).error === 'not_found');
  next = { '/me/albums': { status: 403 } };
  check('讀取 403 → forbidden', (await (await px('/me/albums')).json()).error === 'forbidden');
  next = {};
  await post('/api/spotify/play', { uris: [T, T] });
  check('uris 直接播', JSON.parse(calls[calls.length - 1].opts.body).uris.length === 2);
  check('uris 擋非 track', (await post('/api/spotify/play', { uris: ['spotify:album:4uLU6hMCjMI75M1A2tKUQC'] })).status === 400);

  // 權限是舊版的 (refresh 換發不更新 scope):要提示重新連接
  const sj = path.join(dir, 'spotify.json');
  fs.writeFileSync(sj, JSON.stringify({ ...JSON.parse(fs.readFileSync(sj, 'utf8')), scope: 'user-read-playback-state' }));
  st = await (await get('/api/spotify/status')).json();
  check('舊 scope → rescope', st.loggedIn === false && st.rescope === true);

  // 登出:refresh token 清掉、client id 留著
  await post('/api/spotify/logout');
  st = await (await get('/api/spotify/status')).json();
  check('登出後未登入、Client ID 留著', st.loggedIn === false && st.clientId === CID);

  await new Promise((r) => server.close(r));
  fs.rmSync(dir, { recursive: true, force: true });
  console.log(fails ? `\n${fails} 項失敗` : '\n全部通過');
  // 不用 process.exit:Windows 上 undici 的連線還沒收完時直接 exit 會撞 libuv 的 assertion
  process.exitCode = fails ? 1 : 0;
})();
