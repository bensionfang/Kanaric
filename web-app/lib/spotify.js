/**
 * 登入 Spotify 之後才有的功能:搜尋並加入佇列 / 立即播放、音樂庫頁 (/library)、播放列開到確切的專輯/歌手頁。
 * 沒登入的人照舊走 Windows 媒體 API + spotify:search: 連結,這支一行都不會碰到。
 *
 * **token 存在 server (DATA_DIR/spotify.json),不像行動版存在頁面 localStorage。**
 * 主視窗載入的是 http://localhost:PORT,而 Spotify 只收 127.0.0.1 當 loopback redirect URI ——
 * 授權完導回來的頁面跟主視窗是兩個 origin,頁面那邊存的東西主視窗讀不到。
 * 交換 code 用 PKCE,沒有 client secret。spotify.json **不進備份** (備份只收 DB + settings.json),
 * 那是會被隨手複製傳送的檔案。
 *
 * 2026-03 起 Development Mode 規則:app 擁有者要 Premium、一個 Client ID 最多 5 位使用者、
 * search 的 limit 上限 10、播放清單物件的 `tracks` 改名 `items`。所以 Client ID 由使用者自己建。
 */
const fs = require('fs');
const path = require('path');
const { randomVerifier, challengeFor } = require('../public/mobile/pkce');
// 與前端共用的資料整理 (音樂庫頁、行動版也吃這一份)。server 只借它的 URI 格式與 playBody
const SpotifyMap = require('../public/js/spotify-map');

// **改這個常數 = 舊登入全部要重連** (少了的權限打下去只會 403)。status 比對 spotify.json 存的 scope,
// 對不上就回 loggedIn:false + rescope:true,讓設定小節提示重新連接 (同行動版的 LS_SCOPE 守門)
const SCOPE = [
  'user-read-playback-state', 'user-modify-playback-state',
  'playlist-read-private', 'playlist-read-collaborative',
  'user-read-recently-played', 'user-follow-read', 'user-library-read', 'user-top-read',
  'user-library-modify',
].join(' ');
const API = 'https://api.spotify.com/v1';
// 只認 22 碼 base62 的 Spotify ID —— 這些 URI 會被拿去 shell.openExternal / 送給 Spotify
const URI_RE = SpotifyMap.URI_RE;

// 唯讀代理的白名單 (音樂庫頁與搜尋浮層用)。只放「讀」的端點,寫的 (佇列/播放) 各自有路由、各自驗參數。
// ID 一律 22 碼 base62,path 裡出現別的東西 (../、多一段) 就整個不認。
const ID = '[A-Za-z0-9]{22}';
const READ_PATHS = [
  '/me', '/me/player/currently-playing', '/me/player/recently-played',
  '/me/playlists', '/me/following', '/me/albums', '/me/tracks', '/me/top/artists', '/me/top/tracks',
  '/search', `/playlists/${ID}`, `/playlists/${ID}/items`, `/albums/${ID}`, `/albums/${ID}/tracks`,
  `/artists/${ID}`, `/artists/${ID}/albums`, '/me/library/contains',
].map((p) => new RegExp(`^${p}$`));

function createSpotify({ dataDir, broadcast = () => {} }) {
  const FILE = path.join(dataDir, 'spotify.json');
  let pending = null;         // { state, verifier, clientId, redirectUri, at } —— 一次只有一個登入流程
  let access = null;          // { token, exp }:只在記憶體
  let refreshing = null;      // 進行中的換發。refresh token 會輪替,並行各換一次會互相作廢 (= 莫名被登出)

  const read = () => { try { return JSON.parse(fs.readFileSync(FILE, 'utf8')); } catch { return {}; } };
  const write = (patch) => {
    const data = { ...read(), ...patch };
    fs.writeFileSync(FILE, JSON.stringify(data, null, 2), 'utf8');
    return data;
  };
  const loggedIn = () => { const d = read(); return !!d.refreshToken && d.scope === SCOPE; };
  const notify = (error) => broadcast({ type: 'spotify_status', loggedIn: loggedIn(), ...(error ? { error } : {}) });

  async function tokenRequest(params) {
    const r = await fetch('https://accounts.spotify.com/api/token', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams(params),
      signal: AbortSignal.timeout(10000),
    });
    const body = await r.json().catch(() => ({}));
    if (!r.ok) throw Object.assign(new Error(body.error_description || body.error || `token ${r.status}`), { status: r.status, body });
    return body;
  }

  // scope 只在「授權碼交換」時記:refresh 換發的 token 沿用原本授權的權限,記成 SCOPE 會把舊登入誤判成新的
  function saveTokens(t, granted) {
    access = { token: t.access_token, exp: Date.now() + (t.expires_in - 60) * 1000 };
    // PKCE 的 refresh 有時會換發新的 refresh_token,有就存新的
    if (t.refresh_token) write({ refreshToken: t.refresh_token, ...(granted ? { scope: granted } : {}) });
  }

  async function accessToken() {
    if (access && Date.now() < access.exp) return access.token;
    if (!refreshing) refreshing = refresh().finally(() => { refreshing = null; });
    return refreshing;
  }
  async function refresh() {
    const { refreshToken, clientId } = read();
    const notLoggedIn = () => Object.assign(new Error('not logged in'), { code: 'login' });
    if (!refreshToken) throw notLoggedIn();
    let t;
    try {
      t = await tokenRequest({ grant_type: 'refresh_token', refresh_token: refreshToken, client_id: clientId });
    } catch (e) {
      const err = e.body && e.body.error;
      // 只有 invalid_grant (使用者在 Spotify 那邊撤銷了授權) 才算登出;斷線、5xx 登入都還在
      if (err === 'invalid_grant') {
        if (read().refreshToken === refreshToken) { write({ refreshToken: null }); access = null; notify(); }
        throw Object.assign(e, { code: 'login' });
      }
      throw Object.assign(e, { code: err === 'invalid_client' ? 'client' : e.status === 429 ? 'quota' : 'offline' });
    }
    // 等待期間登出或換了帳號:這份 token 是舊的,寫回去等於把登出撤銷掉
    if (read().refreshToken !== refreshToken) {
      if (access && Date.now() < access.exp) return access.token;
      throw notLoggedIn();
    }
    saveTokens(t);
    return t.access_token;
  }

  // 打 Web API。401 時丟掉快取的 access token 重試一次 (它可能在 exp 之前就被作廢)
  // lang = Accept-Language (歌手名跟著它走,見 SpotifyMap.pickNames)。逾時 5 秒:歌名還原在等它
  async function api(method, url, body, { lang } = {}, retried = false) {
    const token = await accessToken();
    const r = await fetch(url.startsWith('http') ? url : API + url, {
      method,
      headers: {
        Authorization: `Bearer ${token}`,
        ...(body ? { 'Content-Type': 'application/json' } : {}),
        ...(lang ? { 'Accept-Language': lang } : {}),
      },
      body: body ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(5000),
    }).catch((e) => { throw Object.assign(e, { code: 'offline' }); });
    if (r.status === 401 && !retried) { access = null; return api(method, url, body, { lang }, true); }
    if (r.status === 204 || r.status === 202) return null;
    const text = await r.text();
    const data = text ? (() => { try { return JSON.parse(text); } catch { return {}; } })() : null;
    if (!r.ok) {
      const err = (data && data.error) || {};
      const reason = err.reason || (data && data.reason) || '';
      const msg = String(err.message || '');
      const player = url.startsWith('/me/player');
      // 403 不只有「要 Premium」一種 (同行動版 control() 的教訓):只有明說的才當 premium
      const code = (reason === 'PREMIUM_REQUIRED' || /premium/i.test(msg)) ? 'premium'
        : reason === 'NO_ACTIVE_DEVICE' || (r.status === 404 && player) ? 'no_device'
        : r.status === 404 ? 'not_found'
        : r.status === 429 ? 'quota'
        : r.status === 403 && !player ? 'forbidden'   // 播放指令的 403 多半是「現在不能做這個動作」,不是權限
        : 'api';
      const retryAfter = Number(r.headers.get('retry-after')) || undefined;
      throw Object.assign(new Error(msg || `Spotify ${r.status}`), { code, status: r.status, retryAfter });
    }
    return data;
  }

  function register(app) {
    // status 帶 Spotify 原本的狀態碼:音樂庫要分得出「這張清單不存在了 (404)」與其他錯誤
    const fail = (res, e) => res.status(e.code === 'login' ? 401 : 502).json({ error: e.code || 'api', message: e.message, status: e.status, retryAfter: e.retryAfter });

    app.get('/api/spotify/status', (req, res) => {
      const { clientId = '', refreshToken, scope } = read();
      res.json({
        clientId,
        loggedIn: !!refreshToken && scope === SCOPE,
        rescope: !!refreshToken && scope !== SCOPE,   // 登入過,但權限是舊版的:要重新連接
        redirectUri: `http://127.0.0.1:${req.socket.localPort}/spotify/callback`,
      });
    });

    // 開始登入:回傳授權網址,由前端開 (桌面版開系統瀏覽器,那邊多半已經登入 Spotify)
    app.post('/api/spotify/login', async (req, res) => {
      const clientId = String((req.body && req.body.clientId) || read().clientId || '').trim();
      if (!/^[0-9a-f]{32}$/i.test(clientId)) return res.status(400).json({ error: 'client_id' });
      write({ clientId });
      const verifier = randomVerifier();
      const state = randomVerifier(43);
      // redirect URI 一定要是 127.0.0.1 + 實際 port:Spotify 只收 loopback IP,localhost 會被拒
      const redirectUri = `http://127.0.0.1:${req.socket.localPort}/spotify/callback`;
      pending = { state, verifier, clientId, redirectUri, at: Date.now() };
      const q = new URLSearchParams({
        response_type: 'code', client_id: clientId, scope: SCOPE, redirect_uri: redirectUri,
        code_challenge_method: 'S256', code_challenge: await challengeFor(verifier), state,
      });
      res.json({ url: `https://accounts.spotify.com/authorize?${q}` });
    });

    // 授權頁導回來。這是跨站的頂層導覽 GET,同源守門本來就放行;防 CSRF 靠 state
    app.get('/spotify/callback', async (req, res) => {
      const page = (msg) => res.type('html').send(`<!DOCTYPE html><meta charset="utf-8"><title>Kanaric</title>
<body style="font-family:sans-serif;background:#121212;color:#eee;display:grid;place-items:center;height:90vh">
<p>${msg}</p></body>`);
      const { code, state, error } = req.query;
      const p = pending;
      if (!p || state !== p.state || Date.now() - p.at > 10 * 60 * 1000) return page('登入逾時或連結無效，請回 Kanaric 重新按「連接 Spotify」。');
      pending = null;
      const failed = (why) => { notify(why); page(`連接失敗：${why}`); };
      if (error === 'access_denied') { notify('已取消授權'); return page('已取消授權。'); }
      if (error || !code) return failed('Spotify 沒有完成授權，請再試一次');
      try {
        saveTokens(await tokenRequest({
          grant_type: 'authorization_code', code: String(code), redirect_uri: p.redirectUri,
          client_id: p.clientId, code_verifier: p.verifier,
        }), SCOPE);
        notify();
        page('已連接 Spotify，可以關閉這個分頁回到 Kanaric。');
      } catch (e) {
        const err = (e.body && e.body.error) || '';
        failed(err === 'invalid_client' ? 'Client ID 不對，請檢查設定裡填的那一串'
          : err === 'invalid_grant' ? '授權碼過期了，請再按一次「連接」'
          : !e.status ? '連不上 Spotify，請檢查網路後再試' : `Spotify 回應錯誤 (${e.status})`);
      }
    });

    app.post('/api/spotify/logout', (req, res) => {
      write({ refreshToken: null });
      access = null;
      notify();
      res.json({ success: true });
    });

    // 唯讀代理:回 Spotify 的原始 JSON,前端用 public/js/spotify-map.js 整理 (行動版直接打 Spotify,
    // 拿到的是同一種 JSON,整理邏輯因此只有一份)。path 帶自己的 query,例如 /me/top/artists?time_range=short_term
    app.get('/api/spotify/get', async (req, res) => {
      let u;
      try { u = new URL(String(req.query.path || ''), 'https://x'); } catch { return res.status(400).json({ error: 'path' }); }
      if (u.origin !== 'https://x' || !READ_PATHS.some((re) => re.test(u.pathname))) return res.status(400).json({ error: 'path' });
      // Development Mode 的 search limit 上限 10 (2026-03 起),超過 Spotify 回 400 —— 在這裡夾住
      if (u.pathname === '/search' && Number(u.searchParams.get('limit')) > 10) u.searchParams.set('limit', '10');
      try { res.json(await api('GET', u.pathname + u.search, undefined, { lang: req.query.ja ? 'ja' : undefined }) || {}); }
      catch (e) { fail(res, e); }
    });

    app.post('/api/spotify/queue', async (req, res) => {
      const uri = String((req.body && req.body.uri) || '');
      if (!URI_RE.test(uri) || !uri.startsWith('spotify:track:')) return res.status(400).json({ error: 'uri' });
      try { await api('POST', `/me/player/queue?${new URLSearchParams({ uri })}`); res.json({ success: true }); }
      catch (e) { fail(res, e); }
    });

    // { context, track }:context = 清單/專輯/歌手,track = 從哪一首開始 (歌手不吃 offset)。
    // 只給 track 就只播那一首;舊的 { uri } 照收 (track = 那首,其他 = context)。body 由 SpotifyMap.playBody 組
    app.post('/api/spotify/play', async (req, res) => {
      const b = req.body || {};
      let context = b.context ? String(b.context) : '';
      let track = b.track ? String(b.track) : '';
      if (b.uri) { const u = String(b.uri); if (u.startsWith('spotify:track:')) track = u; else context = u; }
      if ((context && !URI_RE.test(context)) || (track && !(URI_RE.test(track) && track.startsWith('spotify:track:')))) {
        return res.status(400).json({ error: 'uri' });
      }
      // uris = 「已按讚的歌曲」這種沒有 context 可以播的清單,直接給歌 (Spotify 一次最多 100 首)
      const uris = Array.isArray(b.uris) ? b.uris.slice(0, 100).map(String) : null;
      if (uris && !(uris.length && uris.every((u) => URI_RE.test(u) && u.startsWith('spotify:track:')))) return res.status(400).json({ error: 'uri' });
      const body = uris ? { uris } : SpotifyMap.playBody(context, track);
      if (!body) return res.status(400).json({ error: 'uri' });
      try { await api('PUT', '/me/player/play', body); res.json({ success: true }); }
      catch (e) { fail(res, e); }
    });

    // 收藏 / 取消收藏 (播放列的愛心)。2026-02 起 /me/tracks 的 PUT/DELETE 被拿掉了,
    // 統一走 /me/library?uris= (收 URI 不收 ID)。只開放單曲,body: { uri, on }
    app.post('/api/spotify/save', async (req, res) => {
      const uri = String((req.body && req.body.uri) || '');
      if (!URI_RE.test(uri) || !uri.startsWith('spotify:track:')) return res.status(400).json({ error: 'uri' });
      try {
        await api(req.body.on ? 'PUT' : 'DELETE', `/me/library?${new URLSearchParams({ uris: uri })}`);
        res.json({ success: true });
      } catch (e) { fail(res, e); }
    });
  }

  // 正在播的那首,歌手名用日文 (server.js 的歌名還原用)。沒在播 (204) 回 null,錯誤照丟
  async function nowPlaying(lang = 'ja') {
    const d = await api('GET', '/me/player/currently-playing', null, { lang });
    return (d && d.item) || null;
  }

  return { register, loggedIn, nowPlaying };
}

module.exports = { createSpotify, URI_RE, SCOPE };
