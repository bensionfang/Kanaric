// Spotify:播放列的歌名/歌手跳轉、搜尋浮層、設定選單的「Spotify 帳號」小節。
//
// 兩層:
// - 沒登入 (預設):歌名/歌手開 Spotify 的搜尋頁;搜尋浮層打字按 Enter 也是開 Spotify 的搜尋頁。
//   走的是 spotify:search: 連結,不碰 Web API。
// - 登入後:搜尋結果列在浮層裡 (加入佇列 / 立即播放)、「播放清單」分頁可以直接切換,
//   歌名/歌手開到確切的專輯頁/歌手頁。token 在 server (web-app/spotify.js),頁面只打 /api/spotify/*。
//   讀的一律走唯讀代理 /api/spotify/get (回原始 JSON),整理成畫面用 SpotifyMap (public/js/spotify-map.js,
//   行動版共用)。音樂庫頁 (library.js) 透過 window.KanaricSpotify 借用這裡的 call/openUri/狀態。
//
// 每一頁都要有 (播放列每一頁都在),所以獨立成檔、自己吃 onMediaMessage。
(function () {
    const $ = (id) => document.getElementById(id);
    const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
    const toast = (msg, icon = 'fa-solid fa-circle-info', ms = 3000) => (typeof showToast === 'function' ? showToast(msg, icon, ms) : null);
    const WARN = 'fa-solid fa-triangle-exclamation';

    let media = { ...(window.__initialMedia || {}) };
    let status = { loggedIn: false, rescope: false, clientId: '', redirectUri: '' };
    const statusListeners = [];
    const M = window.SpotifyMap;
    let tab = 'search';
    let listsLoaded = false;

    const isSpotify = () => /spotify/i.test(media.source || '');
    const ctl = () => window.windowControls || {};

    // 開 spotify: 連結。桌面版交給主進程 (它驗格式、頁面給不了任意協定);純 node 用瀏覽器開時直接導過去
    function openUri(uri) {
        if (ctl().openSpotifyUri) return ctl().openSpotifyUri(uri);
        location.href = uri;
    }
    function openSearch(q) {
        if (!q.trim()) return;
        if (ctl().openSpotifySearch) return ctl().openSpotifySearch(q);
        location.href = 'spotify:search:' + encodeURIComponent(q);
    }

    // 錯誤碼對應 server 的 api():premium / no_device / quota / login
    function errText(code) {
        return {
            premium: '這個動作需要 Spotify Premium',
            no_device: '找不到正在使用的 Spotify,先在 Spotify 播一首歌再試',
            quota: 'Spotify 的請求額度用完了,稍後再試',
            login: 'Spotify 登入已失效,請到設定重新連接',
        }[code] || 'Spotify 回應錯誤';
    }
    async function call(method, url, body) {
        const r = await fetch(url, {
            method,
            headers: body ? { 'Content-Type': 'application/json' } : {},
            body: body ? JSON.stringify(body) : undefined,
        });
        const d = await r.json().catch(() => ({}));
        if (!r.ok) {
            if (d.error === 'login') refreshStatus();
            throw Object.assign(new Error(errText(d.error)), { code: d.error, status: d.status });
        }
        return d;
    }
    const get = (p) => call('GET', '/api/spotify/get?path=' + encodeURIComponent(p));

    // ── 播放列的歌名 / 歌手 ─────────────────────────────────────────────
    // 沒登入:搜尋頁 (歌名搜「專輯名 + 歌手」、歌手搜歌手名)。查詢字串用 original_* (Spotify 自己給的寫法),
    // iTunes 還原後的日文原名 Spotify 不一定搜得到。
    // 登入後:問 server 正在播的那首的 album/artist URI,直接開到那一頁;拿不到就退回搜尋。
    const titleEl = $('current-title');
    const artistEl = $('current-artist');
    function refreshLinks() {
        if (!titleEl || !artistEl) return;
        const on = !!media.title && isSpotify();
        titleEl.classList.toggle('is-link', on);
        artistEl.classList.toggle('is-link', on);
        titleEl.title = on ? (status.loggedIn ? '在 Spotify 開啟這張專輯' : '在 Spotify 搜尋這張專輯') : '';
        artistEl.title = on ? (status.loggedIn ? '在 Spotify 開啟這位歌手' : '在 Spotify 搜尋這位歌手') : '';
    }
    async function jump(kind) {
        if (!media.title || !isSpotify()) return;
        if (status.loggedIn) {
            try {
                const t = M.track((await get('/me/player/currently-playing')).item);
                const uri = t && (kind === 'artist' ? t.artistUri : t.albumUri);
                if (uri) return openUri(uri);
            } catch (e) { /* 退回搜尋 */ }
        }
        // 多位歌手時 Spotify 給「A, B」,搜歌手只取第一位
        const artist = (media.original_artist || media.artist || '').split(', ')[0];
        openSearch(kind === 'artist' ? artist : [media.album || media.original_title || media.title, artist].join(' '));
    }
    if (titleEl) titleEl.addEventListener('click', () => jump('album'));
    if (artistEl) artistEl.addEventListener('click', () => jump('artist'));

    // ── 收藏 (愛心) ────────────────────────────────────────────────────
    // 登入 + 來源是 Spotify 才顯示。換歌時問一次正在播的那首是哪個 URI、有沒有收藏過。
    // currently-playing 可能還停在上一首 (媒體 API 換歌比較快),時長對不上就等一下再問。
    const likeBtn = $('spot-like');
    let like = { key: '', uri: '', saved: false };
    let likeSeq = 0;
    function paintLike() {
        if (!likeBtn) return;
        const on = status.loggedIn && isSpotify() && !!media.title && !!like.uri;
        likeBtn.classList.toggle('hidden', !on);
        likeBtn.classList.toggle('on', like.saved);
        likeBtn.innerHTML = `<i class="fa-${like.saved ? 'solid' : 'regular'} fa-heart"></i>`;
        likeBtn.dataset.tip = like.saved ? '從 Spotify 收藏移除' : '收藏到 Spotify';
    }
    async function refreshLike() {
        const key = `${media.original_title || media.title}|${media.original_artist || media.artist}`;
        if (!status.loggedIn || !isSpotify() || !media.title) { like = { key: '', uri: '', saved: false }; return paintLike(); }
        if (key === like.key) return;
        const seq = ++likeSeq;
        like = { key, uri: '', saved: false };
        paintLike();
        for (let attempt = 0; attempt < 3; attempt++) {
            if (attempt) await new Promise((r) => setTimeout(r, 1500));
            if (seq !== likeSeq) return;
            try {
                const item = (await get('/me/player/currently-playing')).item;
                if (!M.sameTrack(item, media.duration) || !item.uri || !M.URI_RE.test(item.uri)) continue;
                const [saved] = await get('/me/library/contains?' + new URLSearchParams({ uris: item.uri }));
                if (seq !== likeSeq) return;
                like = { key, uri: item.uri, saved: !!saved };
                return paintLike();
            } catch (e) { return; }
        }
    }
    window.toggleSpotifyLike = async function () {
        if (!like.uri || likeBtn.disabled) return;
        const on = !like.saved;
        likeBtn.disabled = true;
        try {
            await call('POST', '/api/spotify/save', { uri: like.uri, on });
            like.saved = on;
            paintLike();
            toast(on ? '已收藏到 Spotify' : '已從 Spotify 收藏移除', 'fa-solid fa-circle-check', 2000);
        } catch (e) {
            toast(e.message, WARN, 4000);
        } finally {
            likeBtn.disabled = false;
        }
    };

    // ── 搜尋浮層 ─────────────────────────────────────────────────────
    const panel = $('spot-panel');
    const list = $('spot-list');
    const input = $('spot-q');

    function refreshButton() {
        // 不是 Spotify 也沒登入時整顆收起來:按了只會開一個用不到的 app,播放列已經夠擠
        const wrap = $('spot-wrap');
        if (wrap) wrap.style.display = (isSpotify() || status.loggedIn) ? '' : 'none';
    }

    function hint(html) { list.innerHTML = `<div class="spot-hint">${html}</div>`; }
    const loginHint = (what) => hint(`登入 Spotify 後可以${what}。<button class="spot-link" onclick="event.stopPropagation(); openSpotifySettings()">到設定連接</button>`);

    function setTab(t) {
        tab = t;
        panel.querySelectorAll('.spot-tab').forEach((b) => b.classList.toggle('on', b.dataset.tab === t));
        $('spot-form').style.display = t === 'search' ? '' : 'none';
        if (t === 'lists') loadLists();
        else if (!status.loggedIn) hint('按 Enter 會在 Spotify app 裡搜尋。<br>登入後可以直接在這裡加入佇列。<button class="spot-link" onclick="event.stopPropagation(); openSpotifySettings()">到設定連接</button>');
        else if (!list.querySelector('.spot-row')) hint('輸入歌名或歌手,按 Enter 搜尋');
    }

    function row({ uri, image, name, sub }, actions) {
        const btns = actions.map(([act, icon, tip]) =>
            `<button class="spot-act" data-act="${act}" data-uri="${esc(uri)}" title="${tip}"><i class="fa-solid ${icon}"></i></button>`).join('');
        return `<div class="spot-row">
            <img src="${esc(image) || '/img/cover-placeholder.svg'}" alt="" loading="lazy">
            <div class="spot-meta"><div class="spot-name">${esc(name)}</div><div class="spot-sub">${esc(sub)}</div></div>
            ${btns}</div>`;
    }

    async function search() {
        const q = input.value.trim();
        if (!q) return;
        if (!status.loggedIn) return openSearch(q);
        hint('<i class="fa-solid fa-spinner fa-spin"></i> 搜尋中…');
        try {
            const tracks = M.searchList(await get(`/search?${new URLSearchParams({ q, type: 'track', limit: 10 })}`), 'track');
            if (!tracks.length) return hint('找不到符合的歌曲');
            list.innerHTML = tracks.map((t) => row(t, [['queue', 'fa-list-ul', '加入佇列'], ['play', 'fa-play', '立即播放']])).join('');
        } catch (e) { hint(esc(e.message)); }
    }

    async function loadLists(force) {
        if (!status.loggedIn) return loginHint('在這裡切換播放清單');
        if (listsLoaded && !force) return;
        hint('<i class="fa-solid fa-spinner fa-spin"></i> 載入中…');
        try {
            const lists = M.list(await get('/me/playlists?limit=50'), 'playlist');
            listsLoaded = true;
            if (tab !== 'lists') return;
            if (!lists.length) return hint('你還沒有播放清單');
            list.innerHTML = lists.map((p) => row(p, [['play', 'fa-play', '播放這個清單']])).join('');
        } catch (e) { hint(esc(e.message)); }
    }

    if (panel) {
        $('spot-form').addEventListener('submit', (e) => { e.preventDefault(); search(); });
        panel.querySelectorAll('.spot-tab').forEach((b) => b.addEventListener('click', () => setTab(b.dataset.tab)));
        list.addEventListener('click', async (e) => {
            const b = e.target.closest('.spot-act');
            if (!b || b.disabled) return;
            b.disabled = true;
            try {
                if (b.dataset.act === 'queue') {
                    await call('POST', '/api/spotify/queue', { uri: b.dataset.uri });
                    toast('已加入佇列', 'fa-solid fa-circle-check', 2000);
                } else {
                    await call('POST', '/api/spotify/play', { uri: b.dataset.uri });
                }
            } catch (err) {
                toast(err.message, WARN, 4000);
            } finally {
                b.disabled = false;
            }
        });
    }

    window.toggleSpotifyPanel = function () {
        if (!panel) return;
        if (panel.classList.contains('show')) return panel.classList.remove('show');
        if (typeof closeSettingsMenu === 'function') closeSettingsMenu();
        if (typeof closeLyricsModal === 'function') closeLyricsModal();
        panel.classList.add('show');
        if (typeof keepPanelInView === 'function') keepPanelInView(panel);
        setTab(tab);
        input.focus();
        input.select();
    };
    // 點浮層外面 / Esc 收起來 (同備選歌詞浮層)
    document.addEventListener('click', (e) => {
        if (!panel || !panel.classList.contains('show')) return;
        if (panel.contains(e.target) || e.target.closest('#spot-btn')) return;
        panel.classList.remove('show');
    });
    document.addEventListener('keydown', (e) => {
        if (e.key === 'Escape' && panel && panel.classList.contains('show')) panel.classList.remove('show');
    });

    // ── 設定選單的「Spotify 帳號」小節 ───────────────────────────────
    function paintSettings() {
        const st = $('spot-state');
        if (!st) return;
        st.textContent = status.loggedIn ? '已連接' : status.rescope ? '需重新連接' : '未連接';
        st.classList.toggle('on', status.loggedIn);
        const cid = $('spot-client-id');
        if (cid && document.activeElement !== cid) cid.value = status.clientId || '';
        $('spot-redirect').textContent = status.redirectUri || '';
        // 連接與登出互斥 (同行動版):同時出現只會讓人猶豫該按哪顆
        $('spot-login-btn').style.display = status.loggedIn ? 'none' : '';
        $('spot-logout-btn').style.display = status.loggedIn ? '' : 'none';
    }
    async function refreshStatus() {
        try { status = await (await fetch('/api/spotify/status')).json(); } catch (e) { return; }
        listsLoaded = false;
        const nav = $('nav-library');
        if (nav) nav.classList.toggle('hidden', !status.loggedIn);
        statusListeners.forEach((fn) => fn(status));
        paintSettings();
        refreshLinks();
        refreshButton();
        like.key = '';
        refreshLike();
        if (panel && panel.classList.contains('show')) setTab(tab);
    }

    // 音樂庫頁用:同一套錯誤訊息、同一個登入狀態,不另外寫一份
    window.KanaricSpotify = {
        esc, call, get, openUri, toast,
        status: () => status,
        onStatus: (fn) => statusListeners.push(fn),
        play: (context, track) => call('POST', '/api/spotify/play', { context, track }),
        queue: (uri) => call('POST', '/api/spotify/queue', { uri }),
    };

    window.spotifyLogin = async function () {
        const clientId = ($('spot-client-id').value || '').trim();
        try {
            const { url } = await call('POST', '/api/spotify/login', { clientId });
            // 授權頁開在系統瀏覽器 (那邊多半已經登入 Spotify);純 node 模式開新分頁。完成後 server 會廣播 spotify_status
            if (ctl().openSpotifyAuth) ctl().openSpotifyAuth(url);
            else window.open(url, '_blank');
            toast('在瀏覽器完成 Spotify 授權後會自動連接', 'fa-solid fa-arrow-up-right-from-square', 5000);
        } catch (e) {
            toast(e.code === 'client_id' || !clientId ? 'Client ID 應該是 32 碼英數字' : e.message, WARN, 4000);
        }
    };
    window.spotifyLogout = async function () {
        await call('POST', '/api/spotify/logout').catch(() => {});
        refreshStatus();
    };
    window.copySpotifyRedirect = function () {
        navigator.clipboard.writeText(status.redirectUri || '').then(() => toast('已複製 Redirect URI', 'fa-solid fa-circle-check', 2000));
    };
    // 浮層裡「到設定連接」:打開設定選單並展開這個小節
    window.openSpotifySettings = function () {
        if (panel) panel.classList.remove('show');
        const menu = $('settings-menu');
        if (menu && !menu.classList.contains('show') && typeof toggleSettingsMenu === 'function') toggleSettingsMenu();
        const sec = $('spotify-section');
        if (sec && !sec.classList.contains('show') && typeof toggleMenuSection === 'function') toggleMenuSection(null, 'spotify');
    };

    window.onMediaMessage((msg) => {
        if ((msg.type === 'media_state' || msg.type === 'init') && msg.state) {
            media = { ...media, ...msg.state };
            refreshLinks();
            refreshButton();
            refreshLike();
        } else if (msg.type === 'spotify_status') {
            refreshStatus();
            if (msg.loggedIn) toast('已連接 Spotify', 'fa-solid fa-circle-check', 3000);
        }
    });
    refreshLinks();
    refreshButton();
    refreshStatus();
})();
