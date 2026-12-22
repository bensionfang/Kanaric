/**
 * 各頁共用的歌詞工具:吐司、備選歌詞 (搜尋/視窗/套用)、重新載入歌詞。
 *
 * 首頁 (app.js) 與其他頁 (footer.ejs 的輕量播放列) 都載入這支。
 * 目前播放的歌從 window.currentSongInfo 讀 —— 首頁由 app.js 的輪詢寫入,
 * 其他頁由 footer.ejs 的 syncPlayerBar() 寫入。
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
    // 不能沿用到這一次,所以每次都清乾淨,呼叫方要按鈕自己再掛 (見 footer.ejs 的 actionToast)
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

async function reloadCurrentLyrics() {
    const { title, artist } = currentSong();
    if (!title) return noSongToast();
    showToast('已重新載入存好的歌詞；要換一份請用備選歌詞', 'fa-solid fa-rotate', 3000);
    // 刻意走快取:這顆是「重畫 + 重新套用假名修正」,不是強制上網重抓。
    // 真的要換一份歌詞請用「搜尋備選歌詞」。
    if (typeof fetchAndParseLyrics === 'function') {
        fetchAndParseLyrics(title, artist);   // 首頁:重新載入並重畫歌詞面板
    } else {
        // 其他頁:讓 server 重跑一次,結果會廣播給首頁與靈動島
        await fetch(`/api/lyrics/fetch?title=${encodeURIComponent(title)}&artist=${encodeURIComponent(artist)}`);
    }
}

// -------------------------------------------------------------
// 備選歌詞
// -------------------------------------------------------------
// 按鈕還原成原本的清單圖示
// loading 一定要跟著清:searchLyricsOptions 看到它就整個提早 return,
// 漏清的話按鈕看起來是正常的清單圖示,按下去卻永遠沒反應 (要重整分頁才好)
function resetLyricsOptBtn() {
    const btn = document.getElementById('lyrics-opt-btn');
    if (!btn) return;
    btn.innerHTML = '<i class="fa-solid fa-list"></i>';
    btn.classList.remove('active');
    delete btn.dataset.ready;
    delete btn.dataset.loading;
    btn.title = '搜尋備選歌詞';
}

// 搜尋在 server 端跑 (見 server.js 的 optionJobs),這裡只負責問進度 ——
// 所以搜尋途中換頁不會中斷,新頁面載入時會自動接回同一份工作。
function setOptBtnSearching() {
    const btn = document.getElementById('lyrics-opt-btn');
    if (!btn) return;
    btn.dataset.loading = '1';
    btn.classList.add('active');
    btn.innerHTML = '<i class="fa-solid fa-spinner fa-spin"></i>';
    btn.title = '搜尋備選歌詞中…';
}

function setOptBtnReady(count) {
    const btn = document.getElementById('lyrics-opt-btn');
    if (!btn) return;
    delete btn.dataset.loading;
    if (count) {
        btn.innerHTML = '<i class="fa-solid fa-check"></i>';
        btn.classList.add('active');
        btn.dataset.ready = '1';
        btn.title = '查看備選歌詞';
    } else {
        resetLyricsOptBtn();
    }
}

function showOptBubble(count) {
    const bubble = document.getElementById('lyrics-opt-bubble');
    if (!bubble) return;
    bubble.textContent = count ? `找到 ${count} 筆備選歌詞，點此查看` : '找不到備選歌詞';
    bubble.classList.add('show');
    clearTimeout(window._lyricsBubbleTimer);
    window._lyricsBubbleTimer = setTimeout(() => bubble.classList.remove('show'), 8000);
}

// 輪詢 server 的搜尋工作,完成後更新按鈕 (announce=false 用於換頁後靜靜接回,不再彈泡泡)
async function pollOptionsJob(announce = true) {
    const { title, artist } = currentSong();
    if (!title) return;
    clearInterval(window._optPollTimer);
    window._optPollTimer = setInterval(async () => {
        const now = currentSong();
        if (now.title !== title || now.artist !== artist) { clearInterval(window._optPollTimer); return; }   // 中途換歌
        try {
            const q = new URLSearchParams({ title, artist });
            const r = await fetch(`/api/lyrics/options/state?${q}`, { cache: 'no-store' });
            const d = await r.json();
            if (d.status === 'searching') return;
            clearInterval(window._optPollTimer);
            window._lyricsOptions = d.options || [];
            setOptBtnReady(window._lyricsOptions.length);
            if (announce) showOptBubble(window._lyricsOptions.length);
        } catch (e) {}
    }, 1500);   // 一次完整搜尋大約 30–40 秒 (server 會跑多個來源),不用問太密
}

async function searchLyricsOptions(force = false, manual = false) {
    const btn = document.getElementById('lyrics-opt-btn');
    if (!btn || btn.dataset.loading) return;
    if (btn.dataset.ready && !force) {
        const modal = document.getElementById('lyrics-options-modal');
        if (modal && modal.classList.contains('show')) closeLyricsModal();   // 再按一次收起來
        else openLyricsModal();
        return;
    }
    const { title, artist } = currentSong();
    if (!title) return noSongToast();

    document.getElementById('lyrics-opt-bubble')?.classList.remove('show');
    window._lyricsOptions = [];
    setOptBtnSearching();

    // 手動改過搜尋字串時走 performGetOptions (會帶 searchTitle/searchArtist 並直接填清單)
    if (manual || force) {
        try {
            await performGetOptions(manual, force);
        } finally {
            setOptBtnReady((window._lyricsOptions || []).length);
            showOptBubble((window._lyricsOptions || []).length);
        }
        return;
    }

    // 一般情況:叫 server 開工,不等它 —— 換頁也不影響
    const q = new URLSearchParams({ title, artist });
    fetch(`/api/lyrics/options?${q}`).catch(() => {});
    pollOptionsJob(true);
}

// 頁面載入 / 換歌後,把 server 上這首歌的搜尋狀態接回按鈕
async function restoreOptionsState() {
    const { title, artist } = currentSong();
    if (!title) return;
    try {
        const q = new URLSearchParams({ title, artist });
        const r = await fetch(`/api/lyrics/options/state?${q}`, { cache: 'no-store' });
        const d = await r.json();
        if (d.status === 'searching') {
            setOptBtnSearching();
            pollOptionsJob(true);   // 接手輪詢,搜完照樣彈泡泡
        } else if (d.status === 'done' && d.options.length) {
            window._lyricsOptions = d.options;
            setOptBtnReady(d.options.length);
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
    keepPanelInView(modal);

    // Pre-fill manual search fields with current song
    const { title, artist } = currentSong();
    if (title) {
        const titleInput = document.getElementById('manual-title');
        const artistInput = document.getElementById('manual-artist');
        if (titleInput && !titleInput.value) titleInput.value = title;
        if (artistInput && !artistInput.value) artistInput.value = artist;
    }

    if (window._lyricsOptions && window._lyricsOptions.length) {
        renderOptionsList(window._lyricsOptions);   // 已經有結果 (可能是背景工作搜到的) 就直接畫
    } else if (!skipSearch) {
        performGetOptions();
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

// 把備選歌詞畫進視窗的清單。searching=true 時 (server 還在問剩下的來源) 尾巴加一行提示,
// 讓「已有的結果先看」跟「還在補」分得出來。
/**
 * 這一份候選歌詞是什麼格式。三種:
 *   逐字 —— 帶每個字的起唱時間 (只有 QQ 的 QRC 有),卡拉OK填色最準
 *   LRC  —— 只有每一行的時間
 *   TXT  —— 沒有時間軸,整份純文字
 * 標的是**這份檔案本身**的格式。選了非逐字的那份不代表就沒有卡拉OK ——
 * 逐字時間是整首歌一份、跨來源比對回來的 (見 web-app/word-times.js)。
 */
function optFormat(opt) {
    if (opt.hasWords) return { cls: 'word', label: '逐字', hint: '每個字都有時間 (QRC),卡拉OK填色最準' };
    if (opt.isSynced) return { cls: 'synced', label: '逐行', hint: '每一行有時間 (LRC)' };
    return { cls: 'plain', label: '純文字', hint: '沒有時間軸 (TXT)' };
}

// 同名的候選只看得出來源不同:列出行數,選之前看得出內容差多少。
// 跳過 #TITLE#、[ar:] 這類 meta、以及「作詞 : …」這種還沒被標記的製作人員列。
// (列第一句試過又拿掉:各家第一句幾乎都一樣,看不出差別)
function optLineCount(lyrics) {
    return String(lyrics || '').split(/\r?\n/)
        .filter((l) => !/#TITLE#/.test(l))
        .map((l) => l.replace(/\[[^\]]*\]/g, '').trim())
        .filter((l) => l && !/^(作|編|编)?(詞|词|曲)\s*[:：]|^(作詞|作词|作曲|編曲|编曲|lyrics|music|composer)\b/i.test(l))
        .length;
}

function renderOptionsList(options, searching = false) {
    const listEl = document.getElementById('lyrics-options-list');
    if (!listEl) return;
    if (!options || !options.length) {
        listEl.innerHTML = searching
            ? `<div style="color: var(--text-secondary); font-size: 13px; text-align:center; padding: 10px;"><i class="fa-solid fa-spinner fa-spin"></i> 搜尋中...</div>`
            : `<div style="color: var(--text-secondary); font-size: 13px; text-align:center; padding: 10px;"><i class="fa-solid fa-face-frown"></i> 找不到備選歌詞</div>`;
        return;
    }
    // 歌名/歌手/來源都是外部字串,而這裡是 innerHTML —— 一律逃逸
    const esc = (t) => String(t == null ? '' : t).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
    // 「使用中」那份永遠排第一 (換版本後跟著移上來);原本那份 (server 的 withCurrent 放進來的) 不另外標,
    // 留在下面照樣點得回去。onclick 用原本的 index —— applyLyricsOption 查的是 window._lyricsOptions
    const order = options.map((opt, i) => ({ opt, i }));
    order.sort((a, b) => (b.opt.current ? 1 : 0) - (a.opt.current ? 1 : 0));
    const row = ({ opt, i }) => {
        const count = optLineCount(opt.lyrics);
        return `
        <div class="opt-row${opt.current ? ' is-current' : ''}" onclick="applyLyricsOption(${i})">
            <div class="opt-meta">
                <div class="opt-head">
                    <div class="opt-title opt-scroll"><span>${esc(opt.title)}</span></div>
                    ${opt.current ? '<span class="opt-now" title="現在顯示的就是這份">使用中</span>' : ''}
                </div>
                <div class="opt-sub opt-scroll"><span>${esc(opt.artist)}${opt.album ? ' [' + esc(opt.album) + ']' : ''}${count ? '・' + count + ' 行' : ''}</span></div>
            </div>
            <div class="opt-tags">
                <div class="opt-badge ${optFormat(opt).cls}" title="${optFormat(opt).hint}">${optFormat(opt).label}</div>
                <div class="opt-provider">${esc(opt.provider || 'Unknown')}</div>
            </div>
        </div>`;
    };
    // 萬一有兩個 current (舊 state),只認第一個
    order.slice(1).forEach((x) => { if (x.opt.current && order[0].opt.current) x.opt.current = false; });
    const cur = order[0] && order[0].opt.current ? [order.shift()] : [];
    let html = cur.map(row).join('')
        + (cur.length && order.length ? '<div class="opt-divider">其他版本</div>' : '')
        + order.map(row).join('');
    if (searching) {
        html += `<div style="color: var(--text-secondary); font-size: 12px; text-align:center; padding: 8px;"><i class="fa-solid fa-spinner fa-spin"></i> 還在找更多來源…</div>`;
    }
    listEl.innerHTML = html;
}

function closeLyricsModal() {
    const modal = document.getElementById('lyrics-options-modal');
    if (modal) modal.classList.remove('show');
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
    if (modal && modal.classList.contains('show')) closeLyricsModal();
});

function manualSearchLyrics() {
    searchLyricsOptions(true, true);
}

// 把目前自訂欄的歌名/歌手記成這首歌 (原始名) 的搜尋覆蓋,下次自動套用。兩欄都空 = 清除。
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
        const data = await resp.json();
        showToast(data.cleared ? '已清除此歌覆蓋' : '已記住,重新抓取中', 'fa-solid fa-thumbtack', 2000);
        reloadCurrentLyrics();   // 快取已由 server 清掉,這次會用新關鍵字重抓
    } catch (e) {
        showToast('儲存失敗', 'fa-solid fa-xmark', 2000);
    }
}

async function performGetOptions(forceManual = false, force = false) {
    const { title: songTitle, artist: songArtist } = currentSong();
    if (!songTitle) return noSongToast();

    let searchTitle = songTitle;
    let searchArtist = songArtist;

    const titleInput = document.getElementById('manual-title');
    const artistInput = document.getElementById('manual-artist');
    if (titleInput && artistInput) {
        if (forceManual || titleInput.value.trim() !== songTitle) searchTitle = titleInput.value.trim() || songTitle;
        if (forceManual || artistInput.value.trim() !== songArtist) searchArtist = artistInput.value.trim() || songArtist;

        // Ensure inputs reflect what's being searched
        titleInput.value = searchTitle;
        artistInput.value = searchArtist;
    }

    const listEl = document.getElementById('lyrics-options-list');
    if (!listEl) return;
    listEl.innerHTML = `<div style="color: var(--text-secondary); font-size: 13px; text-align:center; padding: 10px;"><i class="fa-solid fa-spinner fa-spin"></i> 搜尋中...</div>`;

    const queryParams = new URLSearchParams({
        title: songTitle,
        artist: songArtist,
        searchTitle: searchTitle,
        searchArtist: searchArtist
    });
    if (force || forceManual) queryParams.set('force', '1');   // 丟掉 server 上舊的搜尋結果重跑

    // 搜尋在 server 端跑 (見 server.js 的 optionJobs);單次完整搜尋實測 25.7 秒,
    // 全查完才回一包的話這個視窗會乾等。改成觸發背景工作後輪詢進度,
    // 每問完一家 (網易/酷狗 → fallback → lrclib) server 就會更新 job.options,
    // 這裡跟著把目前已有的結果先畫出來,不是全部到齊才顯示。
    clearInterval(window._modalOptPollTimer);
    fetch(`/api/lyrics/options?${queryParams.toString()}`).catch(() => {});
    await new Promise((resolve) => {
        const stateParams = new URLSearchParams({ title: songTitle, artist: songArtist });
        window._modalOptPollTimer = setInterval(async () => {
            try {
                const r = await fetch(`/api/lyrics/options/state?${stateParams}`, { cache: 'no-store' });
                const d = await r.json();
                window._lyricsOptions = d.options || [];
                renderOptionsList(window._lyricsOptions, d.status === 'searching');
                if (d.status !== 'searching') {
                    clearInterval(window._modalOptPollTimer);
                    resolve();
                }
            } catch (e) {
                clearInterval(window._modalOptPollTimer);
                listEl.innerHTML = `<div style="color: var(--text-secondary); font-size: 13px; text-align:center; padding: 10px;"><i class="fa-solid fa-triangle-exclamation"></i> 載入失敗</div>`;
                resolve();
            }
        }, 1200);
    });
}

async function applyLyricsOption(index) {
    const opt = window._lyricsOptions && window._lyricsOptions[index];
    if (!opt) return;
    if (opt.current) { showToast('現在用的就是這份', 'fa-solid fa-check', 1500); return; }
    const options = window._lyricsOptions;
    const { title, artist } = currentSong();
    closeLyricsModal();
    showToast(`套用: ${opt.title}`, 'fa-solid fa-check', 2000);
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
