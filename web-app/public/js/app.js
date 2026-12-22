let lastMediaTitle = "";
let lastMediaArtist = "";
// 已經抓過歌詞的 (歌名|||歌手)。與 lastMediaTitle 分開:名字被 iTunes 還原改寫時
// lastMediaTitle 會變兩次,但歌詞只該抓最後定案的那一次
let lastLyricsKey = "";
// 目前畫面上顯示歌詞的「歌曲身分」—— 用原始名字 (original_*),跨 iTunes 還原改名保持一致。
// 同一首歌因還原/60 秒重試而重抓時,空結果不准蓋掉已顯示的歌詞 (見 fetchAndParseLyrics)。
let displayedTrackId = "";
let currentTrackId = "";   // 現在在播的那首 (原始歌名,還原改名前後不變)
let lyricsFetchSeq = 0;   // 併發/亂序保護:只採用最後一次請求的結果
let parsedLyrics = [];
let activeLyricIndex = -1;
let lyricSeekFocusIndex = -1;
let songDurationSeconds = 180; // Estimated or default
let isUnsyncedLyrics = false;

// Client-side interpolation state
let currentInterpolatedPosition = 0;
let lastServerPosition = -1;
let clockCorrection = 0;
let lastFrameTime = performance.now();
let isCurrentlyPlaying = false;
let pendingSeekTarget = null;   // 剛送出 seek,等系統跳到位前先無視回報的位置
let pendingSeekUntil = 0;
let resumePending = false;
let syncOffset = 0;
let scrollLocked = false;   // 硬鎖自動捲動:編輯假名中
let autoCenter = true;      // 逐句置中模式 (黏著):使用者自己捲才脫離,漂回中間帶才黏回去
let programmaticScrollUntil = 0;   // 這個時間點前的 scroll 事件是自己捲的,不算使用者操作
// 隱藏的預設提前量,讓網頁版歌詞提早顯示 (補償視覺延遲,但不影響右下角的調整值)。
// 逐字填色要扣回這個值；點句子的半秒準備時間是另一個值。
const WEB_APP_LYRICS_ADVANCE = 0.25;

function advancePlaybackClock(dt) {
    if (!isCurrentlyPlaying || dt > 0.5) return;
    // 回報落後時放慢追正，不能直接倒扣時間讓逐字填色回滾。
    const adjustment = Math.max(-dt * 0.5, Math.min(dt * 0.5, clockCorrection));
    currentInterpolatedPosition += dt + adjustment;
    clockCorrection -= adjustment;
}

// 段落循環 (練唱):存 parsedLyrics 的 index,不是秒 —— 歌詞重畫後才有辦法把標記畫回去
let isLoopMode = false;
let loopA = null;
let loopB = null;
let medianLineGap = 4;   // 全曲行間隔中位數 (parseLrcLyrics 算),loopEndTime 用它估間奏
const LOOP_TAIL_FACTOR = 1.6;   // ponytail: B 之後容一句拖長音的倍數,幾首歌試了再調

document.addEventListener('DOMContentLoaded', () => {
    // 用 server 渲染的播放狀態開場 (footer.ejs 的 window.__initialMedia),
    // 否則第一幀會用 0 秒 + 預設時長畫一次,換頁時看起來就是閃一下。
    // 注意:不要在這裡設 lastMediaTitle —— 它是「換歌」的判斷依據,設了就不會去抓歌詞。
    const m0 = window.__initialMedia;
    if (m0 && m0.title) {
        currentInterpolatedPosition = m0.position || 0;
        window.currentMediaDuration = m0.duration || 0;
        isCurrentlyPlaying = !!m0.is_playing;
    }

    // 播放狀態主要走 WebSocket 廣播 (connectLyricsSocket → applyMediaState);這支輪詢只是
    // WS 斷線時的保底,所以是 2 秒不是 100ms。位置的平滑度不靠它 —— 下面的 rAF 迴圈自己內插。
    setInterval(pollSystemMedia, 2000);
    pollSystemMedia();   // 別讓第一份狀態等 2 秒 (WS 的 init 通常更快,但連不上時就靠這次)
    connectLyricsSocket();   // 同一條連線也吃 lyrics_updated,歌詞在背景變動時即時上畫面
    
    // High-frequency rAF loop for smooth lyrics interpolation
    function syncLoop() {
        const now = performance.now();
        const dt = (now - lastFrameTime) / 1000;
        lastFrameTime = now;
        
        // 只有播放中才推進時間，但畫面永遠要照著目前位置重繪 ——
        // 否則暫停時進度條停在 0 (剛載入首頁)，暫停中點歌詞 seek 也不會跟著跳。
        if (!document.hidden && !resumePending && dt <= 0.5) {
            advancePlaybackClock(dt);
            if (parsedLyrics.length > 0) {
                syncLyricsToTime(currentInterpolatedPosition - syncOffset + WEB_APP_LYRICS_ADVANCE);
            }
            // 段落循環:唱完 B 句就跳回 A 句。pendingSeekTarget 還沒清掉代表上一次跳轉還沒到位,
            // 這時再送一次 seek 會變成每幀狂送。
            if (loopB !== null && isCurrentlyPlaying && pendingSeekTarget === null &&
                currentInterpolatedPosition >= loopEndTime()) {
                seekToLyric(parsedLyrics[loopA].time, loopA);
            }
            updatePlaybackProgress(currentInterpolatedPosition);
        }
        requestAnimationFrame(syncLoop);
    }
    requestAnimationFrame(syncLoop);

    document.addEventListener('visibilitychange', async () => {
        if (document.hidden) {
            resumePending = true;
            return;
        }
        resumePending = true;
        const wasFollowing = autoCenter && !scrollLocked;
        lastFrameTime = performance.now();
        try {
            await pollSystemMedia(true);
        } finally {
            // 還原後只用最新位置畫一次，不讓背景累積的平滑捲動逐句追上來。
            if (parsedLyrics.length > 0) {
                syncLyricsToTime(currentInterpolatedPosition - syncOffset + WEB_APP_LYRICS_ADVANCE, true);
                if (wasFollowing) {
                    jumpToActiveLine = true;
                    centerActiveLine();
                    setSyncPanel(false);
                } else {
                    updateSyncPanel();
                }
            }
            updatePlaybackProgress(currentInterpolatedPosition);
            lastFrameTime = performance.now();
            resumePending = false;
        }
    });

    // Initialize zoom mode if persisted
    if (localStorage.getItem('zoomModeActive') === 'true') {
        document.body.classList.add('window-maximized');
    }

    // 段落循環 / 編輯假名:換頁後把模式接回來 (選好的段落在 renderLyrics 時還原)
    if (localStorage.getItem('loopMode') === 'true') toggleLoopMode();
    else if (localStorage.getItem('rubyEditMode') === 'true') toggleRubyEditMode(true);

    // Initialize alignment if persisted
    const alignMode = localStorage.getItem('lyricsAlignMode');
    if (alignMode === 'left' || alignMode === 'right') {
        document.getElementById('lyrics-scroll').classList.add('align-' + alignMode);
        const icon = document.getElementById('align-icon-modal');
        if (icon) { icon.classList.remove('fa-align-left'); icon.classList.add('fa-align-center'); }
    }
});







// 快捷鍵切上一句/下一句 = 直接跳過去唱。連按時從「剛選的那句」接著算 (播放位置還沒追上)。
// 沒有時間軸的歌詞跳不了,只把畫面捲到那一句 (同步迴圈對它早退,不會來搶 activeLyricIndex)。
function stepLyric(delta) {
    if (!parsedLyrics.length) return;
    const from = lyricSeekFocusIndex >= 0 ? lyricSeekFocusIndex : activeLyricIndex;
    const to = Math.max(0, Math.min(parsedLyrics.length - 1, from + delta));
    if (to === from) return;
    if (isUnsyncedLyrics) {
        activeLyricIndex = to;
        centerActiveLine();
        return;
    }
    autoCenter = true;
    seekToLyric(parsedLyrics[to].time, to);
}

function setSyncPanel(show) {
    const panel = document.getElementById('sync-resume-panel');
    if (panel) panel.style.display = show ? 'flex' : 'none';
}

// 活動行是否還在歌詞可視區內
function isActiveLineVisible() {
    const pane = document.getElementById('lyrics-scroll');
    // 前奏還沒有活動行時,用第一句判斷是否已滑離同步位置。
    const line = document.getElementById(`lyric-line-${activeLyricIndex < 0 ? 0 : activeLyricIndex}`);
    if (!pane || !line) return true;
    const top = line.offsetTop - pane.scrollTop;
    return top + line.offsetHeight > 0 && top < pane.clientHeight;
}

// 只做按鈕的可見性判定,不捲動 —— 使用者手指還在滑時把畫面搶走很難用
function updateSyncPanel() {
    if (scrollLocked) return setSyncPanel(true);
    if (activeLyricIndex < 0 && (parsedLyrics.length === 0 || isUnsyncedLyrics)) return setSyncPanel(false);
    setSyncPanel(!isActiveLineVisible());
}

// 換行時的三段判定:中間帶置中、上下半只換高亮、離開畫面就停手並跳按鈕。
// autoCenter 是黏著狀態 —— 一旦開始逐句置中就不再看幾何,只有使用者自己捲才會脫離
// (見 scroll-zone.js 的 nextScrollState:不黏的話置中後每句都會往下漂一行,最後漂出畫面)。
function applyAutoScroll(prevIndex) {
    if (scrollLocked) return;
    const pane = document.getElementById('lyrics-scroll');
    const line = document.getElementById(`lyric-line-${activeLyricIndex}`);
    if (!pane || !line) return;
    const st = nextScrollState(
        autoCenter, line.offsetTop - pane.scrollTop, line.offsetHeight, pane.clientHeight,
        prevIndex >= 0 && activeLyricIndex === prevIndex + 1);
    autoCenter = st.autoCenter;
    if (st.action === 'center') centerActiveLine();
    setSyncPanel(st.action === 'offscreen');
}

// 捲動 (滾輪/觸控/拖捲軸/鍵盤) 只更新按鈕:歌詞捲回畫面內按鈕就自己消失,不必按恢復同步。
// 使用者捲動 = 脫離逐句置中,之後由 applyAutoScroll 的三段判定決定何時黏回去。
//
// **只認「真的有手勢」的 scroll 事件**:scroll 事件的來源分不出是誰捲的,而移動/縮放視窗、
// 點別的元素造成的重排都會發 scroll —— 光看 scroll 就會在使用者什麼都沒做時脫離同步,
// 歌詞接著一句句漂到下半部。自己的平滑捲動也另外用 programmaticScrollUntil 濾掉。
{
    let scrollRaf = 0;
    let gestureUntil = 0;
    const pane = document.getElementById('lyrics-scroll');
    const markGesture = () => { gestureUntil = performance.now() + 1000; };
    for (const ev of ['wheel', 'touchstart', 'touchmove', 'keydown']) {
        pane.addEventListener(ev, markGesture, { passive: true });
    }
    pane.addEventListener('pointerdown', (e) => {
        if (!e.target.closest('.lyrics-line')) markGesture();
    }, { passive: true });
    pane.addEventListener('scrollend', () => { programmaticScrollUntil = 0; });
    pane.addEventListener('scroll', () => {
        if (scrollRaf) return;
        scrollRaf = requestAnimationFrame(() => {
            scrollRaf = 0;
            const now = performance.now();
            if (now < programmaticScrollUntil || now > gestureUntil) return;
            autoCenter = false;
            updateSyncPanel();
        });
    }, { passive: true });
    // 視窗大小變了,原本置中的行會偏掉 —— 還在同步模式就重新對正
    // (一幀一次、用瞬移:拖邊框時每個 resize 都重啟平滑捲動,歌詞會一直抖)
    let resizeRaf = 0;
    window.addEventListener('resize', () => {
        if (resizeRaf) return;
        resizeRaf = requestAnimationFrame(() => {
            resizeRaf = 0;
            if (!autoCenter || scrollLocked) return;
            jumpToActiveLine = true;
            centerActiveLine();
        });
    });
}

// 重畫歌詞後 DOM 是全新的、捲軸回到最頂,這時再平滑捲動會從頭滑一大段才追上正在唱的那句。
// renderLyrics() 會立這個旗標,讓「下一次」置中直接跳過去,之後恢復平滑捲動。
let jumpToActiveLine = false;

// 把正在唱的那句捲到畫面正中 (唯一實作,五個呼叫點共用)
function centerActiveLine() {
    if (activeLyricIndex < 0) return;
    const currentLine = document.getElementById(`lyric-line-${activeLyricIndex}`);
    const pane = document.getElementById('lyrics-scroll');
    if (!currentLine || !pane) return;
    const scrollOffset = currentLine.offsetTop - (pane.clientHeight / 2) + (currentLine.clientHeight / 2);
    // 自己捲的期間 scroll 事件不算使用者操作 (見 scroll listener)
    programmaticScrollUntil = performance.now() + 500;
    pane.scrollTo({ top: Math.max(0, scrollOffset), behavior: jumpToActiveLine ? 'auto' : 'smooth' });
    jumpToActiveLine = false;
}

function resumeSync() {
    scrollLocked = false;
    autoCenter = true;
    setSyncPanel(false);
    if (activeLyricIndex < 0) {
        programmaticScrollUntil = performance.now() + 500;
        document.getElementById('lyrics-scroll')?.scrollTo({ top: 0, behavior: 'smooth' });
    } else centerActiveLine();
}// -------------------------------------------------------------
// Live Sync Logic
// -------------------------------------------------------------
// 兩件事都吃 server 的廣播:
//   media_state / init —— 播放狀態 (換歌、暫停、位置、封面),取代以前每 100ms 打一次
//                          /api/current-media 的輪詢 (那支回整份狀態含 base64 封面)。
//   lyrics_updated    —— 同一首歌的歌詞在背景變動 (無歌詞重查自動套用、假名修正)。那不會
//                          換歌,所以靠輪詢是抓不到的,只能等廣播 (跟靈動島同一條)。
//
// **連線本身在 footer.ejs**,那支每一頁都會載入,開一條就夠 —— 這裡只掛 handler,
// 不要退回自己 new WebSocket (index.ejs 一定會 include footer,見那邊的註解)。
function connectLyricsSocket() {
    window.onMediaMessage((msg) => {
        if (msg.type === 'media_state' || msg.type === 'init') {
            if (msg.state) applyMediaState(msg.state);
            return;
        }
        // 別處 (靈動島的右鍵選單) 改了這首的時間軸:不接的話這裡留著舊值,下次按 ± 就把它蓋回去
        const offset = offsetFromMessage(offsetSongKey(lastMediaTitle, lastMediaArtist), msg);
        if (offset !== null) {
            syncOffset = offset;
            updateOffsetDisplay();
            return;
        }
        if (msg.type !== 'lyrics_updated' || !msg.lyrics) return;   // 空的交給既有抓取流程,不在這清畫面
        if (msg.title !== lastMediaTitle || msg.artist !== lastMediaArtist) return;   // 只認目前顯示的那首
        // server 背景換了一份比較好的歌詞 (不是使用者自己改的):正在循環或改假名時不換,
        // 行號會對不上、改到一半的字會消失。下次播這首就是新的那份了
        if (msg.refreshed && (loopA !== null || scrollLocked)) return;
        const lineCount = parsedLyrics.length;
        parseLrcLyrics(msg.lyrics);
        if (loopA !== null && parsedLyrics.length !== lineCount) clearLoop();   // 換了一份歌詞,循環的行號作廢
        renderLyrics();
        // 畫面上已經是這首的歌詞了。不記的話,自己那次抓取晚回來又是空的時會把它清掉
        displayedTrackId = currentTrackId;
    });
}

// 自架,不走 CDN:打包版是離線桌面 app,斷網時外部圖抓不到就是一塊破圖。
// 播放列 (footer.ejs) 與 /api/current-media/cover 的 fallback 都指著同一個檔。
const DEFAULT_COVER = '/img/cover-placeholder.svg';
let lastThumbnail;   // 已經套用在畫面上的封面 (undefined = 還沒收到過任何一份)

// applyCoverColor (封面主色 → 歌詞區底色) 在 common.js:探索頁的歌詞區也用同一套。

// WebSocket 斷線時的保底輪詢,正常情況資料是走 media_state 廣播進 applyMediaState 的。
// 這支以前是 100ms 一次,而 /api/current-media 回的是**整份** currentMediaState —— 含
// base64 封面,實測一則約 171 KB,等於每秒在 loopback 上搬 1.7 MB 並 parse 十次 base64 PNG。
// 廣播那條路早就節流過 (1 秒一次、封面沒變就不送那個鍵),只是網頁前端一直沒接上去。
async function pollSystemMedia(force = false) {
    // 連線活著就完全不打:那支回的是整份狀態,問一次 171 KB,2 秒一次仍是常態 85 KB/s
    if (!force && window.__mediaSocketAlive) return;
    try {
        const resp = await fetch('/api/current-media', { cache: 'no-store' });
        if (!resp.ok) return;
        applyMediaState(await resp.json(), force);
    } catch (err) {
        // Ignore polling errors
    }
}

function applyMediaState(data, forcePosition = false) {
    try {
        const vd = document.getElementById('vinyl-disc');
        if (vd) vd.classList.toggle('playing', !!data.is_playing);
        setPlayIcon(!!data.is_playing);

        // 隨機播放 / 循環模式 (0=關閉, 1=單曲, 2=整張清單)
        const shuffleBtn = document.getElementById('shuffle-btn');
        if (shuffleBtn) shuffleBtn.classList.toggle('active', !!data.shuffle);
        const repeatBtn = document.getElementById('repeat-btn');
        if (repeatBtn) {
            const mode = data.repeat || 0;
            repeatBtn.classList.toggle('active', mode !== 0);
            repeatBtn.dataset.mode = mode;
        }

        // Update interpolation state from server
        const wasPlaying = isCurrentlyPlaying;
        isCurrentlyPlaying = data.is_playing;
        if (!isCurrentlyPlaying) clockCorrection = 0;
        if (data.duration !== undefined) {
            window.currentMediaDuration = data.duration;
        }
        if (pendingSeekTarget !== null &&
            (Math.abs(data.position - pendingSeekTarget) < 1.5 || performance.now() > pendingSeekUntil)) {
            pendingSeekTarget = null;   // 系統跳到位了 (或等太久),恢復正常同步
        }
        if (data.title && pendingSeekTarget === null) {
            const pauseTransition = wasPlaying && !isCurrentlyPlaying;
            if (forcePosition || data.position !== lastServerPosition || data.title !== lastMediaTitle || pauseTransition) {
                const diff = data.position - currentInterpolatedPosition;
                const hardSync = forcePosition || Math.abs(diff) > 1.5 || data.title !== lastMediaTitle || pauseTransition;
                if (lyricSeekFocusIndex >= 0 && Math.abs(diff) > 1.5) lyricSeekFocusIndex = -1;
                if (hardSync) {
                    // Hard sync on seek, pause, or track change
                    currentInterpolatedPosition = data.position;
                    clockCorrection = 0;
                } else if (isCurrentlyPlaying) {
                    // 把小誤差交給下一批影格逐漸修正，避免這一幀倒退。
                    clockCorrection = diff * 0.5;
                }
                lastServerPosition = data.position;
            }
        } else if (forcePosition && !data.title) {
            currentInterpolatedPosition = data.position || 0;
            clockCorrection = 0;
            lastServerPosition = data.position || 0;
        }
        if (data.title && (data.title !== lastMediaTitle || data.artist !== lastMediaArtist)) {
            lyricSeekFocusIndex = -1;
            // 新歌可能還在等名稱還原；現在就作廢上一首的未完成歌詞請求。
            lyricsFetchSeq++;
            const prevTitle = lastMediaTitle;
            lastMediaTitle = data.title;
            lastMediaArtist = data.artist;
            // 共用工具 (lyrics-tools.js) 從這裡讀「現在在播什麼」
            window.currentSongInfo = { title: lastMediaTitle, artist: lastMediaArtist };

            // 換歌 = 備選歌詞失效，按鈕回到搜尋狀態
            // 但首次載入 (prevTitle 空) 不重置:SSR 已給正確狀態,重置會閃一下綠勾
            window._lyricsOptions = [];
            if (prevTitle) resetLyricsOptBtn();
            restoreOptionsState();   // 這首歌若已在 server 上搜過/搜尋中,把按鈕狀態接回來
            // 真的換歌才作廢循環段落 (行號對不上新歌詞了)。
            // lastMediaTitle 是空的代表這是剛載入頁面的第一次回報,那份段落要留給 restoreLoopRange
            if (prevTitle) clearLoop();
            // 清掉上一首殘留的手動捲動狀態，讓新歌恢復自動捲動
            resumeSync();

            setMarqueeText(document.getElementById('current-title'), data.title);
            setMarqueeText(document.getElementById('current-artist'), data.artist || 'Unknown Artist');
            
            const requestedOffsetKey = offsetSongKey(data.title, data.artist);
            const applyLoadedOffset = (value) => {
                if (offsetSongKey(lastMediaTitle, lastMediaArtist) !== requestedOffsetKey) return;
                syncOffset = value;
                updateOffsetDisplay();
            };
            fetch('/api/lyrics/offset?title=' + encodeURIComponent(data.title) + '&artist=' + encodeURIComponent(data.artist || ''))
                .then(r => r.json())
                .then(d => applyLoadedOffset(d.offset || 0))
                .catch(() => applyLoadedOffset(0));
            
            // 歌詞不在這裡抓 —— iTunes 日文原名還原是非同步的,這一刻的名字可能再過幾秒就變。
            // 等下面 resolving 為 false 再抓,整首歌只抓一次 (見 server.js handleMediaUpdate)
            //
            // 這裡的 title 變了不代表換了一首歌:60 秒重試把名字從原始名換成日文原名時
            // title 也會變,但 trackId (original_*) 沒變。不判斷的話,這裡會搶在
            // fetchAndParseLyrics 自己的 sameTrack 判斷之前把畫面清成 spinner,等重抓撞限流
            // 拿到空結果、sameTrack 判斷讓它「不清畫面」時,畫面已經被清過了 —— 卡在 spinner
            // 動畫,不是「找不到」但一樣是好歌詞消失,而且沒有補救路徑。
            const newTrackId = `${data.original_title || data.title}|||${data.original_artist || data.artist || ''}`;
            currentTrackId = newTrackId;
            if (newTrackId !== displayedTrackId) {
                const scrollPane = document.getElementById('lyrics-scroll');
                if (scrollPane) scrollPane.innerHTML = LYRICS_SPINNER;
                parsedLyrics = [];
            }
            window._lyricsOptions = [];
            const listEl = document.getElementById('lyrics-options-list');
            if (listEl) listEl.innerHTML = '';
            
            const manualTitleEl = document.getElementById('manual-title');
            const manualArtistEl = document.getElementById('manual-artist');
            if (manualTitleEl) manualTitleEl.value = data.title;
            if (manualArtistEl) manualArtistEl.value = data.artist || '';

        } else if (!data.title && lastMediaTitle) {
            // Stopped completely
            lyricSeekFocusIndex = -1;
            lyricsFetchSeq++;
            lastMediaTitle = "";
            lastMediaArtist = "";
            window.currentSongInfo = { title: '', artist: '' };
            window._lyricsOptions = [];
            resetLyricsOptBtn();
            setMarqueeText(document.getElementById('current-title'), "--");
            setMarqueeText(document.getElementById('current-artist'), "--");
            parsedLyrics = [];
            renderLyrics();
            lastLyricsKey = "";
            displayedTrackId = "";
        }

        // 封面**不掛在換歌分支底下**,自己比對前後值。兩個理由:
        //   1. 廣播在封面沒變時會「整個不送 thumbnail 這個鍵」(server.js broadcastMediaState),
        //      所以只有 !== undefined 才動 —— 用 truthy 判斷會在沒送的那幾則把封面打回預設圖。
        //   2. 順帶修掉一個舊洞:封面比歌名晚幾百毫秒才到的話,掛在換歌分支裡的更新早就跑完了,
        //      那首歌會一直顯示上一首的封面直到下次換歌。
        if (data.thumbnail !== undefined && data.thumbnail !== lastThumbnail) {
            lastThumbnail = data.thumbnail;
            const coverImg = document.getElementById('album-cover');
            if (coverImg) {
                coverImg.onload = () => applyCoverColor(coverImg);
                coverImg.src = data.thumbnail
                    ? 'data:image/jpeg;base64,' + data.thumbnail
                    : DEFAULT_COVER;
            }
        }

        // 名字定案 (resolving=false) 才抓歌詞,而且同一個 (歌名, 歌手) 只抓一次。
        // 換歌與「iTunes 還原把名字改掉」都走這裡,不會重複發請求
        if (data.title && !data.resolving) {
            const lyricsKey = `${data.title}|||${data.artist || ''}`;
            if (lyricsKey !== lastLyricsKey) {
                lastLyricsKey = lyricsKey;
                // 歌曲身分用原始名字 (Spotify 每次都送同一份,跨還原穩定);還原前後是同一首
                const trackId = `${data.original_title || data.title}|||${data.original_artist || data.artist || ''}`;
                fetchAndParseLyrics(data.title, data.artist, trackId);
            }
        }

        // Progress is now handled by the rAF interpolation loop

    } catch (err) {
        // Ignore polling errors
    }
}

function openMediaSourceSettings(e) {
    if (e) e.stopPropagation();
    const menu = document.getElementById('settings-menu');
    if (!menu.classList.contains('show')) toggleSettingsMenu();
    if (!document.getElementById('source-section').classList.contains('show')) toggleSourceSection();
    document.getElementById('source-toggle')?.focus();
}

const LYRICS_SPINNER = '<div class="loading-spinner"><i class="fa-solid fa-spinner fa-spin"></i> <span>正在搜尋歌詞...</span></div>';

async function fetchAndParseLyrics(title, artist, trackId = displayedTrackId, retry = false) {
    const scrollPane = document.getElementById('lyrics-scroll');
    const seq = ++lyricsFetchSeq;
    // 同一首歌的重抓 (iTunes 還原改名 / 60 秒重試觸發):不清畫面、不換 spinner ——
    // 換名後的重抓常撞來源限流拿到空的,先清畫面就會把已經抓對的歌詞蓋成「找不到」。
    // 只有換到別首歌 (trackId 不同) 才顯示搜尋中。
    const sameTrack = !!trackId && trackId === displayedTrackId;
    if (!sameTrack) {
        scrollPane.innerHTML = LYRICS_SPINNER;
        parsedLyrics = [];
    }

    const stale = () => seq !== lyricsFetchSeq;   // 有更新的請求進來了,這個結果作廢
    // 外部來源問一輪要半分鐘,光轉圈看不出是在找還是卡住了
    const slowTimer = setTimeout(() => {
        const label = stale() ? null : scrollPane.querySelector('.loading-spinner span');
        if (label) label.textContent = '還在問各家來源，可能要 30 秒…';
    }, 8000);
    try {
        const resp = await fetch(`/api/lyrics/fetch?title=${encodeURIComponent(title)}&artist=${encodeURIComponent(artist)}${retry ? '&retry=1' : ''}`);
        if (stale()) return;
        const data = resp.ok ? await resp.json() : null;
        if (stale()) return;
        if (data && data.lyrics) {
            parseLrcLyrics(data.lyrics);
            renderLyrics();
            displayedTrackId = trackId;
            if (parsedLyrics.length > 0) {
                const lastLyricTime = parsedLyrics[parsedLyrics.length - 1].time;
                songDurationSeconds = Math.max(120, Math.round(lastLyricTime + 15));
            }
        } else {
            // 空結果:同一首已在畫面上就保留原歌詞 (暫時性的限流別蓋掉),換首才顯示找不到。
            // 要用現在的 displayedTrackId 比 —— 等待期間廣播可能已經把歌詞畫上去了
            if (sameTrack || (trackId && trackId === displayedTrackId)) return;
            displayedTrackId = "";
            const status = data?.source === 'no_lyrics' ? 'no_lyrics' : data?.source === 'error' || !resp.ok ? 'error' : 'not_found';
            scrollPane.innerHTML = emptyLyricsHtml(status);
            // 自動搜備選只給沒歌詞的歌:已經有歌詞的每首都搜一輪,等於每次換歌多打三家平台
            if (status === 'not_found' && localStorage.getItem('auto_lyrics_options') === 'true') startOptionsSearch();
        }
    } catch (e) {
        if (stale() || sameTrack) return;
        scrollPane.innerHTML = emptyLyricsHtml('error');
    } finally {
        clearTimeout(slowTimer);
    }
}

function emptyLyricsHtml(status) {
    if (status === 'waiting') return `<div class="lyrics-empty" role="status"><i class="fa-solid fa-music" aria-hidden="true"></i><p>播放一首歌，歌詞就會顯示在這裡。</p><button type="button" onclick="openMediaSourceSettings(event)">檢查音訊來源</button></div>`;
    if (status === 'no_lyrics') return `<div class="lyrics-empty" role="status"><i class="fa-solid fa-music" aria-hidden="true"></i><p>這首歌已標記為無歌詞。</p><button type="button" onclick="searchLyricsOptions()">搜尋備選歌詞</button></div>`;
    if (status === 'error') return `<div class="lyrics-empty" role="status"><i class="fa-solid fa-triangle-exclamation" aria-hidden="true"></i><p>歌詞載入失敗，請稍後重試。</p><button type="button" onclick="reloadCurrentLyrics()">重新載入</button></div>`;
    return `<div class="lyrics-empty" role="status"><i class="fa-solid fa-face-frown" aria-hidden="true"></i><p>找不到這首歌的歌詞。</p><button type="button" onclick="searchLyricsOptions()">搜尋備選歌詞</button><button type="button" onclick="openManualSearch(event)">手動輸入歌名</button></div>`;
}

// 解析本身在 public/js/lrc-parse.js (與測試共用),這裡只負責寫回首頁的全域狀態
function parseLrcLyrics(lrcText) {
    const r = parseLrc(lrcText);
    parsedLyrics = r.lines;
    isUnsyncedLyrics = r.unsynced;
    window.currentSourceProvider = r.source;
    medianLineGap = r.medianGap;
}

function renderLyrics() {
    const pane = document.getElementById('lyrics-scroll');
    // 使用者正捲在別處看 (改假名、開關譯文都會重畫):留在原位,不要拉回正在唱的那句
    const keepTop = autoCenter ? null : pane.scrollTop;
    if (parsedLyrics.length === 0) {
        if (lastMediaTitle) {
            pane.innerHTML = `<div class="lyrics-empty"><i class="fa-solid fa-music"></i><p>純音樂，無人聲歌詞</p></div>`;
        } else {
            pane.innerHTML = emptyLyricsHtml('waiting');
        }
        return;
    }
    
    // 廣播內容裡有沒有羅馬字/譯文行,是 server 的 wantsExtraLine (歌詞區開關 OR 島的第二行選它)
    // 決定的 —— island_line2 選了它,即使這裡的開關是關的,內容照樣帶那一行 (不然島會是空的)。
    // 歌詞面板要照這兩個開關自己再擋一次,不能看「內容裡有沒有」來決定要不要畫。
    const paneSettings = window.__lyricsPaneSettings || {};
    let html = parsedLyrics.map((lyric, index) => {
        let content = `<span>${lyric.text}</span>`;
        // 羅馬字排在歌詞與譯文之間:它是同一句的讀法,比譯文更貼著原句
        if (lyric.romaji && paneSettings.show_romaji) {
            content += `<div class="lyrics-romaji"><span>${lyric.romaji}</span></div>`;
        }
        if (lyric.translation && paneSettings.show_translation) {
            // 內層再包一顆 span:段落循環的綠底只上在 span 上,好貼著文字而不是整行滿寬。
            // 直接給這顆 div 上底色會變方塊,而 width:fit-content 又會讓歌詞對齊 (text-align) 失效
            content += `<div class="lyrics-translation"><span>${lyric.translation}</span></div>`;
        }
        return `<div class="lyrics-line${isUnsyncedLyrics ? ' active' : ''}${lyric.text === '♫' ? ' is-gap' : ''}" id="lyric-line-${index}" data-time="${lyric.time}">${content}</div>`;
    }).join('');
    
    if (isUnsyncedLyrics) html = '<div class="lyrics-note">這份歌詞沒有時間軸，不會跟著播放</div>' + html;
    if (window.currentSourceProvider) {
        html += `<div class="lyrics-note">歌詞提供者: ${window.currentSourceProvider}</div>`;
    }
    
    pane.innerHTML = html;
    activeLyricIndex = -1;
    lyricSeekFocusIndex = -1;
    jumpToActiveLine = true;   // 重畫後第一次置中用瞬移,不要從頂端滑下來
    restoreLoopRange();   // 換頁回來時把上次選好的段落接回來
    paintLoopRange();
    if (keepTop !== null) {
        pane.scrollTop = keepTop;
        jumpToActiveLine = false;
        // 現在就把活動行接回來 (不捲動);留給下一幀的話,行號從 -1 跳過去會被當成 seek 而置中
        syncLyricsToTime(currentInterpolatedPosition - syncOffset + WEB_APP_LYRICS_ADVANCE, true);
    }
}

let paintedPct = null;   // 進度條上次畫的位置;拖曳會動到滑桿,放開時要作廢
function updatePlaybackProgress(position) {
    if (isScrubbing) return;   // 拖曳進度條時別把滑桿拉回播放位置
    const slider = document.getElementById('progress-slider');
    const fill = document.getElementById('progress-fill');
    const currentTimeEl = document.getElementById('current-time');

    // 播放器沒給長度就不猜:假的總長會讓人拖到歌曲以外的地方 (靈動島也是整條收起來)
    const duration = window.currentMediaDuration > 0 ? window.currentMediaDuration : 0;
    window.currentSeekDuration = duration;

    // 每幀都會進來,值沒變就不碰 DOM
    const pct = duration ? Math.min(100, (position / duration) * 100).toFixed(2) : '0';
    if (pct !== paintedPct) {
        paintedPct = pct;
        slider.value = pct;
        fill.style.width = `${pct}%`;
    }
    if (slider.disabled !== !duration) slider.disabled = !duration;
    setTextIfChanged(currentTimeEl, formatTime(position));
    setTextIfChanged(document.getElementById('total-time'), duration ? formatTime(duration) : '--:--');
}

function setTextIfChanged(el, text) {
    if (el && el.textContent !== text) el.textContent = text;
}

// -------------------------------------------------------------
// 逐字卡拉OK填色 —— 實作在 public/js/karaoke.js (歌詞區/靈動島/行動版共用)
// -------------------------------------------------------------
/**
 * 目前這一行的填色。
 *
 * **沒有逐字資料就整行一起變白** (`.lyrics-line.active` 本來的行為)。做過勻速掃光
 * (整句時間平均分給每個字) 又拿掉了:那是猜的,句中有停頓或長音就明顯對不上,
 * 而「一行一行換」至少永遠是對的。
 */
function karaokeFill(lineEl, lyric, position) {
    // **要把 WEB_APP_LYRICS_ADVANCE 減回去。** 傳進來的 position 是「提早 0.25 秒的換行用位置」,
    // 那個提前量是為了讓下一句早一點上畫面 (補償視覺延遲),不是真實播放位置 —— 拿它填色
    // 就是整首歌的每一個字都比聽到的早 250ms,症狀正是「逐字歌詞一直比歌快」。
    // 靈動島早就這樣做了 (island.ejs 的 `now - LEAD`),網頁版一直漏掉這一減。
    // firstElementChild = 歌詞本體那顆 <span>,譯文/羅馬字是後面的 div 所以自然排除
    const real = position - WEB_APP_LYRICS_ADVANCE;
    karaokePaint(lineEl.firstElementChild, lyric.words, (real - lyric.time) * 1000);
}

function syncLyricsToTime(position, skipScroll = false) {
    if (parsedLyrics.length === 0 || isUnsyncedLyrics) return;

    const prevIndex = activeLyricIndex;
    let foundIndex = -1;
    for (let i = 0; i < parsedLyrics.length; i++) {
        if (position >= parsedLyrics[i].time) {
            foundIndex = i;
        } else {
            break;
        }
    }
    if (lyricSeekFocusIndex >= 0) {
        const focusLine = parsedLyrics[lyricSeekFocusIndex];
        if (!focusLine || (isCurrentlyPlaying && position >= focusLine.time)) {
            lyricSeekFocusIndex = -1;
        } else {
            foundIndex = lyricSeekFocusIndex;
        }
    }
    
    if (foundIndex !== activeLyricIndex) {
        if (activeLyricIndex >= 0) {
            const prevLine = document.getElementById(`lyric-line-${activeLyricIndex}`);
            if (prevLine) {
                prevLine.classList.remove('active');
                // 換行時要把填色狀態一起收掉,不然唱過的那一行會整行留白
                karaokeClear(prevLine);
            }
        }

        activeLyricIndex = foundIndex;

        // 回到第一句之前 (按上一首 = 從頭播):沒有行可以置中,捲回最上面並恢復逐句同步
        if (activeLyricIndex < 0 && prevIndex >= 0 && !scrollLocked && !skipScroll) {
            const pane = document.getElementById('lyrics-scroll');
            if (pane) {
                programmaticScrollUntil = performance.now() + 500;
                pane.scrollTo({ top: 0, behavior: 'smooth' });
            }
            autoCenter = true;
            setSyncPanel(false);
        }

        if (activeLyricIndex >= 0) {
            const currentLine = document.getElementById(`lyric-line-${activeLyricIndex}`);
            if (currentLine) {
                currentLine.classList.add('active');
                if (skipScroll) updateSyncPanel();
                else applyAutoScroll(prevIndex);
            }
        }
    }

    // 填色**在早退之外**:行號沒變的每一幀都要更新,那才是「逐字」的意思。
    // 沒有開關 —— 有逐字資料就逐字亮,沒有的話 karaokeFill 自己早退、整行一起變白
    if (activeLyricIndex < 0) return;
    const line = document.getElementById(`lyric-line-${activeLyricIndex}`);
    if (line) karaokeFill(line, parsedLyrics[activeLyricIndex], position);
}

// -------------------------------------------------------------
// Time Offset Adjustment Logic
// -------------------------------------------------------------
function updateOffsetDisplay() {
    const el = document.getElementById('offset-display');
    if (!el) return;
    const sec = parseFloat(syncOffset.toFixed(2)) || 0;   // || 0:把 -0 收成 0
    el.textContent = `${sec > 0 ? '+' : ''}${sec} 秒`;
}

// 面板平常是藏起來的,用快捷鍵調的時候要讓人看得到調到多少
let offsetFlashTimer = 0;
function flashOffsetPanel() {
    const panel = document.getElementById('offset-panel');
    if (!panel) return;
    panel.classList.add('flash');
    clearTimeout(offsetFlashTimer);
    offsetFlashTimer = setTimeout(() => panel.classList.remove('flash'), 1500);
}

function adjustSyncOffset(delta) {
    syncOffset = Math.round((syncOffset + delta) * 1000) / 1000;
    flashOffsetPanel();
    lyricSeekFocusIndex = -1;
    updateOffsetDisplay();
    saveSyncOffset();
    if (parsedLyrics.length > 0 && currentInterpolatedPosition >= 0) {
        syncLyricsToTime(currentInterpolatedPosition - syncOffset + WEB_APP_LYRICS_ADVANCE);
    }
}

function resetSyncOffset() {
    syncOffset = 0;
    lyricSeekFocusIndex = -1;
    updateOffsetDisplay();
    saveSyncOffset();
    if (parsedLyrics.length > 0 && currentInterpolatedPosition >= 0) {
        syncLyricsToTime(currentInterpolatedPosition - syncOffset + WEB_APP_LYRICS_ADVANCE);
    }
}

const saveOffsetLater = createOffsetSaver((payload) => {
    fetch('/api/lyrics/offset', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
        keepalive: true
    }).catch(e => console.error("Failed to save offset", e));
});
window.addEventListener('pagehide', saveOffsetLater.flush);
function saveSyncOffset() {
    saveOffsetLater(lastMediaTitle, lastMediaArtist, syncOffset);
}

let activeHotkeys = {
    advance: '[',
    delay: ']',
    plainPrev: 'ArrowUp',
    plainNext: 'ArrowDown'
};

// 右下角工具列按鈕的快捷鍵:設定 id → 按下要做的事 (預設鍵與 footer.ejs 的 defaultHkMap 一致)
const TOOLBAR_HOTKEYS = {
    'hk-ab-loop':    { def: 'A', run: () => toggleLoopMode() },
    'hk-ruby-edit':  { def: 'E', run: () => toggleRubyEditMode() },
    'hk-lyrics-opt': { def: 'L', run: () => searchLyricsOptions() },
    'hk-reload':     { def: 'R', run: () => reloadCurrentLyrics() },
    'hk-island':     { def: 'D', run: () => toggleIsland() },
    'hk-fullscreen': { def: 'F', run: () => toggleFullscreen() },
};

// 右下角工具列可自訂顯示/隱藏:tool key → 按鈕元素 id (單一真相源)。
// 顯示狀態存 localStorage 'tool-vis-<key>','0'=隱藏,預設顯示 (跟快捷鍵同一套 per-browser)。
const TOOLBAR_TOOLS = [
    { key: 'lyrics-opt', id: 'lyrics-opt-btn' },
    { key: 'ab-loop',    id: 'loop-mode-btn' },
    { key: 'ruby-edit',  id: 'toggle-ruby-mode-btn' },
    { key: 'reload',     id: 'reload-btn' },
    { key: 'island',     id: 'desktop-toggle-btn' },
    { key: 'fullscreen', id: 'fullscreen-btn' },
];

function _toolHideTarget(id) {
    const el = document.getElementById(id);
    if (!el) return null;
    // 備選歌詞包在 .lyrics-opt-wrap (含浮層錨點),要連 wrapper 一起藏
    return el.closest('.lyrics-opt-wrap') || el;
}

window.applyToolbarVisibility = function() {
    TOOLBAR_TOOLS.forEach(({ key, id }) => {
        const target = _toolHideTarget(id);
        if (target) target.classList.toggle('tool-hidden', localStorage.getItem('tool-vis-' + key) === '0');
    });
};

// 設定選單裡的眼睛圖示反映目前狀態
window.refreshToolEyes = function() {
    TOOLBAR_TOOLS.forEach(({ key }) => {
        const eye = document.querySelector(`.hk-eye[data-tool="${key}"]`);
        if (!eye) return;
        const hidden = localStorage.getItem('tool-vis-' + key) === '0';
        eye.classList.toggle('off', hidden);
        const icon = eye.querySelector('i');
        if (icon) icon.className = hidden ? 'fa-solid fa-eye-slash' : 'fa-solid fa-eye';
    });
};

window.toggleToolVisibility = function(key) {
    const hidden = localStorage.getItem('tool-vis-' + key) === '0';
    if (hidden) localStorage.removeItem('tool-vis-' + key); // 回到預設顯示
    else localStorage.setItem('tool-vis-' + key, '0');
    window.applyToolbarVisibility();
    window.refreshToolEyes();
};

window.resetToolVisibility = function() {
    TOOLBAR_TOOLS.forEach(({ key }) => localStorage.removeItem('tool-vis-' + key));
    window.applyToolbarVisibility();
    window.refreshToolEyes();
};

document.addEventListener('DOMContentLoaded', window.applyToolbarVisibility);

window.updateActiveHotkeys = function() {
    activeHotkeys.advance = localStorage.getItem('hk-advance') || 'ArrowLeft';
    activeHotkeys.delay = localStorage.getItem('hk-delay') || 'ArrowRight';
    activeHotkeys.plainPrev = localStorage.getItem('hk-plain-prev') || 'ArrowUp';
    activeHotkeys.plainNext = localStorage.getItem('hk-plain-next') || 'ArrowDown';
};
window.updateActiveHotkeys();

document.addEventListener('keydown', (e) => {
    // Ignore keydown if typing in an input, textarea, or an inline-editable ruby
    if (['INPUT', 'TEXTAREA', 'SELECT'].includes(e.target.tagName) || e.target.isContentEditable) return;
    
    let keyName = e.key.length === 1 ? e.key.toUpperCase() : e.key;
    if (keyName === ' ') keyName = 'Space';
    
    let prefix = '';
    if (e.ctrlKey) prefix += 'Ctrl+';
    if (e.altKey) prefix += 'Alt+';
    if (e.shiftKey && e.key.length > 1) prefix += 'Shift+';
    
    const fullKey = prefix + keyName;
    
    // advance = 讓歌詞提早出現 = 負偏移,對應畫面左邊的「−」鈕 (預設 ArrowLeft);delay 反之。
    // 以前這兩個是反的:按 ArrowRight 會得到 -100ms,跟它正上方的「+」鈕相反。
    // 多按一個 Shift = 一次 1 秒 (錯位好幾秒時不必按幾十下)
    const bareKey = prefix.replace('Shift+', '') + keyName;
    const offsetStep = (hk) => fullKey === hk ? (e.shiftKey && !hk.includes('Shift+') ? 1 : 0.1)
        : e.shiftKey && bareKey === hk ? 1 : 0;
    if (offsetStep(activeHotkeys.advance)) {
        e.preventDefault();
        adjustSyncOffset(-offsetStep(activeHotkeys.advance));
    } else if (offsetStep(activeHotkeys.delay)) {
        e.preventDefault();
        adjustSyncOffset(offsetStep(activeHotkeys.delay));
    } else if (fullKey === activeHotkeys.plainPrev) {
        e.preventDefault();
        stepLyric(-1);
    } else if (fullKey === activeHotkeys.plainNext) {
        e.preventDefault();
        stepLyric(1);
    } else if (e.key === 'Escape' && document.body.classList.contains('window-maximized')) {
        // 放大模式不是 Fullscreen API,瀏覽器沒有內建的 ESC 離開行為,要自己補。
        // 但 ESC 同時也用來關浮層 (備選歌詞視窗、設定選單那兩個 document keydown 監聽在
        // 這支之後才註冊,同一次按鍵兩邊都會跑) —— 浮層開著時讓它先關,不要連放大模式一起退出,
        // 不然「先關浮層」跟「順便退出放大模式」會疊在同一次按鍵發生,使用者只想關浮層。
        const optModal = document.getElementById('lyrics-options-modal');
        const menu = document.getElementById('settings-menu');
        const spot = document.getElementById('spot-panel');
        const modalOpen = [optModal, menu, spot].some((el) => el && el.classList.contains('show'));
        if (!modalOpen) toggleFullscreen();
    } else {
        for (const [id, hk] of Object.entries(TOOLBAR_HOTKEYS)) {
            if (fullKey === (localStorage.getItem(id) || hk.def)) {
                e.preventDefault();
                hk.run();
                return;
            }
        }
        // 焦點在按鈕/連結上時空白鍵是「按下它」,不搶
        if (fullKey === 'Space' && !e.target.closest('button, a, [role="button"]')) {
            e.preventDefault();
            if (!e.repeat) mediaAction('playpause');
        }
    }
});

// -------------------------------------------------------------
// Desktop Launch Logic
// -------------------------------------------------------------
async function checkDesktopStatus() {
    try {
        const res = await fetch('/api/island/status');
        const data = await res.json();
        const toggle = document.getElementById('desktop-toggle-btn');
        if (toggle) {
            toggle.classList.toggle('active', data.isRunning);
        }
    } catch (e) {}
}

document.addEventListener('DOMContentLoaded', checkDesktopStatus);

async function toggleIsland() {
    const toggle = document.getElementById('desktop-toggle-btn');
    if (toggle) toggle.disabled = true;

    try {
        const resp = await fetch('/api/island/toggle', { method: 'POST' });
        const result = await resp.json();

        if (resp.ok && result.success) {
            showToast(result.action === 'started' ? '靈動島已啟動！' : '靈動島已關閉！', 'fa-solid fa-rocket');
            if (toggle) toggle.classList.toggle('active', result.action === 'started');
        } else if (result.available === false) {
            // 純 node (npm start) 沒有 Electron 主進程,島這個視窗不存在
            showToast('靈動島需要桌面版 Kanaric', 'fa-solid fa-circle-info');
        } else {
            showToast('操作失敗。', 'fa-solid fa-circle-xmark');
            checkDesktopStatus();
        }
    } catch (err) {
        showToast('連線失敗。', 'fa-solid fa-circle-xmark');
        checkDesktopStatus();
    } finally {
        setTimeout(() => {
            if (toggle) toggle.disabled = false;
        }, 1000);
    }
}

// 進度條跳轉:點擊/拖曳放開時 seek。拖曳中只更新畫面,放開才真的跳
// (app.js 在 footer 的播放列之前載入,滑桿要等 DOM 齊了才抓得到)
let isScrubbing = false;
document.addEventListener('DOMContentLoaded', function initProgressSeek() {
    const slider = document.getElementById('progress-slider');
    if (!slider) return;
    slider.addEventListener('pointerdown', () => { isScrubbing = true; });
    // 值沒變就不會有 change (點在原位、拖出去又拖回來),只靠它的話進度條會一直凍著。
    // 晚一幀才解除:change 緊跟在 pointerup 後面,先解除的話滑桿會被拉回播放位置,讀到的就是舊值
    const endScrub = () => requestAnimationFrame(() => { isScrubbing = false; paintedPct = null; });
    slider.addEventListener('pointerup', endScrub);
    slider.addEventListener('pointercancel', endScrub);
    // 原生的方向鍵一下只走 step (0.01%),等於沒動卻每次都送一次 seek
    slider.addEventListener('keydown', (e) => {
        const dir = { ArrowLeft: -1, ArrowDown: -1, ArrowRight: 1, ArrowUp: 1 }[e.key];
        if (!dir) return;
        e.preventDefault();
        const max = window.currentSeekDuration || 0;
        if (max) seekTo(Math.max(0, Math.min(max - 1, currentInterpolatedPosition + dir * 5)));
    });
    slider.addEventListener('input', () => {
        const fill = document.getElementById('progress-fill');
        if (fill) fill.style.width = `${slider.value}%`;
        const t = document.getElementById('current-time');
        if (t) t.textContent = formatTime(slider.value / 100 * (window.currentSeekDuration || 0));
    });
    slider.addEventListener('change', () => {
        isScrubbing = false;
        paintedPct = null;
        seekTo(slider.value / 100 * (window.currentSeekDuration || 0));
    });
});

document.addEventListener('mousemove', (e) => {
    const wrapper = e.target.closest('.slider-wrapper');
    if (!wrapper) return;
    const tip = wrapper.querySelector('.seek-tooltip');
    if (!tip) return;
    const rect = wrapper.getBoundingClientRect();
    const ratio = Math.min(1, Math.max(0, (e.clientX - rect.left) / rect.width));
    tip.style.left = `${ratio * 100}%`;
    tip.textContent = formatTime(ratio * (window.currentSeekDuration || 0));
    const hover = wrapper.querySelector('.progress-hover-fill');
    if (hover) hover.style.width = `${ratio * 100}%`;
});

function formatTime(totalSeconds) {
    const minutes = Math.floor(totalSeconds / 60);
    const seconds = Math.floor(totalSeconds % 60);
    return `${minutes}:${seconds < 10 ? '0' : ''}${seconds}`;
}

function escapeHtml(text) {
    if (!text) return '';
    const map = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#039;' };
    return text.replace(/[&<>"']/g, function(m) { return map[m]; });
}


let currentEditingRuby = null;
let isRubyEditMode = false;

window.toggleRubyEditMode = function(silent = false) {
    isRubyEditMode = !isRubyEditMode;
    const btn = document.getElementById('toggle-ruby-mode-btn');
    if (btn) btn.classList.toggle('active', isRubyEditMode);
    document.body.classList.toggle('ruby-edit-mode', isRubyEditMode);
    localStorage.setItem('rubyEditMode', isRubyEditMode ? 'true' : 'false');   // 換頁後接回
    // 跟段落循環互斥 (兩者都要吃歌詞的點擊)
    const droppedLoop = isRubyEditMode && isLoopMode;
    if (droppedLoop) toggleLoopMode();
    if (isRubyEditMode && silent !== true) {
        showToast((droppedLoop ? '已關閉段落循環。' : '') + '點漢字改假名：Enter 儲存、Esc 取消、雙擊還原', 'fa-solid fa-pen', 5000);
    }
};

// -------------------------------------------------------------
// 段落循環 (練唱):選 A、B 兩句,唱完 B 就跳回 A
// -------------------------------------------------------------
window.toggleLoopMode = function() {
    isLoopMode = !isLoopMode;
    const btn = document.getElementById('loop-mode-btn');
    if (btn) btn.classList.toggle('active', isLoopMode);
    document.body.classList.toggle('loop-mode', isLoopMode);
    localStorage.setItem('loopMode', isLoopMode ? 'true' : 'false');   // 換頁後接回
    if (isLoopMode) {
        // 循環模式跟編輯假名模式互斥 (兩者都要吃歌詞的點擊)
        if (isRubyEditMode) toggleRubyEditMode();
    } else {
        clearLoop();
    }
};

function clearLoop() {
    loopA = null;
    loopB = null;
    localStorage.removeItem('loopRange');
    document.querySelectorAll('.lyrics-line.loop-range').forEach(el => el.classList.remove('loop-range'));
}

// 選好的段落也要跨頁保留。存歌名一起比對 —— 行號只對得上同一首歌的同一份歌詞
function saveLoopRange() {
    if (loopA === null) return;
    localStorage.setItem('loopRange', JSON.stringify({
        title: lastMediaTitle, artist: lastMediaArtist, a: loopA, b: loopB
    }));
}

function restoreLoopRange() {
    if (loopA !== null || !lastMediaTitle) return;
    try {
        const saved = JSON.parse(localStorage.getItem('loopRange') || 'null');
        if (!saved || saved.title !== lastMediaTitle || saved.artist !== lastMediaArtist) return;
        if (saved.a >= parsedLyrics.length || saved.b >= parsedLyrics.length) return;
        loopA = saved.a;
        loopB = saved.b;
    } catch (e) {}
}

// 循環到哪裡:B 唱完 = 下一句開頭;B 已是最後一句就唱到歌曲結束。
// 間奏防護:B 到下一句若遠超一句長 (= 尾段間奏),提早在「B + 一句長」跳回,不整段間奏跟著循環。
function loopEndTime() {
    const b = parsedLyrics[loopB];
    const next = parsedLyrics[loopB + 1];
    const hardEnd = next ? next.time + syncOffset
        : (window.currentMediaDuration > 0 ? window.currentMediaDuration : songDurationSeconds + syncOffset);
    const cap = b.time + syncOffset + medianLineGap * LOOP_TAIL_FACTOR;
    return Math.min(hardEnd, cap, window.currentMediaDuration > 0 ? window.currentMediaDuration : Infinity);
}

function pickLoopLine(line) {
    const index = parseInt(line.id.replace('lyric-line-', ''), 10);
    if (isNaN(index)) return;

    if (loopA === null || loopB !== null) {
        // 第一次點,或已經選好一組要重選
        clearLoop();
        loopA = index;
        showToast('再點一句當終點 (點同一句 = 單句循環)', 'fa-solid fa-bookmark');
    } else {
        loopB = index;   // 再點同一句 = 單句循環
        if (loopB < loopA) [loopA, loopB] = [loopB, loopA];   // 由下往上點也算數
        saveLoopRange();
        seekToLyric(parsedLyrics[loopA].time, loopA);
        showToast(loopA === loopB
            ? `循環第 ${loopA + 1} 句`
            : `循環第 ${loopA + 1} – ${loopB + 1} 句`, 'fa-solid fa-bookmark');
    }
    paintLoopRange();
}

// 歌詞重畫 (換假名、重新載入) 後 DOM 是全新的,標記要重上
function paintLoopRange() {
    if (loopA === null) return;
    const end = loopB === null ? loopA : loopB;
    for (let i = loopA; i <= end; i++) {
        const el = document.getElementById('lyric-line-' + i);
        if (el) el.classList.add('loop-range');
    }
}

// 點句與循環回 A 共用半秒準備時間。進度條直接走 seekTo,仍精確跳到指定位置。
// 提前期間保持所選句的視覺焦點；播放進入該句後才交回自然同步。
const LYRIC_SEEK_PREROLL = 0.5;
function seekToLyric(lyricTime, lyricIndex = -1) {
    seekTo(Math.max(0, lyricTime + syncOffset - LYRIC_SEEK_PREROLL));
    lyricSeekFocusIndex = parsedLyrics[lyricIndex] ? lyricIndex : -1;
    if (lyricSeekFocusIndex >= 0) {
        const previousIndex = activeLyricIndex;
        syncLyricsToTime(currentInterpolatedPosition - syncOffset + WEB_APP_LYRICS_ADVANCE);
        if (previousIndex === activeLyricIndex) {
            autoCenter = true;
            applyAutoScroll(activeLyricIndex);
        }
    }
}

// 跳到指定秒數 (播放位置):先在本地跳好,不等系統回報 —— 暫停時系統回報位置很慢甚至不回報
function seekTo(sec) {
    lyricSeekFocusIndex = -1;
    currentInterpolatedPosition = sec;
    clockCorrection = 0;
    updatePlaybackProgress(sec);
    // 在系統真的跳到位之前,別讓 pollSystemMedia 用舊位置把我們拉回去
    pendingSeekTarget = sec;
    pendingSeekUntil = performance.now() + 3000;
    fetch('/api/seek', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ position: sec })
    });
}

document.getElementById('lyrics-scroll').addEventListener('click', (e) => {
    if (isRubyEditMode) {
        // 只認 editable-ruby:kata-ruby 沒有 data-orig/data-hira,讓它進編輯會存出一筆
        // word 是 undefined 的 word_corrections
        const ruby = e.target.closest('ruby.editable-ruby');
        if (ruby && ruby !== currentEditingRuby) startRubyEdit(ruby);
        return;
    }

    const line = e.target.closest('.lyrics-line');
    if (!line) return;

    if (isLoopMode) {
        pickLoopLine(line);
        return;   // 循環模式下點歌詞是選 A/B,不是 seek
    }

    if (isUnsyncedLyrics) return;   // 沒有時間軸 (data-time 是 -1),跳過去只會回到開頭

    // Seek mode
    const timeSec = line.getAttribute('data-time');
    if (timeSec) seekToLyric(parseFloat(timeSec), parseInt(line.id.replace('lyric-line-', ''), 10));
});

// 就地編輯假名:直接把 <rt> 變成可編輯,不開視窗
let editingRt = null;
let rubyEditOriginal = '';   // 整個斷詞的讀音,存進 DB 的單位
let rubyEditRtOriginal = ''; // 這個 <rt> 原本顯示的字,可能只是整詞讀音的一部分

function placeCaretAtEnd(el) {
    const range = document.createRange();
    range.selectNodeContents(el);
    range.collapse(false);
    const sel = window.getSelection();
    sel.removeAllRanges();
    sel.addRange(range);
}

function startRubyEdit(ruby) {
    finishRubyEdit(false);

    let rt = ruby.querySelector('rt');
    if (!rt) {
        rt = document.createElement('rt');
        ruby.appendChild(rt);
    }
    // 就地編輯這個 rt 自己的字,不要把整詞讀音塞進來 (噛み締め 的 噛 只該顯示 か)
    rubyEditRtOriginal = rt.textContent || '';
    rubyEditOriginal = ruby.dataset.hira || rubyEditRtOriginal;

    currentEditingRuby = ruby;
    editingRt = rt;
    ruby.classList.add('editing');
    rt.contentEditable = 'true';
    rt.spellcheck = false;
    // 編輯中別讓自動捲動把字帶走
    scrollLocked = true;

    rt.focus();
    const range = document.createRange();
    range.selectNodeContents(rt);
    const sel = window.getSelection();
    sel.removeAllRanges();
    sel.addRange(range);

    rt.addEventListener('blur', () => {
        if (editingRt === rt) finishRubyEdit(true);
    });
}

async function finishRubyEdit(save) {
    if (!currentEditingRuby || !editingRt) return;

    const ruby = currentEditingRuby;
    const rt = editingRt;
    const kanji = ruby.dataset.orig || '';
    const newPart = romajiToHiragana(rt.textContent.trim(), true);

    currentEditingRuby = null;
    editingRt = null;
    rt.contentEditable = 'false';
    ruby.classList.remove('editing');

    // word_corrections 的單位是整個斷詞,但這個 ruby 可能只佔整詞讀音的一段
    // (噛み締め=かみしめ 拆成 噛(か) 與 締(し)),所以把改過的那段拼回整詞
    const hs = parseInt(ruby.dataset.hs, 10);
    const hlen = parseInt(ruby.dataset.hlen, 10);
    const newHira = Number.isNaN(hs)
        ? newPart
        : rubyEditOriginal.slice(0, hs) + newPart + rubyEditOriginal.slice(hs + hlen);

    // 取消或沒改動:還原成這個 <rt> 原本的字
    if (!save || !kanji || newPart === rubyEditRtOriginal) {
        rt.textContent = rubyEditRtOriginal;
        if (!rubyEditRtOriginal) ruby.removeChild(rt);
        endRubyLock();
        return;
    }

    // 先更新畫面,再去打 API。存檔後 server 會廣播 lyrics_updated,同一個詞在別行的也一起更新
    ruby.dataset.hira = newHira;
    if (!newPart) ruby.removeChild(rt);

    try {
        const resp = await fetch('/api/furigana/correct', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                title: lastMediaTitle,
                artist: lastMediaArtist,
                orig: kanji,
                hira: newHira
            })
        });
        if (resp.ok) {
            showToast('假名已更新', 'fa-solid fa-check', 1500);
        } else {
            showToast('儲存失敗', 'fa-solid fa-xmark', 2000);
        }
    } catch (e) {
        console.error(e);
        showToast('儲存失敗', 'fa-solid fa-xmark', 2000);
    }
    if (!editingRt) endRubyLock();   // 存檔途中又點開下一個字的話,鎖留給它
}

// 編輯結束只解鎖,不強制捲回正在唱的那句 —— 改的常常是別句,拉走就找不到下一個要改的字
function endRubyLock() {
    scrollLocked = false;
    updateSyncPanel();
}

const lyricsScrollPane = document.getElementById('lyrics-scroll');

lyricsScrollPane.addEventListener('input', (e) => {
    if (!editingRt || e.target !== editingRt) return;
    const converted = romajiToHiragana(editingRt.textContent);
    if (converted !== editingRt.textContent) {
        editingRt.textContent = converted;
        placeCaretAtEnd(editingRt);
    }
});

lyricsScrollPane.addEventListener('keydown', (e) => {
    if (!editingRt) return;
    if (e.key === 'Enter') {
        e.preventDefault();
        finishRubyEdit(true);
    } else if (e.key === 'Escape') {
        e.preventDefault();
        finishRubyEdit(false);
    }
});

// 雙擊:刪掉自訂讀音,回到自動判讀的假名
lyricsScrollPane.addEventListener('dblclick', async (e) => {
    if (!isRubyEditMode) return;
    const ruby = e.target.closest('ruby');
    if (!ruby) return;

    // 雙擊的第一下已經進入編輯狀態了,先取消掉
    if (currentEditingRuby === ruby) finishRubyEdit(false);

    const kanji = ruby.dataset.orig;
    if (!kanji) return;

    try {
        const resp = await fetch('/api/furigana/reset', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ title: lastMediaTitle, artist: lastMediaArtist, orig: kanji })
        });
        const data = await resp.json();
        if (!resp.ok) throw new Error(data.error);
        showToast(data.removed ? '已回復原本的假名' : '這個字沒有改過', 'fa-solid fa-rotate-left', 1500);
    } catch (err) {
        console.error(err);
        showToast('回復失敗', 'fa-solid fa-xmark', 2000);
    }
});

// -------------------------------------------------------------
// Window Maximize / Zoom Mode Logic
// -------------------------------------------------------------
function toggleFullscreen() {
    const isMaximized = document.body.classList.toggle('window-maximized');
    localStorage.setItem('zoomModeActive', isMaximized ? 'true' : 'false');

    // 版面是瞬間換的 (那批 body.window-maximized 規則全是 !important 的幾何值,側欄直接 display:none,
    // 沒有任何 transition),所以下一幀量得到新版面就對正,而且要瞬移 —— 平滑捲動會讓歌詞在切換完
    // 之後才明顯滑一段,看起來像畫面自己動了一下。
    // 使用者自己捲開了就不動他看的位置。
    requestAnimationFrame(() => {
        if (!autoCenter || scrollLocked) return updateSyncPanel();
        jumpToActiveLine = true;
        centerActiveLine();
    });
}
