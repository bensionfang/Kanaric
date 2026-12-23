// 探索頁 (views/explore.ejs)。hash 路由:
//   '' / #/now           正在播放 (跟著播放反白、捲動)
//   #/library            已分析過的樂團列表
//   #/artist/<名>        樂團頁
//   #/song/<歌手>/<歌名>  歌曲頁 (同版面,不跟播放)
// 播放狀態只吃 footer 那條共用 socket (window.onMediaMessage),不自己開連線、不輪詢。
// 所有 AI / Wikipedia 來的字串一律經 esc();歌詞本體 (lines[i].html) 由 ExploreRender 原樣插入。
(function () {
    const R = window.ExploreRender;
    const root = document.getElementById('ex-root');
    if (!root || !R) return;
    const esc = R.escapeHtml;
    const enc = encodeURIComponent;
    const NO_KEY = '還沒設定好 AI 服務。選一家服務、填入 Key 並選好模型就能用；Google Gemini 有免費額度，設定裡有取得 Key 的連結。';
    const SETUP_BTN = '<i class="fa-solid fa-gear" aria-hidden="true"></i> 設定 AI 服務';
    const needsSetup = (code) => ['no_key', 'no_model', 'bad_key', 'bad_url', 'bad_model'].includes(code);
    const JSON_POST = (body) => ({ method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    const SLOW = '比平常久，AI 服務可能比較忙，還在等回應…';

    // ---- 播放狀態:廣播是淺層合併的部分狀態,自己留一份合併後的 ----
    const media = Object.assign({}, window.__initialMedia || {});
    let clock = { base: Number(media.position) || 0, at: performance.now(), playing: !!media.is_playing };
    let lastPos = media.position;

    let seq = 0;          // 每次換畫面/載入 +1;慢回應的舊結果靠它丟掉
    let routeKind = '';
    let nowKey = null;    // 正在播放模式目前畫的是哪首 (artist|||title;'' = 沒在播)
    let view = null;      // 歌曲畫面的狀態
    let gestureUntil = 0, autoScrollUntil = 0;   // 分辨捲動是使用者的手勢還是程式自己捲的 (同 app.js)
    let onAiReady = null;             // 歌手頁登記:設定好 AI 服務時更新按鈕
    let jumpTo = null;   // 從創作剖析的引文點過去:打開那首歌時停在這一句
    const lib = { q: '', top: 0, ask: '', found: null, busy: false, paint: null, oneOpen: false };    // 歌庫的篩選字、捲動位置、找歌進度與結果,從別頁返回時還原
    const songPos = new Map();   // 歌曲頁離開時的捲動位置與選的句子
    const asks = {};             // 每首歌問到一半的狀態 { text, asking, at, error, say }:換頁、換歌回來還接得上
    const lostDrafts = new Map();   // 沒存成的譯文:回到那一句按「修改翻譯」還在
    const SP = window.KanaricSpotify;
    let depth = -1;              // 站內第幾頁 (同音樂庫):第 0 頁按「返回」沒有上一頁可回,改去歌庫
    let art = { name: '', q: '', byTitle: false, top: 0 };   // 歌手頁的篩選、排序、捲動位置,從歌曲頁返回時還原
    const scroller = document.querySelector('.main-content');
    let transOn = localStorage.getItem('kanaric.explore.trans') !== '0';   // 探索頁自己的「每句顯示中文」,預設開

    const api = async (url, opt) => {
        const r = await fetch(url, opt).catch(() => { throw Object.assign(new Error('連不上 Kanaric，請確認程式還開著'), { code: 'app' }); });
        const j = await r.json().catch(() => ({}));
        if (!r.ok) throw Object.assign(new Error(j.message || '載入失敗，請稍後再試'), { code: j.error });
        return j;
    };
    const fmtDate = (s, month) => (s ? String(s).slice(0, month ? 7 : 10).replace(/-/g, '/') : '');
    const songHref = (artist, title) => `#/song/${enc(artist)}/${enc(title)}`;
    const artistHref = (name) => `#/artist/${enc(name)}`;
    const wikiLink = (url, label = '來源：Wikipedia') => (/^https:\/\/[a-z-]+\.wikipedia\.org\//.test(url || '')
        ? `<a class="ex-src" href="${esc(url)}" target="_blank" rel="noopener">${label} <i class="fa-solid fa-arrow-up-right-from-square"></i></a>` : '');
    const tag = (e) => `<span class="ex-tag" style="--c:${R.emotionColor(e)}">${esc(e)}</span>`;
    const empty = (icon, text, extra = '') => `<div class="ex-empty"><i class="fa-solid ${icon}"></i><p>${esc(text)}</p>${extra}</div>`;
    // 整頁載入失敗:說原因 + 重試 (重跑一次目前的路由)
    const failPage = (e) => { root.innerHTML = empty('fa-triangle-exclamation', e.message, '<button class="ex-btn ex-btn-ghost" data-retry-page>重試</button>'); };
    root.addEventListener('click', (e) => { if (e.target.closest('[data-retry-page]')) route(); });
    const loading = () => { root.innerHTML = '<div class="ex-empty ex-loading"><i class="fa-solid fa-spinner fa-spin"></i><p>載入中…</p></div>'; };
    const trimRange = (s) => String(s || '').replace(/[\s\-–~〜・]+$/, '');   // 「2017年 -」(活動中) 的尾巴
    // 日文的字串要標 lang="ja":整頁是 zh-TW,沒標的話系統拿中文字型畫日文,中文字型缺的字 (楽、収、配)
    // 才換別的字型,同一段話裡就有幾個字粗細不一樣
    const jaAttr = (s) => (/[\u3040-\u30ff]/.test(String(s || '')) ? ' lang="ja"' : '');
    // 沒有 AI 摘要時顯示的 Wikipedia 原文:標明是日文原文、可以展開全文 (截斷在句子中間看不懂)
    // 沒有 AI 摘要時顯示 Wikipedia 原文 (可展開全文)。只給內容,不加「原文/哪一版比較多」這類標籤
    const rawBlock = (text, n, lang, extra = '') => {
        const full = String(text || '').trim(), short = clip(full, n);
        return `<p class="ex-text" lang="${lang}">${esc(short)}</p><div class="ex-src-row">`
            + (short !== full ? `<button class="ex-link-btn" data-full="${esc(full)}">展開全文</button>` : '') + extra + '</div>';
    };
    // 有中文版 Wikipedia 就先給中文,日文版放在切換鈕後面 (兩版內容常常差很多,方向也不固定)
    const wikiBlock = (ja, zh, jaUrl, n) => {
        ja = String(ja || '').trim();
        const zt = zh && String(zh.text || '').trim();
        if (!zt) return ja ? rawBlock(ja, n, 'ja', wikiLink(jaUrl)) : '';
        if (!ja) return rawBlock(zt, n, 'zh-TW', wikiLink(zh.url));
        const sw = (to, txt) => `<button class="ex-link-btn" data-swap="${to}">${txt}</button>`;
        return `<div class="ex-wiki" data-v="zh">${rawBlock(zt, n, 'zh-TW', sw('ja', '看日文版') + wikiLink(zh.url))}</div>`
            + `<div class="ex-wiki" data-v="ja" hidden>${rawBlock(ja, n, 'ja', sw('zh', '看中文版') + wikiLink(jaUrl))}</div>`;
    };
    root.addEventListener('click', (e) => {
        const b = e.target.closest('.ex-link-btn[data-swap]');
        if (!b) return;
        const box = b.closest('.ex-wiki');
        box.hidden = true;
        box.parentElement.querySelector(`.ex-wiki[data-v="${b.dataset.swap}"]`).hidden = false;
    });
    root.addEventListener('click', (e) => {
        const b = e.target.closest('.ex-link-btn[data-full]');
        if (!b) return;
        const p = b.parentElement.previousElementSibling;
        if (p) p.textContent = b.dataset.full;
        b.remove();
    });
    const norm = (s) => String(s).normalize('NFKC').toLowerCase().replace(/\s+/g, '');   // 篩歌名、歌手用
    const BACK = '<button type="button" class="ex-back" data-back title="返回" aria-label="返回"><i class="fa-solid fa-chevron-left" aria-hidden="true"></i></button>';
    root.addEventListener('click', (e) => { if (e.target.closest('[data-back]')) { if (depth > 0) history.back(); else location.hash = '#/library'; } });
    const clip = (s, n) => { const a = [...String(s || '').trim()]; return a.length > n ? a.slice(0, n).join('') + '…' : a.join(''); };

    // ---- 路由 ----
    function route() {
        const parts = location.hash.replace(/^#\/?/, '').split('/').map((s) => { try { return decodeURIComponent(s); } catch (e) { return s; } });
        const [kind, a, b] = parts;
        if (!history.state || history.state.ex === undefined) history.replaceState({ ex: depth + 1 }, '');
        depth = history.state.ex;
        // 還在載入就離開的話捲動位置是 0,不記
        if (routeKind === 'library' && scroller && root.querySelector('.ex-grid')) lib.top = scroller.scrollTop;
        if (routeKind === 'artist' && scroller && root.querySelector('.ex-artist-grid')) art.top = scroller.scrollTop;
        onAiReady = lib.paint = null;
        if (kind !== 'song') jumpTo = null;
        leaveView();
        nowKey = null;
        routeKind = kind === 'library' || (kind === 'artist' && a) || (kind === 'song' && a && b) ? kind : 'now';
        document.querySelectorAll('.ex-tabs a').forEach((t) => {
            const on = t.dataset.tab === (routeKind === 'now' ? 'now' : 'library');
            t.classList.toggle('on', on);
            if (on) t.setAttribute('aria-current', 'page'); else t.removeAttribute('aria-current');
        });
        if (routeKind === 'library') return showLibrary();
        if (routeKind === 'artist') return showArtist(a);
        if (routeKind === 'song') return showSong(a, b, 'song');
        checkNow();
    }

    // ---- 正在播放 ----
    function checkNow() {
        if (routeKind !== 'now') return;
        if (!media.title) {
            if (nowKey === '') return;
            nowKey = '';
            seq++;
            leaveView();
            root.innerHTML = empty('fa-headphones', '先播一首歌，或到歌庫逛逛', '<a class="ex-btn ex-btn-ghost" href="#/library">打開歌庫</a>');
            return;
        }
        if (media.resolving) {         // iTunes 原名還原中,等歌名定案再抓 (同首頁歌詞的規則)。先換成載入中,不要留著上一首
            if (nowKey !== '…') { nowKey = '…'; seq++; leaveView(); loading(); }
            return;
        }
        const key = `${media.artist}|||${media.title}`;
        if (key === nowKey) return;
        nowKey = key;
        if (!media.artist) {           // /api/explore/song 要歌手,空字串打下去只會 400
            seq++;
            leaveView();
            root.innerHTML = empty('fa-user-slash', '無法辨識歌手，沒辦法查這首歌', '<a class="ex-btn ex-btn-ghost" href="#/library">打開歌庫</a>');
            return;
        }
        showSong(media.artist, media.title, 'now');
    }

    const sameSong = (v, m) => !!v && !!m && v.data.title === m.title && v.data.artist === m.artist;
    let reloadTimer = null;
    window.onMediaMessage((msg) => {
        // 別處調了時間軸
        if (msg.type === 'sync_offset_updated' && sameSong(view, msg)) { view.offset = Number(msg.offset) || 0; view.idx = -1; return; }
        // 別處改了假名/歌詞,或自動分析完成 (server 會重推歌詞):重抓這首,內容真的不同才重畫
        if (msg.type === 'lyrics_updated' && sameSong(view, msg)) {
            const v = view;
            clearTimeout(reloadTimer);
            reloadTimer = setTimeout(async () => {
                if (view !== v || v.busy) return;
                const d = await fetchSong(v.artist, v.title).catch(() => null);
                if (!d || view !== v || v.busy) return;
                const sig = (x) => JSON.stringify([x.lines, x.analysis, x.stale]);
                if (sig(d) === sig(v.data)) return;
                setData(v, d);
                redraw(v);
            }, 500);
            return;
        }
        if ((msg.type !== 'media_state' && msg.type !== 'init') || !msg.state) return;
        const s = msg.state;
        Object.assign(media, s);
        if (('position' in s && s.position !== lastPos) || ('is_playing' in s && !!s.is_playing !== clock.playing)) {
            clock = { base: Number(media.position) || 0, at: performance.now(), playing: !!media.is_playing };
            lastPos = media.position;
        }
        checkNow();
    });

    // AI 設定在設定選單裡改好了 (common.js 發的事件):叫人去設定的字樣與按鈕當場換掉
    window.addEventListener('ai-config', (e) => {
        if (view) {
            view.data.hasKey = e.detail.ready;
            if (e.detail.ready) view.error = '';
            renderActions();
            renderAnalysisPanel();
            renderAsk();
        }
        if (onAiReady) onAiReady(e.detail.ready);
    });

    // ---- 歌曲畫面 (正在播放 / 歌曲頁共用) ----
    const fetchSong = (artist, title) => api(`/api/explore/song?artist=${enc(artist)}&title=${enc(title)}`);
    // searched = 剛才已經去外面找過歌詞了,這次還是沒有就不再找 (不然會無限重抓)
    async function showSong(artist, title, mode, searched = false) {
        const my = ++seq;
        leaveView();
        loading();
        let data, offset = 0;
        try {
            [data, offset] = await Promise.all([
                fetchSong(artist, title),
                api(`/api/lyrics/offset?artist=${enc(artist)}&title=${enc(title)}`).then((r) => Number(r.offset) || 0).catch(() => 0),
            ]);
        } catch (e) {
            if (my === seq) failPage(e);
            return;
        }
        if (my !== seq) return;
        view = { my, mode, artist: data.artist, title: data.title, data, offset, idx: -1, auto: true, busy: false, error: '', sel: null, userSel: false, info: undefined, artistView: undefined };
        const v = view, want = jumpTo;
        jumpTo = null;
        v.searching = !!data.noLyrics && mode === 'now' && !searched;
        renderSong();
        const pos = mode === 'song' && songPos.get(songKey(v));
        if (want && want.title === title && want.artist === artist && data.lines && data.lines[want.line]) selectLine(want.line, true);
        else if (pos) {
            const L = data.lines || [], k = pos.sel == null ? -1 : L[pos.at] && L[pos.at].text === pos.sel ? pos.at : L.findIndex((l) => l.text === pos.sel);
            if (k >= 0) { v.sel = k; v.userSel = true; renderNote(); markSeg(k); }
            v.auto = pos.auto;
            v.placed = true;
            panes().forEach((el, i) => { if (el) el.scrollTop = pos.tops[i]; });
        }
        loadSide(v);
        if (data.analyzingMs) analyze(data.analyzingMs);   // 離開時還在跑的那次:接上進度,不重新分析
        // 快取沒有歌詞:正在播的歌背景走歌詞頁同一條 /api/lyrics/fetch 去抓 (會寫快取),抓到再重畫一次。
        // 畫面先照「沒有歌詞」出來,不讓整頁卡在載入
        if (v.searching) {
            const r = await api(`/api/lyrics/fetch?artist=${enc(artist)}&title=${enc(title)}`).catch(() => ({ source: 'error' }));
            if (my !== seq) return;
            if (r && r.lyrics) return showSong(artist, title, mode, true);
            v.searching = false;
            v.searchFailed = !!r && r.source === 'error';
            renderSong();
        }
    }
    const noLyricsText = (v) => (v.searching ? '快取裡還沒有歌詞，正在搜尋…'
        : v.searchFailed ? '這次沒查到歌詞，可能是網路或歌詞來源有問題' : '這首歌沒有歌詞，無法分析');
    const noLyricsHtml = (v) => empty(v.searching ? 'fa-spinner fa-spin' : 'fa-microphone-slash', noLyricsText(v), v.searching ? ''
        : `<div class="ex-empty-btns">${v.searchFailed ? '<button class="ex-btn ex-btn-ghost" data-retry-page>重試</button>' : ''}<a class="ex-btn ex-btn-ghost" href="/editor?artist=${enc(v.data.artist)}&title=${enc(v.data.title)}">到編輯器貼歌詞</a></div>`);

    const songKey = (v) => `${v.data.artist}|||${v.data.title}`;
    const panes = () => [document.getElementById('ex-lyrics'), document.querySelector('.ex-side')];
    // 離開這首歌:正在改的譯文存起來、記住看到哪裡
    function leaveView() {
        const v = view;
        if (!v) return;
        leaveDraft();
        if (v.mode === 'song' && v.data.lines && v.data.lines.length) {
            const sel = v.userSel && v.data.lines[v.sel];
            songPos.set(songKey(v), { tops: panes().map((el) => (el ? el.scrollTop : 0)), sel: sel ? sel.text : null, at: v.sel, auto: v.auto });
        }
        view = null;
    }
    // 同一首歌換了內容。歌詞可能換了版本,選的句子與改到一半的譯文要跟著歌詞原文走,不可以只認行號
    function setData(v, d) {
        const old = v.data.lines || [], now = d.lines || [];
        const move = (i) => {
            if (i == null || !old[i]) return null;
            if (now[i] && now[i].text === old[i].text) return i;
            const k = now.findIndex((l) => l.text === old[i].text);
            return k < 0 ? null : k;
        };
        const sel = move(v.sel), dr = v.draft;
        if (dr) {
            const k = move(dr.i);
            if (k == null) {
                if (dr.text.trim() !== dr.from.trim()) { lostDrafts.set(draftKey(v, dr.line), dr.text); showToast('歌詞換了版本，找不到你正在改的那一句，翻譯先幫你留著', 'fa-solid fa-triangle-exclamation', 5000); }
                v.draft = null;
            } else dr.i = k;
        }
        v.askSel = move(v.askSel);
        v.sel = sel;
        if (sel == null) v.userSel = false;
        v.data = d;
    }
    // 重畫但留住捲動位置、選取的句子,與正在打字的問答框
    function redraw(v) {
        const tops = panes().map((el) => (el ? el.scrollTop : 0));
        const ae = document.activeElement, caret = ae && ae.id === 'ex-ask-in' ? [ae.selectionStart, ae.selectionEnd] : null;
        renderSong();
        panes().forEach((el, i) => { if (el) el.scrollTop = tops[i]; });
        const box = caret && document.getElementById('ex-ask-in');
        if (box) { box.focus({ preventScroll: true }); box.setSelectionRange(...caret); }
    }

    function renderSong() {
        const v = view, d = v.data;
        // 分析/展開註解按鈕 (#ex-actions) 放在右欄「整首分析」卡片裡,不放歌詞區頂端:那一條會把歌詞的淡出區往下推。
        // 正在播放模式不畫歌名/歌手:左下角播放列就是同一首。歌曲頁 (從歌庫/排行榜點進來) 通常不是正在播的那首,要留著
        root.innerHTML = `
            <div class="ex-song${v.mode === 'now' ? ' is-now' : ''}" id="ex-song">
                <section class="ex-main">
                    ${d.noLyrics ? '' : `<div class="ex-tools">
                        ${v.mode === 'now' ? `<a class="ex-chip" href="${songHref(d.artist, d.title)}" title="播下一首時，這頁不會跟著換">固定看這首</a>` : ''}
                        ${d.chinese ? '' : `<button class="ex-chip${transOn ? ' on' : ''}" id="ex-trans" aria-pressed="${transOn}" title="每句下面顯示中文">中文翻譯</button>`}
                        <button class="ex-chip" id="ex-reanalyze" hidden></button></div>`}
                    ${v.mode === 'song' ? `<div class="ex-bar">${BACK}<img class="ex-cover" id="ex-cover" alt="" hidden><div class="ex-title"><h2${jaAttr(d.title)}>${esc(d.title)}</h2><div class="ex-artists">${(d.artists || [d.artist]).map((n) => `<a class="ex-artist-link" href="${artistHref(n)}"${jaAttr(n)}>${esc(n)}</a>`).join(", ")}</div></div></div>` : ''}
                    <div class="ex-head" id="ex-head"></div>
                    <div class="ex-scroll" id="ex-lyrics"></div>
                    <div class="sync-resume-panel" id="ex-resume" style="display:none"><button type="button" title="回到正在唱的那句"><i class="fa-solid fa-location-arrow" aria-hidden="true"></i> 恢復同步</button></div>
                </section>
                <aside class="ex-side">
                    <div class="ex-panel ex-notecard" id="ex-p-note" hidden></div>
                    <div class="ex-panel ex-ask" id="ex-p-ask" hidden></div>
                    <div class="ex-panel" id="ex-p-bg"></div>
                    <div class="ex-panel"><div id="ex-p-analysis"></div><div class="ex-actions ex-actions-side" id="ex-actions"></div></div>
                    <div class="ex-panel" id="ex-p-web" hidden></div>
                    <div class="ex-panel" id="ex-p-artist"></div>
                </aside>
            </div>`;
        const pane = document.getElementById('ex-lyrics');
        pane.innerHTML = d.noLyrics
            ? noLyricsHtml(v)
            // 過期的逐行註解對不上新歌詞,不畫。譯文用探索頁自己的開關 (預設開):這頁是讀歌詞用的,跟歌詞頁的顯示習慣分開
            : R.renderLyrics(d.lines, d.stale ? null : d.analysis, { showTrans: !d.chinese });
        pane.classList.toggle('no-trans', !transOn);   // 譯文一律畫出來,開關只切顯示,不必整頁重畫
        if (!d.chinese) pane.lang = 'ja';
        // 對齊跟著歌詞頁的「歌詞對齊」設定 (common.js 的 changeTextAlign 存在 localStorage)
        const align = localStorage.getItem('lyricsAlignMode');
        if (align === 'left' || align === 'right') pane.classList.add('align-' + align);
        v.lineEls = [...pane.querySelectorAll('.ex-line')];
        v.idx = -1;
        v.following = undefined;
        v.placed = false;   // 第一次定位要瞬移:平滑捲動會從頂端一路滾下來
        // 自己捲開就停止跟隨,規則同歌詞頁 (scroll-zone.js)。只認手勢 —— scroll 事件分不出是誰捲的 (含我們自己的平滑捲動)
        ['wheel', 'touchmove', 'pointerdown', 'keydown'].forEach((ev) => pane.addEventListener(ev, (e) => {
            if (ev !== 'pointerdown' || !e.target.closest('.ex-line')) gestureUntil = performance.now() + 1000;
        }, { passive: true }));
        pane.addEventListener('scrollend', () => { autoScrollUntil = 0; });
        pane.addEventListener('scroll', () => {
            const now = performance.now();
            if (now >= autoScrollUntil && now <= gestureUntil) v.auto = false;
            updateResume(v);
        }, { passive: true });
        document.querySelector('#ex-resume button').addEventListener('click', () => { v.auto = true; centerLine(v); updateResume(v); });
        // Genius 式:點一句,右欄的註解卡換成那一句 (再點一次收起)
        const pick = (e) => {
            const line = e.target.closest('.ex-line');
            if (!line) return;   // 沒分析過的也點得開:可以改譯文、問這句
            const i = Number(line.dataset.i);
            if (v.sel === i) closeNote(); else selectLine(i, false);
        };
        pane.addEventListener('click', pick);
        // 整首歌詞只佔一個 Tab 位置,進去之後用 ↑↓ 走 (每句都能 Tab 到的話,要按幾十次才到得了右欄)
        pane.addEventListener('keydown', (e) => {
            const line = e.target.closest('.ex-line');
            if (!line) return;
            if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); pick(e); return; }
            const i = Number(line.dataset.i), n = v.lineEls.length;
            const to = { ArrowDown: i + 1, ArrowUp: i - 1, Home: 0, End: n - 1 }[e.key];
            if (to === undefined) return;
            e.preventDefault();
            if (v.lineEls[to]) v.lineEls[to].focus();
        });
        pane.addEventListener('focusin', (e) => {
            const line = e.target.closest('.ex-line');
            if (line) v.lineEls.forEach((el) => { el.tabIndex = el === line ? 0 : -1; });
        });
        const tb = document.getElementById('ex-trans');
        if (tb) tb.addEventListener('click', () => {
            transOn = !transOn;
            localStorage.setItem('kanaric.explore.trans', transOn ? '1' : '0');
            tb.classList.toggle('on', transOn);
            tb.setAttribute('aria-pressed', String(transOn));
            // 每句的高度變了:以畫面中間那句為準,切完還在原位
            const mid = pane.scrollTop + pane.clientHeight / 2;
            const el = v.lineEls.find((x) => x.offsetTop + x.offsetHeight >= mid);
            const before = el && el.offsetTop;
            pane.classList.toggle('no-trans', !transOn);
            if (el) pane.scrollTop += el.offsetTop - before;
        });
        paintSongBg(v);
        renderHead();
        renderNote();
        renderAsk();
        renderActions();
        renderAnalysisPanel();
        renderBgPanel();
        renderWebPanel();
        renderArtistPanel();
    }

    const usable = (v) => !!(v.data.analysis && !v.data.stale);

    // 歌詞區底色:正在播放 = 播放列封面;從歌庫進來 = 去 iTunes 找這首歌的封面 (同一套主色數學),
    // 找不到就用這首歌的主要情緒色調暗當底色,不讓整頁黑掉
    function paintSongBg(v) {
        if (v.mode !== 'song') { paintPlayerBg(); return; }
        const a = usable(v) && v.data.analysis;
        const fallback = () => {
            const e = a && a.emotions && a.emotions[0];
            document.documentElement.style.setProperty('--lyrics-bg', e ? `color-mix(in srgb, ${R.emotionColor(e)} 28%, #121212)` : '#121212');
            document.documentElement.style.setProperty('--lyrics-inactive', 'rgba(255, 255, 255, 0.5)');
            document.documentElement.style.setProperty('--lyrics-active', '#fff');
        };
        if (v.cover === undefined) {
            fallback();
            api(`/api/explore/artist-image?name=${enc(v.data.artist)}&title=${enc(v.data.title)}`)
                .then((r) => r.image || '', () => '')
                .then((src) => { if (view === v) { v.cover = src; paintSongBg(v); } });
            return;
        }
        const img = document.getElementById('ex-cover');
        if (!v.cover) { fallback(); return; }
        const probe = new Image();
        probe.crossOrigin = 'anonymous';           // canvas 取色要 CORS (mzstatic 有給 *)
        probe.onload = () => { if (view === v) applyCoverColor(probe); };
        probe.onerror = fallback;
        probe.src = v.cover;
        if (img) { img.src = v.cover; img.hidden = false; }
    }

    // ⓘ:情緒與註解是怎麼判斷的。定義跟 prompt 是同一份 (server 給的 guide)
    function guideHtml(d) {
        if (d.outdated) return '<p>這份分析是舊版的，心情由 AI 直接挑選，沒有附依據。重新分析後，每個心情與註解都會附上歌詞依據。</p>';
        const g = d.guide || {};
        const dl = (list) => `<dl>${list.map((x) => `<div><dt>${esc(x.name)}</dt><dd>${esc(x.core ? `${x.core}。條件：${x.need}` : x.need)}</dd></div>`).join('')}</dl>`;
        return '<p>AI 先從每一段引用歌詞、說明符合哪個條件，再選心情；程式會檢查引文真的在那一段，沒有依據就寫「依據不足」。整首的心情由各段依句數加總。</p>'
            + '<p>這是 AI 的判讀，不是唯一答案。只看歌詞，不含旋律，也不代表創作者真正的心情。</p>'
            + `<h4>十種心情</h4>${dl(g.emotions || [])}<h4>註解的類型</h4>${dl(g.noteTypes || [])}`
            + '<h4>參考文獻</h4><p>心情：Lazarus 1993、Hepper 等 2024、Haider 等 2020 (PO-EMO)、Demszky 等 2020 (GoEmotions)、Akaishi 等 2022、Masui &amp; Miyamoto 2025。'
            + '判斷方式：Mihalcea &amp; Strapparava 2012、Kim &amp; Klinger 2018。註解：Pragglejaz Group 2007、Burgers 等 2011、Leech &amp; Short《Style in Fiction》。條件的寫法是依這些文獻整理的，不是原文。</p>';
    }

    // 歌詞區上方:情緒曲線
    function renderHead() {
        const v = view, a = v.data.analysis, el = document.getElementById('ex-head');
        if (!el) return;
        // 大多數段落都「依據不足」時畫不出曲線,但那時最需要 ⓘ 解釋,標題照樣要在
        const band = !usable(v) ? '' : R.renderCurve(a.sections, v.data.lines.length)
            || (a.sections.some((s) => s.evidence) ? '<p class="ex-persp">有依據的段落不到兩段，畫不出曲線</p>' : '');
        el.innerHTML = band ? `<div class="ex-head-t">情緒走向<button type="button" class="ex-info" aria-expanded="false" aria-controls="ex-guide" title="怎麼判斷的" aria-label="怎麼判斷的">i</button></div><div id="ex-guide" class="ex-guide" hidden></div>${band}` : '';
        el.hidden = !band;
        const info = el.querySelector('.ex-info'), box = el.querySelector('.ex-guide');
        if (info) {
            box.innerHTML = guideHtml(v.data);
            info.addEventListener('click', () => {
                box.hidden = !box.hidden;
                info.classList.toggle('on', !box.hidden);
                info.setAttribute('aria-expanded', !box.hidden);
            });
        }
        el.querySelectorAll('.ex-seg').forEach((b) => b.addEventListener('click', () => selectLine(Number(b.dataset.start), true)));
    }

    // 曲線上標出點選的那一段 (正在播放時是唱到的那一段)。捲動經過不算,不然沒點的段也會一路亮起來
    function markSeg(i) {
        document.querySelectorAll('#ex-head .ex-seg').forEach((b) => b.classList.toggle('on', i >= Number(b.dataset.start) && i <= Number(b.dataset.end)));
    }

    // 收起註解卡 (再點一次、X、Esc)。焦點放回那一句,不然會掉回整頁最前面
    function closeNote() {
        const v = view, i = v.sel;
        leaveDraft();
        v.sel = v.askSel = null;
        v.userSel = false;
        renderNote();
        markSeg(-1);
        if (v.lineEls[i]) v.lineEls[i].focus({ preventScroll: true });
    }
    root.addEventListener('keydown', (e) => {
        if (e.key === 'Escape' && !e.isComposing && view && view.userSel && !e.target.closest('input, textarea')) closeNote();
    });

    function selectLine(i, scroll, keepSide = false) {
        const v = view;
        if (v.sel !== i) leaveDraft();
        v.sel = i;
        v.userSel = true;
        renderNote();
        // 註解卡在右欄最上面:右欄捲到下面時點了歌詞看不到它,捲回頂端 (播放中自動跟隨不走這裡,不搶使用者的捲動)
        const side = document.querySelector('.ex-side');
        if (side && !keepSide && side.scrollTop > 0) side.scrollTo({ top: 0, behavior: smoothScroll() });
        const el = v.lineEls && v.lineEls[i], pane = document.getElementById('ex-lyrics'), card = document.getElementById('ex-p-note');
        // 窄視窗的註解卡黏在畫面下緣 (explore.css):蓋住點的那句就把整頁往上捲,讓那句露在卡片上面
        if (!scroll && el && card && scroller && getComputedStyle(card).position === 'sticky') {
            const over = el.getBoundingClientRect().bottom + 12 - card.getBoundingClientRect().top;
            if (over > 0) scroller.scrollBy({ top: over, behavior: smoothScroll() });
        }
        if (scroll && el && pane) {
            v.auto = false;   // 跳去看別段:留在那裡,要回來按「恢復同步」
            pane.scrollTo({ top: el.offsetTop - pane.clientHeight / 2 + el.offsetHeight / 2, behavior: smoothScroll() });
        }
        markSeg(i);
    }

    // ---- 手動改譯文 (註解卡裡) ----
    // 打到一半的字放在 v.draft:播放、背景重抓都會重畫這張卡,重畫後照樣在。離開這一句 (點別句、換歌、換頁) 就存起來,同改假名
    const transEditHtml = (l, tr, draft) => (draft
        ? `<div class="ex-te"><textarea id="ex-te-in" rows="2" maxlength="300" aria-label="這句的中文翻譯">${esc(draft.text)}</textarea>
            <div class="ex-te-btns"><button type="button" class="ex-btn ex-btn-sm" data-te="save">儲存</button><button type="button" class="ex-btn ex-btn-ghost ex-btn-sm" data-te="cancel">取消</button></div></div>`
        : `<div class="ex-te-btns"><button type="button" class="ex-te-link" data-te="edit"><i class="fa-solid fa-pen" aria-hidden="true"></i> ${tr ? '修改翻譯' : '加上翻譯'}</button>${
            l.edited ? '<button type="button" class="ex-te-link" data-te="reset">還原自動翻譯</button>' : ''}</div>`);

    // line 是歌詞原文,不是行號:打字途中歌詞可能換了版本
    const draftKey = (v, line) => `${songKey(v)}|||${line}`;
    async function saveTrans(v, line, text) {
        const draft = v.draft, k = draftKey(v, line);
        try {
            await api('/api/explore/translation', JSON_POST({ artist: v.data.artist, title: v.data.title, line, text }));
        } catch (e) {
            if (text) lostDrafts.set(k, text);
            showToast(`翻譯沒存到：${e.message}。${text ? '回到這一句按「修改翻譯」，剛才打的字還在' : ''}`, 'fa-solid fa-triangle-exclamation', 6000);
            return;
        }
        lostDrafts.delete(k);
        if (draft && v.draft === draft) v.draft = null;
        const d = await fetchSong(v.data.artist, v.data.title).catch(() => null);
        if (view !== v || !d) { if (view === v) renderNote(); return; }
        setData(v, d);
        redraw(v);
    }
    // 要離開正在改的那一句:有改過就存
    function leaveDraft() {
        const v = view, d = v && v.draft;
        if (!d) return;
        v.draft = null;
        if (d.text.trim() !== d.from.trim()) saveTrans(v, d.line, d.text);
    }
    function bindTransEdit(v, el, i, tr, draft) {
        const on = (k, fn) => { const b = el.querySelector(`[data-te="${k}"]`); if (b) b.addEventListener('click', fn); };
        const focusEdit = () => { const b = document.querySelector('#ex-p-note [data-te="edit"]'); if (b) b.focus({ preventScroll: true }); };
        const line = v.data.lines[i].text;
        on('edit', () => { v.userSel = true; v.draft = { i, line, text: lostDrafts.get(draftKey(v, line)) || tr || '', from: tr || '' }; renderNote(); });
        on('reset', async () => { await saveTrans(v, line, ''); if (view === v) focusEdit(); });
        const box = el.querySelector('textarea');
        if (!box) return;
        const cancel = () => { v.draft = null; lostDrafts.delete(draftKey(v, line)); renderNote(); focusEdit(); };
        const save = async () => { if (draft.text.trim() === draft.from.trim()) return cancel(); await saveTrans(v, draft.line, draft.text); if (view === v) focusEdit(); };
        on('cancel', cancel);
        on('save', save);
        box.addEventListener('input', () => { draft.text = box.value; });
        box.addEventListener('keydown', (e) => {
            if (e.isComposing) return;   // 注音輸入法選字的 Enter / Esc
            if (e.key === 'Enter') { e.preventDefault(); save(); }
            else if (e.key === 'Escape') { e.stopPropagation(); cancel(); }
        });
        box.focus({ preventScroll: true });
        box.setSelectionRange(box.value.length, box.value.length);
    }

    // 右欄最上面的註解卡:引用那一句 + 它所在段落在講什麼 + 這句的註解
    function renderNote() {
        paintAskCtx();
        const v = view, el = document.getElementById('ex-p-note');
        if (!el) return;
        const i = v.sel;
        (v.lineEls || []).forEach((x, k) => x.classList.toggle('sel', k === i));
        if (i == null || !v.data.lines[i]) {
            // 每一句都點得開,沒分析過的歌也是 (改譯文、問這句)
            const can = [v.data.chinese ? '' : '改翻譯', v.data.hasKey === false ? '' : '問 AI'].filter(Boolean).join('或');
            if (v.data.noLyrics || (!usable(v) && !can)) { el.hidden = true; return; }
            const n = usable(v) ? Object.keys(v.data.analysis.lineNotes || {}).length : 0;
            el.hidden = false;
            el.classList.add('idle');
            el.style.removeProperty('--c');
            el.innerHTML = `<p class="ex-nc-hint"><i class="fa-regular fa-hand-pointer"></i>${!usable(v) ? `點一句歌詞，可以${can}` : `點任何一句看說明${n ? `，<span class="ex-hl">有虛線</span>的有註解・共 ${n} 句` : ''}`}</p>`;
            return;
        }
        el.classList.remove('idle');
        const a = usable(v) ? v.data.analysis : {}, l = v.data.lines[i];
        const secs = a.sections || [];
        const s = secs.find((x) => i >= x.start && i <= x.end);
        const src = s && s.repeatOf != null ? secs[s.repeatOf] || s : s;
        const note = (a.lineNotes || {})[i];
        const lang = v.data.chinese ? '' : ' lang="ja"';
        // 重複的句子:指出第一次出現的位置 (只有幾句重複、不成段的時候,這是唯一的提示)
        const key = String(l.text || '').trim();
        const first = key ? v.data.lines.findIndex((x) => String(x.text || '').trim() === key) : -1;
        const tr = R.transOf(l, a, i);
        const draft = v.draft && v.draft.i === i ? v.draft : null;
        el.hidden = false;
        if (s && s.emotion) el.style.setProperty('--c', R.emotionColor(s.emotion)); else el.style.removeProperty('--c');
        el.innerHTML = `<button class="ex-x" title="關閉" aria-label="關閉註解"><i class="fa-solid fa-xmark"></i></button>`
            + (s ? `<div class="ex-nc-sec">${esc(src.label || s.label)}${R.moodText(s) ? `・<b>${esc(R.moodText(s))}</b>` : ''}${s.intensity ? ` <span class="ex-nc-lv">強度 ${s.intensity}/5</span>` : ''}</div>` : '')
            + `<blockquote class="ex-nc-q"${v.data.chinese ? '' : ' lang="ja"'}><mark>${l.html}</mark>${tr && !draft ? `<span lang="zh-Hant-TW">${esc(tr)}</span>` : ''}</blockquote>`
            + (v.data.chinese ? '' : transEditHtml(l, tr, draft))
            + R.noteHtml(note, lang)
            + (src && src.note ? `<p class="ex-nc-ctx"><b>這段在講</b>${esc(src.note)}</p>` : '')
            + R.evidenceHtml(s, lang)
            + (first >= 0 && first < i ? `<p class="ex-nc-ctx"><a href="#" class="ex-first">這句第一次出現在第 ${first + 1} 句</a></p>` : '')
            + (usable(v) && !note && !(src && src.note) && !(first >= 0 && first < i) ? '<p class="ex-dim">這句沒有註解</p>' : '');
        el.querySelector('.ex-x').addEventListener('click', closeNote);
        if (!v.data.chinese) bindTransEdit(v, el, i, tr, draft);
        // 跳過去之後這張卡整個重畫,按鈕不見了:焦點留在卡片上,不然會掉回整頁最前面
        el.querySelectorAll('[data-line]').forEach((b) => b.addEventListener('click', () => { selectLine(Number(b.dataset.line), true); el.tabIndex = -1; el.focus({ preventScroll: true }); }));
        const fl = el.querySelector('.ex-first');
        if (fl) fl.addEventListener('click', (e) => { e.preventDefault(); selectLine(first, true); });
    }

    // ---- 問這首歌 ----
    // 對話存 localStorage:每題都花過一次請求,關掉程式也留著。每首最近 10 題、最多 20 首
    const CHAT = 'kanaric.explore.chat';
    const chats = () => { try { return JSON.parse(localStorage.getItem(CHAT)) || {}; } catch (e) { return {}; } };
    const chatOf = (v) => chats()[songKey(v)] || [];
    const askOf = (v) => (asks[songKey(v)] = asks[songKey(v)] || {});
    function addChat(key, item) {
        const all = chats(), list = [item, ...(all[key] || [])].slice(0, 10);
        delete all[key];
        all[key] = list;
        for (const k of Object.keys(all).slice(0, -20)) delete all[k];
        try { localStorage.setItem(CHAT, JSON.stringify(all)); } catch (e) { /* 存不下就只少了記錄 */ }
    }
    // 自己點的那句;跟唱時註解卡停著的那句,要等游標進了輸入框才算 (askSel)
    const askLine = (v) => { const i = v.userSel ? v.sel : v.askSel; return i != null && v.data.lines[i] ? i : null; };
    const suggestions = (v) => {
        if (askLine(v) != null) return ['這句在說什麼？', '為什麼要這樣寫？', '跟前後句有什麼關係？'];
        const text = v.data.lines.map((l) => l.text).join('\n');
        const who = v.data.chinese ? '' : (/君|あなた|お前/.exec(text) || [''])[0];
        return ['用三句話講這首歌的故事', ...(who ? [`「${who}」是指誰？`] : []), '最後是好結局嗎？'];
    };
    // 引文只存行號與原文:歌詞換過版本的話照原文重找,整首都沒有就不能點
    function citeHtml(v, x, lang) {
        const L = v.data.lines, at = L[x.line] && L[x.line].text.includes(x.quote) ? x.line : L.findIndex((l) => l.text.includes(x.quote));
        return at >= 0 ? R.cited({ ...x, line: at }, lang) : `<q class="ex-q-old"${lang}>${esc(x.quote)}</q>`;
    }
    // 外殼只建一次,之後只換按鈕狀態與紀錄:整塊重建會打斷輸入法、把焦點丟回頁首,報讀軟體也會每次重念整串
    let askTimer = null;
    function renderAsk() {
        const v = view, el = document.getElementById('ex-p-ask');
        clearInterval(askTimer);
        if (!el) return;
        el.hidden = !!v.data.noLyrics;
        if (el.hidden) return;
        if (v.data.hasKey === false) {   // 下面「整首分析」沒有設定鈕時 (已經有分析) 這裡才放
            el.innerHTML = `<h2>問這首歌</h2><p class="ex-dim">設定好 AI 服務後，可以直接問這首歌任何問題</p>${usable(v) ? `<button class="ex-btn ex-ask-setup">${SETUP_BTN}</button>` : ''}`;
            const b = el.querySelector('.ex-ask-setup');
            if (b) b.addEventListener('click', () => window.openAiSettings());
            return;
        }
        const a = askOf(v), lang = v.data.chinese ? '' : ' lang="ja"';
        if (!document.getElementById('ex-ask-in')) {
            el.innerHTML = `<h2 class="ex-h-row">問這首歌<button type="button" class="ex-link-btn" id="ex-ask-clear" hidden>清除問答</button></h2><p class="ex-ask-ctx" id="ex-ask-ctx" hidden></p>
                <form class="ex-ask-form"><input id="ex-ask-in" type="text" maxlength="300" autocomplete="off" placeholder="想問什麼都可以" aria-label="問這首歌"><button class="ex-btn ex-btn-sm"></button></form>
                <div class="ex-ask-sug" id="ex-ask-sug"></div><p class="sr-only" role="status" id="ex-ask-live"></p><div id="ex-ask-log"></div>`;
            const box = document.getElementById('ex-ask-in');
            box.addEventListener('input', () => { askOf(v).text = box.value; });
            box.addEventListener('focus', () => { if (!v.userSel && v.sel != null) { v.askSel = v.sel; paintAskCtx(); } });
            el.querySelector('form').addEventListener('submit', (e) => { e.preventDefault(); ask(box.value); });
            document.getElementById('ex-ask-clear').addEventListener('click', async () => {
                if (!(await confirmDialog('要清除這首歌的問答嗎？\n\n清掉之後找不回來。', { okText: '清除', danger: true }))) return;
                const all = chats();
                delete all[songKey(v)];
                try { localStorage.setItem(CHAT, JSON.stringify(all)); } catch (e) { /* 同 addChat */ }
                if (view === v) { askOf(v).say = askOf(v).error = ''; renderAsk(); document.getElementById('ex-ask-in').focus({ preventScroll: true }); }
            });
            document.getElementById('ex-ask-log').addEventListener('click', (e) => {
                const b = e.target.closest('[data-line]');
                if (b) selectLine(Number(b.dataset.line), true, true);
            });
        }
        const box = document.getElementById('ex-ask-in'), btn = el.querySelector('form button'), list = chatOf(v);
        if (box.value !== (a.text || '')) box.value = a.text || '';
        btn.disabled = !!a.asking;
        btn.textContent = a.asking ? '想一下…' : '問';
        document.getElementById('ex-ask-clear').hidden = !list.length || !!a.asking;
        document.getElementById('ex-ask-live').textContent = a.asking ? 'AI 正在讀歌詞' : a.error || a.say || '';
        document.getElementById('ex-ask-log').innerHTML = `${a.asking ? `<div class="ex-qa"><p class="ex-q">${esc(a.asking)}</p><p class="ex-dim"><i class="fa-solid fa-spinner fa-spin" aria-hidden="true"></i> <span id="ex-ask-wait"></span></p></div>` : ''}${a.error ? `<p class="ex-ask-err">${esc(a.error)}</p>` : ''}${list.map((c) => `<div class="ex-qa"><p class="ex-q">${esc(c.q)}</p>${
            (c.points || []).map((p) => `<div class="ex-a"><p>${esc(p.text)}</p>${p.cites.map((x) => citeHtml(v, x, lang)).join('')}${
                p.sources.map((s) => (/^https?:\/\//.test(s.url) ? `<a class="ex-cite" href="${esc(s.url)}" target="_blank" rel="noopener">${esc(s.label)}</a>` : `<span class="ex-dim ex-small">${esc(s.label)}</span>`)).join(' ')}</div>`).join('')
            }${c.unsure ? `<p class="ex-dim">${esc(c.unsure)}</p>` : ''}</div>`).join('')}`;
        if (a.asking) {
            const tick = () => {
                const w = document.getElementById('ex-ask-wait'), t = Math.floor((Date.now() - a.at) / 1000);
                if (w) w.textContent = `${t > 60 ? SLOW : 'AI 正在讀歌詞…'} ${t} 秒`;
            };
            tick();
            askTimer = setInterval(tick, 1000);
        }
        paintAskCtx();
    }
    // 換一句只改「正在問哪一句」與建議的問題,不動輸入框
    function paintAskCtx() {
        const v = view, ctx = document.getElementById('ex-ask-ctx'), sug = document.getElementById('ex-ask-sug');
        if (!ctx || !sug) return;
        const i = askLine(v), list = suggestions(v), asking = !!askOf(v).asking, sig = `${i}|${list.join()}|${asking}`;
        if (sug.dataset.sig === sig) return;
        sug.dataset.sig = sig;
        ctx.hidden = i == null;
        ctx.innerHTML = i == null ? '' : `正在問這句：<q${v.data.chinese ? '' : ' lang="ja"'}>${esc(v.data.lines[i].text)}</q>`;
        sug.innerHTML = list.map((t) => `<button type="button" ${asking ? 'disabled' : ''}>${esc(t)}</button>`).join('');
        sug.querySelectorAll('button').forEach((b, k) => b.addEventListener('click', (e) => {
            ask(list[k]);
            if (e.detail === 0) document.getElementById('ex-ask-in').focus({ preventScroll: true });   // 鍵盤按的:這顆按鈕重畫後就不在了
        }));
    }
    async function ask(text) {
        const v = view, question = String(text || '').trim(), key = songKey(v), a = askOf(v);
        if (!question || a.asking) return;
        const line = askLine(v);
        const history = chatOf(v).slice(0, 3).reverse().map((c) => ({ q: c.q, a: [...c.points.map((p) => p.text), c.unsure].filter(Boolean).join(' ') }));
        const shown = line == null ? question : `${question}（${clip(v.data.lines[line].text, 14)}）`;
        const here = () => !!view && songKey(view) === key;   // 換頁再回來是新的 view,認歌不認 view
        Object.assign(a, { asking: shown, at: Date.now(), error: '', say: '' });
        renderAsk();
        try {
            const r = await api('/api/explore/ask', JSON_POST({ artist: v.data.artist, title: v.data.title, line, question, history }));
            addChat(key, { q: shown, points: r.points, unsure: r.unsure });
            a.say = [...r.points.map((p) => p.text), r.unsure].filter(Boolean).join(' ');
            if (String(a.text || '').trim() === question) a.text = '';
        } catch (e) {
            a.error = e.message;
            if (!String(a.text || '').trim()) a.text = question;   // 按建議問題問失敗的:放進輸入框,再按一次就好
            if (here() && needsSetup(e.code)) window.openAiSettings();
        }
        a.asking = '';
        if (here()) renderAsk();
    }

    // 分析是一支長請求,伺服器給不出真正的進度:依經過時間估,往 90% 逼近 (約 20 秒過半),做完才跳 100%
    const progressAt = (t) => `${(90 * (1 - Math.exp(-t / 28))).toFixed(1)}%`;
    // 歌庫列的「分析」鈕:同一套進度條,回傳停止函式
    function startProgress(btn, note, label = '分析中', since = 0) {
        const t0 = Date.now() - since;
        btn.classList.add('busy');
        const tick = () => {
            const t = (Date.now() - t0) / 1000;
            btn.style.setProperty('--p', progressAt(t));
            btn.textContent = `${label} ${Math.floor(t)} 秒`;
            if (t > 60) note.textContent = SLOW;
        };
        tick();
        const id = setInterval(tick, 250);
        return () => { clearInterval(id); note.textContent = ''; btn.classList.remove('busy'); btn.style.removeProperty('--p'); };
    }

    let progressTimer = null;
    function renderActions() {
        const v = view, d = v.data, el = document.getElementById('ex-actions');
        if (!el) return;
        let html = '';
        if (!d.noLyrics) {
            if (v.busy) html += (d.analysis ? '' : '<button class="ex-btn busy js-prog" disabled>分析中…</button>') + `<p class="ex-dim ex-small js-slow" hidden>${SLOW}</p>`;
            else if (d.hasKey === false && (!d.analysis || d.stale)) html += `<button class="ex-btn" data-act="setup">${SETUP_BTN}</button>`;
            else if (!d.analysis) html += '<button class="ex-btn" data-act="analyze"><i class="fa-solid fa-wand-magic-sparkles"></i> 分析這首歌</button>';
            else if (d.stale) html += '<p class="ex-dim ex-small">歌詞已變更，請按上方「重新分析」</p>';
            else if (d.outdated) html += '<p class="ex-dim ex-small">這份分析是舊版格式，按上方「重新分析」可以更新</p>';
        }
        // 「重新分析」固定在歌詞區右上,「中文翻譯」旁邊;還沒分析過的歌用右欄那顆大按鈕
        const rb = document.getElementById('ex-reanalyze');
        if (rb) {
            rb.hidden = !d.analysis;   // 第一次分析的進度條在右欄那顆,這顆不出現
            rb.disabled = !!v.busy;
            // 舊版或歌詞換過的直接重做;現在這份還是好的就先問
            rb.onclick = async () => {
                if (d.stale || d.outdated || await confirmDialog('要重新分析嗎？\n\n新的會換掉現在這份，約用 2 次 AI 請求。', { okText: '重新分析' })) if (view === v) analyze();
            };
            rb.classList.toggle('busy', !!v.busy);
            rb.classList.toggle('js-prog', !!v.busy);
            if (!v.busy) { rb.innerHTML = '<i class="fa-solid fa-rotate"></i> 重新分析'; rb.style.removeProperty('--p'); }
        }
        // 進度條:第一次分析在右欄那顆、重新分析在歌詞區右上那顆,兩顆共用
        clearInterval(progressTimer);
        if (v.busy) {
            const tick = () => {
                const t = (Date.now() - v.busyAt) / 1000;
                document.querySelectorAll('.js-prog').forEach((b) => {
                    b.style.setProperty('--p', progressAt(t));
                    b.textContent = `分析中 ${Math.floor(t)} 秒`;
                });
                document.querySelectorAll('.js-slow').forEach((p) => { p.hidden = t <= 60; });
            };
            tick();
            progressTimer = setInterval(tick, 250);
        }
        if (v.error) html += `<div class="ex-error" role="alert">${esc(v.error)}</div>`;
        el.innerHTML = html;
        el.querySelectorAll('[data-act]').forEach((b) => b.addEventListener('click', () => (b.dataset.act === 'setup' ? window.openAiSettings() : analyze())));
    }

    // joinMs = 伺服器上已經跑了多久:有值就是接上正在跑的那次,不再花一次額度
    async function analyze(joinMs = 0) {
        const v = view;
        if (v.busy) return;
        v.busy = true;
        v.busyAt = Date.now() - joinMs;
        v.error = '';
        renderActions();
        try {
            await api('/api/explore/analyze', JSON_POST({ artist: v.data.artist, title: v.data.title, ...(joinMs ? { join: true } : {}) }));
            const data = await fetchSong(v.artist, v.title);
            if (view !== v) return;
            setData(v, data);
            v.busy = false;
            v.info = undefined;          // 分析時順便產了背景/樂團摘要,重抓一次 (都在 DB 裡)
            v.artistView = undefined;
            redraw(v);
            loadSide(v);
        } catch (e) {
            if (view !== v) {   // 已經離開了:用吐司說。同一首又打開的話,那一頁自己會顯示
                if (!sameSong(view, v)) showToast(`「${v.title}」分析失敗：${e.message}`, 'fa-solid fa-triangle-exclamation', 5000);
                return;
            }
            v.busy = false;
            // 沒設 key:不吐錯誤,直接把設定選單的「AI 分析」小節打開 (填完再按一次就好)
            v.error = e.code === 'no_key' ? '' : e.message;
            renderActions();
            if (needsSetup(e.code)) window.openAiSettings();
        }
    }

    function loadSide(v) {
        const d = v.data;
        api(`/api/explore/info?artist=${enc(d.artist)}&title=${enc(d.title)}`)
            .then((info) => info, () => ({ song: null, artist: null }))
            .then((info) => { if (view === v) { v.info = info; renderBgPanel(); renderArtistPanel(); } });
        api(`/api/explore/artist?name=${enc(d.artist)}`)
            .then((a) => a, () => null)
            .then((a) => { if (view === v) { v.artistView = a; renderArtistPanel(); } });
    }

    const setPanel = (id, html) => { const el = document.getElementById(id); if (el) el.innerHTML = html; };

    function renderAnalysisPanel() {
        const d = view.data, a = d.analysis;
        let body;
        if (d.noLyrics) body = `<p class="ex-dim">${esc(noLyricsText(view))}</p>`;
        else if (!a) body = d.hasKey === false ? `<p class="ex-dim">${NO_KEY}</p>` : '<p class="ex-dim">還沒分析。按「分析這首歌」，AI 會依歌詞標出情緒、主題與整首大意。</p>';
        else {
            body = (d.stale && d.hasKey === false ? `<p class="ex-dim">${NO_KEY}</p>` : '')
                // 整首的情緒 (2~3 個) 與主題分兩列標清楚;曲線圖例是「各段」的情緒,所以可能比這裡多
                + (a.emotions && a.emotions.length ? `<div class="ex-row2"><em>整首情緒</em><div class="ex-tags">${a.emotions.map(tag).join('')}</div></div>` : '')
                + (a.themes && a.themes.length ? `<div class="ex-row2"><em>主題</em><div class="ex-tags">${a.themes.map((t, i) => `<span class="ex-tag ex-theme">${esc(t)}${R.jumps(((a.themeRefs || [])[i] || {}).lines)}</span>`).join('')}</div></div>` : '')
                + R.perspectiveHtml(a.perspective) + R.summaryHtml(a.summary);
            if (a.keywords && a.keywords.length) {
                body += '<h3>關鍵意象<span class="ex-dim ex-small">・這些詞在這首歌裡象徵什麼</span></h3><div class="ex-kws">' + a.keywords.map((k) => `<button class="ex-kw" data-line="${k.line}"><b${d.chinese ? '' : ' lang="ja"'}>${esc(k.word)}</b><span>${esc(k.note)}</span></button>${k.support ? `<div class="ex-kw-by">另見${R.cited(k.support, d.chinese ? '' : ' lang="ja"')}</div>` : ''}`).join('') + '</div>';
            }
        }
        setPanel('ex-p-analysis', `<h2>整首分析</h2>${body}`);
        // 關鍵意象:選取那一句 (註解卡) 並捲過去
        document.querySelectorAll('#ex-p-analysis [data-line]').forEach((el) => el.addEventListener('click', () => selectLine(Number(el.dataset.line), true)));
    }

    const RETRY_INFO = '<p class="ex-dim">暫時抓不到背景資料 <button class="ex-link-btn" data-retry-info>重試</button></p>';
    function renderBgPanel() {
        const info = view.info;
        let body;
        if (info === undefined) body = '<p class="ex-dim">載入中…</p>';
        else if (!info.song) body = RETRY_INFO;
        else {
            const s = info.song;
            const meta = [s.release && `發行 ${s.release}`, s.lyricist && `作詞 ${s.lyricist}`, s.composer && `作曲 ${s.composer}`].filter(Boolean);
            const tie = Array.isArray(s.tieins) && s.tieins.length ? `<p class="ex-meta">合作作品：<span lang="ja">${esc(s.tieins[0])}</span></p>` : '';
            const text = s.summary ? `<p class="ex-ai">${esc(s.summary)}</p>` : wikiBlock(s.background, s.zh, s.url, 200);
            body = `${text}${meta.length ? `<p class="ex-meta"${jaAttr(meta.join(''))}>${esc(meta.join('・'))}</p>` : ''}${tie}`;
            if (body && (s.summary || !text)) body += wikiLink(s.url);
        }
        document.getElementById('ex-p-bg').hidden = !body;   // 查無此頁:整塊收起來
        setPanel('ex-p-bg', `<h2>背景故事</h2>${body}`);
        const rt = document.querySelector('#ex-p-bg [data-retry-info]');
        if (rt) rt.addEventListener('click', () => { view.info = undefined; renderBgPanel(); loadSide(view); });
    }

    // 網路上的解讀:server 已回查過每一點的引文 (analysis.validateReadings),這裡只負責畫。
    // readings 是 null = 還沒搜過或服務商不支援搜尋,整塊不顯示
    // 搜尋在背景跑 (Gemma 一次一兩分鐘,分析不等它):還在搜就顯示一行字,每 15 秒問一次,有結果或搜完就重畫
    let webPoll = null;
    function renderWebPanel() {
        const el = document.getElementById('ex-p-web'), r = view.data.readings;
        if (!el) return;
        clearTimeout(webPoll);
        if (!r && view.data.readingsPending) {
            el.hidden = false;
            const v = view, retry = v.data.readingsPending === 'retry';
            v.webAsked = true;
            el.innerHTML = `<h2>網路上的解讀</h2><p class="ex-dim">${retry ? '搜尋服務現在太忙，過幾分鐘會自動再試' : '正在網路上搜尋解讀文章，大約需要一兩分鐘…'}</p>`;
            webPoll = setTimeout(async () => {
                try {
                    const d = await fetchSong(v.artist, v.title);
                    if (view !== v) return;
                    v.data.readings = d.readings;
                    v.data.readingsPending = d.readingsPending;
                } catch (e) { /* 下一輪再問 */ }
                if (view === v) renderWebPanel();
            }, retry ? 60000 : 15000);
            return;
        }
        // 剛才說在搜尋的就要交代結果;從沒搜過 (服務商不支援) 整塊不顯示
        el.hidden = !(r && r.points.length) && !view.webAsked;
        if (el.hidden) return;
        if (!r) { el.innerHTML = '<h2>網路上的解讀</h2><p class="ex-dim">這次沒有搜到解讀文章</p>'; return; }
        const src = (i) => {
            const s = r.sources[i];
            return s ? `<a class="ex-cite" href="${esc(s.url)}" target="_blank" rel="noopener" title="${esc(s.title || s.site)}">[${i + 1}]</a>` : '';
        };
        const body = r.points.length
            ? `<ul class="ex-web">${r.points.map((p) => `<li><span class="ex-kind ex-kind-${p.kind === 'creator' ? 'creator' : 'fan'}">${p.kind === 'creator' ? '創作者' : '樂迷解讀'}</span>${esc(p.text)} ${src(p.source)}</li>`).join('')}</ul>`
              + `<div class="ex-web-src">${r.sources.map((s, i) => `<a class="ex-src" href="${esc(s.url)}" target="_blank" rel="noopener">[${i + 1}] ${esc(s.site)}</a>`).join('')}</div>`
              + '<p class="ex-dim ex-small">AI 整理自以上文章，每一點都已核對過原文</p>'
            : '<p class="ex-dim">網路上找不到這首歌的解讀文章</p>';
        el.innerHTML = `<h2>網路上的解讀</h2>${body}`;
    }

    function renderArtistPanel() {
        const v = view, d = v.data, st = d.stats || {};
        const ai = v.info && v.info.artist;
        const sub = ai ? [trimRange(ai.years), ai.genre].filter(Boolean).join('・') : '';
        const members = ai && Array.isArray(ai.members) && ai.members.length ? ai.members.slice(0, 6).join(' / ') : '';
        const av = v.artistView;
        const count = av ? `<a class="ex-more" href="${artistHref(d.artist)}">庫裡已分析 ${av.analyzed.length} 首 ›</a>` : '';
        const guests = (d.artists || []).filter((n) => n !== d.artist).map((n) => `<a href="${artistHref(n)}"${jaAttr(n)}>${esc(n)}</a>`).join('、');
        setPanel('ex-p-artist', `<h2><a href="${artistHref(d.artist)}">${esc(d.artist)}</a></h2>`
            + (guests && v.mode === 'now' ? `<p class="ex-meta ex-guests">合作歌手：${guests}</p>` : '')
            + (sub ? `<p class="ex-meta">${esc(sub)}</p>` : '')
            + (members ? `<p class="ex-meta">成員：${esc(members)}</p>` : '')
            + (st.plays ? `<p class="ex-meta">這首你聽過 ${st.plays} 次${st.firstPlayed ? `・第一次 ${esc(fmtDate(st.firstPlayed))}` : ''}</p>` : '') + count);
    }

    // 跟著播放走:正在播放模式,或歌曲頁剛好就是正在播的那首。沒有時間軸的歌詞跟不了
    const following = (v) => v.data.lines[0].ms != null && (v.mode === 'now' || (!media.resolving && sameSong(v, media)));
    // 把唱到的那句捲到中間。第一句之前 (按上一首 = 從頭播) 沒有行可以置中,直接捲回最上面
    function centerLine(v) {
        const pane = document.getElementById('ex-lyrics'), el = v.lineEls[v.idx];
        if (!pane) return;
        autoScrollUntil = performance.now() + 500;
        pane.scrollTo({ top: el ? el.offsetTop - pane.clientHeight / 2 + el.offsetHeight / 2 : 0, behavior: v.placed ? smoothScroll() : 'auto' });
        v.placed = true;
    }
    // 「恢復同步」只在跟著播放、使用者捲開、而且唱到的那句已經看不見時出現
    function updateResume(v) {
        const pane = document.getElementById('ex-lyrics'), box = document.getElementById('ex-resume');
        const el = v.lineEls && v.lineEls[Math.max(v.idx, 0)];
        if (!pane || !box) return;
        const top = el ? el.offsetTop - pane.scrollTop : 0;
        const show = !!v.following && !v.auto && !!el && (top + el.offsetHeight <= 0 || top >= pane.clientHeight);
        box.style.display = show ? '' : 'none';
    }
    // requestAnimationFrame 放第一行:中途丟例外也不會停掉之後的每一幀
    function tick() {
        requestAnimationFrame(tick);
        const v = view;
        if (!v || !v.lineEls || !v.lineEls.length) return;
        const f = following(v);
        if (f !== v.following) {
            const was = v.following;
            v.following = f;
            if (was === false) v.auto = true;   // 這首剛開始播:從頭跟
            document.getElementById('ex-song').classList.toggle('follow', f);
            if (was) {   // 換到別首了:回到整首都是白字
                v.idx = -1;
                v.lineEls.forEach((el) => el.classList.remove('on', 'done'));
                if (!v.userSel) { v.sel = null; markSeg(-1); renderNote(); }
            }
            updateResume(v);
        }
        if (!f) return;
        const pos = clock.base + (clock.playing ? (performance.now() - clock.at) / 1000 : 0);
        const t = (pos - v.offset) * 1000;
        const lines = v.data.lines;
        const prev = v.idx;
        let i = prev;
        if (i >= lines.length || (i >= 0 && lines[i].ms > t)) i = -1;   // 倒退 (seek) 就從頭找
        while (i + 1 < lines.length && lines[i + 1].ms <= t) i++;
        if (i === v.idx) return;
        v.idx = i;
        v.lineEls.forEach((el, k) => { el.classList.toggle('on', k === i); el.classList.toggle('done', k < i); });
        markSeg(i);
        // 正在播放:使用者沒有自己點選時,註解卡跟著唱到的那句走
        // 正在打字問問題、或鍵盤焦點在卡片裡時先不換:換掉的話輸入框會跳、按到一半的按鈕會消失
        const held = document.activeElement && document.activeElement.closest('#ex-p-note, #ex-ask-in');
        if (!v.userSel && !held && usable(v)) { v.sel = i >= 0 ? i : null; v.askSel = null; renderNote(); }
        const el = v.lineEls[i];
        const pane = document.getElementById('ex-lyrics');
        if (!pane) return;
        // prev 是 -1 時當成「接著唱」:重畫、改時間軸都會把 idx 歸零,不可以因此把捲開的人拉回來
        const st = el ? nextScrollState(v.auto, el.offsetTop - pane.scrollTop, el.offsetHeight, pane.clientHeight, prev < 0 || i === prev + 1)
            : { autoCenter: true, action: 'center' };
        v.auto = st.autoCenter;
        if (st.action === 'center') centerLine(v);
        updateResume(v);
    }

    // ---- 歌庫 ----
    async function showLibrary() {
        const my = ++seq;
        loading();
        let list, st;   // st = 找歌的狀態。跟歌手一起等:晚一步才畫的話下面會被推走,還原的捲動位置就不準
        try { [list, st] = await Promise.all([api('/api/explore/artists'), api('/api/explore/tags').catch(() => null)]); } catch (e) { if (my === seq) failPage(e); return; }
        if (my !== seq) return;
        if (!list.length) {
            root.innerHTML = empty('fa-compact-disc', '歌詞庫還是空的。播幾首歌，歌詞抓到之後就會出現在這裡', '<a class="ex-btn ex-btn-ghost" href="#/now">回到正在播放</a>');
            return;
        }
        // 總數用 server 的:每位歌手的首數相加會把合作曲與 Live 版重複算
        const total = (k) => (st ? st[k] : list.reduce((n, r) => n + (Number(r[k]) || 0), 0));
        const card = (r) => `
            <a class="ex-card" href="${artistHref(r.artist)}" title="${esc(r.artist)}" data-name="${esc(norm(r.artist))}" data-artist="${esc(r.artist)}">
                <div class="ex-avatar"${jaAttr(r.artist)}>${esc([...String(r.artist)][0] || '?')}</div>
                <div class="ex-card-name"${jaAttr(r.artist)}>${esc(r.artist)}</div>
                <div class="ex-dim">${Number(r.songs) || 0} 首${r.analyzed ? `・已分析 ${r.analyzed}` : ''}</div>
            </a>`;
        // 只有一首歌的歌手收在下面,不然常聽的被淹沒。大多數都只有一首 (剛開始用) 就不收
        const many = list.filter((r) => Number(r.songs) !== 1), fold = many.length >= 6 && many.length < list.length;
        const main = fold ? many : list, one = fold ? list.filter((r) => Number(r.songs) === 1) : [];
        root.innerHTML = `<section class="ex-panel ex-find"><h2>用一句話找歌</h2>
                <form class="ex-ask-form"><input id="ex-find-in" type="text" maxlength="200" autocomplete="off" placeholder="說說你現在的心情，或想聽什麼樣的歌詞" aria-label="用一句話找歌" value="${esc(lib.ask)}"><button class="ex-btn ex-btn-sm">找</button></form>
                <div class="ex-ask-sug" id="ex-find-sug"></div><div id="ex-find-state" role="status"></div><div id="ex-found" role="log" aria-live="polite"></div></section>
            <div class="ex-lib-head"><h2>歌手</h2><span class="ex-dim">${list.length} 位・${total('songs')} 首有歌詞・已分析 ${total('analyzed')} 首・依播放次數</span>
                <input class="ex-filter" id="ex-filter" type="search" placeholder="找歌手或歌名" aria-label="找歌手或歌名" value="${esc(lib.q)}" spellcheck="false"></div>
            <p class="ex-dim" id="ex-no-match" hidden>沒有符合的歌手或歌名</p><div id="ex-lib-songs"></div>
            <div class="ex-grid">${main.map(card).join('')}</div>
            ${one.length ? `<details class="ex-one"${lib.oneOpen ? ' open' : ''}><summary>只有一首歌的歌手 <span class="ex-dim">${one.length} 位</span></summary><div class="ex-grid">${one.map(card).join('')}</div></details>` : ''}`;
        const det = root.querySelector('.ex-one');
        if (det) det.addEventListener('toggle', () => { if (!norm(lib.q)) lib.oneOpen = det.open; });   // 篩選時自動打開的不算
        let songList = null;   // 第一次打字才抓;抓不到就只篩歌手
        const filter = () => {
            lib.q = document.getElementById('ex-filter').value;
            const q = norm(lib.q);
            let n = 0;
            root.querySelectorAll('.ex-card').forEach((c) => { c.hidden = !!q && !c.dataset.name.includes(q); if (!c.hidden) n++; });
            if (det) {
                const hit = !!det.querySelector('.ex-card:not([hidden])');
                det.hidden = !hit;
                det.open = q ? hit : lib.oneOpen;
            }
            if (q && !songList) {
                songList = [];
                api('/api/songs').then((r) => { songList = r.filter((s) => !s.noLyrics).map((s) => ({ ...s, key: norm(s.title) })); if (my === seq) filter(); }).catch(() => { songList = null; });
            }
            const hits = q ? (songList || []).filter((s) => s.key.includes(q)) : [];
            document.getElementById('ex-lib-songs').innerHTML = hits.length ? `<h3 class="ex-lib-h">歌名 <span class="ex-dim ex-small">${hits.length > 20 ? `${hits.length} 首，先列前 20 首` : `${hits.length} 首`}</span></h3><div class="ex-lib-hits">${
                hits.slice(0, 20).map((s) => `<a href="${songHref(s.artist, s.title)}"><b${jaAttr(s.title)}>${esc(s.title)}</b> <span class="ex-dim"${jaAttr(s.artist)}>${esc(s.artist)}</span></a>`).join('')}</div>` : '';
            document.getElementById('ex-no-match').hidden = n + hits.length > 0;
        };
        document.getElementById('ex-filter').addEventListener('input', filter);
        filter();
        setupFind(my, st);
        if (scroller) scroller.scrollTop = lib.top;
        // 頭像一位一位補:server 已查過的立刻回,沒查過的在 server 端排隊 (iTunes 限流),所以這裡依序等、不並行
        for (const c of root.querySelectorAll('.ex-card')) {
            let r;
            try { r = await api(`/api/explore/artist-image?name=${enc(c.dataset.artist)}`); } catch (e) { r = {}; }
            if (my !== seq) return;
            setAvatar(c.querySelector('.ex-avatar'), r.image);
        }
    }

    // ---- 用一句話找歌 ----
    // AI 要先把每首歌詞看過一遍 (server 在背景跑,離開頁面照跑),之後找歌只要一次請求
    // 進度與結果放在 lib:找到一半離開再回來,新的畫面 (lib.paint) 接著畫
    function setupFind(my, st) {
        const $ = (id) => document.getElementById(id);
        const box = $('ex-find-in'), btn = root.querySelector('.ex-find form button');
        let timer = null;
        const results = () => {
            const f = lib.found, play = !!(SP && SP.status().loggedIn);
            $('ex-found').innerHTML = lib.busy ? '<p class="ex-dim"><i class="fa-solid fa-spinner fa-spin" aria-hidden="true"></i> AI 正在翻你的歌庫…</p>'
                : !f ? '' : `${f.error ? `<p class="ex-ask-err">${esc(f.error)}</p>` : f.note ? `<p class="ex-dim">${esc(f.note)}</p>` : f.picks.length ? '' : '<p class="ex-dim">歌庫裡沒有符合的歌，換個說法試試</p>'}${
                    f.picks.map((p, i) => `<div class="ex-found"><a href="${songHref(p.artist, p.title)}"><span><b${jaAttr(p.title)}>${esc(p.title)}</b> <span class="ex-dim"${jaAttr(p.artist)}>${esc(p.artist)}</span></span><span>${esc(p.why)}</span></a>${
                        play ? `<button type="button" class="ex-play" data-play="${i}" title="用 Spotify 播放（會換掉現在的播放佇列）" aria-label="播放 ${esc(p.title)}"><i class="fa-solid fa-play" aria-hidden="true"></i></button>` : ''}</div>`).join('')}${
                    f.picks.length ? '<button type="button" class="ex-btn ex-btn-ghost ex-btn-sm ex-again" data-find="more">換一批</button>' : ''}`;
        };
        const paint = () => {
            if (!st) {
                box.disabled = btn.disabled = true;
                $('ex-find-state').innerHTML = '<p class="ex-dim">暫時讀不到歌庫狀態 <button class="ex-link-btn" data-find="reload">重試</button></p>';
                return results();
            }
            const left = st.songs - st.tagged, ok = st.tagged > 0 && st.hasKey;
            box.disabled = !ok;
            btn.disabled = !ok || lib.busy;
            $('ex-find-sug').innerHTML = ok && !lib.busy && !lib.found ? ['失戀但不想太沉重', '適合深夜一個人走路', '想被鼓勵，但不要喊口號'].map((t) => `<button type="button">${t}</button>`).join('') : '';
            const times = Math.ceil(left / st.batch);
            const local = st.local ? '<p class="ex-dim">本機模型可能讀不完整份歌庫，找出來的不一定準。</p>' : '';
            $('ex-find-state').innerHTML = !st.hasKey ? `<button class="ex-btn" data-find="setup">${SETUP_BTN}</button>`
                : st.running ? `<p class="ex-dim">AI 正在看你的歌庫：${st.tagged} / ${st.songs} 首${st.tagged ? '，可以先找看過的' : ''}。離開這一頁也會繼續。 <button class="ex-link-btn" data-find="stop">停止</button></p>`
                    : `${st.error ? `<p class="ex-ask-err">停下來了：${esc(st.error)}</p>` : ''}${!left ? '' : st.tagged
                        ? `<p class="ex-dim">還有 ${left} 首 AI 沒看過，找不到它們。 <button class="ex-link-btn" data-find="start">繼續看（約 ${times} 次 AI 請求）</button></p>`
                        : `<p class="ex-dim">AI 要先看過歌庫裡每首歌的歌詞，才知道哪首適合你。${st.songs} 首約用 ${times} 次 AI 請求，只要做一次，可以隨時停下來。</p><button class="ex-btn" data-find="start"><i class="fa-solid fa-wand-magic-sparkles" aria-hidden="true"></i> 讓 AI 看過歌庫</button>`}${local}`;
            results();
        };
        const poll = () => { clearTimeout(timer); if (st && st.running) timer = setTimeout(() => { if (my === seq) load(); }, 2000); };   // 只留一個計時器
        const load = async (opt) => {
            let r = null;
            try { r = await api('/api/explore/tags', opt); } catch (e) { if (my === seq && opt) showToast(e.message, 'fa-solid fa-triangle-exclamation', 5000); }
            if (my !== seq) return;
            if (r) st = r;
            paint();   // 失敗也要重畫,按鈕才會恢復
            poll();
        };
        // more = 換一批:同一句話,推薦過的不再出現
        const find = async (text, more = false) => {
            const query = String(text || '').trim(), old = more && lib.found;
            if (!query || lib.busy || btn.disabled) return;
            const seen = old ? old.seen : [];
            if (!more) box.value = lib.ask = query;
            lib.busy = true; lib.found = null; paint();
            try {
                const f = await api('/api/explore/find', JSON_POST({ query, exclude: seen }));
                lib.found = { ...f, query, seen: [...seen, ...f.picks.map((p) => ({ artist: p.artist, title: p.title }))] };
            } catch (e) {
                lib.found = { picks: [], seen: [], ...(old || {}), query, error: e.message };
                if (my === seq && needsSetup(e.code)) window.openAiSettings();
            }
            lib.busy = false;
            if (lib.paint) lib.paint();
        };
        box.addEventListener('input', () => { lib.ask = box.value; });
        root.querySelector('.ex-find').addEventListener('click', (e) => {
            const s = e.target.closest('#ex-find-sug button'), b = e.target.closest('[data-find]'), p = e.target.closest('[data-play]');
            if (s) return find(s.textContent);
            if (p) return playSong(lib.found.picks[p.dataset.play], p);
            if (!b) return;
            const act = b.dataset.find;
            if (act === 'setup') return window.openAiSettings();
            if (act === 'more') return find(lib.found.query, true);
            b.disabled = true;
            load(act === 'reload' ? undefined : JSON_POST(act === 'stop' ? { stop: true } : {}));
        });
        root.querySelector('.ex-find form').addEventListener('submit', (e) => { e.preventDefault(); find(box.value); });
        onAiReady = () => load();
        lib.paint = paint;
        paint();
        poll();
        // 之後新增的幾首自動補看 (最多一批 = 1 次請求);多的留給使用者自己按
        if (st && st.hasKey && st.tagged && !st.running && !st.error && st.songs > st.tagged && st.songs - st.tagged <= st.batch) load(JSON_POST({ auto: true }));
    }
    if (SP) SP.onStatus(() => { if (lib.paint) lib.paint(); });   // 登入狀態晚一步才問到:補上播放鈕

    // 用 Spotify 播一首。歌庫存的是日文原名,Spotify 的歌手名跟著語言走,所以預設語言對不上再用日文問一次
    async function playSong(p, btn) {
        btn.disabled = true;
        try {
            const path = enc('/search?' + new URLSearchParams({ q: `${baseTitle(p.title)} ${p.artist}`, type: 'track', limit: '10' }));
            let hit = null;
            for (const ja of ['', '&ja=1']) {
                const r = await SP.call('GET', `/api/spotify/get?path=${path}${ja}`);
                hit = pickSpotifyTrack(r.tracks && r.tracks.items, { title: p.title }, [p.artist]);
                if (hit) break;
            }
            if (!hit) showToast(`Spotify 上找不到「${p.title}」`, 'fa-solid fa-circle-info', 4000);
            else if (await SP.play('', hit.uri)) showToast(`開始播放「${p.title}」`, 'fa-solid fa-circle-check', 2000);
        } catch (e) { showToast(e.message, 'fa-solid fa-triangle-exclamation', 4000); }
        btn.disabled = false;
    }

    // 拿得到圖就換掉首字;載入失敗就留著首字
    function setAvatar(av, url) {
        if (!av || !url) return;
        const img = new Image();
        img.onload = () => { av.textContent = ''; av.appendChild(img); av.classList.add('has-img'); };
        img.alt = '';
        img.src = url;
    }

    // ---- 樂團頁 ----
    async function showArtist(name, batchNote = '') {
        const my = ++seq;
        // 同一頁重畫 (分析完更新):舊畫面留到資料回來,停在原本的位置
        const again = name === art.name && !!root.querySelector('.ex-artist-grid');
        if (again) { if (scroller) art.top = scroller.scrollTop; } else loading();
        let a;
        try { a = await api(`/api/explore/artist?name=${enc(name)}`); } catch (e) { if (my === seq) failPage(e); return; }
        if (my !== seq) return;
        const total = a.analyzed.length + a.pending.length;
        if (art.name !== a.artist) art = { name: a.artist, q: '', byTitle: false, top: 0 };
        const counts = Object.entries(a.emotions || {}).sort((x, y) => y[1] - x[1]);
        const sum = counts.reduce((n, [, c]) => n + c, 0);
        const max = counts.length ? counts[0][1] : 1;
        const top = counts.length ? R.emotionColor(counts[0][0]) : '#3a3a3a';
        const hbars = counts.length
            ? counts.map(([e, c]) => `<div class="ex-hbar"><span>${esc(e)}</span><i style="width:${Math.round(c / max * 100)}%;background:${R.emotionColor(e)}"></i><em>${Math.round(c / sum * 100)}%</em></div>`).join('')
            : '<p class="ex-dim">分析幾首歌之後，這裡會顯示情緒分布</p>';
        // 合作曲 (s.artist) 存在主歌手底下,歌名後面註明是誰的歌
        const nameOf = (s) => esc(s.title) + (s.artist ? ` <span class="ex-dim ex-small">${esc(s.artist)}</span>` : '');
        const plays = (s) => `<span class="ex-dim ex-plays" title="播放 ${Number(s.plays) || 0} 次">${Number(s.plays) || 0}<span class="sr-only"> 次播放</span></span>`;
        const full = (s) => esc(s.title + (s.artist ? ` - ${s.artist}` : ''));
        const row = (s, i) => `<a class="ex-row" title="${full(s)}" href="${songHref(s.artist || a.artist, s.title)}"><span class="ex-n">${i + 1}</span><span class="ex-t"${jaAttr(s.title)}>${nameOf(s)}</span>${(s.emotions || []).slice(0, 2).map(tag).join('')}${plays(s)}</a>`;
        const pend = (s, i) => `<div class="ex-row ex-pending"><span class="ex-n"></span><a class="ex-t" title="${full(s)}" href="${songHref(s.artist || a.artist, s.title)}"${jaAttr(s.title)}>${nameOf(s)}</a><span class="ex-row-err" data-err="${i}"></span>${plays(s)}<button class="ex-btn ex-btn-ghost ex-btn-sm" data-i="${i}" aria-label="分析 ${esc(s.title)}">分析</button></div>`;
        const inside = again && root.contains(document.activeElement);
        root.innerHTML = `
            <div class="ex-artist-grid">
                <div class="ex-col">
                    <div class="ex-panel" id="ex-a-info">
                        <div class="ex-a-head">${BACK}<div class="ex-avatar ex-avatar-lg" id="ex-a-avatar" style="--c:${top}"${jaAttr(a.artist)}>${esc([...String(a.artist)][0] || '?')}</div>
                        <div><h2${jaAttr(a.artist)}>${esc(a.artist)}</h2><div id="ex-a-meta"></div></div></div>
                        <div id="ex-a-bio"><p class="ex-dim">載入中…</p></div>
                    </div>
                    <div class="ex-panel"><h2>情緒分布 <span class="ex-dim ex-small">(已分析 ${a.analyzed.filter((s) => !s.outdated).length} / ${total} 首${a.analyzed.some((s) => s.outdated) ? `・另有 ${a.analyzed.filter((s) => s.outdated).length} 首舊版不計入` : ''})</span></h2>${hbars}</div>
                    <div class="ex-panel"><h2>你和 ${esc(a.artist)}</h2><p>${a.plays ? `總播放 <b>${a.plays}</b> 次${a.topSong ? `・最常聽：${esc(a.topSong)}` : ''}${a.firstPlayed ? `・第一次聽：${esc(fmtDate(a.firstPlayed, true))}` : ''}` : '<span class="ex-dim">還沒有播放紀錄</span>'}</p></div>
                    <div class="ex-panel" id="ex-essay" hidden></div>
                </div>
                <div class="ex-panel ex-songs">
                    ${total >= 8 ? `<div class="ex-song-tools"><input class="ex-filter" id="ex-song-filter" type="search" placeholder="找歌名" aria-label="找歌名" value="${esc(art.q)}" spellcheck="false">
                        <button class="ex-btn ex-btn-ghost ex-btn-sm" id="ex-song-sort"></button></div><p class="ex-dim" id="ex-song-none" hidden>沒有符合的歌</p>` : ''}
                    ${a.analyzed.length ? `<h2>已分析的歌 <span class="ex-dim ex-small">${a.analyzed.length} 首</span></h2><div class="ex-list">${a.analyzed.map(row).join('')}</div>` : ''}
                    ${a.pending.length ? `<h2 class="${a.analyzed.length ? 'ex-h-gap ' : ''}ex-h-row">還沒分析 <span class="ex-dim ex-small">${a.pending.length} 首</span>
                        <button class="ex-btn ex-btn-ghost ex-btn-sm" id="ex-batch"></button></h2>` : ''}
                    <p class="ex-dim ex-small ex-batch-msg" id="ex-batch-msg" role="status">${esc(batchNote)}</p>
                    <div class="ex-list">${a.pending.map(pend).join('')}</div>
                    ${total ? '' : '<p class="ex-dim">歌詞庫裡沒有這位歌手的歌</p>'}
                </div>
            </div>`;
        setupSongTools();
        if (inside) root.focus({ preventScroll: true });
        const top0 = art.top;
        if (scroller) scroller.scrollTop = top0;
        const at0 = scroller && scroller.scrollTop;
        // 介紹與剖析晚一步才有高度:都到了再補一次,這段期間自己捲動過的就不要搶
        Promise.all([loadEssay(a.artist, my, a.hasKey !== false), loadArtistInfo(a.artist, my)])
            .then(() => { if (my === seq && scroller && top0 && Math.abs(scroller.scrollTop - at0) < 2) scroller.scrollTop = top0; });
        // 一次只跑一首:有一首在跑時其他的「分析」都不能按 (server 端並行會撞每分鐘限額)
        const batchBtn = document.getElementById('ex-batch'), batchMsg = document.getElementById('ex-batch-msg');
        let batching = false, running = false, ready = a.hasKey !== false;
        const paintButtons = () => {
            root.querySelectorAll('.ex-pending button').forEach((b) => { b.disabled = running || batching; });
            if (!batchBtn) return;
            batchBtn.disabled = running && !batching;
            if (!batching) batchBtn.innerHTML = ready ? '全部分析' : SETUP_BTN;
        };
        paintButtons();
        onAiReady = (r) => { ready = r; paintButtons(); loadEssay(a.artist, my, r); };
        // 分析一首:成功回 true;丟出的錯誤由呼叫端決定要不要停
        const analyzeOne = async (i) => {
            const b = root.querySelector(`.ex-pending button[data-i="${i}"]`), err = root.querySelector(`[data-err="${i}"]`);
            running = true;
            paintButtons();
            err.textContent = '';
            const stop = startProgress(b, err);
            try {
                await api('/api/explore/analyze', JSON_POST({ artist: a.pending[i].artist || a.artist, title: a.pending[i].title }));
                stop();
                a.pending[i].done = true;
                b.outerHTML = `<a class="ex-btn ex-btn-ghost ex-btn-sm" href="${songHref(a.pending[i].artist || a.artist, a.pending[i].title)}">看分析</a>`;
                return true;
            } catch (e) {
                stop();
                b.textContent = '分析';
                if (e.code !== 'no_key') err.textContent = e.message;
                if (my === seq && needsSetup(e.code)) window.openAiSettings();
                throw e;
            } finally {
                running = false;
                if (my === seq) paintButtons();
            }
        };
        root.querySelectorAll('.ex-pending button').forEach((b) => b.addEventListener('click', async () => {
            try { await analyzeOne(b.dataset.i); } catch (e) { return; /* 已顯示在那一列 */ }
            if (my === seq) showArtist(a.artist, `分析好「${a.pending[b.dataset.i].title}」`);   // 移到「已分析」、情緒分布跟著更新
        }));
        // 全部分析:一首一首來 (並行會撞服務商的每分鐘限額)。額度/Key 的錯誤整批停,其他錯誤跳過那首繼續。
        // 再按一次 = 停止;離開這一頁也會停 (seq 變了)。跑完重畫,情緒分布才會更新
        if (batchBtn) batchBtn.addEventListener('click', async () => {
            if (!ready) return window.openAiSettings();
            if (batching) { batching = false; batchBtn.textContent = '停止中…'; batchBtn.disabled = true; return; }
            const todo = a.pending.map((s, i) => i).filter((i) => !a.pending[i].done)
                .filter((i) => !root.querySelector(`.ex-pending button[data-i="${i}"]`).closest('.ex-row').hidden);   // 篩選過就只做看得到的
            if (!todo.length) return showToast('篩選出來的歌都分析過了', 'fa-solid fa-circle-info', 3000);
            if (!(await confirmDialog(`要分析${norm(art.q) ? '篩選出來的' : ''} ${todo.length} 首歌嗎？\n\n每首最多用掉約 6 次 AI 請求，一首接一首跑。\n離開這一頁就會停下來，已經分析好的會留著。`, { okText: '開始' }))) return;
            if (my !== seq || running) return;
            batching = true;
            paintButtons();
            batchBtn.textContent = '停止';
            let done = 0, failed = 0, note = '';
            for (const i of todo) {
                if (!batching || my !== seq) break;
                // 一首歌 ≈ 6 次 AI 請求 (解析、翻譯、兩段摘要、搜尋、整理解讀);首與首之間空 5 秒,免費額度每分鐘的上限才撞不到
                if (done + failed) await new Promise((r) => setTimeout(r, 5000));
                if (!batching || my !== seq) break;
                batchMsg.textContent = `分析中 ${done + failed + 1} / ${todo.length}…`;
                try { await analyzeOne(i); done++; } catch (e) {
                    failed++;
                    if (needsSetup(e.code) || ['quota', 'busy', 'unreachable', 'app'].includes(e.code)) { note = `停下來了：${e.message}`; break; }
                }
            }
            if (my !== seq) return;
            batching = false;
            const sum = `分析好 ${done} 首${failed ? `、失敗 ${failed} 首` : ''}`;
            note = note ? `${note}（${sum}）` : sum;
            if (done) return showArtist(a.artist, note);   // 重畫才會更新情緒分布;訊息帶過去,不然一閃就不見
            batchMsg.textContent = note;
            paintButtons();
        });
        // 頭像:專輯封面 (iTunes),拿不到就留著首字
        api(`/api/explore/artist-image?name=${enc(a.artist)}`).then((r) => {
            if (my === seq) setAvatar(document.getElementById('ex-a-avatar'), r.image);
        }).catch(() => {});
    }

    // ---- 創作剖析 ----
    // 把這位歌手最常聽的十幾首放在一起讀。歌太少看不出習慣,整塊不出現
    async function loadEssay(name, my, ready) {
        const el = document.getElementById('ex-essay');
        let d, busy = 0, error = '';   // busy = 開始的時間
        try { d = await api(`/api/explore/artist-essay?name=${enc(name)}`); } catch (e) { return; }
        if (my !== seq || d.songs < d.min) return;
        const paint = () => {
            const s = d.essay, n = Math.min(d.songs, d.max);
            const btn = busy ? '<button class="ex-btn" disabled id="ex-es-busy"></button><p class="ex-dim ex-small" id="ex-es-slow"></p>'
                : !ready ? (s ? '' : `<button class="ex-btn" data-essay="setup">${SETUP_BTN}</button>`)
                    : s ? '' : '<button class="ex-btn" data-essay="go"><i class="fa-solid fa-wand-magic-sparkles" aria-hidden="true"></i> 剖析歌詞</button>';
            el.hidden = false;
            el.innerHTML = `<h2 class="ex-h-row">創作剖析 ${s ? `<span class="ex-dim ex-small">${s.newer ? `之後多了 ${s.newer} 首歌` : ''}</span>` : ''}${s && ready && !busy ? '<button class="ex-btn ex-btn-ghost ex-btn-sm" data-essay="go">重新剖析</button>' : ''}</h2>
                ${s ? (s.titles.length ? `<details class="ex-es-read"><summary>AI 讀了你最常聽的 ${Number(s.used)} 首</summary><p${jaAttr(s.titles.join(''))}>${s.titles.map((t) => `<a href="${songHref(name, t)}">${esc(t)}</a>`).join('、')}</p></details>` : `<p class="ex-dim ex-small">AI 讀了你最常聽的 ${Number(s.used)} 首</p>`) + s.points.map((p) => `<section class="ex-es"><div class="ex-es-kind">${esc(p.kind)}</div><h3>${esc(p.title)}</h3><p>${esc(p.text)}</p>${p.cites.map((c) => `<a class="ex-es-cite" href="${songHref(name, c.title)}" data-title="${esc(c.title)}" data-line="${Number(c.line)}"><q${jaAttr(c.quote + c.title)}>${esc(c.quote)}</q><span class="ex-dim"${jaAttr(c.title)}>${esc(c.title)}</span></a>`).join('')}</section>`).join('')
                    : `<p class="ex-dim">讓 AI 把${d.songs > n ? `最常聽的 ${n} 首` : ` ${n} 首`}歌詞放在一起讀，找出常寫的事、反覆出現的意象和寫法習慣。用 1 次 AI 請求。</p>`}
                ${error ? `<p class="ex-ask-err" role="alert">${esc(error)}</p>` : ''}${btn}`;
        };
        const go = async (since = 0) => {
            busy = 1; error = '';
            paint();
            const stop = startProgress(document.getElementById('ex-es-busy'), document.getElementById('ex-es-slow'), 'AI 正在讀歌詞', since);
            try { d = await api('/api/explore/artist-essay', JSON_POST({ name })); } catch (e) {
                error = e.message;
                if (my === seq && needsSetup(e.code)) window.openAiSettings();
            }
            stop();
            busy = 0;
            if (my === seq) paint();
        };
        el.onclick = async (e) => {
            const b = e.target.closest('[data-essay]'), c = e.target.closest('.ex-es-cite');
            if (c) { if (!e.ctrlKey && !e.metaKey && !e.shiftKey) jumpTo = { artist: name, title: c.dataset.title, line: Number(c.dataset.line) }; return; }   // 另開視窗的不算
            if (!b) return;
            if (b.dataset.essay === 'setup') return window.openAiSettings();
            if (d.essay && !(await confirmDialog('要重新剖析嗎？\n\n新的會換掉現在這份，用 1 次 AI 請求。', { okText: '重新剖析' }))) return;
            if (my === seq && !busy) go();
        };
        if (d.busyMs) go(d.busyMs); else paint();   // 離開時還在跑:接上同一次,不會多花請求
    }

    // 歌多的歌手:打字篩歌名、依播放次數或歌名排。只搬動現有的列,分析鈕照樣能用
    function setupSongTools() {
        const box = document.getElementById('ex-song-filter'), sort = document.getElementById('ex-song-sort');
        if (!box) return;
        const lists = [...root.querySelectorAll('.ex-list')].map((el) => ({ el, rows: [...el.children].map((r) => ({ r, name: r.querySelector('.ex-t').textContent })) }));
        const paint = () => {
            const q = norm(art.q);
            let shown = 0;
            for (const { el, rows } of lists) {
                const order = art.byTitle ? [...rows].sort((x, y) => x.name.localeCompare(y.name, 'ja')) : rows;
                order.forEach(({ r, name }) => { el.append(r); r.hidden = !!q && !norm(name).includes(q); if (!r.hidden) shown++; });
            }
            sort.textContent = `排序：${art.byTitle ? '歌名' : '播放次數'}`;
            sort.title = `改依${art.byTitle ? '播放次數' : '歌名'}排`;
            document.getElementById('ex-song-none').hidden = shown > 0;
        };
        box.addEventListener('input', () => { art.q = box.value; paint(); });
        sort.addEventListener('click', () => { art.byTitle = !art.byTitle; paint(); });
        paint();
    }

    async function loadArtistInfo(name, my) {
        let info = null;
        try { info = await api(`/api/explore/info?artist=${enc(name)}`); } catch (e) { /* 當暫時失敗 */ }
        if (my !== seq) return;
        const ai = info && info.artist;
        const meta = document.getElementById('ex-a-meta'), bio = document.getElementById('ex-a-bio');
        if (!ai) {
            bio.innerHTML = RETRY_INFO;
            bio.querySelector('button').addEventListener('click', () => { bio.innerHTML = '<p class="ex-dim">載入中…</p>'; loadArtistInfo(name, my); });
            return;
        }
        meta.innerHTML = [
            [trimRange(ai.years), ai.origin, ai.genre].filter(Boolean).join('・'),
            ai.members && ai.members.length ? `成員：${ai.members.join('、')}` : '',
            ai.label ? `所屬：${ai.label}` : '',
        ].filter(Boolean).map((t) => `<p class="ex-meta"${jaAttr(t)}>${esc(t)}</p>`).join('');
        const works = Array.isArray(ai.works) && ai.works.length ? `<p class="ex-meta" lang="ja">代表作：${esc(ai.works.slice(0, 5).join('、'))}</p>` : '';
        bio.innerHTML = ai.summary
            ? `<div class="ex-ai">${esc(ai.summary)}</div>${works}<div class="ex-src-row">${wikiLink(ai.url)}<span class="ex-dim ex-small">・AI 整理</span></div>`
            : ai.bio || (ai.zh && ai.zh.text) ? `${wikiBlock(ai.bio, ai.zh, ai.url, 200)}${works}`
            : `<p class="ex-dim">找不到背景資料</p>${works}`;
    }

    // 正在播放模式的歌詞區底色跟首頁一樣吃封面主色。播放列的封面 (#album-cover) 每頁都有,換歌時 common.js 換它的 src。
    // 歌曲頁 (從歌庫進來) 不是正在播的那首,用自己的封面 (paintSongBg),這裡不蓋過去
    function paintPlayerBg() {
        const cover = document.getElementById('album-cover');
        if (cover && cover.complete && cover.naturalWidth && !(view && view.mode === 'song')) applyCoverColor(cover);
    }
    const playerCover = document.getElementById('album-cover');
    if (playerCover) playerCover.addEventListener('load', paintPlayerBg);
    paintPlayerBg();

    root.tabIndex = -1;
    window.addEventListener('hashchange', () => {
        // 點的那個連結被換掉了,焦點會掉回整頁最前面:接到新內容上。從側欄或分頁按的不動
        const inside = root.contains(document.activeElement);
        route();
        if (inside) root.focus({ preventScroll: true });
    });
    route();
    requestAnimationFrame(tick);
})();
