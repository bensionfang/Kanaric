// 從 views/footer.ejs 原樣搬出來的每頁共用邏輯 (設定選單 / 播放列 / WebSocket / 導覽)。
// 搬出來的唯一理由是快取:內嵌在 footer 時這 1000 行每次換頁都要重傳一次 (~60KB)。
// 需要 EJS 插值的那幾行 (window.__initialMedia 等) 留在 footer.ejs 裡,在這支之前跑。
// 這支刻意**不加 defer** —— 它要在原本內嵌的那個位置同步執行,順序與時機才跟改版前一致。

        // ── 每頁共用的無障礙小工具 ──
        // 開關型按鈕:亮燈與「已按下」一起設,少一個就是看得到、聽不到
        function setPressed(el, on) {
            if (!el) return;
            el.classList.toggle('active', !!on);
            el.setAttribute('aria-pressed', String(!!on));
        }
        // 日文字串標語言:整頁是 zh-TW,不標的話報讀軟體用中文唸、中文字型缺的字也會換字型。
        // 只認假名 (全漢字的歌名分不出來)。stats.ejs / explore.js 各有一份同樣的 jaAttr,這裡不能同名
        const hasKana = (s) => /[\u3040-\u30ff]/.test(String(s || ''));
        const langAttr = (s) => (hasKana(s) ? ' lang="ja"' : '');
        const setLang = (el, s) => { if (hasKana(s)) el.lang = 'ja'; else el.removeAttribute('lang'); };
        // JS 的平滑捲動不吃 CSS 的 prefers-reduced-motion,要自己看
// 頁內換畫面:dir > 0 往裡面走 (從右邊進來),< 0 返回 (從左邊),0 只淡入
window.slideIn = (el, dir = 0) => {
    if (!el || matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    el.animate([{ opacity: 0, transform: `translateX(${Math.sign(dir) * 32}px)` }, { opacity: 1, transform: 'none' }], { duration: 260, easing: 'cubic-bezier(.2,.7,.2,1)' });
};
        const smoothScroll = () => (matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth');
        // 隨機/循環的亮燈 (首頁與其他頁共用)
        function paintPlayModes({ shuffle, repeat }) {
            setPressed(document.getElementById('shuffle-btn'), shuffle);
            const btn = document.getElementById('repeat-btn');
            if (!btn) return;
            const mode = repeat || 0;   // 0=關閉 1=單曲 2=整張清單
            btn.classList.toggle('active', mode !== 0);
            btn.dataset.mode = mode;
            btn.setAttribute('aria-label', '循環播放：' + ['關', '單曲', '清單'][mode]);
        }
        // 進度條唸「1:23，共 3:45」而不是百分比。只在操作它的時候更新,每秒都寫的話報讀軟體會一直唸
        {
            const slider = document.getElementById('progress-slider');
            const text = (id) => document.getElementById(id).textContent;
            const say = () => requestAnimationFrame(() => slider.setAttribute('aria-valuetext', `${text('current-time')}，共 ${text('total-time')}`));
            ['focus', 'input', 'keydown', 'change'].forEach((ev) => slider.addEventListener(ev, say));
        }

        // ── 視窗 (確認框、編輯器的貼上與別名) ──
        // 開著時背後整個 inert:Tab 不會跑到後面,也按不到。視窗要掛在 <body> 底下才不會連自己一起 inert
        const modalStack = [];
        function syncInert() {
            document.querySelector('.app-container').inert = modalStack.length > 0;
            modalStack.forEach((m, i) => { m.el.inert = i < modalStack.length - 1; });
        }
        // keepOpen:點遮罩時回 true 就不關 (例如貼上框裡有字)
        function openModal(id, { focus, onClose, keepOpen } = {}) {
            const el = document.getElementById(id);
            window.dispatchEvent(new Event('kanaric-modal-open'));
            modalStack.push({ el, back: document.activeElement, onClose, keepOpen });
            syncInert();
            el.classList.add('show');
            // visibility 有 transition (按鈕自己的也有),當下那一刻還是 hidden、聚焦不了
            setTimeout(() => { if (modalStack[modalStack.length - 1]?.el === el) document.getElementById(focus)?.focus(); }, 50);
        }
        function closeModal(value) {
            const m = modalStack.pop();
            if (!m) return;
            m.el.classList.remove('show');
            m.el.inert = false;
            syncInert();
            if (m.back && m.back.isConnected) m.back.focus();
            if (m.onClose) m.onClose(value);
        }
        document.addEventListener('keydown', (e) => {
            if (e.key !== 'Escape' || e.isComposing) return;
            if (modalStack.length) {
                e.stopImmediatePropagation();   // 一次 Esc 只關最上面那個,底下的選單與浮層留著
                return closeModal(false);
            }
            // 下拉清單開著時讓它先關 (select-menu.js)
            const menu = document.getElementById('settings-menu');
            if (menu.classList.contains('show') && !document.querySelector('.sel-pop')) {
                // 子選單開著就先關它,再按一次才關整個選單
                const open = MENU_SECTIONS.find((k) => document.getElementById(k + '-section').classList.contains('show'));
                if (open) {
                    setSection(open, false);
                    return document.getElementById(open + '-toggle').focus();
                }
                closeSettingsMenu();
                document.getElementById('menu-dots-btn').focus();
            }
        });
        document.addEventListener('pointerdown', (e) => {
            const top = modalStack[modalStack.length - 1];
            if (!top || e.target !== top.el || (top.keepOpen && top.keepOpen())) return;
            closeModal(false);
        });
        document.getElementById('confirm-ok').onclick = () => closeModal(true);
        document.getElementById('confirm-cancel').onclick = () => closeModal(false);
        function confirmDialog(message, { okText = '確認', cancelText = '取消', danger = false } = {}) {
            const $ = (id) => document.getElementById(id);
            $('confirm-message').textContent = message;
            $('confirm-ok').textContent = okText;
            $('confirm-cancel').textContent = cancelText;
            $('confirm-ok').classList.toggle('danger', danger);
            return new Promise((resolve) => openModal('confirm-modal', { focus: danger ? 'confirm-cancel' : 'confirm-ok', onClose: resolve }));
        }

        // ── 設定選單 ──
        // 從別的按鈕打開選單時 (「到設定連接」那類),同一下 click 會冒泡到下面的「點外面就關」,
        // 選單一閃就沒了。這一下先不算
        let menuOpening = false;
        function holdMenu() {
            menuOpening = true;
            setTimeout(() => { menuOpening = false; }, 0);
        }

        function toggleSettingsMenu(e) {
            if (e) e.stopPropagation();
            const menu = document.getElementById('settings-menu');
            if (!menu) return;
            if (menu.classList.contains('show')) return closeSettingsMenu();
            // 放大模式把側欄 (連同選單) 整個藏起來,要先退出才看得到
            if (document.body.classList.contains('window-maximized')) toggleFullscreen();
            // 別的浮層靠「點外面」自己收,上面的 stopPropagation 會擋掉它們
            if (typeof closeLyricsModal === 'function') closeLyricsModal();
            closeSpotifyPanel();
            holdMenu();
            menu.classList.add('show');
            fitMenu();
            document.getElementById('menu-dots-btn').setAttribute('aria-expanded', 'true');
        }

        // 畫面放大 (Ctrl +) 或螢幕縮放很大時,選單比視窗高、下半部點不到,而它不能自己捲 (子選單會被裁掉)
        // → 整個縮到放得下。平常放得下就不動
        function fitMenu() {
            const menu = document.getElementById('settings-menu');
            if (!menu.classList.contains('show')) return;
            menu.style.zoom = '';
            const room = window.innerHeight - 8 - menu.offsetParent.getBoundingClientRect().top - menu.offsetTop;
            if (menu.offsetHeight > room) menu.style.zoom = Math.max(0.4, room / menu.offsetHeight);
        }
        window.addEventListener('resize', fitMenu);   // 要排在下面子選單那個 resize 之前:它的位置吃縮放比例

        function setSection(key, open) {
            document.getElementById(key + '-section')?.classList.toggle('show', open);
            const btn = document.getElementById(key + '-toggle');
            if (!btn) return;
            btn.classList.toggle('open', open);
            btn.setAttribute('aria-expanded', String(open));
        }

        // 收設定選單時,飛出去的子選單也要一起收,否則下次打開它還開著。
        // 名單一律走 MENU_SECTIONS —— 以前這裡寫死三個 key,新增小節就會漏收。
        function closeSettingsMenu() {
            document.getElementById('settings-menu')?.classList.remove('show');
            document.getElementById('menu-dots-btn')?.setAttribute('aria-expanded', 'false');
            MENU_SECTIONS.forEach((k) => setSection(k, false));
        }

        document.addEventListener('click', (e) => {
            if (menuOpening) return;
            // 迷你導覽進行中要框住選單裡的元素,點導覽卡 (在選單外) 不能把選單收掉
            if (tourIndex >= 0 && currentTour !== tourSteps) return;
            const menu = document.getElementById('settings-menu');
            if (!menu || !menu.classList.contains('show')) return;
            // 下拉清單 (select-menu.js) 與確認視窗掛在 <body> 底下,但都是從選單裡開的,點它們不算點外面
            if (e.target.closest && e.target.closest('.sel-pop, .modal-overlay')) return;
            // 點了之後自己被重畫掉的按鈕 (重新掃描) 已經不在選單裡了
            if (!e.target.isConnected) return;
            if (!menu.contains(e.target)) closeSettingsMenu();
        });

        // 子選單直接在設定選單旁展開,同時只開一個 (手風琴)。
        const MENU_SECTIONS = ['lyricsrc', 'spotify', 'aianalyze', 'island', 'hotkeys', 'source', 'data'];
        function toggleMenuSection(e, key) {
            if (e) e.stopPropagation();
            const sec = document.getElementById(key + '-section');
            if (!sec) return;
            const open = !sec.classList.contains('show');
            MENU_SECTIONS.forEach((k) => setSection(k, open && k === key));
            if (open) {
                holdMenu();
                placeSection(key);
                // 音訊來源:每次展開才掃一次媒體 session,關掉的 app 不會留在清單
                if (key === 'source') loadMediaSources();
                // 資料用量要掃全表,展開才查 —— 每次開設定選單都算沒必要
                if (key === 'data') loadDbUsage();
                // 島可能被系統匣或播放列那顆按鈕開關過,展開時問一次現況
                if (key === 'island') refreshIslandToggle();
                if (key === 'aianalyze') loadAiConfig();
            }
        }
        // 上緣對齊點的那一列,放不下就往上推。上面留 40px 給視窗的拖曳區 (那一帶點不到)。
        // 用 offsetTop/offsetHeight 而不是 getBoundingClientRect:展開動畫有 scale,量到的會偏小
        function placeSection(key) {
            const sec = document.getElementById(key + '-section');
            const menu = document.getElementById('settings-menu');
            const z = Number(menu.style.zoom) || 1;   // 選單縮小時 (fitMenu),裡面的長度都是縮小前的
            const menuTop = menu.offsetParent.getBoundingClientRect().top + parseFloat(getComputedStyle(menu).top) + menu.clientTop;
            const row = document.getElementById(key + '-toggle').offsetTop;
            const max = (window.innerHeight - 12 - menuTop) / z - sec.offsetHeight;
            sec.style.top = Math.max((40 - menuTop) / z, Math.min(row, max)) + 'px';
        }
        // 內容晚到 (來源清單、用量) 會變高,視窗也會變,都要重新擺
        const sectionSizes = new ResizeObserver((entries) => entries.forEach(({ target }) => {
            if (target.classList.contains('show')) placeSection(target.id.replace('-section', ''));
        }));
        MENU_SECTIONS.forEach((k) => { const el = document.getElementById(k + '-section'); if (el) sectionSizes.observe(el); });
        window.addEventListener('resize', () => MENU_SECTIONS.forEach((k) => {
            if (document.getElementById(k + '-section')?.classList.contains('show')) placeSection(k);
        }));
        function toggleHotkeysSection(e) { toggleMenuSection(e, 'hotkeys'); }
        function toggleSourceSection(e) { toggleMenuSection(e, 'source'); }
        function toggleDataSection(e) { toggleMenuSection(e, 'data'); }
        function toggleIslandSection(e) { toggleMenuSection(e, 'island'); }

        // -------------------------------------------------------------
        // 靈動島
        // -------------------------------------------------------------
        // 選單裡的「顯示靈動島」跟播放列那顆按鈕、系統匣選單是同一個狀態,三邊都要對得上
        function paintIsland(open) {
            setPressed(document.getElementById('desktop-toggle-btn'), open);
            const el = document.getElementById('setting-island-on');
            if (el) el.checked = open;
        }
        async function refreshIslandToggle() {
            try {
                const d = await (await fetch('/api/island/status')).json();
                paintIsland(!!d.isRunning);
                document.getElementById('setting-island-on').disabled = d.available === false;   // 純 node 模式沒有島
            } catch (e) {}
        }
        // open 有給 = 設成那個狀態 (設定選單的開關);沒給 = 切換 (播放列按鈕、快捷鍵)
        async function toggleIsland(open) {
            const btn = document.getElementById('desktop-toggle-btn');
            if (btn) btn.disabled = true;
            try {
                const resp = await fetch('/api/island/toggle', {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify(typeof open === 'boolean' ? { open } : {})
                });
                const d = await resp.json();
                if (d.available === false) showToast('靈動島需要桌面版 Kanaric', 'fa-solid fa-circle-info');
                else if (!resp.ok || !d.success) throw new Error();
                else {
                    paintIsland(d.action === 'started');
                    showToast(d.action === 'started' ? '靈動島已開啟' : '靈動島已關閉', 'fa-solid fa-mobile-screen');
                }
                if (!d.success) refreshIslandToggle();
            } catch (e) {
                showToast('靈動島開關失敗', 'fa-solid fa-circle-xmark');
                refreshIslandToggle();   // 開關退回真正的狀態
            } finally {
                setTimeout(() => { if (btn) btn.disabled = false; }, 1000);
            }
        }

        // 島只顯示 1 行時「第二行顯示」沒有作用,停用它免得使用者以為改了會生效
        function syncIslandLine2() {
            const lines = document.getElementById('setting-island-lines');
            const line2 = document.getElementById('setting-island-line2');
            if (lines && line2) line2.disabled = lines.value === '1';
        }
        // 假名整個藏起來時,片假名的假名也看不到,停用那顆開關
        function syncKatakana() {
            document.getElementById('setting-katakana-ruby').disabled = !document.getElementById('setting-furigana').checked;
        }

        // 滑桿是整數百分比,設定存 0–1 的小數 (島的 CSS 直接吃這個值)
        let islandOpacityTimer = null;
        function updateIslandOpacity(pct) {
            const label = document.getElementById('island-opacity-value');
            if (label) label.textContent = pct + '%';
            // 拖曳中每一格都存會狂打 API,停手 200ms 才寫
            clearTimeout(islandOpacityTimer);
            islandOpacityTimer = setTimeout(() => saveSettingsToServer('island_opacity', pct / 100), 200);
        }

        // 島自己的字級 (18–32,不跟主頁的文字大小連動)。同透明度:停手 200ms 才存
        let islandFontTimer = null;
        function updateIslandFontSize(px) {
            const label = document.getElementById('island-fontsize-value');
            if (label) label.textContent = px;
            clearTimeout(islandFontTimer);
            islandFontTimer = setTimeout(() => saveSettingsToServer('island_font_size', Number(px)), 200);
        }

        async function resetIslandPosition() {
            try {
                const d = await (await fetch('/api/island/reset-position', { method: 'POST' })).json();
                showToast(d.success ? '靈動島已回到螢幕上方置中' : '靈動島需要桌面版 Kanaric',
                          d.success ? 'fa-solid fa-crosshairs' : 'fa-solid fa-circle-info');
            } catch (e) {}
        }

        // -------------------------------------------------------------
        // 聆聽紀錄與資料
        // -------------------------------------------------------------
        function updateTrackHistory(checked) {
            saveSettingsToServer('track_history', checked);
            // 側欄 SSR 時就決定好了,這裡只處理「當下這一頁」不用重新整理也會跟著變
            document.querySelectorAll('.nav-stats-item').forEach(el => el.classList.toggle('hidden', !checked));
        }

        function fmtBytes(n) {
            if (!n) return '0 KB';
            return n >= 1048576 ? (n / 1048576).toFixed(1) + ' MB' : Math.max(1, Math.round(n / 1024)) + ' KB';
        }

        async function loadDbUsage() {
            const set = (id, text) => { const el = document.getElementById(id); if (el) el.textContent = text; };
            set('usage-lyrics', '…'); set('usage-history', '…'); set('usage-manual', '…');
            set('usage-game', '…'); set('usage-analysis', '…'); set('usage-file', '…');
            try {
                const d = await (await fetch('/api/db-usage', { cache: 'no-store' })).json();
                set('usage-lyrics', `${d.lyrics.rows} 首 · ${fmtBytes(d.lyrics.bytes)}`);
                set('usage-history', `${d.history.rows} 筆 · ${fmtBytes(d.history.bytes)}`);
                set('usage-game', `${d.game.rows} 題`);
                set('usage-analysis', `${d.analysis.rows} 首 · ${fmtBytes(d.analysis.bytes)}`);
                set('usage-manual', `${d.manual.rows} 筆`);
                set('usage-file', fmtBytes(d.file));
            } catch (e) {
                set('usage-lyrics', '讀取失敗'); set('usage-history', '讀取失敗');
                set('usage-game', '—'); set('usage-analysis', '—'); set('usage-manual', '—'); set('usage-file', '—');
            }
        }

        async function clearDbData(target, btn) {
            // 聆聽紀錄與猜歌紀錄清了回不來,歌詞快取只是要重抓 —— 文案要讓使用者分得出差別
            const PROMPTS = {
                history: '確定清除全部聆聽紀錄嗎？\n\n統計數據與排行榜會歸零，這個動作無法復原。',
                game: '確定清除全部猜歌紀錄嗎？\n\n這個動作無法復原。',
                lyrics: '確定清除歌詞快取嗎？\n\n之後播到的歌會重新上網抓一次。\n你編輯或套用過的歌詞、修正過的假名與時間軸都會保留。',
                analysis: '確定清除 AI 分析與背景資料嗎？\n\n歌曲解析、創作剖析、聆聽回顧、Wikipedia 資料、網路解讀與歌手圖片都會清掉。\n重做會再用掉 AI 額度。你改過的翻譯會保留。',
            };
            const DONE = { history: '聆聽紀錄已清除', game: '猜歌紀錄已清除', lyrics: '歌詞快取已清除', analysis: 'AI 分析與背景資料已清除' };
            if (!(await confirmDialog(PROMPTS[target], { okText: '清除', danger: true }))) return;
            btn.disabled = true; btn.textContent = '清除中…';
            try {
                const r = await fetch('/api/db-clear', {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ target })
                });
                if (!r.ok) throw new Error((await r.json()).error || r.status);
                // 統計頁正畫著剛清掉的數字
                if (target === 'history' && ['/stats', '/leaderboard'].includes(location.pathname)) return location.reload();
                showToast(DONE[target], 'fa-solid fa-circle-check', 2500);
                loadDbUsage();
            } catch (e) {
                showToast('清除失敗：' + e.message, 'fa-solid fa-triangle-exclamation', 10000);
            } finally {
                btn.disabled = false; btn.textContent = '清除';
            }
        }

        // 備份是 server 現做的 (VACUUM INTO),幾百 ms 到幾秒都有可能,按鈕要有在動的樣子。
        // 用 blob 而不是直接把 href 指過去:失敗時才有辦法把錯誤訊息顯示出來
        async function downloadBackup(btn) {
            const label = btn.textContent;
            btn.disabled = true; btn.textContent = '準備中…';
            try {
                const r = await fetch('/api/backup');
                if (!r.ok) throw new Error((await r.json()).error || r.status);
                const blob = await r.blob();
                const name = (r.headers.get('Content-Disposition') || '').match(/filename="?([^"]+)"?/);
                const a = document.createElement('a');
                a.href = URL.createObjectURL(blob);
                a.download = name ? name[1] : 'Kanaric-backup.db';
                a.click();
                URL.revokeObjectURL(a.href);
                showToast('備份已下載', 'fa-solid fa-circle-check', 2500);
            } catch (e) {
                showToast('備份失敗：' + e.message, 'fa-solid fa-triangle-exclamation', 10000);
            } finally {
                btn.disabled = false; btn.textContent = label;
            }
        }

        // CSV 走同一套 blob 下載 (理由同 downloadBackup:直接指 href 就看不到錯誤訊息)。
        // 沒有紀錄時只有標題列,那不是錯誤 —— 吐司說清楚,不然使用者會以為下載壞了
        async function downloadHistoryCsv(btn) {
            const label = btn.textContent;
            btn.disabled = true; btn.textContent = '準備中…';
            try {
                const r = await fetch('/api/history.csv');
                if (!r.ok) throw new Error((await r.json()).error || r.status);
                const blob = await r.blob();
                const name = (r.headers.get('Content-Disposition') || '').match(/filename="?([^"]+)"?/);
                const a = document.createElement('a');
                a.href = URL.createObjectURL(blob);
                a.download = name ? name[1] : 'Kanaric-history.csv';
                a.click();
                URL.revokeObjectURL(a.href);
                const rows = (await blob.text()).trim().split('\n').length - 1;
                showToast(rows > 0 ? `已匯出 ${rows} 筆聆聽紀錄` : '目前還沒有聆聽紀錄，CSV 只有標題列',
                          'fa-solid fa-circle-check', 2500);
            } catch (e) {
                showToast('匯出失敗：' + e.message, 'fa-solid fa-triangle-exclamation', 10000);
            } finally {
                btn.disabled = false; btn.textContent = label;
            }
        }

        async function restoreBackup(input) {
            const file = input.files && input.files[0];
            input.value = '';   // 清掉才能連續選同一個檔案
            if (!file) return;
            if (!(await confirmDialog(`確定用「${file.name}」還原嗎？\n\n目前的歌詞、聆聽紀錄與所有手動修正都會被備份檔的內容取代。\n現有資料會先另存在資料庫旁邊，檔名是 lyrics_data.db.bak-restore-（一串數字）。`, { okText: '還原', danger: true }))) return;
            const btn = document.getElementById('restore-btn');
            btn.disabled = true; btn.textContent = '還原中…';
            try {
                const r = await fetch('/api/restore', {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/octet-stream' },
                    body: file
                });
                const d = await r.json();
                if (!r.ok || !d.success) throw new Error(d.error || r.status);
                if (d.relaunching) {
                    showToast('還原完成，Kanaric 正在重新啟動…', 'fa-solid fa-circle-check', 8000);
                } else {
                    // 純 node 模式沒有主進程可以自己重開,而 db 連線已經關掉了
                    showToast(`還原完成，請手動重新啟動 Kanaric（原本的資料存成 ${d.rescue}）`, 'fa-solid fa-circle-check', 10000);
                }
            } catch (e) {
                showToast('還原失敗：' + e.message, 'fa-solid fa-triangle-exclamation', 10000);
            } finally {
                btn.disabled = false; btn.textContent = '選擇檔案';
            }
        }

        // 桌面版才有的兩項 (preload-main.js),純 node 模式整個不顯示
        function openDataFolder() {
            window.windowControls.openDataFolder();
        }
        async function updateAutoStart(checked) {
            const now = await window.windowControls.setAutoStart(checked);
            document.getElementById('setting-autostart').checked = now;
            if (now !== checked) showToast('開機自動啟動沒有設定成功', 'fa-solid fa-triangle-exclamation');
        }
        (async () => {
            const api = window.windowControls;
            if (api && api.openDataFolder) document.getElementById('open-data-folder').classList.remove('hidden');
            const on = api && api.getAutoStart ? await api.getAutoStart() : null;   // null = 開發模式,不給設
            if (on === null) return;
            document.getElementById('setting-autostart').checked = on;
            document.getElementById('autostart-row').classList.remove('hidden');
        })();



        // 新版提醒:一個 session 只查一次 (server 端本身也快取 1 小時),
        // 同一個版號只用吐司提示一次,不然每換一次頁 (index/stats/editor
        // 都是整頁重載) 就跳一次會很煩。動作掛在吐司右側的按鈕上,不是整塊吐司 ——
        // 整塊可點的話,使用者只想關掉提示也會誤觸下載/安裝。
        function actionToast(text, icon, label, onClick) {
            showToast(text, icon, 10000);   // showToast 會先把上一顆按鈕關掉
            const btn = document.getElementById('toast-action');
            if (!btn) return;
            btn.textContent = label;
            btn.classList.remove('hidden');
            btn.onclick = onClick;
        }
        // 裝完新版第一次打開時說一聲。沒有記錄過版號 = 全新安裝,只記不說
        function announceVersion() {
            const v = window.__appVersion, last = localStorage.getItem('lastVersion');
            if (last === v) return;
            localStorage.setItem('lastVersion', v);
            saveSettingsToServer('lastVersion', v);
            if (last) actionToast(`已更新到 v${v}`, 'fa-solid fa-circle-check', '看更新內容',
                () => window.open(`${window.__repoUrl}/releases/tag/v${v}`, '_blank', 'noopener'));
        }
        function checkForUpdate() {
            if (sessionStorage.getItem('updateChecked')) return;
            sessionStorage.setItem('updateChecked', '1');
            fetch('/api/update-check').then(r => r.json()).then(d => {
                // 桌面版:新版已經自己下載好了,只差重開。這則比「去下載」有用得多,所以不看
                // updateSeenVersion 的已讀記錄 —— 沒裝之前每次開都該提醒
                if (d.ready) {
                    actionToast(`新版 v${d.ready} 已下載`, 'fa-solid fa-circle-up', '立即安裝', async () => {
                        try {
                            const r = await fetch('/api/update-install', { method: 'POST' });
                            const j = await r.json();
                            if (j.success) showToast('正在安裝更新，Kanaric 會自動重新啟動…', 'fa-solid fa-circle-check', 10000);
                        } catch (e) {}
                    });
                    return;
                }
                if (!d.hasUpdate || localStorage.getItem('updateSeenVersion') === d.latest) return;
                // 打包版會自己在背景下載,叫使用者去手動下載反而是錯的指示 —— 安靜等 ready
                if (d.autoUpdate) return;
                localStorage.setItem('updateSeenVersion', d.latest);
                actionToast(`有新版 v${d.latest} 可更新`, 'fa-solid fa-circle-up', '前往下載',
                            () => window.open(d.url, '_blank', 'noopener'));
            }).catch(() => {});
        }


        function loadMediaSources() {
            const sec = document.getElementById('source-section');
            sec.innerHTML = '<div class="hk-label">掃描中…</div>';
            const footer = `<div class="hk-footer">
                <button class="hk-reset" onclick="startSourceTour(event)">什麼是音訊來源？</button>
                <button class="hk-reset" onclick="loadMediaSources()">重新掃描</button></div>`;
            fetch('/api/media-sources')
                .then(r => { if (!r.ok) throw new Error(); return r.json(); })
                .then(data => {
                    const rows = [{ app_id: 'auto', name: '自動（預設）' }].concat(data.sources || []);
                    sec.innerHTML = rows.map(s => {
                        const now = s.app_id === 'auto' ? '優先選擇音樂播放器'
                            : s.missing ? '目前沒有開啟'
                            // ▷ / ‖ 刻意選沒有 emoji 變體的碼位 (U+25B7 / U+2016),
                            // ▶ U+25B6 與 ⏸ U+23F8 在 Windows 會被 Segoe UI Emoji 接管變成彩色圖示
                            : [s.is_playing ? '▷' : '‖', [s.title, s.artist].filter(Boolean).join(' - ')].join(' ').trim();
                        const checked = (data.current || 'auto') === s.app_id ? ' checked' : '';
                        return `<label class="src-row">
                            <input type="radio" name="media-source" value="${escapeAttr(s.app_id)}"${checked}
                                   onchange="selectMediaSource(this.value)">
                            <span class="menu-label">${escapeAttr(s.name)}
                                ${now ? `<span class="src-now" title="${escapeAttr(now)}">${escapeAttr(now)}</span>` : ''}
                            </span>
                        </label>`;
                    }).join('') + footer;
                    // 清單載入後高度會變,迷你導覽的高亮框要重量一次
                    if (tourIndex >= 0) renderTourStep();
                })
                .catch(() => { sec.innerHTML = '<div class="hk-label">無法取得來源清單</div>' + footer; });
        }

        function escapeAttr(s) {
            return String(s == null ? '' : s).replace(/[&<>"']/g,
                c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
        }

        function selectMediaSource(appId) {
            saveSettingsToServer('media_source', appId);
        }

        // ── 使用說明:引導式導覽 ──
        // 全部在首頁,每步 60 字上下。改了或移除功能時這裡要一起改 (目標不存在不會報錯,只是框不到)
        const tourSteps = [
            { el: null, title: '歡迎使用 Kanaric', text: '先在 Spotify 或瀏覽器播一首歌，看起來會更清楚。按 ← → 換步，Esc 跳過；之後可從左上角「⋯」選單的「使用說明」重看。' },
            { el: '.nav-menu', title: '側欄', text: '切換頁面：歌詞、音樂庫、探索、統計數據、猜歌、歌詞編輯器。滑鼠移上去會顯示名稱，上下拖曳可以換順序。' },
            { el: '#menu-dots-btn', title: '設定', text: '上半部調整歌詞的假名、翻譯、羅馬拼音與文字大小；下半部各小節點一下會往旁邊展開。抓不到歌時，先看「音訊來源」。' },
            { el: '#lyrics-scroll', title: '歌詞', text: '歌詞會跟著播放捲動。點任一句就跳到那裡；自己捲開後，按「恢復同步」回到正在唱的那句。' },
            { el: '#offset-panel', reveal: true, title: '微調時間', text: '歌詞太慢按「−」，太快按「+」，一次 0.1 秒，按住 Shift 一次 1 秒。每首歌分開記住。滑鼠移進歌詞區才會出現。' },
            { el: '#lyrics-opt-btn', title: '備選歌詞', text: '歌詞抓錯時按這裡，會去各來源找其他版本。變成綠色打勾就是找到了，再按一次挑選；也能自己輸入歌名、歌手。' },
            { el: '#toggle-ruby-mode-btn', title: '改假名與段落循環', text: '按筆再點漢字，就能改它的假名，雙擊還原。左邊的書籤是段落循環：點起點、再點終點，就會反覆播放那一段。' },
            { el: '#desktop-toggle-btn', title: '桌面靈動島', text: '把歌詞浮在其他視窗上面。可以直接拖著走；滑鼠停在上面會出現播放控制，按右鍵有更多選項。' },
            { el: 'a.nav-item[href="/explore"]', title: '探索', text: '看歌詞的 AI 解析與背景，也可以直接問這首歌；點一句能看說明、改翻譯。歌手頁有創作剖析。AI 要先在設定填 API Key。' },
            { el: 'a.nav-item[href="/editor"]', title: '歌詞編輯器', text: '找不到歌詞或時間不準時，到這裡貼上、修改，或邊聽邊打點。改完要按「儲存」才會生效。' },
        ];
        // 「音訊來源」問號的迷你導覽
        const sourceTourSteps = [
            { el: '#source-section', title: '音訊來源',
              text: '決定歌詞跟著哪個 app 走。「自動」優先選正在播放的音樂 app；音樂暫停時也不會被背景影片搶走歌詞。' },
            { el: '#source-section', title: '在瀏覽器聽歌',
              text: '想看 YouTube 的歌詞，請在這裡直接選那個瀏覽器。「自動」永遠讓音樂 app 優先——Spotify 開著但暫停時，正在播的瀏覽器會被忽略。' },
            { el: '#source-section', title: '指定 app',
              text: '選了特定 app 就只跟它——app 沒開啟時不顯示任何內容，也不會自動換到別的來源。清單每次展開時會重新掃描，也可以按「重新掃描」；切換立即生效。' }
        ];
        let currentTour = tourSteps;
        let tourIndex = -1;
        let tourBack = null;   // 結束後把鍵盤焦點還回去

        function startTour() {
            closeSettingsMenu();
            if (!document.getElementById('lyrics-scroll')) {
                location.href = '/?tour=1';
                return;
            }
            history.replaceState(null, '', '/');   // 拿掉 ?tour=1,不然重新整理又播一次
            // 放大模式沒有側欄,一半的步驟會框不到
            if (document.body.classList.contains('window-maximized')) toggleFullscreen();
            if (localStorage.getItem('tourSeen') !== '1') {
                localStorage.setItem('tourSeen', '1');
                saveSettingsToServer('tourSeen', '1');
            }
            document.querySelector('.app-container').inert = true;   // 背後的東西點不到、也 Tab 不到
            beginTour(tourSteps);
        }

        function beginTour(steps) {
            tourBack = document.activeElement;
            currentTour = steps;
            tourIndex = 0;
            renderTourStep();
            window.addEventListener('keydown', tourKeys, true);
        }

        // 問號啟動的迷你導覽:設定選單與該子選單保持展開,讓步驟框得到它們
        function startMiniTour(e, steps, sectionKey) {
            if (e) e.stopPropagation();
            const sec = document.getElementById(sectionKey + '-section');
            if (sec && !sec.classList.contains('show')) {
                toggleMenuSection(null, sectionKey);   // 順便收掉其他展開中的子選單
            }
            beginTour(steps);
        }

        function startSourceTour(e) { startMiniTour(e, sourceTourSteps, 'source'); }

        function endTour() {
            const wasMiniTour = currentTour !== tourSteps;
            tourIndex = -1;
            currentTour = tourSteps;
            if (wasMiniTour) closeSettingsMenu();
            else document.querySelector('.app-container').inert = false;
            const hl = document.getElementById('tour-highlight');
            const po = document.getElementById('tour-popover');
            if (hl) hl.remove();
            if (po) po.remove();
            document.querySelectorAll('.tour-reveal').forEach(el => el.classList.remove('tour-reveal'));
            window.removeEventListener('keydown', tourKeys, true);
            if (tourBack && tourBack.isConnected) tourBack.focus();
        }

        // 導覽中按鍵只給導覽用:在 window 的捕獲階段攔下來,頁面的快捷鍵 (方向鍵 = 調歌詞時間) 才不會動。
        // Enter/空白鍵不 preventDefault,焦點在「下一步」上,讓按鈕自己反應
        function tourKeys(e) {
            e.stopPropagation();
            if (e.key === 'Escape') endTour();
            else if (e.key === 'ArrowRight' && tourIndex < currentTour.length - 1) tourStepMove(1);
            else if (e.key === 'ArrowLeft' && tourIndex > 0) tourStepMove(-1);
            else return;
            e.preventDefault();
        }

        function tourStepMove(delta) {
            tourIndex += delta;
            if (tourIndex < 0 || tourIndex >= currentTour.length) { endTour(); return; }
            renderTourStep();
        }

        function renderTourStep() {
            const step = currentTour[tourIndex];
            let hl = document.getElementById('tour-highlight');
            if (!hl) {
                hl = document.createElement('div');
                hl.id = 'tour-highlight';
                document.body.appendChild(hl);
            }
            let po = document.getElementById('tour-popover');
            if (!po) {
                po = document.createElement('div');
                po.id = 'tour-popover';
                po.setAttribute('role', 'dialog');
                po.setAttribute('aria-modal', 'true');
                po.setAttribute('aria-labelledby', 'tour-title');
                po.setAttribute('aria-describedby', 'tour-text');
                document.body.appendChild(po);
            }

            // 平常半透明的元素 (如微調時間軸面板) 在被框住時要強制現形
            document.querySelectorAll('.tour-reveal').forEach(el => el.classList.remove('tour-reveal'));

            // display:none 的元素 querySelector 仍然找得到,但 getBoundingClientRect 全是 0 ——
            // 高亮框會縮成左上角一個看不懂的小點。工具列的按鈕可以在設定裡用眼睛藏起來,
            // 那時退回「無目標」那條:卡片置中、不畫框,並在說明下面附一行原因。
            // 步驟不跳過 —— 使用者仍該知道有這個功能。
            let target = step.el ? document.querySelector(step.el) : null;
            const rect0 = target && target.getBoundingClientRect();
            const targetMissing = !!step.el && !(rect0 && (rect0.width > 0 || rect0.height > 0));
            if (targetMissing) target = null;
            if (target && step.reveal) target.classList.add('tour-reveal');
            if (target) {
                // highlight 與說明卡都是 position:fixed(視窗座標),目標在畫面外就會框到螢幕外。
                // 先把目標捲到畫面中央再量測;用 instant 捲動,量到的才是最終位置。
                const r0 = target.getBoundingClientRect();
                if (r0.top < 80 || r0.bottom > window.innerHeight - 80) {
                    target.scrollIntoView({ behavior: 'instant', block: 'center' });
                }
            }

            if (target) {
                const r = target.getBoundingClientRect();
                const pad = 8;
                hl.style.display = 'block';
                hl.style.top = (r.top - pad) + 'px';
                hl.style.left = (r.left - pad) + 'px';
                hl.style.width = (r.width + pad * 2) + 'px';
                hl.style.height = (r.height + pad * 2) + 'px';
            } else {
                // 無目標:整頁遮罩,卡片置中
                hl.style.display = 'block';
                hl.style.top = '50%';
                hl.style.left = '50%';
                hl.style.width = '0';
                hl.style.height = '0';
            }

            const isLast = tourIndex === currentTour.length - 1;
            let stepText = step.text;
            if (targetMissing) {
                stepText += '<div class="tour-note">這個東西目前不在畫面上。工具列的按鈕可以在設定選單的'
                    + '「工具列與快捷鍵」用眼睛圖示收起來，再點一次就會出現。</div>';
            }
            po.innerHTML = `
                <div class="tour-title" id="tour-title">${step.title}</div>
                <div class="tour-text" id="tour-text">${stepText}</div>
                <div class="tour-footer">
                    <span class="tour-count">${tourIndex + 1}/${currentTour.length}</span>
                    <div class="tour-btns">
                        ${!isLast ? '<button class="tour-btn" onclick="endTour()">跳過</button>' : ''}
                        ${tourIndex > 0 ? '<button class="tour-btn" onclick="tourStepMove(-1)">上一步</button>' : ''}
                        ${isLast
                            ? '<button class="tour-btn tour-btn-primary" onclick="endTour()">完成</button>'
                            : '<button class="tour-btn tour-btn-primary" onclick="tourStepMove(1)">下一步</button>'}
                    </div>
                </div>`;

            // 定位說明卡:目標下方,放不下改上方;無目標置中
            po.style.visibility = 'hidden';
            po.style.display = 'block';
            const poH = po.offsetHeight, poW = po.offsetWidth;
            if (target) {
                const r = target.getBoundingClientRect();
                let top = r.bottom + 16;
                if (top + poH > window.innerHeight - 10) top = r.top - poH - 16;
                if (top < 10) top = Math.max(10, (window.innerHeight - poH) / 2);
                let left = Math.min(Math.max(10, r.left), window.innerWidth - poW - 10);
                po.style.top = top + 'px';
                po.style.left = left + 'px';
                po.style.transform = 'none';
            } else {
                po.style.top = '50%';
                po.style.left = '50%';
                po.style.transform = 'translate(-50%, -50%)';
            }
            po.style.visibility = 'visible';
            po.querySelector('.tour-btn-primary').focus({ preventScroll: true });
        }

        // 視窗大小改變會讓 fixed 座標失準,重畫目前這一步
        window.addEventListener('resize', () => {
            if (tourIndex >= 0) renderTourStep();
        });

        // key 也可以是一整包 { 鍵: 值 },一次存完。
        // keepalive:改完馬上換頁,請求也要送得出去
        async function saveSettingsToServer(key, val) {
            try {
                const r = await fetch('/api/settings', {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify(typeof key === 'object' ? key : { [key]: val }),
                    keepalive: true
                });
                if (!r.ok) throw new Error('HTTP ' + r.status);
            } catch (e) {
                console.error('設定沒有存成功:', e);
                showToast('設定沒有存成功', 'fa-solid fa-triangle-exclamation', 5000);
                loadSettings();   // 開關退回真正的狀態
            }
        }

        // class 只是即時反應,真相在 settings.json (由 header.ejs 直接渲染)
        function updateFuriganaSetting(checked) {
            if (checked) {
                document.documentElement.classList.remove('hide-furigana');
            } else {
                document.documentElement.classList.add('hide-furigana');
            }
            syncKatakana();
            saveSettingsToServer('show_furigana', checked);
        }

        // 片假名 ruby 與中文譯文都是 server 產內容時決定的,不像 show_furigana 有 CSS 可切。
        // 網頁現在有 WS 聽 lyrics_updated,但那是被動的 —— 切設定得先主動重抓一次,server 才會
        // 用新設定重產內容 (重產完的廣播才有東西可聽)。所以這裡照舊自己抓一次重畫。
        // 兩個開關共用這條路徑 —— 少一個就是「切了沒反應,要重整才生效」。
        // 不用 fetchAndParseLyrics:那會先塞「正在搜尋歌詞」的轉圈,切個開關不該閃一下。
        async function updateLyricsContentSetting(key, checked) {
            if (key === 'show_romaji' || key === 'show_translation') {
                window.__lyricsPaneSettings = { ...window.__lyricsPaneSettings, [key]: checked };
            }
            // 存完 server 會自己推播新的歌詞 (REBROADCAST_KEYS),這裡不要再抓一次
            await saveSettingsToServer(key, checked);
        }

        function updateAutoAnalyze(checked) { saveSettingsToServer('auto_analyze', checked); }

        // AI 服務設定。伺服器給的字串 (模型 id、名稱、錯誤) 一律 textContent/option.textContent
        let aiCfg = null;
        const aiEl = id => document.getElementById(id);
        const aiMsg = t => { aiEl('ai-msg').textContent = t || ''; };
        const aiProv = () => aiCfg && aiCfg.providers.find(p => p.id === aiEl('ai-provider').value);
        async function aiCall(path, body) {
            const r = await fetch(path, body === undefined ? undefined : { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
            const d = await r.json().catch(() => ({}));
            if (!r.ok) throw new Error(d.message || '操作失敗');
            return d;
        }
        function currentModel() {
            const v = aiEl('ai-model-select').value;
            return v === '__manual__' ? aiEl('ai-model').value.trim() : v;
        }
        const aiTypedUrl = () => aiEl('ai-base-url').value.trim().replace(/\/+$/, '').replace(/\/chat\/completions$/, '');
        const aiUrlChanged = () => !aiCfg.baseUrl || aiTypedUrl() !== aiCfg.baseUrl;
        function showAiFields() {
            const p = aiProv(); if (!p) return;
            const custom = p.id === 'custom';
            aiEl('ai-base-url-row').style.display = custom ? '' : 'none';
            aiEl('ai-key-row').style.display = p.needsKey || custom ? '' : 'none';
            aiEl('ai-key').placeholder = custom && aiUrlChanged() ? '新網址需要重新填入 Key' : '貼上 API Key';
        }
        // 已存過 key 的那家,欄位放一串假值 (password 欄顯示成圓點):沒動或清空 = 不變更、改掉 = 換新的。清除走另一顆鈕。
        // 只在載入/換服務商/存完時重設 —— 打網址 (showAiFields) 時重設會把使用者剛貼的 key 洗掉
        const AI_KEY_MASK = '\u2022'.repeat(12);
        const aiHasKey = () => { const p = aiProv(); return !!p && (aiCfg.keysSet || []).includes(p.id); };
        function resetAiKeyField() {
            const p = aiProv();
            aiEl('ai-key').value = aiHasKey() ? AI_KEY_MASK : '';
            aiEl('ai-key-clear').style.display = aiHasKey() ? '' : 'none';
            aiEl('ai-key-link').style.display = p && p.keyLink ? '' : 'none';
            if (p && p.keyLink) aiEl('ai-key-link').href = p.keyLink;
        }
        // 點進去先清空假值,不然貼上的新 key 會接在圓點後面;沒打就離開再放回去
        function aiKeyFocus() { if (aiEl('ai-key').value === AI_KEY_MASK) aiEl('ai-key').value = ''; }
        function aiKeyBlur() { if (!aiEl('ai-key').value.trim() && aiHasKey()) aiEl('ai-key').value = AI_KEY_MASK; }
        function onAiKeyChange() {
            const v = aiEl('ai-key').value.trim();
            if (v && v !== AI_KEY_MASK) saveAiConfig();
        }
        async function clearAiKey() {
            const p = aiProv();
            if (!p || !(await confirmDialog(`確定清除 ${p.label} 的 API Key 嗎？\n\n之後要用得重新貼上。`, { okText: '清除', danger: true }))) return;
            try { await postAiConfig(p, { key: '' }); aiMsg('已清除 Key'); } catch (e) { aiMsg(e.message); }
            resetAiKeyField();
        }
        const aiReady = () => { const p = aiCfg.providers.find(x => x.id === aiCfg.provider); return !!(p && aiCfg.model && (aiCfg.keySet || !p.needsKey)); };
        function showAiState() {
            const p = aiCfg.providers.find(x => x.id === aiCfg.provider);
            aiEl('ai-state').textContent = !aiCfg.keySet && p && p.needsKey ? '未設定'
                : (p ? p.label : aiCfg.provider) + (aiCfg.model ? ' · ' + aiCfg.model : '') + (aiCfg.keySet ? (aiCfg.encrypted ? ' · Key 已加密' : ' · Key 未加密') : '');
            // 沒設定好的話開了也不會動 (條件同 server 的 ai.ready)
            aiEl('setting-auto-analyze').disabled = !aiReady();
            if (aiCfg.keyBroken) aiMsg('這台電腦解不開之前存的 API Key，請重新貼上');
        }
        function renderAiModels(models, current) {
            const sel = aiEl('ai-model-select');
            sel.textContent = '';
            const list = models.slice();
            if (current && !list.includes(current)) list.unshift(current);
            for (const m of list) { const o = document.createElement('option'); o.value = m; o.textContent = m; sel.appendChild(o); }
            // 沒有預設模型的服務商 (OpenAI、OpenRouter):讓人自己選,不要替他存下清單第一個 (可能要錢)
            if (!current && list.length) sel.add(new Option('請選擇模型', ''), 0);
            const man = document.createElement('option'); man.value = '__manual__'; man.textContent = '手動輸入…'; sel.appendChild(man);
            sel.value = current || (list.length ? '' : '__manual__');
            aiEl('ai-model-row').style.display = sel.value === '__manual__' ? '' : 'none';
        }
        function onAiModelChange() {
            const manual = aiEl('ai-model-select').value === '__manual__';
            aiEl('ai-model-row').style.display = manual ? '' : 'none';
            if (!manual) saveAiChoice();
        }
        // 只存服務商與模型,不測連線 (測試會用掉一次額度)。這家還不能用 (沒 key、自訂網址沒存) 就先不存
        async function saveAiChoice() {
            const p = aiProv(), model = currentModel();
            if (!p || !model || (p.needsKey && !aiHasKey()) || (p.id === 'custom' && aiUrlChanged())) return;
            if (p.id === aiCfg.provider && model === aiCfg.model) return;
            try { await postAiConfig(p, { model }); aiMsg('已儲存'); } catch (e) { aiMsg(e.message); }
        }
        async function postAiConfig(p, body) {
            aiCfg = { ...(await aiCall('/api/ai-config', { provider: p.id, ...body })), providers: aiCfg.providers };
            showAiState();
            window.dispatchEvent(new CustomEvent('ai-config', { detail: { ready: aiReady() } }));   // 探索頁把「請先設定」換掉
        }
        async function loadAiConfig(withModels = true) {
            try { aiCfg = await aiCall('/api/ai-config'); } catch (e) { aiMsg(e.message); return; }
            const sel = aiEl('ai-provider');
            if (!sel.options.length) for (const p of aiCfg.providers) { const o = document.createElement('option'); o.value = p.id; o.textContent = p.label; sel.appendChild(o); }
            sel.value = aiCfg.provider;
            aiEl('ai-base-url').value = aiCfg.provider === 'custom' ? aiCfg.baseUrl || '' : '';
            showAiState(); showAiFields(); resetAiKeyField();
            renderAiModels([], aiCfg.model);
            if (withModels) await fetchAiModels();
        }
        // 回傳 true = 清單抓成功。切服務商時帶 ?provider=,伺服器用「那家綁定的 key」去問
        async function fetchAiModels() {
            const p = aiProv(); if (!p) return false;
            aiMsg('');
            if (p.needsKey && !(aiCfg.keysSet || []).includes(p.id)) {
                renderAiModels([], currentModel());
                aiMsg(aiCfg.keyBroken && p.id === aiCfg.provider ? '這台電腦解不開之前存的 API Key，請重新貼上' : '填入 API Key 並儲存後會載入模型清單'); return false;
            }
            // 自訂網址沒存 (或欄位與已存的不同) 就問不了,先存
            if (p.id === 'custom' && aiUrlChanged()) {
                renderAiModels([], currentModel()); aiMsg('填入網址並儲存後會載入模型清單'); return false;
            }
            try {
                const q = p.id === aiCfg.provider ? '' : '?provider=' + encodeURIComponent(p.id);
                const models = (await aiCall('/api/ai-models' + q)).models;
                if (aiEl('ai-provider').value !== p.id) return false;   // 等待期間又換了服務商,結果作廢
                // 等待期間可能已經選了別的,或正在手動輸入,以現在畫面上的為準
                const typing = aiEl('ai-model-select').value === '__manual__' && (aiEl('ai-model').value.trim() || document.activeElement === aiEl('ai-model'));
                if (typing) { renderAiModels(models, ''); aiEl('ai-model-select').value = '__manual__'; aiEl('ai-model-row').style.display = ''; }
                else { renderAiModels(models, currentModel()); await saveAiChoice(); }
                return true;
            } catch (e) {
                if (aiEl('ai-provider').value !== p.id) return false;
                aiMsg(e.message); renderAiModels([], currentModel()); return false;
            }
        }
        function onAiProviderChange() {
            const p = aiProv(); if (!p) return;
            showAiFields(); resetAiKeyField(); aiMsg('');
            renderAiModels([], p.model);
            saveAiChoice();
            fetchAiModels();
        }
        // 儲存並測試。Key 欄:假值或空 = 不變更、其他 = 新 key。
        // 貼完 key 離開欄位也走這裡;按鈕會先觸發欄位 blur,aiSaving 擋掉第二次
        let aiSaving = false;
        async function saveAiConfig() {
            const p = aiProv(); if (!p || !aiCfg || aiSaving) return;
            const body = { model: currentModel() };
            if (p.id === 'custom') body.baseUrl = aiEl('ai-base-url').value.trim();
            const key = aiEl('ai-key').value.trim();
            if (key && key !== AI_KEY_MASK) body.key = key;
            aiSaving = true;
            try {
                await postAiConfig(p, body);
                if (p.id === 'custom') aiEl('ai-base-url').value = aiCfg.baseUrl || '';   // 顯示伺服器正規化後的網址
                showAiFields(); resetAiKeyField();
                await fetchAiModels();
                if (p.needsKey && !aiCfg.keySet) { aiMsg('已儲存，還沒有 API Key'); return; }
                if (!aiCfg.model) { aiMsg('已儲存，接著選一個模型'); return; }
                aiMsg('已儲存，測試連線中…');
                try { aiMsg('已儲存 · 連線成功 · ' + (await aiCall('/api/ai-test', {})).model); }
                catch (e) { aiMsg('已儲存，但連線失敗：' + e.message); }
            } catch (e) { aiMsg(e.message); }
            finally { aiSaving = false; }
        }

        function updateAutoLyricsOptions(checked) {
            localStorage.setItem('auto_lyrics_options', checked);
            saveSettingsToServer('auto_lyrics_options', checked);
        }

        // 播放列的曲名/歌手太長:複製一份接尾巴,連續捲、無縫接回頭 (不來回)。
        // 平常停在歌名頭。游標**移開**才捲一輪;捲到一半游標回來就停在原地 (CSS 的 :hover 暫停),再移開接著捲完。
        // autoScroll=true (換歌) 時等 1 秒自動捲一次再停回頭;換頁只是重掛 (autoScroll=false),不捲。
        // 播放列的歌手:artist_names 是多位歌手的完整寫法 (server 只在有第二位時才給)
        window.artistText = (m) => (m.title ? (m.artist_names || m.artist || 'Unknown Artist') : '--');
        // 自己比對,不掛在換歌分支:完整寫法常常比歌名晚到,那時歌名與歌手都沒變,不算換歌
        window.paintArtist = (m) => {
            const el = document.getElementById('current-artist');
            if (el && el._marqueeText !== artistText(m)) setMarqueeText(el, artistText(m));
        };

        window.setMarqueeText = function(el, text, autoScroll = true) {
            if (!el) return;
            el.classList.remove('marquee', 'play-once', 'delayed');
            el.onmouseleave = el.onanimationend = null;   // 沒溢出的歌名不留上一首的捲動
            el.style.removeProperty('--marquee-shift');
            el.style.removeProperty('--marquee-duration');

            const span = document.createElement('span');
            span.textContent = text;
            el.replaceChildren(span);
            setLang(el, text);
            el._marqueeText = text;

            // 要不要捲只在設字的當下量一次的話,之後才變窄的就永遠不捲:♡ 收藏鈕要等 Spotify 回應才出現、
            // 視窗被拉窄,歌名都會在設完之後才被擠到溢出 (2026-12-17 回報「被切了但游標移上去不會動」)。
            // 寬度變了就用同一段字重跑一次 (不自動捲,只重新掛 hover)。只比 clientWidth,自己換內容不會無限重跑
            if (!el._marqueeRO && window.ResizeObserver) {
                el._marqueeRO = new ResizeObserver(() => {
                    if (el.clientWidth !== el._marqueeW && el._marqueeText != null) {
                        window.setMarqueeText(el, el._marqueeText, false);
                    }
                });
                el._marqueeRO.observe(el);
            }

            requestAnimationFrame(() => {
                el._marqueeW = el.clientWidth;
                if (span.scrollWidth - el.clientWidth <= 2) return;   // 沒溢出就不捲
                const gap = parseFloat(getComputedStyle(el).fontSize) * 1.5;  // 尾與頭之間的間距:1.5em,隨字級縮放
                const shift = span.scrollWidth + gap;
                const clone = span.cloneNode(true);
                clone.setAttribute('aria-hidden', 'true');
                clone.style.paddingLeft = gap + 'px';
                el.appendChild(clone);                                // 第二份緊接在後,捲一整份就無縫接回
                const durSec = Math.max(4, shift / 24);               // 慢一點:約 24px/s
                el.style.setProperty('--marquee-shift', `-${shift}px`);
                el.style.setProperty('--marquee-duration', `${durSec}s`);
                el.classList.add('marquee');
                // 捲完由 animationend 收尾,不用計時器:中途會暫停,時間算不準。捲動中再移開只是繼續,不重來
                el.onanimationend = () => el.classList.remove('play-once', 'delayed');
                el.onmouseleave = () => el.classList.add('play-once');
                if (autoScroll) el.classList.add('play-once', 'delayed');   // 換歌先等 1 秒
            });
        };

        // 字級數字框:一點進去就清空讓人直接打;沒改就跳出時回填原本的數字 (不套用、不變預設)
        function fontsizeFocus(el) {
            el.dataset.prev = el.value;
            el.value = '';
        }
        function fontsizeBlur(el) {
            if (el.value.trim() === '') { el.value = el.dataset.prev; return; }
            updateFontSize(el.value);   // 會 clamp 20–100 並回寫欄位
        }

        let fontSizeTimer = null;
        function updateFontSize(val) {
            let num = parseInt(val);
            if (isNaN(num)) num = 32;
            num = Math.max(20, Math.min(100, num));
            
            document.documentElement.style.setProperty('--lyrics-fs', num + 'px');
            localStorage.setItem('fontsize', num);
            
            const slider = document.getElementById('setting-fontsize');
            if (slider && slider.value != num) slider.value = num;
            
            const input = document.getElementById('fontsize-input');
            if (input && input.value != num) input.value = num;
            
            clearTimeout(fontSizeTimer);   // 拖曳中畫面照變,停手 200ms 才存
            fontSizeTimer = setTimeout(() => saveSettingsToServer('font_size', num), 200);
        }

        // 歌詞頁與探索頁共用
        function paintTextAlign(align) {
            document.querySelectorAll('#lyrics-scroll, #ex-lyrics').forEach((pane) => {
                pane.classList.toggle('align-left', align === 'left');
                pane.classList.toggle('align-right', align === 'right');
            });
            document.querySelectorAll('#align-segmented .segment-btn').forEach((b) => {
                b.classList.toggle('active', b.dataset.align === align);
                b.setAttribute('aria-pressed', String(b.dataset.align === align));
            });
        }
        function changeTextAlign(align) {
            localStorage.setItem('lyricsAlignMode', align);
            saveSettingsToServer('lyricsAlignMode', align);
            paintTextAlign(align);
        }

        // Hotkey logic
        const defaultHkMap = {
            'hk-advance': 'ArrowLeft', 'hk-delay': 'ArrowRight',
            'hk-plain-prev': 'ArrowUp', 'hk-plain-next': 'ArrowDown',
            // 右下角工具列 (預設鍵與 app.js 的 TOOLBAR_HOTKEYS 一致)
            'hk-ab-loop': 'A', 'hk-ruby-edit': 'E', 'hk-lyrics-opt': 'L', 'hk-reload': 'R',
            'hk-island': 'D', 'hk-fullscreen': 'F'
        };
        // 存的是 KeyboardEvent.key 那種名字,畫面上換成看得懂的
        const hotkeyText = (v) => v.replace(/Arrow(Left|Right|Up|Down)/, (m, d) => ({ Left: '←', Right: '→', Up: '↑', Down: '↓' })[d]);
        const hotkeyOf = (id) => localStorage.getItem(id) || defaultHkMap[id];
        const hotkeyLabel = (id) => document.getElementById(id).closest('.hk-row').querySelector('.hk-label').textContent.trim();
        function paintHotkeys() {
            Object.keys(defaultHkMap).forEach((id) => {
                const el = document.getElementById(id);
                if (!el || el === recordingInput) return;
                el.value = hotkeyText(hotkeyOf(id));
                el.setAttribute('aria-label', hotkeyLabel(id) + '的快捷鍵');
            });
        }

        function resetHotkeys() {
            const patch = { ...defaultHkMap };
            TOOLBAR_TOOLS.forEach(({ key }) => { patch['tool-vis-' + key] = '1'; });
            Object.entries(patch).forEach(([k, v]) => localStorage.setItem(k, v));
            saveSettingsToServer(patch);
            paintHotkeys();
            applyToolbarVisibility();
            if (window.updateActiveHotkeys) window.updateActiveHotkeys();
            showToast('快捷鍵與工具列已恢復預設', 'fa-solid fa-keyboard');
        }

        // 欄位是 readonly 的輸入框,按 Enter / 空白不會產生 click,鍵盤要自己接
        document.getElementById('hotkeys-section').addEventListener('keydown', (e) => {
            if (!e.target.matches('.hk-input') || (e.key !== 'Enter' && e.key !== ' ') || recordingInput) return;
            e.preventDefault();
            recordHotkey(e.target, e.target.id, true);
        });

        let recordingInput = null;
        let stopRecording = null;   // 錄製中才有值:拿掉監聽並把欄位畫回去
        function recordHotkey(inputEl, settingKey, byKeyboard = false) {
            if (stopRecording) stopRecording();
            recordingInput = inputEl;
            inputEl.value = '請按下按鍵…';
            inputEl.focus();
            const say = (text) => showToast(text, 'fa-solid fa-keyboard');

            const handler = (e) => {
                if (e.key === 'Tab') return stopRecording();   // 照常移到下一個欄位
                e.preventDefault();
                e.stopPropagation();
                if (e.repeat) return;   // 按住 Enter 開始錄製時,後面跟著的重複不算
                // 還在按組合鍵的前半段、或輸入法組字中,等真正的那個鍵
                if (['Control', 'Shift', 'Alt', 'Meta', 'Process', 'Dead'].includes(e.key) || e.metaKey) return;
                if (e.key === 'Escape') return stopRecording();
                if (e.key === ' ' || e.key === 'Enter') return say('空白鍵與 Enter 有固定用途，請換一個');

                let hotkey = e.key.length === 1 ? e.key.toUpperCase() : e.key;
                if (e.shiftKey && e.key.length > 1) hotkey = 'Shift+' + hotkey;
                if (e.altKey) hotkey = 'Alt+' + hotkey;
                if (e.ctrlKey) hotkey = 'Ctrl+' + hotkey;
                const owner = Object.keys(defaultHkMap).find((id) => id !== settingKey && hotkeyOf(id) === hotkey);
                if (owner) return say(`${hotkeyText(hotkey)} 已經給「${hotkeyLabel(owner)}」用了，請換一個`);

                localStorage.setItem(settingKey, hotkey);
                saveSettingsToServer(settingKey, hotkey);
                stopRecording();
                say(`${hotkeyLabel(settingKey)} 已設為 ${hotkeyText(hotkey)}`);
                if (window.updateActiveHotkeys) window.updateActiveHotkeys();
            };
            stopRecording = () => {
                window.removeEventListener('keydown', handler, true);
                inputEl.removeEventListener('blur', stopRecording);
                recordingInput = stopRecording = null;
                paintHotkeys();
                if (!byKeyboard) inputEl.blur();   // 鍵盤開始的留在原地,接著 Tab 才不必從頭來
            };
            window.addEventListener('keydown', handler, true);
            inputEl.addEventListener('blur', stopRecording);   // 點別的地方 = 不設了
        }

        // 右下角工具列可自訂顯示/隱藏:tool key → 按鈕元素 id (單一真相源)。'tool-vis-<key>' 是 '0' = 隱藏
        const TOOLBAR_TOOLS = [
            { key: 'lyrics-opt', id: 'lyrics-opt-btn' },
            { key: 'ab-loop',    id: 'loop-mode-btn' },
            { key: 'ruby-edit',  id: 'toggle-ruby-mode-btn' },
            { key: 'reload',     id: 'reload-btn' },
            { key: 'island',     id: 'desktop-toggle-btn' },
            { key: 'fullscreen', id: 'fullscreen-btn' },
        ];
        const toolHidden = (key) => localStorage.getItem('tool-vis-' + key) === '0';
        // 工具列按鈕與設定選單裡的眼睛一起畫
        function applyToolbarVisibility() {
            TOOLBAR_TOOLS.forEach(({ key, id }) => {
                const hidden = toolHidden(key);
                const el = document.getElementById(id);
                // 備選歌詞包在 .lyrics-opt-wrap (含浮層錨點),要連 wrapper 一起藏
                if (el) (el.closest('.lyrics-opt-wrap') || el).classList.toggle('tool-hidden', hidden);
                const eye = document.querySelector(`.hk-eye[data-tool="${key}"]`);
                if (!eye) return;
                eye.classList.toggle('off', hidden);
                eye.setAttribute('aria-pressed', String(!hidden));
                eye.setAttribute('aria-label', '在工具列顯示' + eye.closest('.hk-row').querySelector('.hk-label').textContent.trim());
                eye.querySelector('i').className = hidden ? 'fa-solid fa-eye-slash' : 'fa-solid fa-eye';
            });
        }
        // '1' 也要存,不能刪鍵:server 留著的 '0' 下次載入會蓋回來
        function toggleToolVisibility(key) {
            const v = toolHidden(key) ? '1' : '0';
            localStorage.setItem('tool-vis-' + key, v);
            saveSettingsToServer('tool-vis-' + key, v);
            applyToolbarVisibility();
        }
        applyToolbarVisibility();   // 播放列已經在上面了,同步執行才不會先畫出來再消失

        // 把 server 的設定填進選單。載入時跑一次,之後別的地方改了 (島的右鍵選單、另一個視窗) 靠廣播再跑。
        // 正在操作的滑桿與數字框不動,不然會被自己上一筆的廣播拉回去
        function applySettings(data) {
            const $ = (id) => document.getElementById(id);
            const check = (id, on) => { $(id).checked = on; };
            const value = (id, v, label) => {
                if (document.activeElement === $(id)) return;
                $(id).value = String(v);
                if (label) $(label[0]).textContent = v + label[1];
            };
            const editingFont = [$('setting-fontsize'), $('fontsize-input')].includes(document.activeElement);
            window.__syncLocalSettings(editingFont ? { ...data, font_size: undefined } : data);

            check('setting-furigana', data.show_furigana !== false);
            document.documentElement.classList.toggle('hide-furigana', data.show_furigana === false);
            check('setting-katakana-ruby', data.katakana_ruby === true);
            syncKatakana();
            check('setting-translation', data.show_translation === true);
            check('setting-romaji', data.show_romaji === true);
            window.__lyricsPaneSettings = { show_romaji: data.show_romaji === true, show_translation: data.show_translation === true };
            if (!editingFont) {
                const fs = Number(localStorage.getItem('fontsize')) || 32;
                document.documentElement.style.setProperty('--lyrics-fs', fs + 'px');
                $('setting-fontsize').value = $('fontsize-input').value = fs;
            }
            paintTextAlign(localStorage.getItem('lyricsAlignMode') || 'center');

            $('setting-preferred-source').value = localStorage.getItem('preferred_source') || 'NetEase';
            check('setting-auto-lyrics-options', data.auto_lyrics_options === true);
            check('setting-auto-analyze', data.auto_analyze === true);
            check('setting-track-history', data.track_history !== false);

            check('setting-island-auto', data.dynamic_island === true);
            check('setting-island-locked', data.island_locked === true);
            check('setting-island-clickthrough', data.island_clickthrough === true);
            check('setting-island-autohide', data.island_auto_hide !== false);   // 預設開
            value('setting-island-opacity', Math.round((data.island_opacity === undefined ? 1 : Number(data.island_opacity)) * 100), ['island-opacity-value', '%']);
            value('setting-island-fontsize', Math.min(32, Math.max(18, Number(data.island_font_size) || 24)), ['island-fontsize-value', '']);
            $('setting-island-lines').value = data.island_lines === 1 ? '1' : '2';
            // 三個選項都要認 —— 漏掉 'romaji' 的話,設成「本句羅馬拼音」的人看到的是「下一句歌詞」,
            // 再碰一下這個 select 就真的被改掉了
            $('setting-island-line2').value = ['translation', 'romaji'].includes(data.island_line2) ? data.island_line2 : 'next';
            syncIslandLine2();

            paintHotkeys();
            applyToolbarVisibility();
            if (window.updateActiveHotkeys) window.updateActiveHotkeys();
        }
        async function loadSettings() {
            try {
                const r = await fetch('/api/settings');
                if (r.ok) applySettings(await r.json());
            } catch (e) { console.error('讀不到設定:', e); }
        }

        document.addEventListener('DOMContentLoaded', () => {
            loadSettings();
            loadAiConfig(false);
            refreshIslandToggle();
            announceVersion();
            checkForUpdate();

            if (document.getElementById('lyrics-scroll')) {
                // 首頁:首次進站或帶 ?tour=1 時自動播放使用說明
                const params = new URLSearchParams(location.search);
                if (params.get('tour') === '1' || !localStorage.getItem('tourSeen')) {
                    // 使用者可能已經先開了別的導覽 (例如音訊來源的問號),不要蓋掉
                    setTimeout(() => { if (tourIndex < 0) startTour(); }, 800);
                }
            }
        });

        // ───────────────────────────────────────────────────────────────
        // 播放狀態的**唯一**連線。footer 每一頁都會載入,所以 socket 開在這裡,首頁的
        // app.js 靠 window.onMediaMessage 掛上去 (它自己不再 new WebSocket)。
        //
        // **這段必須在下面那個 `if (!lyrics-scroll)` 之外** —— 那個判斷是「非首頁」,
        // 包進去的話首頁就沒有 onMediaMessage,app.js 一呼叫就是 TypeError,整支腳本死掉。
        //
        // **也不要退回輪詢 /api/current-media。** 那支回的是整份 currentMediaState —— 含
        // base64 封面,一則約 171 KB。播放列以前是**每 1 秒**打一次、而且每一頁都在跑
        // (統計、排行榜、編輯器…),等於常態 171 KB/s;首頁還要再加 app.js 自己那條 100ms 的。
        // server 的 broadcastMediaState 早就節流過 (1 秒一次、封面沒變就不送那個鍵)。
        // ───────────────────────────────────────────────────────────────
        window.__mediaHandlers = [];
        window.onMediaMessage = (fn) => window.__mediaHandlers.push(fn);
        // 連線活著時保底輪詢整個不要打 —— 那支回的是整份狀態,問一次就是 171 KB,
        // 「反正只有 2 秒一次」仍然是常態 85 KB/s。兩個輪詢 (這裡與 app.js) 都看這個旗標。
        window.__mediaSocketAlive = false;
        // 「這一頁正開著」這類旗標要送回 server (猜歌頁靠它讓靈動島讓開)。**一定要 sticky** ——
        // 連線 3 秒後會自動重連,只送一次的話重連後 server 那邊的旗標就永遠是關的,
        // 而斷線本身沒有任何徵兆 (症狀:島自己跑回來)。重連時整份重送。
        window.__stickyMsgs = new Map();
        window.sendMediaSocket = (msg, stickyKey) => {
            if (stickyKey) window.__stickyMsgs.set(stickyKey, msg);
            const ws = window.__mediaSocket;
            if (ws && ws.readyState === 1) ws.send(JSON.stringify(msg));
        };
        (function connectMediaSocket() {
            const connect = () => {
                let ws;
                try { ws = new WebSocket(`ws://${location.host}`); } catch (e) { return setTimeout(connect, 3000); }
                window.__mediaSocket = ws;
                ws.onopen = () => {
                    window.__mediaSocketAlive = true;
                    window.dispatchEvent(new Event('kanaric-media-socket-open'));
                    window.__stickyMsgs.forEach((m) => { try { ws.send(JSON.stringify(m)); } catch (e) {} });
                };
                ws.onmessage = (ev) => {
                    let msg;
                    try { msg = JSON.parse(ev.data); } catch (e) { return; }
                    // 一個 handler 丟例外不能害其他 handler 收不到訊息
                    window.__mediaHandlers.forEach((fn) => { try { fn(msg); } catch (e) {} });
                };
                ws.onclose = () => {
                    window.__mediaSocketAlive = false;
                    window.dispatchEvent(new Event('kanaric-media-socket-close'));
                    setTimeout(connect, 3000);
                };
                ws.onerror = () => { try { ws.close(); } catch (e) {} };
            };
            connect();
        })();

        // 島也能從自己的右鍵選單、系統匣開關,工具列按鈕與設定選單的開關要跟著變
        window.onMediaMessage((msg) => {
            if (msg.type === 'island_state') paintIsland(msg.open);
            if (msg.type === 'settings_updated') applySettings(msg.settings);
        });

        // ── 非首頁:同步下方播放列(歌曲資訊/播放狀態/進度/靈動島狀態) ──
        // 首頁由 app.js 全權處理;這裡只給其他頁面輕量版
        if (!document.getElementById('lyrics-scroll')) {
            // 需要歌詞面板才有意義的功能:點了帶回首頁
            // (備選歌詞、重新載入歌詞、吐司來自 lyrics-tools.js,每頁都能直接用)
            window.toggleRubyEditMode = window.toggleLoopMode = () => { location.href = '/'; };

            // 這兩個模式是跨頁保留的 (app.js 存在 localStorage),按鈕在其他頁也要亮著
            const modeBtns = [['loopMode', 'loop-mode-btn'], ['rubyEditMode', 'toggle-ruby-mode-btn']];
            modeBtns.forEach(([key, id]) => {
                setPressed(document.getElementById(id), localStorage.getItem(key) === 'true');
            });
            // 放大模式:回首頁時直接進入 (app.js 載入時會讀這個旗標)
            window.toggleFullscreen = () => {
                localStorage.setItem('zoomModeActive', 'true');
                location.href = '/';
            };

            const fmtTime = s => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`;
            let barArtist = window.__initialMedia.artist || '';
            let barTitle = window.__initialMedia.title || '';   // server 已經渲染好了,別再重寫一次同樣的內容
            let barThumb;   // 已經套用的封面 (undefined = 還沒收到過),同 app.js 的 lastThumbnail

            // WS 斷線時的保底輪詢,正常情況是 applyPlayerBar 被廣播叫起來的
            async function syncPlayerBar() {
                if (window.__mediaSocketAlive) return;
                try {
                    const r = await fetch('/api/current-media', { cache: 'no-store' });
                    if (!r.ok) return;
                    applyPlayerBar(await r.json());
                } catch (e) {}
            }

            function applyPlayerBar(d) {
                try {
                    setPlayIcon(!!d.is_playing);   // lyrics-tools.js

                    // 隨機播放 / 清單循環的亮燈 (首頁由 app.js 處理,其他頁靠這裡)
                    paintPlayModes(d);

                    // lyrics-tools.js (備選歌詞 / 重新載入) 從這裡讀現在在播什麼
                    window.currentSongInfo = { title: d.title || '', artist: d.artist || '' };
                    // 封面自己比對前後值,**不掛在換歌分支底下** (同 app.js 的 lastThumbnail):
                    // 廣播在封面沒變時整個不送 thumbnail 這個鍵,而封面也可能比歌名晚幾則才到 ——
                    // 掛在換歌分支裡的話那首歌會一直顯示上一首的封面
                    if (d.thumbnail !== undefined && d.thumbnail !== barThumb) {
                        barThumb = d.thumbnail;
                        const cov = document.getElementById('album-cover');
                        if (cov) cov.src = d.thumbnail ? 'data:image/jpeg;base64,' + d.thumbnail : '/img/cover-placeholder.svg';
                    }

                    paintArtist(d);
                    if ((d.title || '') !== barTitle || (d.artist || '') !== barArtist) {   // 同名不同歌手也是換歌
                        barTitle = d.title || '';
                        barArtist = d.artist || '';
                        setMarqueeText(document.getElementById('current-title'), d.title || '--');
                        // 換歌 = 上一首的備選歌詞失效;新歌若在 server 上搜過/搜尋中,把狀態接回來
                        window._lyricsOptions = [];
                        resetLyricsOptBtn();
                        restoreOptionsState();
                    }
                    if (d.title && d.duration > 0) {
                        barDuration = d.duration;
                        // 拖曳中或剛 seek 完 (系統回報還是舊位置) 不回寫滑桿
                        if (!barScrubbing && performance.now() > barSeekMuteUntil) {
                            const pct = Math.min(100, d.position / d.duration * 100);
                            document.getElementById('progress-slider').value = pct;
                            document.getElementById('progress-fill').style.width = pct + '%';
                            document.getElementById('current-time').textContent = fmtTime(d.position);
                        }
                        document.getElementById('total-time').textContent = fmtTime(d.duration);
                        barSlider.disabled = false;
                    } else {   // 沒有歌、或播放器沒給長度:不猜,也不給拖 (同首頁)
                        barDuration = 0;
                        barSlider.disabled = true;
                        barSlider.value = 0;
                        document.getElementById('progress-fill').style.width = '0%';
                        document.getElementById('current-time').textContent = fmtTime(d.title ? d.position || 0 : 0);
                        document.getElementById('total-time').textContent = '--:--';
                    }
                } catch (e) {}
            }

            // 進度條跳轉:點擊/拖曳放開時 seek (首頁由 app.js 處理,這裡給其他頁)
            let barDuration = window.__initialMedia.duration || 0;
            let barScrubbing = false;
            let barSeekMuteUntil = 0;
            const barSlider = document.getElementById('progress-slider');
            if (barSlider) {
                barSlider.addEventListener('pointerdown', () => { barScrubbing = true; });
                // 值沒變就沒有 change,不解除的話進度條會一直凍著 (同 app.js 的 endScrub)
                const endScrub = () => requestAnimationFrame(() => { barScrubbing = false; });
                barSlider.addEventListener('pointerup', endScrub);
                barSlider.addEventListener('pointercancel', endScrub);
                const barSeek = (sec) => {
                    barSeekMuteUntil = performance.now() + 3000;
                    postSeek(sec).then((ok) => { if (!ok) barSeekMuteUntil = 0; });
                };
                barSlider.addEventListener('keydown', (e) => {   // 一次 5 秒,同首頁
                    const dir = { ArrowLeft: -1, ArrowDown: -1, ArrowRight: 1, ArrowUp: 1 }[e.key];
                    if (!dir) return;
                    e.preventDefault();
                    if (!barDuration) return;
                    const sec = Math.max(0, Math.min(barDuration - 1, barSlider.value / 100 * barDuration + dir * 5));
                    barSlider.value = sec / barDuration * 100;
                    document.getElementById('progress-fill').style.width = barSlider.value + '%';
                    document.getElementById('current-time').textContent = fmtTime(sec);
                    barSeek(sec);
                });
                barSlider.addEventListener('input', () => {
                    document.getElementById('progress-fill').style.width = barSlider.value + '%';
                    document.getElementById('current-time').textContent = fmtTime(barSlider.value / 100 * barDuration);
                });
                barSlider.addEventListener('change', () => {
                    barScrubbing = false;
                    barSeek(barSlider.value / 100 * barDuration);
                });
            }
            // 換頁載入:把 server 渲染的曲名/歌手包成 span 並開啟 hover 捲動 (不自動捲,換頁不算換歌)
            setMarqueeText(document.getElementById('current-title'), (window.__initialMedia.title || '--'), false);
            setMarqueeText(document.getElementById('current-artist'), artistText(window.__initialMedia), false);
            // 播放狀態走上面那條 socket;輪詢只是 WS 斷線時的保底,所以是 2 秒不是 1 秒
            window.onMediaMessage((msg) => {
                if ((msg.type === 'media_state' || msg.type === 'init') && msg.state) applyPlayerBar(msg.state);
            });
            syncPlayerBar();
            setInterval(syncPlayerBar, 2000);
            // 播放列的歌名由 server 渲染,上面的「換歌」分支不會在載入時觸發,
            // 所以備選歌詞的按鈕狀態 (綠色打勾/搜尋中) 要自己接回來。
            // lyrics-tools.js 是 defer 載入的,這支行內 script 跑的時候它還不存在 → 等 DOMContentLoaded
            document.addEventListener('DOMContentLoaded', () => restoreOptionsState());
        }

// 側欄拖曳排序。用 pointer 事件自己做而不是 HTML5 drag & drop:原生的連結拖曳會在游標旁帶出
// 一條 localhost 網址 (<a> 另外標了 draggable="false" 把它關掉)。移動超過 5px 才算拖曳,
// 單純點一下照舊是換頁;拖完那一下的 click 要吃掉,不然放開就跳到那一頁。
// 順序存 settings.nav_order (href 陣列),header.ejs 在 SSR 時就照它排,換頁不會閃。
(function navReorder() {
    const nav = document.getElementById('nav-menu');
    if (!nav) return;
    let drag = null;
    let eatClick = false;
    nav.addEventListener('pointerdown', (e) => {
        const item = e.target.closest('.nav-item');
        if (item && e.button === 0) drag = { item, y0: e.clientY, id: e.pointerId, on: false };
    });
    document.addEventListener('pointermove', (e) => {
        if (!drag || e.pointerId !== drag.id) return;
        if (!drag.on) {
            if (Math.abs(e.clientY - drag.y0) < 5) return;
            drag.on = true;
            drag.item.classList.add('nav-dragging');
            document.body.classList.add('nav-reordering');
        }
        const others = [...nav.querySelectorAll('.nav-item:not(.hidden)')].filter((el) => el !== drag.item);
        const before = others.find((el) => { const r = el.getBoundingClientRect(); return e.clientY < r.top + r.height / 2; });
        if (before) { if (drag.item.nextElementSibling !== before) nav.insertBefore(drag.item, before); }
        else if (nav.lastElementChild !== drag.item) nav.appendChild(drag.item);
    });
    const end = (e) => {
        if (!drag || e.pointerId !== drag.id) return;
        const moved = drag.on;
        drag.item.classList.remove('nav-dragging');
        document.body.classList.remove('nav-reordering');
        drag = null;
        if (!moved) return;
        eatClick = true;
        setTimeout(() => { eatClick = false; }, 0);   // 放開在側欄外時不會有 click,旗標不能留著
        const order = [...nav.querySelectorAll('.nav-item')].map((a) => a.getAttribute('href'));
        saveSettingsToServer('nav_order', order);
    };
    document.addEventListener('pointerup', end);
    document.addEventListener('pointercancel', end);
    nav.addEventListener('click', (e) => { if (eatClick) { e.preventDefault(); e.stopPropagation(); } }, true);
})();

// 探索頁「分析這首歌」沒有 key 時:打開設定選單並展開「AI 分析」小節 (同 spotify.js 的 openSpotifySettings)
window.openAiSettings = function () {
    const menu = document.getElementById('settings-menu');
    if (menu && !menu.classList.contains('show')) toggleSettingsMenu();
    const sec = document.getElementById('aianalyze-section');
    if (sec && !sec.classList.contains('show')) toggleMenuSection(null, 'aianalyze');
    const key = document.getElementById('ai-key');
    if (key) key.focus();
};

// 封面主色 → 歌詞區底色 (--lyrics-bg / --lyrics-inactive)。首頁 (app.js) 與探索頁 (explore.js) 共用。
// 行動版的 public/mobile/color.js 是同一套數學,改了要一起改。
function applyCoverColor(coverImg) {
    try {
        const canvas = document.createElement('canvas');
        const ctx = canvas.getContext('2d');
        canvas.width = coverImg.width || 56;
        canvas.height = coverImg.height || 56;
        ctx.drawImage(coverImg, 0, 0, canvas.width, canvas.height);

        const imgData = ctx.getImageData(0, 0, canvas.width, canvas.height).data;
        let r = 0, g = 0, b = 0;
        for (let i = 0; i < imgData.length; i += 4) {
            r += imgData[i];
            g += imgData[i+1];
            b += imgData[i+2];
        }
        const count = imgData.length / 4;
        r = Math.floor(r / count);
        g = Math.floor(g / count);
        b = Math.floor(b / count);

        // Darken to ~65% brightness for Spotify-like vibrant background
        const bgR = Math.floor(r * 0.65);
        const bgG = Math.floor(g * 0.65);
        const bgB = Math.floor(b * 0.65);

        // Luminance check for text contrast
        const luminance = (0.299*bgR + 0.587*bgG + 0.114*bgB);
        // 黑白字的對比在亮度 117 左右打平,當前句與未唱共用這個門檻。
        // 80~117 之間未唱的白字要濃一點 (.7),.5 在那裡只剩 2.4:1;三段都有 3:1 以上
        const activeColor = luminance > 117 ? '#000' : '#fff';
        const inactiveColor = luminance > 117 ? 'rgba(0,0,0,0.7)' : luminance > 80 ? 'rgba(255,255,255,0.7)' : 'rgba(255,255,255,0.5)';

        document.documentElement.style.setProperty('--lyrics-bg', `rgb(${bgR}, ${bgG}, ${bgB})`);
        document.documentElement.style.setProperty('--lyrics-inactive', inactiveColor);
        document.documentElement.style.setProperty('--lyrics-active', activeColor);
    } catch(e) {
        document.documentElement.style.setProperty('--lyrics-bg', '#121212');
        document.documentElement.style.setProperty('--lyrics-inactive', 'rgba(255, 255, 255, 0.5)');
        document.documentElement.style.setProperty('--lyrics-active', '#fff');
    }
}
