// Spotify:播放列的歌名/歌手跳轉、搜尋浮層、設定選單的「Spotify 帳號」小節。
//
// 兩層:
// - 沒登入 (預設):歌名/歌手開 Spotify 的搜尋頁;搜尋浮層打字按 Enter 也是開 Spotify 的搜尋頁。
//   走的是 spotify:search: 連結,不碰 Web API。
// - 登入後:搜尋結果列在浮層裡 (加入佇列 / 立即播放)、「播放清單」分頁可以直接切換,
//   歌名/歌手開到確切的專輯頁/歌手頁。token 在 server (web-app/lib/spotify.js),頁面只打 /api/spotify/*。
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
    const panelHtml = { search: '', lists: '' };   // 浮層兩個分頁各留各的內容,切換時互不覆蓋
    let searchSeq = 0, listsSeq = 0;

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

    // 錯誤碼對應 server 的 api()
    function errText(code, d = {}) {
        if (code === 'quota' && d.retryAfter) return `Spotify 請求太頻繁，${d.retryAfter} 秒後再試`;
        return {
            premium: '這個動作需要 Spotify Premium',
            no_device: '找不到正在使用的 Spotify，先在 Spotify 播一首歌再試',
            quota: 'Spotify 請求太頻繁，稍後再試',
            not_found: '已被刪除，或不公開',
            forbidden: 'Spotify 拒絕了這個請求，請確認帳號已加進 app 的 User Management',
            offline: '連不上 Spotify，請檢查網路',
            client: 'Client ID 不對，請到設定檢查',
            login: 'Spotify 登入已失效，請到設定重新連接',
        }[code] || 'Spotify 回應錯誤';
    }
    async function call(method, url, body) {
        const r = await fetch(url, {
            method,
            headers: body ? { 'Content-Type': 'application/json' } : {},
            body: body ? JSON.stringify(body) : undefined,
        }).catch(() => { throw Object.assign(new Error('連不上 Kanaric，請確認程式還開著'), { code: 'app' }); });
        const d = await r.json().catch(() => ({}));
        if (!r.ok) {
            if (d.error === 'login') refreshStatus();
            throw Object.assign(new Error(errText(d.error, d)), { code: d.error, status: d.status });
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
        for (const el of [titleEl, artistEl]) {
            if (on) { el.setAttribute('role', 'link'); el.tabIndex = 0; }
            else { el.removeAttribute('role'); el.removeAttribute('tabindex'); }
        }
    }
    async function jump(kind) {
        if (!media.title || !isSpotify()) return;
        if (status.loggedIn) {
            try {
                const item = (await get('/me/player/currently-playing')).item;
                // 剛換歌時 Web API 可能還停在上一首,時長對不上就退回搜尋
                const t = M.sameTrack(item, media.duration) ? M.track(item) : null;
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
    for (const el of [titleEl, artistEl]) if (el) el.addEventListener('keydown', (e) => { if (e.key === 'Enter') el.click(); });

    // ── 收藏 (愛心) ────────────────────────────────────────────────────
    // 登入 + 來源是 Spotify 才顯示。換歌時問一次正在播的那首是哪個 URI、有沒有收藏過。
    // currently-playing 可能還停在上一首 (媒體 API 換歌比較快),時長對不上就等一下再問。
    const likeBtn = $('spot-like');
    let like = { key: '', uri: '', saved: false };
    let likeSeq = 0;
    const nowListeners = [];   // 音樂庫頁標示正在播的那首
    function paintLike() {
        nowListeners.forEach((fn) => fn(like.uri));
        if (!likeBtn) return;
        const on = status.loggedIn && isSpotify() && !!media.title && !!like.uri;
        likeBtn.classList.toggle('hidden', !on);
        likeBtn.classList.toggle('on', like.saved);
        likeBtn.innerHTML = `<i class="fa-${like.saved ? 'solid' : 'regular'} fa-heart"></i>`;
        likeBtn.dataset.tip = like.saved ? '從 Spotify 收藏移除' : '收藏到 Spotify';
        likeBtn.setAttribute('aria-label', likeBtn.dataset.tip);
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
            } catch (e) { if (e.code === 'login') return; }   // 一次斷線/限流不放棄,用剩下的次數再問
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

    function hint(html) { list.innerHTML = hintHtml(html); }
    const loginHint = (what) => hint(`登入 Spotify 後可以${what}。<button class="spot-link" onclick="event.stopPropagation(); openSpotifySettings()">到設定連接</button>`);

    function setTab(t) {
        tab = t;
        panel.querySelectorAll('.spot-tab').forEach((b) => {
            b.classList.toggle('on', b.dataset.tab === t);
            b.setAttribute('aria-pressed', String(b.dataset.tab === t));
        });
        $('spot-form').style.display = t === 'search' ? '' : 'none';
        if (t === 'lists') { paintPanel(); loadLists(); }
        else if (!status.loggedIn) hint('按 Enter 會在 Spotify app 裡搜尋。<br>登入後可以直接在這裡加入佇列。<button class="spot-link" onclick="event.stopPropagation(); openSpotifySettings()">到設定連接</button>');
        else paintPanel();
    }
    const hintHtml = (html) => `<div class="spot-hint">${html}</div>`;
    const spinHint = (t) => hintHtml(`<i class="fa-solid fa-spinner fa-spin"></i> ${t}`);
    function paintPanel() { list.innerHTML = panelHtml[tab] || hintHtml(tab === 'search' ? '輸入歌名或歌手，按 Enter 搜尋' : '載入中…'); }

    function row({ uri, image, name, sub }, actions) {
        const btns = actions.map(([act, icon, tip]) =>
            `<button class="spot-act" data-act="${act}" data-uri="${esc(uri)}" title="${tip}" aria-label="${tip}：${esc(name)}"><i class="fa-solid ${icon}"></i></button>`).join('');
        return `<div class="spot-row">
            <img src="${esc(image) || '/img/cover-placeholder.svg'}" alt="" loading="lazy">
            <div class="spot-meta"><div class="spot-name"${langAttr(name)}>${esc(name)}</div><div class="spot-sub"${langAttr(sub)}>${esc(sub)}</div></div>
            ${btns}</div>`;
    }

    async function search() {
        const q = input.value.trim();
        if (!q) return;
        if (!status.loggedIn) return openSearch(q);
        const my = ++searchSeq;
        const show = (html) => { if (my === searchSeq) { panelHtml.search = html; if (tab === 'search') paintPanel(); } };
        show(spinHint('搜尋中…'));
        try {
            const tracks = M.searchList(await get(`/search?${new URLSearchParams({ q, type: 'track', limit: 10 })}`), 'track');
            show(tracks.map((t) => row(t, [['queue', 'fa-list-ul', '加入佇列'], ['play', 'fa-play', '立即播放']])).join('') || hintHtml('找不到符合的歌曲'));
        } catch (e) { show(hintHtml(esc(e.message))); }
    }

    async function loadLists() {
        if (!status.loggedIn) return loginHint('在這裡切換播放清單');
        if (panelHtml.lists) return;   // 載過了,或正在載
        const my = ++listsSeq;
        const show = (html) => { if (my === listsSeq) { panelHtml.lists = html; if (tab === 'lists') paintPanel(); } };
        show(spinHint('載入中…'));
        try {
            const lists = M.list(await get('/me/playlists?limit=50'), 'playlist');
            show(lists.map((p) => row(p, [['play', 'fa-play', '播放這個清單']])).join('') || hintHtml('你還沒有播放清單'));
        } catch (e) { show(hintHtml(esc(e.message))); if (my === listsSeq) panelHtml.lists = ''; }   // 失敗不記,再切過來會重試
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
                    const uri = b.dataset.uri, isTrack = uri.startsWith('spotify:track:');
                    if (await play(isTrack ? '' : uri, isTrack ? uri : '') !== false) toast('開始播放', 'fa-solid fa-circle-check', 2000);
                }
            } catch (err) {
                toast(err.message, WARN, 4000);
            } finally {
                b.disabled = false;
            }
        });
    }

    window.closeSpotifyPanel = function () {
        if (panel) panel.classList.remove('show');
        $('spot-btn')?.setAttribute('aria-expanded', 'false');
    };
    window.toggleSpotifyPanel = function () {
        if (!panel) return;
        if (panel.classList.contains('show')) return closeSpotifyPanel();
        if (typeof closeSettingsMenu === 'function') closeSettingsMenu();
        if (typeof closeLyricsModal === 'function') closeLyricsModal();
        panel.classList.add('show');
        $('spot-btn').setAttribute('aria-expanded', 'true');
        if (typeof keepPanelInView === 'function') keepPanelInView(panel);
        setTab(tab);
        input.focus();
        input.select();
    };
    // 點浮層外面 / Esc 收起來 (同備選歌詞浮層)
    document.addEventListener('click', (e) => {
        if (!panel || !panel.classList.contains('show')) return;
        if (panel.contains(e.target) || e.target.closest('#spot-btn')) return;
        closeSpotifyPanel();
    });
    document.addEventListener('keydown', (e) => {
        if (e.key !== 'Escape' || !panel || !panel.classList.contains('show')) return;
        if (panel.contains(document.activeElement)) $('spot-btn').focus();
        closeSpotifyPanel();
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
        let next;
        try {
            const r = await fetch('/api/spotify/status');
            if (!r.ok) throw new Error(String(r.status));
            next = await r.json();
        } catch (e) { statusListeners.forEach((fn) => fn({ ...status, failed: true })); return; }
        // 登入狀態真的變了才清:每次都清愛心的話,「查愛心 → 401 → 重查狀態 → 清掉 → 再查愛心」會狂打不停
        if (next.loggedIn !== status.loggedIn) {
            like.key = '';
            listsSeq++; searchSeq++;
            panelHtml.lists = panelHtml.search = '';
        }
        status = next;
        statusListeners.forEach((fn) => fn(status));
        paintSettings();
        refreshLinks();
        refreshButton();
        refreshLike();
        if (panel && panel.classList.contains('show')) setTab(tab);
    }

    // 播放。免費帳號 (premium) 與沒有裝置 (no_device) 沒辦法從這裡播,改成在 Spotify 打開那一頁;那時回 false
    async function play(context, track, uris) {
        try { await call('POST', '/api/spotify/play', { context, track, uris }); return true; }
        catch (e) {
            if (e.code !== 'premium' && e.code !== 'no_device') throw e;
            openUri(track || context || uris[0]);
            toast(e.code === 'premium' ? '直接播放需要 Premium，已改在 Spotify 打開' : 'Spotify 還沒開始播放，已幫你打開', 'fa-solid fa-arrow-up-right-from-square', 4000);
            return false;
        }
    }

    // 音樂庫頁用:同一套錯誤訊息、同一個登入狀態,不另外寫一份
    window.KanaricSpotify = {
        esc, call, get, openUri, toast, play, refreshStatus,
        status: () => status,
        onStatus: (fn) => statusListeners.push(fn),
        nowUri: () => like.uri,
        onNow: (fn) => nowListeners.push(fn),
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
        closeSpotifyPanel();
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
            if (msg.error) toast('Spotify 連接失敗：' + msg.error, WARN, 6000);
            else if (msg.loggedIn) toast('已連接 Spotify', 'fa-solid fa-circle-check', 3000);
        }
    });
    refreshLinks();
    refreshButton();
    refreshStatus();
})();
