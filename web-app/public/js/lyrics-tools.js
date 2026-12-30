/**
 * 各頁共用的歌詞工具:吐司、備選歌詞 (搜尋/視窗/套用)、重新載入歌詞。
 *
 * 首頁 (app.js) 與其他頁 (common.js 的輕量播放列) 都載入這支。
 * 目前播放的歌從 window.currentSongInfo 讀 —— 首頁由 app.js 的輪詢寫入,
 * 其他頁由 common.js 寫入。
 *
 * 首頁另外有歌詞面板要重畫,所以會定義 fetchAndParseLyrics / parseLrcLyrics /
 * renderLyrics;這裡用「有就呼叫」的方式接上,其他頁只靠 server 的 WebSocket 廣播
 * (lyrics_updated) 讓首頁與靈動島同步。
 */

function currentSong() {
    return window.currentSongInfo || { title: '', artist: '' };
}

function showToast(message, iconClass = 'fa-solid fa-circle-info', duration = 3500) {
    const toast = document.getElementById('toast');
    const icon = document.getElementById('toast-icon');
    const msg = document.getElementById('toast-message');
    if (!toast) return;
    icon.className = iconClass;
    msg.textContent = message;
    toast.classList.remove('hidden');
    // 吐司是共用元素,上一次呼叫留下的動作鈕(例如更新提醒的「前往下載」)
    // 不能沿用到這一次,所以每次都清乾淨,呼叫方要按鈕自己再掛 (見 common.js 的 actionToast)
    const action = document.getElementById('toast-action');
    if (action) {
        action.classList.add('hidden');
        action.onclick = null;
    }
    clearTimeout(window._toastTimer);
    window._toastTimer = setTimeout(() => toast.classList.add('hidden'), duration);
}

function noSongToast() {
    showToast('目前沒有播放任何歌曲', 'fa-solid fa-circle-exclamation', 2000);
}

// -------------------------------------------------------------
// 播放列的播放控制 (每一頁共用)
// -------------------------------------------------------------
// 按下去先換圖示,不等系統回報 (要經過 python + 廣播,慢的時候會讓人按兩下)。
// 等待期間廣播每秒照樣帶著舊狀態來,所以要擋到「回報符合預期」或逾時為止,不然圖示會彈回去再彈過來
let playExpected = null;
let playExpectedUntil = 0;

function paintPlayIcon(playing) {
    const icon = document.getElementById('play-pause-icon');
    if (!icon) return;
    icon.className = 'fa-solid ' + (playing ? 'fa-pause' : 'fa-play');
    icon.closest('button')?.setAttribute('aria-label', playing ? '暫停' : '播放');
}

function setPlayIcon(playing) {
    if (playExpected !== null && playing !== playExpected && performance.now() < playExpectedUntil) return;
    playExpected = null;
    paintPlayIcon(playing);
}

async function mediaAction(action) {
    const icon = document.getElementById('play-pause-icon');
    const wasPlaying = !!icon && icon.classList.contains('fa-pause');
    if (action === 'playpause' && currentSong().title) {
        playExpected = !wasPlaying;
        playExpectedUntil = performance.now() + 2500;
        paintPlayIcon(playExpected);
    }
    try {
        const resp = await fetch('/api/media-control', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ action, wait: true })
        });
        if (!resp.ok) throw new Error(resp.status);
    } catch (e) {
        if (action === 'playpause') { playExpected = null; paintPlayIcon(wasPlaying); }
        showToast('播放器沒有回應', 'fa-solid fa-circle-exclamation', 2500);
    }
}

// 跳到第 sec 秒。失敗就提示並回 false,呼叫端再把畫面交還給真正的播放位置
async function postSeek(sec) {
    try {
        const resp = await fetch('/api/seek', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ position: sec, wait: true })
        });
        if (!resp.ok) throw new Error(resp.status);
        return true;
    } catch (e) {
        showToast('播放器沒有回應', 'fa-solid fa-circle-exclamation', 2500);
        return false;
    }
}

async function reloadCurrentLyrics() {
    const { title, artist } = currentSong();
    if (!title) return noSongToast();
    showToast('已重新載入存好的歌詞；要換一份請用備選歌詞', 'fa-solid fa-rotate', 3000);
    // 刻意走快取:這顆是「重畫 + 重新套用假名修正」,不是強制上網重抓。
    // 真的要換一份歌詞請用「搜尋備選歌詞」。只有原本就沒歌詞的歌會再搜一次 (retry:跳過 server 的
    // 「10 分鐘內找過了」)。
    if (typeof fetchAndParseLyrics === 'function') {
        fetchAndParseLyrics(title, artist, undefined, true);   // 首頁:重新載入並重畫歌詞面板
    } else {
        // 其他頁:讓 server 重跑一次,結果會廣播給首頁與靈動島
        await fetch(`/api/lyrics/fetch?retry=1&title=${encodeURIComponent(title)}&artist=${encodeURIComponent(artist)}`);
    }
}

// -------------------------------------------------------------
// 備選歌詞
// -------------------------------------------------------------
// 按鈕還原成原本的清單圖示
// loading 一定要跟著清:searchLyricsOptions 看到它就整個提早 return,
// 漏清的話按鈕看起來是正常的清單圖示,按下去卻永遠沒反應 (要重整分頁才好)
// 提示與唸出來的名稱一起換。不用 title:畫面提示讀的是 data-tip,設 title 會疊出第二個、內容還對不上
function setOptBtnTip(btn, text) {
    btn.dataset.tip = text;
    btn.setAttribute('aria-label', text);
}

function resetLyricsOptBtn() {
    const btn = document.getElementById('lyrics-opt-btn');
    if (!btn) return;
    btn.innerHTML = '<i class="fa-solid fa-list"></i>';
    btn.classList.remove('active');
    delete btn.dataset.ready;
    delete btn.dataset.loading;
    setOptBtnTip(btn, '搜尋備選歌詞');
}

// 搜尋在 server 端跑 (見 server.js 的 optionJobs),這裡只負責問進度 ——
// 所以搜尋途中換頁不會中斷,新頁面載入時會自動接回同一份工作。
function setOptBtnSearching() {
    const btn = document.getElementById('lyrics-opt-btn');
    if (!btn) return;
    btn.dataset.loading = '1';
    btn.classList.add('active');
    btn.innerHTML = '<i class="fa-solid fa-spinner fa-spin"></i>';
    setOptBtnTip(btn, '搜尋備選歌詞中…');
}

function setOptBtnReady(count) {
    const btn = document.getElementById('lyrics-opt-btn');
    if (!btn) return;
    delete btn.dataset.loading;
    if (count) {
        btn.innerHTML = '<i class="fa-solid fa-check"></i>';
        btn.classList.add('active');
        btn.dataset.ready = '1';
        setOptBtnTip(btn, '查看備選歌詞');
    } else {
        resetLyricsOptBtn();
    }
}

// 搜完的一句話。count 只算「目前這份以外」的版本
function optSummary(count, failed) {
    if (count) return `找到 ${count} 個其他版本，點此查看`;
    if (failed) return '有來源連不上，可再試一次';
    return (window._lyricsOptions || []).length ? '沒有其他版本' : '找不到備選歌詞';
}

function showOptBubble(text) {
    const bubble = document.getElementById('lyrics-opt-bubble');
    if (!bubble) return;
    bubble.textContent = text;
    // 泡泡靠 visibility 藏,變動不一定會被唸;另外寫進一直都在的那顆
    document.getElementById('lyrics-opt-live').textContent = text.replace('，點此查看', '');
    bubble.classList.add('show');
    clearTimeout(window._lyricsBubbleTimer);
    window._lyricsBubbleTimer = setTimeout(() => bubble.classList.remove('show'), 8000);
}

const isCurrentSong = (song) => {
    const now = currentSong();
    return now.title === song.title && now.artist === song.artist;
};

// 清單與「它是哪首歌的」綁在一起存:搜尋要跑十幾秒,中途換歌的話,上一首的歌詞會存到新歌底下
function setLyricsOptions(song, options = [], { status = '', failed = false } = {}) {
    window._lyricsOptions = options;
    window._lyricsOptionsSong = song;
    window._lyricsOptState = { searching: status === 'searching', failed };
}

const fetchOptionsState = (song) => fetch(`/api/lyrics/options/state?${new URLSearchParams(song)}`, { cache: 'no-store' })
    .then((r) => { if (!r.ok) throw new Error(r.status); return r.json(); });

// 輪詢 server 的搜尋工作:每問完一家就先畫已有的結果 (單次完整搜尋十幾秒),完成後更新按鈕與泡泡。
// **整頁只有一個計時器**,後開的取代先開的 —— 換關鍵字重搜時舊的那次不會再來覆寫畫面。
function pollOptionsJob() {
    const song = { ...currentSong() };
    if (!song.title) return;
    let misses = 0;
    clearInterval(window._optPollTimer);
    const timer = window._optPollTimer = setInterval(async () => {
        const stale = () => window._optPollTimer !== timer || !isCurrentSong(song);
        if (stale()) return clearInterval(timer);
        let d;
        try {
            d = await fetchOptionsState(song);
            misses = 0;
        } catch (e) {
            if (stale() || ++misses < 3) return;   // 偶爾一次沒回應不算失敗
            clearInterval(timer);
            resetLyricsOptBtn();
            renderOptionsList([], { error: true });
            return;
        }
        if (stale()) return clearInterval(timer);
        const searching = d.status === 'searching';
        setLyricsOptions(song, d.options || [], d);
        renderOptionsList(window._lyricsOptions, window._lyricsOptState);
        if (searching) return;
        clearInterval(timer);
        const others = window._lyricsOptions.filter((o) => !o.current).length;
        setOptBtnReady(others);
        showOptBubble(optSummary(others, d.failed));
    }, 1200);
}

// 叫 server 開工,不等它 (換頁也不影響)。useInputs = 用浮層裡那兩欄的歌名歌手
function startOptionsSearch({ useInputs = false, force = false } = {}) {
    const song = { ...currentSong() };
    if (!song.title) return noSongToast();
    document.getElementById('lyrics-opt-bubble')?.classList.remove('show');
    setLyricsOptions(song);
    setOptBtnSearching();
    renderOptionsList([], { searching: true });

    const q = new URLSearchParams(song);
    if (useInputs) {
        // 記住過關鍵字的歌,server 本來就會用那組去查 —— 跟它不同才需要另外帶
        const base = rememberedFor(song);
        const t = document.getElementById('manual-title')?.value.trim() || song.title;
        const a = document.getElementById('manual-artist')?.value.trim() || song.artist;
        if (t !== base.title || a !== base.artist) {
            q.set('searchTitle', t);
            q.set('searchArtist', a);
            force = true;   // 不丟掉舊工作的話 server 會直接回上一次的結果
        }
    }
    if (force) q.set('force', '1');
    fetch(`/api/lyrics/options?${q}`).catch(() => {});
    pollOptionsJob();
}

// 播放列按鈕 / 快捷鍵 / 清單上的重新抓取 (force)
function searchLyricsOptions(force = false) {
    const btn = document.getElementById('lyrics-opt-btn');
    if (!btn) return;
    if (force) return startOptionsSearch({ useInputs: true, force: true });
    if (btn.dataset.loading) return openLyricsModal();   // 還在找:打開來看已經有的
    if (btn.dataset.ready) {
        const modal = document.getElementById('lyrics-options-modal');
        if (modal && modal.classList.contains('show')) closeLyricsModal();   // 再按一次收起來
        else openLyricsModal();
        return;
    }
    startOptionsSearch();
}

// 這首歌記住的搜尋關鍵字 (server 的 search_overrides)。沒記過就是歌名歌手本身
function rememberedFor(song) {
    const r = window._rememberedSearch;
    return r && r.key === offsetKeyOf(song) ? r : { ...song, saved: false };
}
const offsetKeyOf = (song) => `${song.artist}|||${song.title}`;

async function loadRememberedSearch() {
    const song = { ...currentSong() };
    if (!song.title) return;
    fillManualInputs(song);
    try {
        const d = await fetch(`/api/search-override?${new URLSearchParams(song)}`).then((r) => r.json());
        if (!isCurrentSong(song)) return;
        const saved = !!(d.searchTitle || d.searchArtist);
        window._rememberedSearch = {
            key: offsetKeyOf(song), title: d.searchTitle || song.title, artist: d.searchArtist || song.artist, saved,
        };
        fillManualInputs(window._rememberedSearch);
    } catch (e) {}
}

function fillManualInputs({ title, artist, saved = false }) {
    const t = document.getElementById('manual-title');
    const a = document.getElementById('manual-artist');
    // 使用者正在打字就不要動它
    if (!t || !a || document.activeElement === t || document.activeElement === a) return;
    t.value = title;
    a.value = artist;
    const hint = document.getElementById('lyrics-opt-hint');
    if (hint) hint.textContent = saved
        ? '已記住上面的關鍵字，這首歌都會用它搜尋；改回原本的歌名歌手（或清空）再按「記住此歌」就取消。'
        : '下次播這首歌會自動用上面的關鍵字；改回原本的歌名歌手（或清空）再按一次就取消。';
}

// 頁面載入 / 換歌後,把 server 上這首歌的搜尋狀態接回按鈕
async function restoreOptionsState() {
    const song = { ...currentSong() };
    if (!song.title) return;
    loadRememberedSearch();
    try {
        const d = await fetchOptionsState(song);
        if (!isCurrentSong(song)) return;
        if (d.status === 'searching') {
            setOptBtnSearching();
            pollOptionsJob();   // 接手輪詢,搜完照樣彈泡泡
        } else if (d.status === 'done' && d.options.length) {
            setLyricsOptions(song, d.options, d);
            setOptBtnReady(d.options.filter((o) => !o.current).length);
        }
    } catch (e) {}
}

// 找不到歌詞時的直接入口:打開浮層、游標放進歌名欄,先不搜尋 (同一個歌名剛剛才找不到)
function openManualSearch(e) {
    if (e) e.stopPropagation();   // 不擋的話 document 的「點外面就收起來」會立刻把它關掉
    // 使用者可能把這顆工具從工具列隱藏了,而浮層就長在它裡面
    document.getElementById('lyrics-opt-btn')?.closest('.lyrics-opt-wrap')?.classList.remove('tool-hidden');
    openLyricsModal(true);
    const input = document.getElementById('manual-title');
    if (input) { input.focus(); input.select(); }
}

function openLyricsModal(skipSearch = false) {
    const bubble = document.getElementById('lyrics-opt-bubble');
    if (bubble) bubble.classList.remove('show');
    if (typeof closeSettingsMenu === 'function') closeSettingsMenu();   // 兩個浮層不要疊在一起

    const modal = document.getElementById('lyrics-options-modal');
    if (!modal) return;
    modal.classList.add('show');
    document.getElementById('lyrics-opt-btn')?.setAttribute('aria-expanded', 'true');
    keepPanelInView(modal);

    fillManualInputs(rememberedFor(currentSong()));

    if (window._lyricsOptions && window._lyricsOptions.length) {
        renderOptionsList(window._lyricsOptions, window._lyricsOptState);   // 已經有結果 (可能是背景工作搜到的) 就直接畫
    } else if (skipSearch) {
        document.getElementById('lyrics-options-list').innerHTML = '';
    } else if (!document.getElementById('lyrics-opt-btn')?.dataset.loading) {
        startOptionsSearch({ useInputs: true });
    }
}

// 滑鼠進到某組備選歌詞的外框 (.opt-row) 內,該列過長的歌名/歌手就捲一輪
// (跟播放列同款:複製一份接尾巴、尾接頭無縫、不來回,移開也捲完才停回頭)。清單重畫不自動捲。
document.addEventListener('mouseover', (e) => {
    const row = e.target.closest('.opt-row');
    if (!row || row.dataset.marqueeChecked) return;
    row.dataset.marqueeChecked = '1';
    const els = [];
    row.querySelectorAll('.opt-scroll').forEach(el => {
        const span = el.firstElementChild;
        if (!span || span.scrollWidth - el.clientWidth <= 2) return;
        const gap = parseFloat(getComputedStyle(el).fontSize) * 1.5;  // 尾與頭之間的間距:1.5em,隨字級縮放
        const shift = span.scrollWidth + gap;
        const clone = span.cloneNode(true);
        clone.setAttribute('aria-hidden', 'true');
        clone.style.paddingLeft = gap + 'px';
        el.appendChild(clone);                            // 第二份緊接在後,捲一整份就無縫接回
        const durSec = Math.max(4, shift / 24);
        el.style.setProperty('--marquee-shift', `-${shift}px`);
        el.style.setProperty('--marquee-duration', `${durSec}s`);
        el.classList.add('opt-marquee');
        el._durSec = durSec;
        els.push(el);
    });
    if (!els.length) return;
    // 捲一輪就停回頭,捲動中不重來
    const playOnce = () => els.forEach(el => {
        if (el._marqueeTimer) return;
        el.classList.add('play-once');
        el._marqueeTimer = setTimeout(() => {
            el.classList.remove('play-once');
            el._marqueeTimer = null;
        }, el._durSec * 1000);
    });
    row.onmouseenter = playOnce;
    playOnce();                                           // 掛好當下這次 hover 已錯過 mouseenter,直接捲
});

/**
 * 這一份候選歌詞是什麼格式。三種:
 *   逐字 —— 帶每個字的起唱時間 (只有 QQ 的 QRC 有),卡拉OK填色最準
 *   LRC  —— 只有每一行的時間
 *   TXT  —— 沒有時間軸,整份純文字
 * 標的是**這份檔案本身**的格式,只有「使用中」那份看畫面 (`fills`):逐字時間是整首歌一份、
 * 跨來源比對回來的 (見 web-app/lib/word-times.js),本體是哪一家都可能逐字亮。
 */
function optFormat(opt) {
    if (opt.hasWords || (opt.current && opt.fills)) return { cls: 'word', label: '逐字', hint: '每個字都有時間 (QRC),卡拉OK填色最準' };
    if (opt.isSynced) return { cls: 'synced', label: '逐行', hint: '每一行有時間 (LRC)' };
    return { cls: 'plain', label: '純文字', hint: '沒有時間軸 (TXT)' };
}

const escHtml = (t) => String(t == null ? '' : t).replace(/[&<>"']/g,
    (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

/**
 * 備選歌詞清單的 HTML,首頁浮層與歌詞編輯器共用。歌名/歌手/來源都是外部字串,一律逃逸。
 * data-i 是 options 裡的位置,點擊由 bindOptionsList 統一接。
 * searching:還在問剩下的來源;failed:有來源連不上;refButton:多一顆「載入對照」(編輯器)。
 */
function optionsListHtml(options, { searching = false, failed = false, error = false, refButton = false } = {}) {
    const note = (icon, text) => `<div class="opt-empty"><i class="fa-solid ${icon}"></i> ${text}</div>`;
    const row = (opt, i) => {
        const f = optFormat(opt);
        const diff = opt.durDiff ? `比這首歌${opt.durDiff > 0 ? '長' : '短'} ${Math.abs(opt.durDiff)} 秒` : '';
        const sub = [opt.artist + (opt.album ? ` [${opt.album}]` : ''), opt.lineCount ? `${opt.lineCount} 行` : '', diff].filter(Boolean).join('・');
        const label = `${opt.current ? '使用中：' : '套用：'}${opt.title}，${sub}，${f.label}，${opt.provider || ''}`;
        return `
        <div class="opt-row${opt.current ? ' is-current' : ''}" data-i="${i}">
            <div class="opt-meta" role="button" tabindex="0" aria-label="${escHtml(label)}">
                <div class="opt-head">
                    <div class="opt-title opt-scroll"${langAttr(opt.title)}><span>${escHtml(opt.title)}</span></div>
                    ${opt.current ? '<span class="opt-now" title="現在顯示的就是這份">使用中</span>' : ''}
                </div>
                <div class="opt-sub opt-scroll"${langAttr(opt.artist)}><span>${escHtml(sub)}</span></div>
            </div>
            <div class="opt-tags">
                <div class="opt-badge ${f.cls}" title="${f.hint}">${f.label}</div>
                <div class="opt-provider">${escHtml(opt.provider || 'Unknown')}</div>
            </div>
            ${refButton ? '<button class="editor-icon-btn opt-ref-btn" title="載入到對照區比對" aria-label="載入到對照區比對"><i class="fa-solid fa-book-open"></i></button>' : ''}
        </div>`;
    };
    // 「使用中」那份永遠排第一 (換版本後跟著移上來);原本那份 (server 的 withCurrent 放進來的) 不另外標,
    // 留在下面照樣點得回去
    const cur = options.findIndex((o) => o.current);
    const others = options.map(row).filter((_, i) => i !== cur);
    const end = searching ? note('fa-spinner fa-spin', options.length ? '還在找更多來源…' : '搜尋中...')
        : error ? note('fa-triangle-exclamation', '載入失敗')
            : failed ? note('fa-triangle-exclamation', '有來源連不上，可再試一次')
                : others.length ? '' : note('fa-face-frown', cur >= 0 ? '沒有其他版本' : '找不到備選歌詞');
    return (cur >= 0 ? row(options[cur], cur) : '')
        + (cur >= 0 && others.length ? '<div class="opt-divider">其他版本</div>' : '')
        + others.join('') + end;
}

// 滑鼠與鍵盤 (Tab 到那列按 Enter / 空白) 都走這裡。清單會一直重畫,所以掛在外層
function bindOptionsList(listEl, onPick, onRef) {
    const index = (e) => Number(e.target.closest('.opt-row').dataset.i);
    listEl.addEventListener('click', (e) => {
        if (!e.target.closest('.opt-row')) return;
        if (e.target.closest('.opt-ref-btn')) onRef(index(e)); else onPick(index(e));
    });
    listEl.addEventListener('keydown', (e) => {
        if ((e.key !== 'Enter' && e.key !== ' ') || !e.target.classList.contains('opt-meta')) return;
        e.preventDefault();
        e.stopPropagation();   // 空白鍵是全域的播放/暫停
        onPick(index(e));
    });
}

document.addEventListener('DOMContentLoaded', () => {
    const listEl = document.getElementById('lyrics-options-list');
    if (listEl) bindOptionsList(listEl, applyLyricsOption);
});

function renderOptionsList(options, state = {}) {
    const listEl = document.getElementById('lyrics-options-list');
    if (!listEl) return;
    // 重畫會把鍵盤焦點弄丟,記住在哪一列再放回去
    const focused = document.activeElement?.closest?.('#lyrics-options-list .opt-row')?.dataset.i;
    listEl.innerHTML = optionsListHtml(options, state);
    if (focused !== undefined) listEl.querySelector(`.opt-row[data-i="${focused}"] .opt-meta`)?.focus();
}

function closeLyricsModal() {
    const modal = document.getElementById('lyrics-options-modal');
    if (modal) modal.classList.remove('show');
    document.getElementById('lyrics-opt-btn')?.setAttribute('aria-expanded', 'false');
}

// 浮層以按鈕為中心展開,但按鈕靠視窗右緣時會被切掉 —— 量出超出的量,往回推同樣的距離
function keepPanelInView(panel) {
    panel.style.setProperty('--panel-nudge', '0px');
    const MARGIN = 8;
    const rect = panel.getBoundingClientRect();
    const vw = window.innerWidth;
    let nudge = 0;
    if (rect.right > vw - MARGIN) nudge = vw - MARGIN - rect.right;
    else if (rect.left < MARGIN) nudge = MARGIN - rect.left;
    if (nudge) panel.style.setProperty('--panel-nudge', `${Math.round(nudge)}px`);
}

// 點浮層外面 / Esc 就收起來 (跟設定選單同一套)
document.addEventListener('click', (e) => {
    const modal = document.getElementById('lyrics-options-modal');
    if (!modal || !modal.classList.contains('show')) return;
    if (modal.contains(e.target)) return;
    if (e.target.closest('#lyrics-opt-btn, #lyrics-opt-bubble')) return;   // 這兩個自己會開關
    closeLyricsModal();
});

document.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape') return;
    const modal = document.getElementById('lyrics-options-modal');
    if (!modal || !modal.classList.contains('show')) return;
    // 只有 Esc 把焦點還給按鈕:滑鼠關的也還的話,接著按空白鍵會變成重開浮層而不是播放/暫停
    if (modal.contains(document.activeElement)) document.getElementById('lyrics-opt-btn')?.focus();
    closeLyricsModal();
});

function manualSearchLyrics() {
    startOptionsSearch({ useInputs: true, force: true });   // 正在搜也照樣改搜新的
}

// 把目前自訂欄的歌名/歌手記成這首歌 (原始名) 的搜尋覆蓋,下次自動套用。
// 兩欄都空、或跟原本的名字一樣 = 清除 (server 判斷)。
async function rememberSearchOverride() {
    const { title, artist } = currentSong();
    if (!title) return noSongToast();
    const st = (document.getElementById('manual-title')?.value || '').trim();
    const sa = (document.getElementById('manual-artist')?.value || '').trim();
    try {
        const resp = await fetch('/api/search-override', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ title, artist, searchTitle: st, searchArtist: sa })
        });
        if (!resp.ok) throw new Error(resp.status);
        const data = await resp.json();
        document.activeElement?.blur?.();
        loadRememberedSearch();
        reloadCurrentLyrics();   // 快取已由 server 清掉 (手動存的除外),這次會用新關鍵字重抓
        showToast(data.cleared ? '這首歌沒有記住的關鍵字了' : '已記住，之後都用這組關鍵字找', 'fa-solid fa-thumbtack', 2500);
    } catch (e) {
        showToast('儲存失敗', 'fa-solid fa-xmark', 2000);
    }
}

async function applyLyricsOption(index) {
    const opt = window._lyricsOptions && window._lyricsOptions[index];
    if (!opt) return;
    if (opt.current) { showToast('現在用的就是這份', 'fa-solid fa-check', 1500); return; }
    const options = window._lyricsOptions;
    const { title, artist } = window._lyricsOptionsSong || currentSong();
    if (!isCurrentSong({ title, artist })) {   // 清單是上一首的,存下去就蓋到新歌
        closeLyricsModal();
        showToast('已經換歌了，請重新搜尋', 'fa-solid fa-circle-exclamation', 2000);
        return;
    }
    closeLyricsModal();
    try {
        // server 會寫進快取並廣播 lyrics_updated (首頁與靈動島都會更新)
        const resp = await fetch('/api/lyrics/custom', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ title, artist, lyrics: opt.lyrics })
        });
        if (!resp.ok) throw new Error(resp.status);
        const data = await resp.json();
        // 存成功才換「使用中」標記;原本那份留在清單裡,點它就換回來
        options.forEach((o) => { o.current = o === opt; });
        showToast(`已套用：${opt.title}`, 'fa-solid fa-check', 2000);
        const now = currentSong();
        if (now.title !== title || now.artist !== artist) return;   // 存檔途中換歌了,別畫到新歌上
        if (typeof parseLrcLyrics === 'function') {   // 首頁:立刻重畫歌詞面板
            parseLrcLyrics(data.lyrics);
            resumeSync();   // 換了一份歌詞,原本捲到的位置已經沒有意義
            renderLyrics();
        }
    } catch (e) {
        showToast('套用失敗', 'fa-solid fa-xmark', 2000);
    }
}
