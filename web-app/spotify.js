/**
 * 登入 Spotify 之後才有的功能:搜尋並加入佇列 / 立即播放、切換播放清單、播放列開到確切的專輯/歌手頁。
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
const { randomVerifier, challengeFor } = require('./public/mobile/pkce');

const SCOPE = 'user-read-playback-state user-modify-playback-state playlist-read-private playlist-read-collaborative';
const API = 'https://api.spotify.com/v1';
// 只認 22 碼 base62 的 Spotify ID —— 這些 URI 會被拿去 shell.openExternal / 送給 Spotify
const URI_RE = /^spotify:(track|album|artist|playlist):[A-Za-z0-9]{22}$/;

function createSpotify({ dataDir, broadcast = () => {} }) {
  const FILE = path.join(dataDir, 'spotify.json');
  let pending = null;         // { state, verifier, clientId, redirectUri, at } —— 一次只有一個登入流程
  let access = null;          // { token, exp }:只在記憶體

  const read = () => { try { return JSON.parse(fs.readFileSync(FILE, 'utf8')); } catch { return {}; } };
  const write = (patch) => {
    const data = { ...read(), ...patch };
    fs.writeFileSync(FILE, JSON.stringify(data, null, 2), 'utf8');
    return data;
  };
  const loggedIn = () => !!read().refreshToken;
  const notify = () => broadcast({ type: 'spotify_status', loggedIn: loggedIn() });

  async function tokenRequest(params) {
    const r = await fetch('https://accounts.spotify.com/api/token', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams(params),
    });
    const body = await r.json().catch(() => ({}));
    if (!r.ok) throw Object.assign(new Error(body.error_description || body.error || `token ${r.status}`), { status: r.status, body });
    return body;
  }

  function saveTokens(t) {
    access = { token: t.access_token, exp: Date.now() + (t.expires_in - 60) * 1000 };
    // PKCE 的 refresh 有時會換發新的 refresh_token,有就存新的
    if (t.refresh_token) write({ refreshToken: t.refresh_token, scope: SCOPE });
  }

  async function accessToken() {
    if (access && Date.now() < access.exp) return access.token;
    const { refreshToken, clientId } = read();
    if (!refreshToken) throw Object.assign(new Error('not logged in'), { code: 'login' });
    try {
      saveTokens(await tokenRequest({ grant_type: 'refresh_token', refresh_token: refreshToken, client_id: clientId }));
    } catch (e) {
      // invalid_grant = 使用者在 Spotify 那邊撤銷了授權,或 Client ID 被換掉:當成登出
      if (e.status === 400) { write({ refreshToken: null }); access = null; notify(); }
      throw Object.assign(e, { code: 'login' });
    }
    return access.token;
  }

  // 打 Web API。401 時丟掉快取的 access token 重試一次 (它可能在 exp 之前就被作廢)
  async function api(method, url, body, retried = false) {
    const token = await accessToken();
    const r = await fetch(url.startsWith('http') ? url : API + url, {
      method,
      headers: { Authorization: `Bearer ${token}`, ...(body ? { 'Content-Type': 'application/json' } : {}) },
      body: body ? JSON.stringify(body) : undefined,
    });
    if (r.status === 401 && !retried) { access = null; return api(method, url, body, true); }
    if (r.status === 204 || r.status === 202) return null;
    const text = await r.text();
    const data = text ? (() => { try { return JSON.parse(text); } catch { return {}; } })() : null;
    if (!r.ok) {
      const err = (data && data.error) || {};
      const reason = err.reason || (data && data.reason) || '';
      const msg = String(err.message || '');
      // 403 不只有「要 Premium」一種 (同行動版 control() 的教訓):只有明說的才當 premium
      const code = (reason === 'PREMIUM_REQUIRED' || /premium/i.test(msg)) ? 'premium'
        : reason === 'NO_ACTIVE_DEVICE' || r.status === 404 ? 'no_device'
        : r.status === 429 ? 'quota'
        : 'api';
      throw Object.assign(new Error(msg || `Spotify ${r.status}`), { code, status: r.status });
    }
    return data;
  }

  const img = (images) => { const a = images || []; return (a[a.length - 1] || a[0] || {}).url || ''; };   // 最小那張

  function register(app) {
    const fail = (res, e) => res.status(e.code === 'login' ? 401 : 502).json({ error: e.code || 'api', message: e.message });

    app.get('/api/spotify/status', (req, res) => {
      const { clientId = '', refreshToken } = read();
      res.json({ clientId, loggedIn: !!refreshToken, redirectUri: `http://127.0.0.1:${req.socket.localPort}/spotify/callback` });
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
      if (!p || state !== p.state || Date.now() - p.at > 10 * 60 * 1000) return page('登入逾時或連結無效,請回 Kanaric 重新按「連接 Spotify」。');
      pending = null;
      if (error || !code) return page('已取消授權。');
      try {
        saveTokens(await tokenRequest({
          grant_type: 'authorization_code', code: String(code), redirect_uri: p.redirectUri,
          client_id: p.clientId, code_verifier: p.verifier,
        }));
        notify();
        page('已連接 Spotify,可以關閉這個分頁回到 Kanaric。');
      } catch (e) {
        page(`連接失敗:${String(e.message).replace(/[<>&]/g, '')}`);
      }
    });

    app.post('/api/spotify/logout', (req, res) => {
      write({ refreshToken: null });
      access = null;
      notify();
      res.json({ success: true });
    });

    app.get('/api/spotify/search', async (req, res) => {
      const q = String(req.query.q || '').trim().slice(0, 200);
      if (!q) return res.json({ tracks: [] });
      try {
        // Development Mode 的 limit 上限是 10 (2026-03 起),再大會 400
        const d = await api('GET', `/search?${new URLSearchParams({ q, type: 'track', limit: '10' })}`);
        const tracks = ((d && d.tracks && d.tracks.items) || []).filter(Boolean).map((t) => ({
          uri: t.uri, name: t.name, ms: t.duration_ms,
          artists: (t.artists || []).map((a) => a.name).join(', '),
          album: t.album && t.album.name, image: img(t.album && t.album.images),
        }));
        res.json({ tracks });
      } catch (e) { fail(res, e); }
    });

    app.get('/api/spotify/playlists', async (req, res) => {
      try {
        const d = await api('GET', '/me/playlists?limit=50');
        const lists = ((d && d.items) || []).filter(Boolean).map((p) => ({
          uri: p.uri, name: p.name, image: img(p.images), owner: p.owner && p.owner.display_name,
          // 2026-03 起 tracks 改名 items;兩種都認
          count: ((p.items || p.tracks) || {}).total,
        }));
        res.json({ lists });
      } catch (e) { fail(res, e); }
    });

    app.post('/api/spotify/queue', async (req, res) => {
      const uri = String((req.body && req.body.uri) || '');
      if (!URI_RE.test(uri) || !uri.startsWith('spotify:track:')) return res.status(400).json({ error: 'uri' });
      try { await api('POST', `/me/player/queue?${new URLSearchParams({ uri })}`); res.json({ success: true }); }
      catch (e) { fail(res, e); }
    });

    // track = 只播那一首;album/playlist/artist = 換成那個 context 從頭播
    app.post('/api/spotify/play', async (req, res) => {
      const uri = String((req.body && req.body.uri) || '');
      if (!URI_RE.test(uri)) return res.status(400).json({ error: 'uri' });
      const body = uri.startsWith('spotify:track:') ? { uris: [uri] } : { context_uri: uri };
      try { await api('PUT', '/me/player/play', body); res.json({ success: true }); }
      catch (e) { fail(res, e); }
    });

    // 播放列點歌名/歌手:拿正在播的那首的專輯與歌手 URI
    app.get('/api/spotify/now', async (req, res) => {
      try {
        const d = await api('GET', '/me/player/currently-playing');
        const t = d && d.item;
        if (!t || t.type !== 'track') return res.json({});
        res.json({
          name: t.name,
          album: t.album && t.album.uri,
          artist: ((t.artists || [])[0] || {}).uri,
        });
      } catch (e) { fail(res, e); }
    });
  }

  return { register, loggedIn };
}

module.exports = { createSpotify, URI_RE };
