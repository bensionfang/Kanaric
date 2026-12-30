// 音樂庫頁 (/library):登入 Spotify 後的「最近播放 / 我的清單 / 常聽與追蹤的歌手 / 收藏的專輯」+ 搜尋 + 詳細頁。
//
// 讀的全走 server 的唯讀代理 (KanaricSpotify.get → /api/spotify/get),整理成畫面用 SpotifyMap
// (行動版共用那一份)。路由是 location.hash:#/playlist/ID、#/album/ID、#/artist/ID、#/search/<q>、#/liked,
// 所以滑鼠的「上一頁」鍵也能回來。每一頁畫過就留著 DOM 與捲動位置 (pages),返回時直接放回去。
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
    const LIKED = 'liked';   // 「已按讚的歌曲」的假 context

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
        catch (e) { if (e.status !== 404) throw e; }   // 其他錯誤 (限流) 不記,下次再問
        const now = readCache();   // 八個一起查,寫之前重讀,不然互相蓋掉
        delete now[ctx.uri];
        now[ctx.uri] = { item, at: Date.now() };
        writeCache(now);
        return item;
    }

    // 查不到就丟出去,不可以當成「不是我的」記下來 —— 那會讓自己的清單整天看不到曲目
    let myId = null;
    async function getMyId() {
        if (!myId) myId = (await K.get('/me')).id || '';
        return myId;
    }

    // ── 畫面零件 ──────────────────────────────────────────────────
    const href = (uri) => { const p = M.parseUri(uri); return p ? `#/${p.type}/${p.id}` : '#'; };
    const img = (src, cls = '') => `<img class="${cls}" src="${esc(src) || PLACEHOLDER}" alt="" loading="lazy">`;
    const spin = '<div class="lib-empty" role="status" aria-label="載入中"><i class="fa-solid fa-spinner fa-spin" aria-hidden="true"></i></div>';
    const empty = (msg) => `<div class="lib-empty">${esc(msg)}</div>`;
    const failed = (msg, id) => `<div class="lib-empty" role="alert">${esc(msg)} <button class="lib-retry" data-retry="${id}">重試</button></div>`;
    const fmt = (ms) => { const s = Math.round(ms / 1000); return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`; };
    const playBtn = (it) => `<button class="lib-play" data-play="${esc(it.uri)}" title="播放" aria-label="播放 ${esc(it.name)}"><i class="fa-solid fa-play"></i></button>`;

    const link = (it) => `<a class="lib-link lib-name" href="${href(it.uri)}"${langAttr(it.name)}>${esc(it.name)}</a>`;
    function card(it) {
        return `<div class="lib-card${it.kind === 'artist' ? ' round' : ''}">
            <div class="lib-cover">${img(it.image)}${playBtn(it)}</div>
            ${link(it)}<div class="lib-sub"${langAttr(it.sub)}>${esc(it.sub)}</div></div>`;
    }
    function tile(it) {
        return `<div class="lib-tile">${img(it.image, it.kind === 'artist' ? 'round' : '')}
            ${link(it)}${playBtn(it)}</div>`;
    }
    // context = 點了之後接著播的清單/專輯;搜尋結果沒有 context,只播那一首
    function trackRow(t, i, context, withImage) {
        return `<div class="lib-track" data-track="${esc(t.uri)}" data-context="${esc(context || '')}" title="點兩下播放">
            <span class="lib-idx">${i + 1}</span>
            ${withImage ? img(t.image) : ''}
            <div class="lib-meta"><div class="lib-name"${langAttr(t.name)}>${esc(t.name)}</div><div class="lib-sub"${langAttr(t.sub)}>${esc(t.sub)}</div></div>
            <span class="lib-dur">${t.ms ? fmt(t.ms) : ''}</span>
            <button class="lib-act" data-queue="${esc(t.uri)}" title="加入佇列" aria-label="把 ${esc(t.name)} 加入佇列"><i class="fa-solid fa-list-ul"></i></button>
            <button class="lib-act" data-play-track="1" title="從這首開始播" aria-label="播放 ${esc(t.name)}"><i class="fa-solid fa-play"></i></button></div>`;
    }
    const trackRows = (context, withImage) => (items, from = 0) => items.map((t, i) => trackRow(t, from + i, context, withImage)).join('');
    const cards = (items) => items.map(card).join('');
    const tracksWrap = (html) => `<div class="lib-tracks">${html}</div>`;
    const section = (id, title) => `<section class="lib-sec"><h2>${title}</h2><div class="lib-body" data-sec="${id}">${spin}</div></section>`;

    // 橫向卡片列:捲軸藏起來,改用左右按鈕 (同 Spotify)。按鈕只在「那個方向還捲得動」時出現 (paintArrows)
    const shelf = (html) => `<div class="lib-shelf-wrap">
        <button class="lib-arrow prev" data-shelf="-1" title="往前捲" aria-label="往前捲"><i class="fa-solid fa-chevron-left"></i></button>
        <div class="lib-shelf">${html}</div>
        <button class="lib-arrow next" data-shelf="1" title="往後捲" aria-label="往後捲"><i class="fa-solid fa-chevron-right"></i></button></div>`;
    function paintArrows(wrap) {
        const s = wrap.querySelector('.lib-shelf');
        if (!s) return;
        wrap.classList.toggle('can-prev', s.scrollLeft > 1);
        wrap.classList.toggle('can-next', s.scrollLeft + s.clientWidth < s.scrollWidth - 1);
    }
    const paintAllArrows = () => root.querySelectorAll('.lib-shelf-wrap').forEach(paintArrows);

    // ── 一頁 = { hash, node, top, at, retry, more } ─────────────────────
    // 慢回應寫進自己那頁的 node,換頁了也不會蓋到別頁
    const pages = new Map();
    let cur = null;
    const KEEP = 10, STALE_MS = 10 * 60000;
    const scroller = root.closest('.page-content') || document.querySelector('.main-content');

    // 一個區塊自己載自己的:一塊失敗 (限流、少權限) 不拖垮整頁,並給一顆重試
    async function fill(v, id, load, draw, emptyMsg) {
        const el = v.node.querySelector(`[data-sec="${id}"]`);
        try {
            const items = await load();
            el.innerHTML = items.length ? draw(items) : empty(typeof emptyMsg === 'function' ? emptyMsg() : emptyMsg);
        } catch (e) {
            v.retry[id] = () => { el.innerHTML = spin; return fill(v, id, load, draw, emptyMsg); };
            el.innerHTML = e.plain ? empty(e.message) : failed(e.message, id);
        }
        afterDraw();
    }
    function afterDraw() { paintAllArrows(); markPlaying(); }

    // ── 分頁的清單:一次 50 筆,後面還有就放「載入更多」 ──────────────────
    const API = 'https://api.spotify.com/v1';
    const pageOf = (r) => (r.artists && r.artists.items ? r.artists : r) || {};
    const hasNext = (m) => String(m.next || '').startsWith(API);
    // rows = 列的 HTML,box = 收這些列的容器 (載入更多時接在後面)
    function take(m, page) {   // page = 整理過的 { items, next };記下下一頁與沒列出的數量
        const items = M.list(page, m.kind);
        m.next = page.next;
        if (m.kind === 'track') m.skipped += (page.items || []).length - items.length;
        return items;
    }
    const foot = (id, m) => (hasNext(m) ? `<button class="lib-more" data-more="${id}">載入更多</button>` : '')
        + (m.skipped ? `<div class="lib-note">另有 ${m.skipped} 首本機檔、Podcast 或已下架的歌沒列出來</div>` : '');
    const newMore = (v, id, kind, rows) => (v.more[id] = { kind, rows, next: '', skipped: 0 });
    const pageHtml = (id, m, items, wrap) => wrap(m.rows(items)) + `<div class="lib-foot">${foot(id, m)}</div>`;
    function fillPage(v, id, load, kind, rows, emptyMsg, wrap) {
        let m;
        return fill(v, id, async () => { m = newMore(v, id, kind, rows); return take(m, pageOf(await load())); },
            (items) => pageHtml(id, m, items, wrap),
            () => (m.skipped ? `這裡的 ${m.skipped} 首都是本機檔、Podcast 或已下架的歌，沒辦法列出來` : emptyMsg));
    }
    async function loadMore(v, btn) {
        const id = btn.dataset.more, m = v.more[id], body = btn.closest('.lib-body');
        btn.disabled = true;
        try {
            const box = body.querySelector('.lib-tracks, .lib-shelf');
            const items = take(m, pageOf(await K.get(m.next.slice(API.length))));
            box.insertAdjacentHTML('beforeend', m.rows(items, box.children.length));
            body.querySelector('.lib-foot').innerHTML = foot(id, m);
            afterDraw();
        } catch (e) { btn.disabled = false; K.toast(e.message, WARN, 4000); }
    }

    // ── 頁面 ─────────────────────────────────────────────────────
    function searchBar(q = '') {
        return `<form class="lib-search"><i class="fa-solid fa-magnifying-glass" aria-hidden="true"></i>
            <input type="search" name="q" placeholder="搜尋歌曲、歌手、專輯、播放清單" aria-label="搜尋 Spotify" value="${esc(q)}" autocomplete="off"></form>`;
    }

    function home(v) {
        v.node.innerHTML = searchBar()
            + '<a class="lib-liked" href="#/liked"><span><i class="fa-solid fa-heart" aria-hidden="true"></i></span>已按讚的歌曲</a>'
            + section('recent', '最近播放') + section('lists', '我的播放清單') + section('top', '最近常聽的歌手')
            + section('follow', '追蹤的歌手') + section('albums', '收藏的專輯');
        fill(v, 'recent', async () => {
            const ctxs = M.recentContexts(await K.get('/me/player/recently-played?limit=50'), 8);
            const got = await Promise.allSettled(ctxs.map(lookup));
            const items = got.map((g) => g.value).filter(Boolean);
            const bad = got.find((g) => g.reason);
            if (!items.length && bad) throw bad.reason;   // 一個都查不到 (限流/斷線) 不能說成「還沒有播放紀錄」
            return items;
        }, (items) => `<div class="lib-recent">${items.map(tile).join('')}</div>`, '還沒有播放紀錄');
        const row = (id, path, kind, none) => fillPage(v, id, () => K.get(path), kind, cards, none, shelf);
        row('lists', '/me/playlists?limit=50', 'playlist', '你還沒有播放清單');
        row('top', '/me/top/artists?time_range=short_term&limit=20', 'artist', '資料還不夠，多聽幾首再回來看');
        row('follow', '/me/following?type=artist&limit=50', 'artist', '你還沒有追蹤歌手');
        row('albums', '/me/albums?limit=50', 'album', '你還沒有收藏專輯');
    }

    // 一次請求拿四類 (每類 limit 上限 10,Development Mode),所以失敗也只說一次
    function search(v, q) {
        v.node.innerHTML = `${searchBar(q)}<div class="lib-body" data-sec="s">${spin}</div>`;
        const part = (title, items, draw, none) => `<section class="lib-sec"><h2>${title}</h2>${items.length ? draw(items) : empty(none)}</section>`;
        const shelfOf = (items) => shelf(cards(items));
        fill(v, 's', async () => [await K.get(`/search?${new URLSearchParams({ q, type: 'track,artist,album,playlist', limit: 10 })}`)],
            ([r]) => part('歌曲', M.searchList(r, 'track'), (i) => tracksWrap(trackRows('', true)(i)), '找不到歌曲')
                + part('歌手', M.searchList(r, 'artist'), shelfOf, '找不到歌手')
                + part('專輯', M.searchList(r, 'album'), shelfOf, '找不到專輯')
                + part('播放清單', M.searchList(r, 'playlist'), shelfOf, '找不到播放清單'));
    }

    const back = '<button class="lib-back" data-back="1"><i class="fa-solid fa-chevron-left" aria-hidden="true"></i> 返回</button>';
    function head(it, label) {
        return `<div class="lib-head">${img(it.image, it.kind === 'artist' ? 'round' : '')}
                <div><div class="lib-label">${label}</div><h2${langAttr(it.name)}>${esc(it.name)}</h2><div class="lib-sub">${esc(it.sub)}</div>
                <div class="lib-head-btns">
                    <button class="lib-big-play" data-play="${esc(it.uri)}"><i class="fa-solid fa-play" aria-hidden="true"></i> 播放</button>
                    <button class="lib-open" data-open="${esc(it.uri)}" title="在 Spotify app 開啟" aria-label="在 Spotify app 開啟"><i class="fa-solid fa-arrow-up-right-from-square"></i></button>
                </div></div></div>`;
    }

    function liked(v) {
        v.node.innerHTML = `${back}<div class="lib-head"><div><h2>已按讚的歌曲</h2><div class="lib-head-btns">
            <button class="lib-big-play" data-play="${LIKED}"><i class="fa-solid fa-play" aria-hidden="true"></i> 播放</button></div></div></div>${section('li', '曲目')}`;
        fillPage(v, 'li', () => K.get('/me/tracks?limit=50'), 'track', trackRows(LIKED, true), '還沒有按過讚的歌', tracksWrap);
    }

    function detail(v, type, id) {
        v.node.innerHTML = `${back}<div class="lib-body" data-sec="d">${spin}</div>`;
        let then = null;   // 頭畫好之後才有地方放的下一區
        fill(v, 'd', async () => {
            then = null;
            if (type === 'album') {
                const raw = await K.get(`/albums/${id}`);
                const it = M.album(raw), page = raw.tracks || {};
                then = () => fillPage(v, 'al', async () => page, 'track', trackRows(it.uri, false), '沒有曲目', tracksWrap);
                return [head(it, '專輯') + section('al', '曲目')];
            }
            if (type === 'artist') {
                const it = M.artist(await K.get(`/artists/${id}`));
                // limit=10:Development Mode 的上限不確定,10 一定收
                then = () => fillPage(v, 'ar', () => K.get(`/artists/${id}/albums?include_groups=album,single&limit=10`), 'album', cards, '沒有專輯', shelf);
                return [head(it, '歌手') + section('ar', '專輯與單曲')];
            }
            const it = M.playlist(await K.get(M.lookupPath({ type, id })));
            then = () => fillPage(v, 'pl', async () => {
                // 2026-03 起別人建的清單不回曲目,打了也是空的 —— 直接說清楚,不要畫一個永遠空白的列表
                if (!M.canListTracks(it, myId) && !M.canListTracks(it, await getMyId())) {
                    throw Object.assign(new Error('這是別人建立的清單，Spotify 只開放播放，看不到曲目'), { plain: true });
                }
                return K.get(`/playlists/${id}/items?limit=50`);
            }, 'track', trackRows(it.uri, true), '清單是空的', tracksWrap);
            return [head(it, '播放清單') + section('pl', '曲目')];
        }, ([html]) => { queueMicrotask(() => then && then()); return html; });   // 等 fill 把頭寫進畫面
    }

    function loginPrompt(st) {
        root.innerHTML = `<div class="lib-login"><i class="fa-solid fa-layer-group" aria-hidden="true"></i>
            <p>${st.rescope ? '音樂庫需要新的 Spotify 權限，請重新連接一次。' : '登入 Spotify 後，這裡會列出你最近播放的清單、追蹤的歌手與收藏的專輯。'}</p>
            ${st.rescope ? '' : '<p class="lib-login-sub">第一次要先到 Spotify 建一個自己的 app（免費，步驟寫在設定裡）。瀏覽不用付費，直接播放需要 Premium。</p>'}
            <button class="lib-big-play" onclick="openSpotifySettings()">${st.rescope ? '重新連接' : '到設定連接 Spotify'}</button></div>`;
    }

    // ── 路由 ─────────────────────────────────────────────────────
    let routed = false;
    function leave() {   // 記住捲到哪。橫向列拿出畫面後 scrollLeft 會歸零,也要記
        if (!cur) return;
        cur.top = scroller ? scroller.scrollTop : 0;
        cur.lefts = [...cur.node.querySelectorAll('.lib-shelf')].map((s) => s.scrollLeft);
    }
    function route() {
        const st = K.status();
        if (!st.loggedIn) return loginPrompt(st);
        routed = true;
        leave();
        // 站內第幾頁記在 history.state:第 0 頁按「返回」沒有上一頁可回,改回首頁
        if (!history.state || history.state.lib === undefined) history.replaceState({ lib: depth + 1 }, '');
        const dir = depth < 0 ? null : history.state.lib - depth;
        depth = history.state.lib;
        const inside = root.contains(document.activeElement);
        const [, type, arg] = location.hash.split('/');
        const hash = type ? location.hash : '';
        let v = pages.get(hash);
        if (v && Date.now() - v.at > STALE_MS) v = null;
        pages.delete(hash);
        if (!v) {
            v = { node: document.createElement('div'), at: Date.now(), top: 0, lefts: [], retry: {}, more: {} };
            if (type === 'search' && arg) {
                let q = arg;
                try { q = decodeURIComponent(arg); } catch { /* 手打的網址帶了單獨的 % */ }
                search(v, q);
            } else if (type === 'liked') liked(v);
            else if (/^(album|playlist|artist)$/.test(type) && /^[A-Za-z0-9]{22}$/.test(arg || '')) detail(v, type, arg);
            else home(v);
        }
        pages.set(hash, v);   // 重新放 = 排到最後面,丟掉最久沒看的
        for (const k of [...pages.keys()].slice(0, Math.max(0, pages.size - KEEP))) pages.delete(k);
        cur = v;
        root.replaceChildren(v.node);
        if (dir !== null) window.slideIn(v.node, dir);
        if (inside) root.focus({ preventScroll: true });   // 點的連結不見了,焦點接到新的這一頁 (從側欄進來的不動)
        if (scroller) scroller.scrollTop = v.top;
        v.node.querySelectorAll('.lib-shelf').forEach((s, i) => { s.scrollLeft = v.lefts[i] || 0; });
        afterDraw();
    }
    let depth = -1;
    root.tabIndex = -1;
    window.addEventListener('hashchange', route);
    // 狀態是 spotify.js 非同步問回來的:第一次問到之前先等,登入/登出時重畫
    K.onStatus((st) => {
        if (st.failed) { if (!routed) root.innerHTML = failed('讀不到 Spotify 的登入狀態', 'status'); return; }
        if (!st.loggedIn) { routed = false; cur = null; myId = null; pages.clear(); return loginPrompt(st); }   // 換帳號不能看到上一個人的內容
        if (!routed) route();
    });
    root.innerHTML = spin;

    // 正在播的那首轉成綠色 (URI 由 spotify.js 的愛心順便查回來)
    function markPlaying() {
        const uri = K.nowUri();
        root.querySelectorAll('.lib-track').forEach((el) => el.classList.toggle('playing', !!uri && el.dataset.track === uri));
    }
    K.onNow(markPlaying);

    // ── 事件 (全部掛在 root 上,重畫不必重掛) ──────────────────────────
    root.addEventListener('submit', (e) => {
        if (!e.target.classList.contains('lib-search')) return;
        e.preventDefault();
        const q = e.target.elements.q.value.trim();
        location.hash = q ? `#/search/${encodeURIComponent(q)}` : '#';
    });
    // 按了搜尋框內建的清除鈕 (search 事件按 Enter 也會發,那時有字)
    root.addEventListener('search', (e) => { if (!e.target.value && location.hash.startsWith('#/search/')) location.hash = '#'; }, true);
    async function act(el, fn, okMsg) {
        if (el.disabled) return;   // 整列也走這裡 (div 沒有原生 disabled,當旗標用),擋連點
        el.disabled = true;
        try { if (await fn() !== false && okMsg) K.toast(okMsg, 'fa-solid fa-circle-check', 2000); }
        catch (err) { K.toast(err.message, WARN, 4000); }
        finally { el.disabled = false; }
    }
    function play(context, track) {
        if (context !== LIKED) return K.play(context, track);
        // 「已按讚」沒有可以播的 context,送已經載入的那些歌 (從點的那首往後,最多 100 首)
        const all = [...cur.node.querySelectorAll('.lib-track')].map((el) => el.dataset.track);
        const uris = all.slice(Math.max(0, all.indexOf(track))).slice(0, 100);
        return uris.length ? K.play('', '', uris) : false;
    }
    // scroll 不會冒泡,用 capture 在 root 收所有卡片列的捲動
    root.addEventListener('scroll', (e) => {
        const wrap = e.target.closest && e.target.closest('.lib-shelf-wrap');
        if (wrap) paintArrows(wrap);
    }, true);
    root.addEventListener('error', (e) => {   // 封面載不到:換預設圖
        const t = e.target;
        if (t.tagName === 'IMG' && !t.src.endsWith(PLACEHOLDER)) t.src = PLACEHOLDER;
    }, true);
    window.addEventListener('resize', paintAllArrows);
    root.addEventListener('click', (e) => {
        const b = e.target.closest('button');
        if (!b || b.disabled) return;
        if (b.hasAttribute('onclick')) return;   // 登入提示那顆自己處理
        const d = b.dataset;
        if (d.back) return depth > 0 ? history.back() : void (location.hash = '#');
        if (d.retry === 'status') { root.innerHTML = spin; return K.refreshStatus(); }
        if (d.retry) return cur.retry[d.retry]();
        if (d.more) return loadMore(cur, b);
        if (d.shelf) {   // 一次捲大約一個畫面寬,留一張卡的重疊
            const s = b.parentElement.querySelector('.lib-shelf');
            return s.scrollBy({ left: Number(d.shelf) * Math.max(s.clientWidth - 176, 176), behavior: smoothScroll() });
        }
        if (d.play) return act(b, () => play(d.play), '開始播放');
        if (d.open) return K.openUri(d.open);
        if (d.queue) return act(b, () => K.queue(d.queue), '已加入佇列');
        const row = b.closest('.lib-track');
        if (d.playTrack && row) return act(b, () => play(row.dataset.context, row.dataset.track), '開始播放');
    });
    // 雙擊整列也播 (Spotify 桌面版的習慣)
    root.addEventListener('dblclick', (e) => {
        const row = e.target.closest('.lib-track');
        if (row && !e.target.closest('button')) act(row, () => play(row.dataset.context, row.dataset.track), '開始播放');
    });
})();
