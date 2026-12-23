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
    let lastUserScroll = -Infinity;
    let onAiReady = null;             // 歌手頁登記:設定好 AI 服務時更新按鈕
    const lib = { q: '', top: 0 };    // 歌庫的篩選字與捲動位置,從歌手頁返回時還原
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
    const loading = () => { root.innerHTML = '<div class="ex-empty"><i class="fa-solid fa-spinner fa-spin"></i><p>載入中…</p></div>'; };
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
    const clip = (s, n) => { const a = [...String(s || '').trim()]; return a.length > n ? a.slice(0, n).join('') + '…' : a.join(''); };

    // ---- 路由 ----
    function route() {
        const parts = location.hash.replace(/^#\/?/, '').split('/').map((s) => { try { return decodeURIComponent(s); } catch (e) { return s; } });
        const [kind, a, b] = parts;
        if (routeKind === 'library' && scroller) lib.top = scroller.scrollTop;
        onAiReady = null;
        view = null;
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
            view = null;
            root.innerHTML = empty('fa-headphones', '先播一首歌，或到歌庫逛逛', '<a class="ex-btn ex-btn-ghost" href="#/library">打開歌庫</a>');
            return;
        }
        if (media.resolving) {         // iTunes 原名還原中,等歌名定案再抓 (同首頁歌詞的規則)。先換成載入中,不要留著上一首
            if (nowKey !== '…') { nowKey = '…'; seq++; view = null; loading(); }
            return;
        }
        const key = `${media.artist}|||${media.title}`;
        if (key === nowKey) return;
        nowKey = key;
        if (!media.artist) {           // /api/explore/song 要歌手,空字串打下去只會 400
            seq++;
            view = null;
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
                v.data = d;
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
        }
        if (onAiReady) onAiReady(e.detail.ready);
    });

    // ---- 歌曲畫面 (正在播放 / 歌曲頁共用) ----
    const fetchSong = (artist, title) => api(`/api/explore/song?artist=${enc(artist)}&title=${enc(title)}`);
    // searched = 剛才已經去外面找過歌詞了,這次還是沒有就不再找 (不然會無限重抓)
    async function showSong(artist, title, mode, searched = false) {
        const my = ++seq;
        view = null;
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
        view = { my, mode, artist: data.artist, title: data.title, data, offset, idx: -1, busy: false, error: '', sel: null, userSel: false, info: undefined, artistView: undefined };
        const v = view;
        v.searching = !!data.noLyrics && mode === 'now' && !searched;
        renderSong();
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

    // 同一首歌換了內容:重畫但留住捲動位置與選取的句子
    function redraw(v) {
        const at = () => [document.getElementById('ex-lyrics'), document.querySelector('.ex-side')];
        const tops = at().map((el) => (el ? el.scrollTop : 0));
        renderSong();
        at().forEach((el, i) => { if (el) el.scrollTop = tops[i]; });
    }

    function renderSong() {
        const v = view, d = v.data;
        // 分析/展開註解按鈕 (#ex-actions) 放在右欄「整首分析」卡片裡,不放歌詞區頂端:那一條會把歌詞的淡出區往下推。
        // 正在播放模式不畫歌名/歌手:左下角播放列就是同一首。歌曲頁 (從歌庫/排行榜點進來) 通常不是正在播的那首,要留著
        root.innerHTML = `
            <div class="ex-song${v.mode === 'now' ? ' is-now' : ''}" id="ex-song">
                <section class="ex-main">
                    ${d.noLyrics ? '' : `<div class="ex-tools">
                        ${v.mode === 'now' ? `<a class="ex-chip" href="${songHref(d.artist, d.title)}" title="換歌時不會被換掉">留在這首</a>` : ''}
                        ${d.chinese ? '' : `<button class="ex-chip${transOn ? ' on' : ''}" id="ex-trans" aria-pressed="${transOn}" title="每句下面顯示中文">中文翻譯</button>`}
                        <button class="ex-chip" id="ex-reanalyze" hidden></button></div>`}
                    ${v.mode === 'song' ? `<div class="ex-bar"><img class="ex-cover" id="ex-cover" alt="" hidden><div class="ex-title"><h2${jaAttr(d.title)}>${esc(d.title)}</h2><a class="ex-artist-link" href="${artistHref(d.artist)}"${jaAttr(d.artist)}>${esc(d.artist)}</a></div></div>` : ''}
                    <div class="ex-head" id="ex-head"></div>
                    <div class="ex-scroll" id="ex-lyrics"></div>
                </section>
                <aside class="ex-side">
                    <div class="ex-panel ex-notecard" id="ex-p-note" hidden></div>
                    <div class="ex-panel"><div id="ex-p-analysis"></div><div class="ex-actions ex-actions-side" id="ex-actions"></div></div>
                    <div class="ex-panel" id="ex-p-bg"></div>
                    <div class="ex-panel" id="ex-p-web" hidden></div>
                    <div class="ex-panel" id="ex-p-artist"></div>
                    <div class="ex-panel" id="ex-p-stats"></div>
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
        // 使用者 3 秒內自己捲過就不自動捲。只認手勢 —— scroll 事件分不出是誰捲的 (含我們自己的平滑捲動)
        ['wheel', 'touchmove', 'pointerdown', 'keydown'].forEach((ev) => pane.addEventListener(ev, () => { lastUserScroll = performance.now(); }, { passive: true }));
        // Genius 式:點一句,右欄的註解卡換成那一句 (再點一次收起)
        const pick = (e) => {
            const line = e.target.closest('.ex-line');
            if (!line || !usable(v)) return;
            const i = Number(line.dataset.i);
            if (v.sel === i) { v.sel = null; v.userSel = false; renderNote(); markSeg(-1); } else selectLine(i, false);
        };
        pane.addEventListener('click', pick);
        pane.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { if (e.target.closest('.ex-line')) e.preventDefault(); pick(e); } });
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
        renderActions();
        renderAnalysisPanel();
        renderStatsPanel();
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

    function selectLine(i, scroll) {
        const v = view;
        v.sel = i;
        v.userSel = true;
        renderNote();
        // 註解卡在右欄最上面:右欄捲到下面時點了歌詞看不到它,捲回頂端 (播放中自動跟隨不走這裡,不搶使用者的捲動)
        const side = document.querySelector('.ex-side');
        if (side && side.scrollTop > 0) side.scrollTo({ top: 0, behavior: smoothScroll() });
        const el = v.lineEls && v.lineEls[i], pane = document.getElementById('ex-lyrics');
        if (scroll && el && pane) {
            lastUserScroll = performance.now();
            pane.scrollTo({ top: el.offsetTop - pane.clientHeight / 2 + el.offsetHeight / 2, behavior: smoothScroll() });
        }
        markSeg(i);
    }

    // 右欄最上面的註解卡:引用那一句 + 它所在段落在講什麼 + 這句的註解
    function renderNote() {
        const v = view, el = document.getElementById('ex-p-note');
        if (!el) return;
        const i = v.sel;
        (v.lineEls || []).forEach((x, k) => x.classList.toggle('sel', k === i));
        if (!usable(v)) { el.hidden = true; return; }
        if (i == null || !v.data.lines[i]) {
            const n = Object.keys(v.data.analysis.lineNotes || {}).length;
            el.hidden = false;
            el.classList.add('idle');
            el.style.removeProperty('--c');
            el.innerHTML = `<p class="ex-nc-hint"><i class="fa-regular fa-hand-pointer"></i>點一句<span class="ex-hl">有虛線</span>的歌詞，這裡會顯示它的註解${n ? `・共 ${n} 句` : ''}</p>`;
            return;
        }
        el.classList.remove('idle');
        const a = v.data.analysis, l = v.data.lines[i];
        const secs = a.sections || [];
        const s = secs.find((x) => i >= x.start && i <= x.end);
        const src = s && s.repeatOf != null ? secs[s.repeatOf] || s : s;
        const note = (a.lineNotes || {})[i];
        const lang = v.data.chinese ? '' : ' lang="ja"';
        // 重複的句子:指出第一次出現的位置 (只有幾句重複、不成段的時候,這是唯一的提示)
        const key = String(l.text || '').trim();
        const first = key ? v.data.lines.findIndex((x) => String(x.text || '').trim() === key) : -1;
        const tr = (a.translations || {})[i] != null ? a.translations[i] : l.trans;
        el.hidden = false;
        if (s && s.emotion) el.style.setProperty('--c', R.emotionColor(s.emotion)); else el.style.removeProperty('--c');
        el.innerHTML = `<button class="ex-x" title="關閉" aria-label="關閉註解"><i class="fa-solid fa-xmark"></i></button>`
            + (s ? `<div class="ex-nc-sec">${esc(src.label || s.label)}${R.moodText(s) ? `・<b>${esc(R.moodText(s))}</b>` : ''}${s.intensity ? ` <span class="ex-nc-lv">強度 ${s.intensity}/5</span>` : ''}</div>` : '')
            + `<blockquote class="ex-nc-q"${v.data.chinese ? '' : ' lang="ja"'}><mark>${l.html}</mark>${tr ? `<span>${esc(tr)}</span>` : ''}</blockquote>`
            + R.noteHtml(note, lang)
            + (src && src.note ? `<p class="ex-nc-ctx"><b>這段在講</b>${esc(src.note)}</p>` : '')
            + R.evidenceHtml(s, lang)
            + (first >= 0 && first < i ? `<p class="ex-nc-ctx"><a href="#" class="ex-first">這句第一次出現在第 ${first + 1} 句</a></p>` : '')
            + (!note && !(src && src.note) && !(first >= 0 && first < i) ? '<p class="ex-dim">這句沒有註解</p>' : '');
        el.querySelector('.ex-x').addEventListener('click', () => { v.sel = null; v.userSel = false; renderNote(); markSeg(-1); });
        // 跳過去之後這張卡整個重畫,按鈕不見了:焦點留在卡片上,不然會掉回整頁最前面
        el.querySelectorAll('[data-line]').forEach((b) => b.addEventListener('click', () => { selectLine(Number(b.dataset.line), true); el.tabIndex = -1; el.focus({ preventScroll: true }); }));
        const fl = el.querySelector('.ex-first');
        if (fl) fl.addEventListener('click', (e) => { e.preventDefault(); selectLine(first, true); });
    }

    // 分析是一支長請求,伺服器給不出真正的進度:依經過時間估,往 90% 逼近 (約 20 秒過半),做完才跳 100%
    const progressAt = (t) => `${(90 * (1 - Math.exp(-t / 28))).toFixed(1)}%`;
    // 歌庫列的「分析」鈕:同一套進度條,回傳停止函式
    function startProgress(btn, note) {
        const t0 = Date.now();
        btn.classList.add('busy');
        const tick = () => {
            const t = (Date.now() - t0) / 1000;
            btn.style.setProperty('--p', progressAt(t));
            btn.textContent = `分析中 ${Math.floor(t)} 秒`;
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
            rb.onclick = () => analyze();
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
            v.data = data;
            v.busy = false;
            v.info = undefined;          // 分析時順便產了背景/樂團摘要,重抓一次 (都在 DB 裡)
            v.artistView = undefined;
            renderSong();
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

    function renderStatsPanel() {
        const s = view.data.stats || {};
        const body = s.plays ? `播放 <b>${s.plays}</b> 次${s.firstPlayed ? `・首次 ${esc(fmtDate(s.firstPlayed))}` : ''}` : '<span class="ex-dim">還沒有播放紀錄</span>';
        setPanel('ex-p-stats', `<h2>你的數據</h2><p>${body}</p>`);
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
            const tie = Array.isArray(s.tieins) && s.tieins.length ? `<p class="ex-meta" lang="ja">タイアップ:${esc(s.tieins[0])}</p>` : '';
            const text = s.summary ? `<p class="ex-ai">${esc(s.summary)}</p>` : wikiBlock(s.background, s.zh, s.url, 200);
            body = text
                ? `${text}${meta.length ? `<p class="ex-meta"${jaAttr(meta.join(''))}>${esc(meta.join('・'))}</p>` : ''}${tie}${s.summary ? wikiLink(s.url) : ''}`
                : '<p class="ex-dim">找不到背景資料</p>';
        }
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
        el.hidden = !r && !view.webAsked;
        if (!r) { if (!el.hidden) el.innerHTML = '<h2>網路上的解讀</h2><p class="ex-dim">這次沒有搜到解讀文章</p>'; return; }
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

    // 情緒分布條:各情緒的歌數 (同一首可算多個),依 EMOTIONS 順序排色
    function emotionBar(emotions) {
        const total = Object.values(emotions || {}).reduce((n, c) => n + c, 0);
        if (!total) return '';
        return '<div class="ex-ebar">' + R.EMOTION_ORDER.filter((e) => emotions[e])
            .map((e) => `<i style="flex:${emotions[e]};background:${R.emotionColor(e)}" title="${esc(e)} ${Math.round(emotions[e] / total * 100)}%"></i>`).join('') + '</div>';
    }

    const emotionLegend = (emotions) => '<div class="ex-band-legend">' + R.EMOTION_ORDER.filter((e) => emotions[e])
        .map((e) => `<span style="--c:${R.emotionColor(e)}">${esc(e)} ${emotions[e]}</span>`).join('') + '</div>';

    function renderArtistPanel() {
        const v = view, d = v.data;
        const ai = v.info && v.info.artist;
        const sub = ai ? [trimRange(ai.years), ai.genre].filter(Boolean).join('・') : '';
        const members = ai && Array.isArray(ai.members) && ai.members.length ? ai.members.slice(0, 6).join(' / ') : '';
        const av = v.artistView;
        const count = av ? `<a class="ex-more" href="${artistHref(d.artist)}">庫裡已分析 ${av.analyzed.length} 首 ›</a>` : '';
        setPanel('ex-p-artist', `<h2><a href="${artistHref(d.artist)}">${esc(d.artist)}</a></h2>`
            + (sub ? `<p class="ex-meta">${esc(sub)}</p>` : '')
            + (members ? `<p class="ex-meta">成員：${esc(members)}</p>` : '')
            + (av && emotionBar(av.emotions) ? `<p class="ex-meta">這位歌手已分析的歌，情緒分布：</p>${emotionBar(av.emotions)}${emotionLegend(av.emotions)}` : '') + count);
    }

    // 跟著播放走:正在播放模式,或歌曲頁剛好就是正在播的那首。沒有時間軸的歌詞跟不了
    const following = (v) => v.data.lines[0].ms != null && (v.mode === 'now' || (!media.resolving && sameSong(v, media)));
    // requestAnimationFrame 放第一行:中途丟例外也不會停掉之後的每一幀
    function tick() {
        requestAnimationFrame(tick);
        const v = view;
        if (!v || !v.lineEls || !v.lineEls.length) return;
        const f = following(v);
        if (f !== v.following) {
            const was = v.following;
            v.following = f;
            document.getElementById('ex-song').classList.toggle('follow', f);
            if (was) {   // 換到別首了:回到整首都是白字
                v.idx = -1;
                v.lineEls.forEach((el) => el.classList.remove('on', 'done'));
                if (!v.userSel) { v.sel = null; markSeg(-1); renderNote(); }
            }
        }
        if (!f) return;
        const pos = clock.base + (clock.playing ? (performance.now() - clock.at) / 1000 : 0);
        const t = (pos - v.offset) * 1000;
        const lines = v.data.lines;
        let i = v.idx;
        if (i >= lines.length || (i >= 0 && lines[i].ms > t)) i = -1;   // 倒退 (seek) 就從頭找
        while (i + 1 < lines.length && lines[i + 1].ms <= t) i++;
        if (i === v.idx) return;
        v.idx = i;
        v.lineEls.forEach((el, k) => { el.classList.toggle('on', k === i); el.classList.toggle('done', k < i); });
        markSeg(i);
        // 正在播放:使用者沒有自己點選時,註解卡跟著唱到的那句走
        if (!v.userSel && usable(v)) { v.sel = i >= 0 ? i : null; renderNote(); }
        const el = v.lineEls[i];
        const pane = document.getElementById('ex-lyrics');
        // 回到第一句之前 (按上一首 = 從頭播) 沒有行可以置中,直接捲回最上面
        if (pane && performance.now() - lastUserScroll > 3000) {
            pane.scrollTo({ top: el ? el.offsetTop - pane.clientHeight / 2 + el.offsetHeight / 2 : 0, behavior: v.placed ? smoothScroll() : 'auto' });
            v.placed = true;
        }
    }

    // ---- 歌庫 ----
    async function showLibrary() {
        const my = ++seq;
        loading();
        let list;
        try { list = await api('/api/explore/artists'); } catch (e) { if (my === seq) failPage(e); return; }
        if (my !== seq) return;
        if (!list.length) {
            root.innerHTML = empty('fa-compact-disc', '歌詞庫還是空的。播幾首歌，歌詞抓到之後就會出現在這裡', '<a class="ex-btn ex-btn-ghost" href="#/now">回到正在播放</a>');
            return;
        }
        const songs = list.reduce((n, r) => n + (Number(r.songs) || 0), 0);
        const analyzed = list.reduce((n, r) => n + (Number(r.analyzed) || 0), 0);
        root.innerHTML = `<div class="ex-lib-head"><h2>樂團</h2><span class="ex-dim">${list.length} 位・${songs} 首有歌詞・已分析 ${analyzed} 首・依播放次數</span>
                <input class="ex-filter" id="ex-filter" type="search" placeholder="篩選歌手" aria-label="篩選歌手" value="${esc(lib.q)}" spellcheck="false"></div>
            <p class="ex-dim" id="ex-no-match" hidden>沒有符合的歌手</p>
            <div class="ex-grid">${list.map((r) => `
            <a class="ex-card" href="${artistHref(r.artist)}" data-name="${esc(String(r.artist).toLowerCase())}" data-artist="${esc(r.artist)}">
                <div class="ex-avatar"${jaAttr(r.artist)}>${esc([...String(r.artist)][0] || '?')}</div>
                <div class="ex-card-name"${jaAttr(r.artist)}>${esc(r.artist)}</div>
                <div class="ex-dim">${Number(r.songs) || 0} 首${r.analyzed ? `・已分析 ${r.analyzed}` : ''}</div>
            </a>`).join('')}</div>`;
        const filter = () => {
            lib.q = document.getElementById('ex-filter').value;
            const q = lib.q.trim().toLowerCase();
            let n = 0;
            root.querySelectorAll('.ex-card').forEach((c) => { c.hidden = !!q && !c.dataset.name.includes(q); if (!c.hidden) n++; });
            document.getElementById('ex-no-match').hidden = n > 0;
        };
        document.getElementById('ex-filter').addEventListener('input', filter);
        filter();
        if (scroller) scroller.scrollTop = lib.top;
        // 頭像一位一位補:server 已查過的立刻回,沒查過的在 server 端排隊 (iTunes 限流),所以這裡依序等、不並行
        for (const c of root.querySelectorAll('.ex-card')) {
            let r;
            try { r = await api(`/api/explore/artist-image?name=${enc(c.dataset.artist)}`); } catch (e) { r = {}; }
            if (my !== seq) return;
            setAvatar(c.querySelector('.ex-avatar'), r.image);
        }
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
        loading();
        let a;
        try { a = await api(`/api/explore/artist?name=${enc(name)}`); } catch (e) { if (my === seq) failPage(e); return; }
        if (my !== seq) return;
        const total = a.analyzed.length + a.pending.length;
        const counts = Object.entries(a.emotions || {}).sort((x, y) => y[1] - x[1]);
        const sum = counts.reduce((n, [, c]) => n + c, 0);
        const max = counts.length ? counts[0][1] : 1;
        const top = counts.length ? R.emotionColor(counts[0][0]) : '#3a3a3a';
        const hbars = counts.length
            ? counts.map(([e, c]) => `<div class="ex-hbar"><span>${esc(e)}</span><i style="width:${Math.round(c / max * 100)}%;background:${R.emotionColor(e)}"></i><em>${Math.round(c / sum * 100)}%</em></div>`).join('')
            : '<p class="ex-dim">分析幾首歌之後，這裡會顯示情緒分布</p>';
        const row = (s, i) => `<a class="ex-row" href="${songHref(a.artist, s.title)}"><span class="ex-n">${i + 1}</span><span class="ex-t"${jaAttr(s.title)}>${esc(s.title)}</span>${(s.emotions || []).slice(0, 2).map(tag).join('')}<span class="ex-dim ex-plays">${s.plays}</span></a>`;
        const pend = (s, i) => `<div class="ex-row ex-pending"><span class="ex-n"></span><a class="ex-t" href="${songHref(a.artist, s.title)}"${jaAttr(s.title)}>${esc(s.title)}</a><span class="ex-row-err" data-err="${i}"></span><button class="ex-btn ex-btn-ghost ex-btn-sm" data-i="${i}">分析</button></div>`;
        root.innerHTML = `
            <div class="ex-artist-grid">
                <div class="ex-col">
                    <div class="ex-panel" id="ex-a-info">
                        <div class="ex-a-head"><div class="ex-avatar ex-avatar-lg" id="ex-a-avatar" style="--c:${top}"${jaAttr(a.artist)}>${esc([...String(a.artist)][0] || '?')}</div>
                        <div><h2${jaAttr(a.artist)}>${esc(a.artist)}</h2><div id="ex-a-meta"></div></div></div>
                        <div id="ex-a-bio"><p class="ex-dim">載入中…</p></div>
                    </div>
                    <div class="ex-panel"><h2>情緒分布 <span class="ex-dim ex-small">(已分析 ${a.analyzed.filter((s) => !s.outdated).length} / ${total} 首${a.analyzed.some((s) => s.outdated) ? `・另有 ${a.analyzed.filter((s) => s.outdated).length} 首舊版不計入` : ''})</span></h2>${hbars}</div>
                    <div class="ex-panel"><h2>你和 ${esc(a.artist)}</h2><p>${a.plays ? `總播放 <b>${a.plays}</b> 次${a.topSong ? `・最常聽：${esc(a.topSong)}` : ''}${a.firstPlayed ? `・第一次聽：${esc(fmtDate(a.firstPlayed, true))}` : ''}` : '<span class="ex-dim">還沒有播放紀錄</span>'}</p></div>
                </div>
                <div class="ex-panel ex-songs">
                    ${a.analyzed.length ? `<h2>已分析的歌 <span class="ex-dim ex-small">依播放次數</span></h2>${a.analyzed.map(row).join('')}` : ''}
                    ${a.pending.length ? `<h2 class="${a.analyzed.length ? 'ex-h-gap ' : ''}ex-h-row">還沒分析 <span class="ex-dim ex-small">${a.pending.length} 首・依播放次數</span>
                        <button class="ex-btn ex-btn-ghost ex-btn-sm" id="ex-batch"></button></h2>` : ''}
                    <p class="ex-dim ex-small ex-batch-msg" id="ex-batch-msg" role="status">${esc(batchNote)}</p>
                    ${a.pending.map(pend).join('')}
                    ${total ? '' : '<p class="ex-dim">歌詞庫裡沒有這位歌手的歌</p>'}
                </div>
            </div>`;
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
        onAiReady = (r) => { ready = r; paintButtons(); };
        // 分析一首:成功回 true;丟出的錯誤由呼叫端決定要不要停
        const analyzeOne = async (i) => {
            const b = root.querySelector(`.ex-pending button[data-i="${i}"]`), err = root.querySelector(`[data-err="${i}"]`);
            running = true;
            paintButtons();
            err.textContent = '';
            const stop = startProgress(b, err);
            try {
                await api('/api/explore/analyze', JSON_POST({ artist: a.artist, title: a.pending[i].title }));
                stop();
                a.pending[i].done = true;
                b.outerHTML = `<a class="ex-btn ex-btn-ghost ex-btn-sm" href="${songHref(a.artist, a.pending[i].title)}">看分析</a>`;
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
            try { await analyzeOne(b.dataset.i); } catch (e) { /* 已顯示在那一列 */ }
        }));
        // 全部分析:一首一首來 (並行會撞服務商的每分鐘限額)。額度/Key 的錯誤整批停,其他錯誤跳過那首繼續。
        // 再按一次 = 停止;離開這一頁也會停 (seq 變了)。跑完重畫,情緒分布才會更新
        if (batchBtn) batchBtn.addEventListener('click', async () => {
            if (!ready) return window.openAiSettings();
            if (batching) { batching = false; batchBtn.textContent = '停止中…'; batchBtn.disabled = true; return; }
            const todo = a.pending.map((s, i) => i).filter((i) => !a.pending[i].done);
            if (!todo.length || !(await confirmDialog(`要分析 ${todo.length} 首歌嗎？\n\n每首最多用掉約 5 次 AI 請求，一首接一首跑。\n離開這一頁就會停下來，已經分析好的會留著。`, { okText: '開始' }))) return;
            if (my !== seq || running) return;
            batching = true;
            paintButtons();
            batchBtn.textContent = '停止';
            let done = 0, failed = 0, note = '';
            for (const i of todo) {
                if (!batching || my !== seq) break;
                // 一首歌 ≈ 5 次 AI 請求 (解析、兩段摘要、搜尋、整理解讀);首與首之間空 5 秒,免費額度每分鐘的上限才撞不到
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
        loadArtistInfo(a.artist, my);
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
