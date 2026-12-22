// 音樂庫頁 (/library):登入 Spotify 後的「最近播放 / 我的清單 / 常聽與追蹤的歌手 / 收藏的專輯」+ 搜尋 + 詳細頁。
//
// 讀的全走 server 的唯讀代理 (KanaricSpotify.get → /api/spotify/get),整理成畫面用 SpotifyMap
// (行動版共用那一份)。路由是 location.hash:#/playlist/ID、#/album/ID、#/artist/ID、#/search/<q>,
// 所以滑鼠的「上一頁」鍵也能回來。
//
// Development Mode (2026-03 起) 拿不到的東西不要硬做:推薦、Daily Mix 這類演算法清單、歌手熱門曲目全部沒有;
// 別人建的清單只能播、看不到曲目 (canListTracks)。
(function () {
    const K = window.KanaricSpotify;
    const M = window.SpotifyMap;
    const root = document.getElementById('lib-root');
    if (!K || !M || !root) return;
    const { esc } = K;
    const WARN = 'fa-solid fa-triangle-exclamation';
    const PLACEHOLDER = '/img/cover-placeholder.svg';

    // ── 最近播放的格子:名字/封面要逐個查,查過的存一天 ──────────────────
    // 每次開頁都查 8 次太浪費 Development Mode 的額度。查不到 (404:清單被刪了/轉私人) 也記下來,一天內不再問
    const LOOKUP_KEY = 'kanaric.spotify.lookup';
    const DAY = 86400000;
    const readCache = () => { try { return JSON.parse(localStorage.getItem(LOOKUP_KEY)) || {}; } catch { return {}; } };
    function writeCache(c) {
        const keys = Object.keys(c);
        for (const k of keys.slice(0, Math.max(0, keys.length - 60))) delete c[k];   // 鍵順序 = 寫入順序,丟最舊的
        try { localStorage.setItem(LOOKUP_KEY, JSON.stringify(c)); } catch { /* 滿了就算了 */ }
    }
    async function lookup(ctx) {
        const c = readCache();
        const hit = c[ctx.uri];
        if (hit && Date.now() - hit.at < DAY) return hit.item;
        let item = null;
        try { item = M[ctx.type](await K.get(M.lookupPath(ctx))); }
        catch (e) { if (e.status !== 404) return null; }   // 其他錯誤 (限流) 不記,下次再問
        delete c[ctx.uri];
        c[ctx.uri] = { item, at: Date.now() };
        writeCache(c);
        return item;
    }

    let myId = null;
    async function getMyId() {
        if (myId === null) { try { myId = (await K.get('/me')).id || ''; } catch { myId = ''; } }
        return myId;
    }

    // ── 畫面零件 ──────────────────────────────────────────────────
    const href = (uri) => { const p = M.parseUri(uri); return p ? `#/${p.type}/${p.id}` : '#'; };
    const img = (src, cls = '') => `<img class="${cls}" src="${esc(src) || PLACEHOLDER}" alt="" loading="lazy">`;
    const spin = '<div class="lib-empty"><i class="fa-solid fa-spinner fa-spin"></i></div>';
    const empty = (msg) => `<div class="lib-empty">${esc(msg)}</div>`;
    const fmt = (ms) => { const s = Math.round(ms / 1000); return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`; };

    function card(it) {
        return `<a class="lib-card${it.kind === 'artist' ? ' round' : ''}" href="${href(it.uri)}">
            <div class="lib-cover">${img(it.image)}
                <button class="lib-play" data-play="${esc(it.uri)}" title="播放"><i class="fa-solid fa-play"></i></button></div>
            <div class="lib-name">${esc(it.name)}</div><div class="lib-sub">${esc(it.sub)}</div></a>`;
    }
    function tile(it) {
        return `<a class="lib-tile" href="${href(it.uri)}">${img(it.image, it.kind === 'artist' ? 'round' : '')}
            <span class="lib-name">${esc(it.name)}</span>
            <button class="lib-play" data-play="${esc(it.uri)}" title="播放"><i class="fa-solid fa-play"></i></button></a>`;
    }
    // context = 點了之後接著播的清單/專輯;搜尋結果沒有 context,只播那一首
    function trackRow(t, i, context, withImage) {
        return `<div class="lib-track" data-track="${esc(t.uri)}" data-context="${esc(context || '')}">
            <span class="lib-idx">${i + 1}</span>
            ${withImage ? img(t.image) : ''}
            <div class="lib-meta"><div class="lib-name">${esc(t.name)}</div><div class="lib-sub">${esc(t.sub)}</div></div>
            <span class="lib-dur">${t.ms ? fmt(t.ms) : ''}</span>
            <button class="lib-act" data-queue="${esc(t.uri)}" title="加入佇列"><i class="fa-solid fa-list-ul"></i></button>
            <button class="lib-act" data-play-track="1" title="從這首開始播"><i class="fa-solid fa-play"></i></button></div>`;
    }
    const section = (id, title, body = spin) => `<section class="lib-sec" id="${id}"><h2>${title}</h2><div class="lib-body">${body}</div></section>`;

    // 一個區塊自己載自己的:一塊失敗 (限流、少權限) 不拖垮整頁
    async function fill(id, load, render, emptyMsg) {
        const el = document.querySelector(`#${id} .lib-body`);
        try {
            const items = await load();
            if (!el.isConnected) return;   // 載完之前已經換頁了
            el.innerHTML = items.length ? render(items) : empty(emptyMsg);
            el.querySelectorAll('.lib-shelf-wrap').forEach(paintArrows);
        } catch (e) {
            if (el.isConnected) el.innerHTML = empty(e.message);
        }
    }
    // 橫向卡片列:捲軸藏起來,改用左右按鈕 (同 Spotify)。按鈕只在「那個方向還捲得動」時出現 (paintArrows)
    const shelf = (items) => `<div class="lib-shelf-wrap">
        <button class="lib-arrow prev" data-shelf="-1" title="上一頁"><i class="fa-solid fa-chevron-left"></i></button>
        <div class="lib-shelf">${items.map(card).join('')}</div>
        <button class="lib-arrow next" data-shelf="1" title="下一頁"><i class="fa-solid fa-chevron-right"></i></button></div>`;
    function paintArrows(wrap) {
        const s = wrap.querySelector('.lib-shelf');
        if (!s) return;
        wrap.classList.toggle('can-prev', s.scrollLeft > 1);
        wrap.classList.toggle('can-next', s.scrollLeft + s.clientWidth < s.scrollWidth - 1);
    }
    const paintAllArrows = () => root.querySelectorAll('.lib-shelf-wrap').forEach(paintArrows);

    // ── 頁面 ─────────────────────────────────────────────────────
    function searchBar(q = '') {
        return `<form class="lib-search" id="lib-search"><i class="fa-solid fa-magnifying-glass"></i>
            <input id="lib-q" placeholder="搜尋歌曲、歌手、專輯、播放清單" value="${esc(q)}" autocomplete="off"></form>`;
    }

    function home() {
        root.innerHTML = searchBar()
            + section('sec-recent', '最近播放')
            + section('sec-lists', '我的播放清單')
            + section('sec-top', '最近常聽的歌手')
            + section('sec-follow', '追蹤的歌手')
            + section('sec-albums', '收藏的專輯');
        fill('sec-recent', async () => {
            const ctxs = M.recentContexts(await K.get('/me/player/recently-played?limit=50'), 8);
            return (await Promise.all(ctxs.map(lookup))).filter(Boolean);
        }, (items) => `<div class="lib-recent">${items.map(tile).join('')}</div>`, '還沒有播放紀錄');
        fill('sec-lists', async () => M.list(await K.get('/me/playlists?limit=50'), 'playlist'), shelf, '你還沒有播放清單');
        fill('sec-top', async () => M.list(await K.get('/me/top/artists?time_range=short_term&limit=20'), 'artist'), shelf, '資料還不夠,多聽幾首再回來看');
        fill('sec-follow', async () => M.list(await K.get('/me/following?type=artist&limit=50'), 'artist'), shelf, '你還沒有追蹤歌手');
        fill('sec-albums', async () => M.list(await K.get('/me/albums?limit=50'), 'album'), shelf, '你還沒有收藏專輯');
    }

    function search(q) {
        root.innerHTML = searchBar(q)
            + section('sec-s-tracks', '歌曲') + section('sec-s-artists', '歌手')
            + section('sec-s-albums', '專輯') + section('sec-s-lists', '播放清單');
        // 一次請求拿四類 (每類 limit 上限 10,Development Mode)
        const resp = K.get(`/search?${new URLSearchParams({ q, type: 'track,artist,album,playlist', limit: 10 })}`);
        fill('sec-s-tracks', async () => M.searchList(await resp, 'track'),
            (items) => `<div class="lib-tracks">${items.map((t, i) => trackRow(t, i, '', true)).join('')}</div>`, '找不到歌曲');
        fill('sec-s-artists', async () => M.searchList(await resp, 'artist'), shelf, '找不到歌手');
        fill('sec-s-albums', async () => M.searchList(await resp, 'album'), shelf, '找不到專輯');
        fill('sec-s-lists', async () => M.searchList(await resp, 'playlist'), shelf, '找不到播放清單');
    }

    function head(it, label) {
        return `<a class="lib-back" href="#"><i class="fa-solid fa-chevron-left"></i> 音樂庫</a>
            <div class="lib-head">${img(it.image, it.kind === 'artist' ? 'round' : '')}
                <div><div class="lib-label">${label}</div><h2>${esc(it.name)}</h2><div class="lib-sub">${esc(it.sub)}</div>
                <div class="lib-head-btns">
                    <button class="lib-big-play" data-play="${esc(it.uri)}"><i class="fa-solid fa-play"></i> 播放</button>
                    <button class="lib-open" data-open="${esc(it.uri)}" title="在 Spotify app 開啟"><i class="fa-solid fa-arrow-up-right-from-square"></i></button>
                </div></div></div>`;
    }

    async function detail(type, id) {
        root.innerHTML = spin;
        try {
            if (type === 'album') {
                const raw = await K.get(`/albums/${id}`);
                const it = M.album(raw);
                // 專輯內的曲目是精簡版、沒有 album 欄位,補回去才有封面/專輯名可整理
                const tracks = (((raw.tracks || {}).items) || []).map((t) => M.track({ ...t, album: raw })).filter(Boolean);
                root.innerHTML = head(it, '專輯')
                    + `<div class="lib-tracks">${tracks.map((t, i) => trackRow(t, i, it.uri, false)).join('') || empty('沒有曲目')}</div>`;
            } else if (type === 'playlist') {
                const it = M.playlist(await K.get(M.lookupPath({ type, id })));
                root.innerHTML = head(it, '播放清單') + section('sec-pl', '曲目');
                const mine = M.canListTracks(it, await getMyId());
                const el = document.querySelector('#sec-pl .lib-body');
                // 2026-03 起別人建的清單不回曲目,打了也是空的 —— 直接說清楚,不要畫一個永遠空白的列表
                if (!mine) { el.innerHTML = empty('這是別人建立的清單，Spotify 只開放播放，看不到曲目'); return; }
                fill('sec-pl', async () => M.list(await K.get(`/playlists/${id}/items?limit=50`), 'track'),
                    (items) => `<div class="lib-tracks">${items.map((t, i) => trackRow(t, i, it.uri, true)).join('')}</div>`, '清單是空的');
            } else if (type === 'artist') {
                const it = M.artist(await K.get(`/artists/${id}`));
                root.innerHTML = head(it, '歌手') + section('sec-ar', '專輯與單曲');
                // ponytail: 只拿 10 張 (Development Mode 的 limit 上限不確定,10 一定收);要看全部就按「在 Spotify 開啟」
                fill('sec-ar', async () => M.list(await K.get(`/artists/${id}/albums?include_groups=album,single&limit=10`), 'album'), shelf, '沒有專輯');
            }
        } catch (e) {
            root.innerHTML = `<a class="lib-back" href="#"><i class="fa-solid fa-chevron-left"></i> 音樂庫</a>${empty(e.message)}`;
        }
    }

    function loginPrompt(st) {
        root.innerHTML = `<div class="lib-login"><i class="fa-solid fa-layer-group"></i>
            <p>${st.rescope ? '音樂庫需要新的 Spotify 權限，請重新連接一次。' : '登入 Spotify 後，這裡會列出你最近播放的清單、追蹤的歌手與收藏的專輯。'}</p>
            <button class="lib-big-play" onclick="openSpotifySettings()">${st.rescope ? '重新連接' : '到設定連接 Spotify'}</button></div>`;
    }

    // ── 路由 ─────────────────────────────────────────────────────
    let routed = false;
    function route() {
        const st = K.status();
        if (!st.loggedIn) return loginPrompt(st);
        routed = true;
        const [, type, arg] = location.hash.split('/');
        if (type === 'search' && arg) return search(decodeURIComponent(arg));
        if (/^(album|playlist|artist)$/.test(type) && /^[A-Za-z0-9]{22}$/.test(arg || '')) return detail(type, arg);
        home();
    }
    window.addEventListener('hashchange', () => { route(); document.querySelector('.main-content')?.scrollTo(0, 0); });
    // 狀態是 spotify.js 非同步問回來的:第一次問到之前先等,登入/登出時重畫
    K.onStatus((st) => { if (!routed || !st.loggedIn) route(); });
    root.innerHTML = spin;

    // ── 事件 (全部掛在 root 上,重畫不必重掛) ──────────────────────────
    root.addEventListener('submit', (e) => {
        if (e.target.id !== 'lib-search') return;
        e.preventDefault();
        const q = document.getElementById('lib-q').value.trim();
        location.hash = q ? `#/search/${encodeURIComponent(q)}` : '#';
    });
    async function act(btn, fn, okMsg) {
        btn.disabled = true;
        try { await fn(); if (okMsg) K.toast(okMsg, 'fa-solid fa-circle-check', 2000); }
        catch (err) { K.toast(err.message, WARN, 4000); }
        finally { btn.disabled = false; }
    }
    // scroll 不會冒泡,用 capture 在 root 收所有卡片列的捲動
    root.addEventListener('scroll', (e) => {
        const wrap = e.target.closest && e.target.closest('.lib-shelf-wrap');
        if (wrap) paintArrows(wrap);
    }, true);
    window.addEventListener('resize', paintAllArrows);
    root.addEventListener('click', (e) => {
        const b = e.target.closest('button');
        if (!b || b.disabled) return;
        // 卡片本身是連結,按鈕在連結裡面:不擋的話按播放也會跳進詳細頁
        e.preventDefault();
        e.stopPropagation();
        if (b.dataset.shelf) {   // 一次捲大約一個畫面寬,留一張卡的重疊
            const s = b.parentElement.querySelector('.lib-shelf');
            return s.scrollBy({ left: Number(b.dataset.shelf) * Math.max(s.clientWidth - 176, 176), behavior: 'smooth' });
        }
        if (b.dataset.play) return act(b, () => K.play(b.dataset.play));
        if (b.dataset.open) return K.openUri(b.dataset.open);
        if (b.dataset.queue) return act(b, () => K.queue(b.dataset.queue), '已加入佇列');
        const row = b.closest('.lib-track');
        if (b.dataset.playTrack && row) return act(b, () => K.play(row.dataset.context, row.dataset.track));
    });
    // 雙擊整列也播 (Spotify 桌面版的習慣)
    root.addEventListener('dblclick', (e) => {
        const row = e.target.closest('.lib-track');
        if (row && !e.target.closest('button')) K.play(row.dataset.context, row.dataset.track).catch((err) => K.toast(err.message, WARN, 4000));
    });
})();
