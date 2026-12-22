/*
 * 歌詞編輯器 (views/editor.ejs)。LRC 解析與時間計算在 editor-lrc.js,這裡只管狀態與畫面。
 *
 * 狀態只有一份:doc = { meta, rows }。輸入框改字就地寫回 rows,結構變動 (增刪列、載入、復原) 才整份重畫。
 * 每次改動都 commit() 進 hist —— 復原、「未儲存」、草稿全部由它推出來,不要另外記旗標。
 */
(function () {
    'use strict';
    const L = window.EditorLrc;
    const $ = (id) => document.getElementById(id);
    const box = $('lrc-editor-container');
    const songSelect = $('song-select');
    const titleEl = $('editor-title');
    const saveBtn = $('save-btn');
    const optPanel = $('editor-options-panel');

    let song = null;              // { title, artist };null = 還沒選
    let loadSeq = 0;              // 連點好幾首時,只有最後那首可以畫上去
    let loaded = false;           // 這首的歌詞讀到了 (讀取中與失敗時不能編)
    let doc = { meta: [], rows: [] };
    let hist = [];                // [{ doc, focus }],hist[ptr] 就是畫面上這份
    let ptr = 0;
    let lastCommit = { key: '', at: 0 };
    let baseline = '';            // 資料庫裡那份 (正規化後)
    let isManual = false;         // 存著的是不是手動那份 (刪了救不回來)
    let noLyrics = false;
    let saving = false;
    let selId = null;             // 最後點過的列:平移從這裡開始、打點從這裡開始

    const same = (a, b) => !!a && !!b && a.title === b.title && a.artist === b.artist;
    const songKey = (s) => `${s.artist}|||${s.title}`;
    const cloneDoc = (d) => ({ meta: [...d.meta], rows: d.rows.map((r) => ({ ...r })) });
    const currentText = () => L.serializeDoc(doc);
    const isDirty = () => loaded && currentText() !== baseline;
    const indexOf = (id) => doc.rows.findIndex((r) => r.id === id);

    async function api(url, body) {
        const res = await fetch(url, body === undefined ? { cache: 'no-store' } : {
            method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(data.error || String(res.status));
        return data;
    }
    const toastOk = (t, ms = 2000) => showToast(t, 'fa-solid fa-check', ms);
    const toastBad = (t, ms = 3500) => showToast(t, 'fa-solid fa-circle-exclamation', ms);
    function toastAction(text, label, fn) {
        showToast(text, 'fa-solid fa-circle-info', 6000);
        const btn = $('toast-action');
        btn.textContent = label;
        btn.classList.remove('hidden');
        btn.onclick = () => { $('toast').classList.add('hidden'); fn(); };
    }
    function el(tag, cls, text) {
        const n = document.createElement(tag);
        if (cls) n.className = cls;
        if (text !== undefined) n.textContent = text;
        return n;
    }
    function icon(name) { return el('i', `fa-solid ${name}`); }

    // ── 視窗 ─────────────────────────────────────────────────────────
    // 開著時背後整個 inert:Tab 不會跑到後面,也按不到。要搬到 body 底下才不會連自己一起 inert
    const modalStack = [];
    ['custom-lyrics-modal', 'alias-modal', 'confirm-modal'].forEach((id) => document.body.appendChild($(id)));
    function syncInert() {
        document.querySelector('.app-container').inert = modalStack.length > 0;
        modalStack.forEach((m, i) => { m.el.inert = i < modalStack.length - 1; });
    }
    function openModal(id, { focus, onClose } = {}) {
        setTapping(false);
        modalStack.push({ el: $(id), back: document.activeElement, onClose });
        syncInert();
        $(id).classList.add('show');
        // visibility 有 transition (按鈕自己的也有),當下那一刻還是 hidden、聚焦不了
        setTimeout(() => { if (modalStack[modalStack.length - 1]?.el.id === id) $(focus)?.focus(); }, 50);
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
        if (modalStack.length) closeModal(false);
        else { optPanel.classList.remove('show'); setTapping(false); }
    });
    // 點遮罩關閉。貼上框有字時不關:點歪一下就得重貼
    document.addEventListener('pointerdown', (e) => {
        const top = modalStack[modalStack.length - 1];
        if (!top || e.target !== top.el) return;
        if (top.el.id === 'custom-lyrics-modal' && $('editor-custom-text').value.trim()) return;
        closeModal(false);
    });
    document.querySelectorAll('[data-close]').forEach((b) => b.addEventListener('click', () => closeModal(false)));
    $('confirm-ok').onclick = () => closeModal(true);
    $('confirm-cancel').onclick = () => closeModal(false);

    function confirmDialog(message, { okText = '確認', cancelText = '取消', danger = false } = {}) {
        $('confirm-message').textContent = message;
        $('confirm-ok').textContent = okText;
        $('confirm-cancel').textContent = cancelText;
        $('confirm-ok').classList.toggle('danger', danger);
        return new Promise((resolve) => openModal('confirm-modal', { focus: danger ? 'confirm-cancel' : 'confirm-ok', onClose: resolve }));
    }

    // ── 草稿:換頁、關視窗、當掉都還在 ──────────────────────────────
    // 不用 beforeunload:Electron 不會跳對話框,只會讓視窗關不掉。
    const DRAFTS = 'kanaric.editor.drafts';
    const readDrafts = () => { try { return JSON.parse(localStorage.getItem(DRAFTS)) || {}; } catch (e) { return {}; } };
    function putDraft(s, text) {
        const all = readDrafts();
        delete all[songKey(s)];   // 先刪再放,鍵的順序才是新舊順序
        if (text !== null) all[songKey(s)] = { text, base: baseline };
        const keys = Object.keys(all);
        while (keys.length > 20) delete all[keys.shift()];
        try { localStorage.setItem(DRAFTS, JSON.stringify(all)); } catch (e) { /* 滿了就沒有草稿,不影響編輯 */ }
    }
    let draftTimer = null;
    function flushDraft() {
        clearTimeout(draftTimer);
        draftTimer = null;
        if (song && loaded) putDraft(song, isDirty() ? currentText() : null);
    }
    window.addEventListener('pagehide', flushDraft);

    // ── 改動與復原 ───────────────────────────────────────────────────
    // key 相同而且一秒內的連續改動算同一步 (打字、連按平移)
    function commit(key = '') {
        const now = performance.now();
        const merge = key && key === lastCommit.key && now - lastCommit.at < 1000 && ptr > 0;
        lastCommit = { key, at: now };
        hist.length = merge ? ptr : ptr + 1;
        hist.push({ doc: cloneDoc(doc), focus: selId });
        if (hist.length > 200) hist.shift();
        ptr = hist.length - 1;
        afterChange();
    }
    function step(dir) {
        if (!hist[ptr + dir]) return;
        const focus = dir < 0 ? hist[ptr].focus : hist[ptr + dir].focus;
        ptr += dir;
        lastCommit = { key: '', at: 0 };
        doc = cloneDoc(hist[ptr].doc);
        render();
        afterChange();
        if (!tapping && indexOf(focus) >= 0) focusRow(focus);
    }
    function afterChange() {
        syncState();
        clearTimeout(draftTimer);
        draftTimer = setTimeout(flushDraft, 400);
    }

    function syncState() {
        const dirty = isDirty();
        $('editor-dirty').classList.toggle('hidden', !dirty);
        saveBtn.disabled = !dirty || saving;
        const canEdit = !!song && loaded;
        $('advanced-btn').disabled = !canEdit;
        $('paste-btn').disabled = !canEdit;
        $('nolyrics-btn').disabled = !canEdit;
        $('delete-btn').disabled = !canEdit || !baseline;
        $('nolyrics-btn').classList.toggle('nolyrics-on', noLyrics);
        const tip = noLyrics ? '取消無歌詞標記' : '標記為無歌詞';
        $('nolyrics-btn').dataset.tip = tip;
        $('nolyrics-btn').setAttribute('aria-label', tip);
        $('editor-timebar').classList.toggle('hidden', !canEdit || !doc.rows.length);
        // 整頁是 zh-TW,日文字不標語言會混到中文字型、粗細不一。中文歌不能標
        const ja = /[\u3040-\u30ff]/.test(doc.rows.map((r) => r.text).join(''));
        if (ja) box.lang = 'ja'; else box.removeAttribute('lang');
        syncSel();
        syncPlayable();
    }

    // ── 畫列 ─────────────────────────────────────────────────────────
    function buildRow(r, i) {
        const row = el('div', 'lrc-row');
        row.dataset.id = r.id;
        const btn = (cls, name, label) => {
            const b = el('button', `lrc-btn ${cls}`);
            b.type = 'button';
            b.tabIndex = -1;   // Tab 只停時間與歌詞;鍵盤用 Enter / Ctrl+Delete
            b.title = label;
            b.setAttribute('aria-label', label);
            b.appendChild(icon(name));
            return b;
        };
        const time = el('input', 'lrc-time');
        time.value = r.time;
        time.placeholder = '無時間';
        time.setAttribute('aria-label', `第 ${i + 1} 句時間`);
        const text = el('input', 'lrc-text');
        text.value = r.text;
        text.placeholder = '（空白 = 間奏）';
        text.setAttribute('aria-label', `第 ${i + 1} 句歌詞`);
        for (const inp of [time, text]) { inp.type = 'text'; inp.autocomplete = 'off'; inp.spellcheck = false; }
        const credit = el('label', 'lrc-credit');
        credit.title = '製作人員、歌名這類不是歌詞的行：首頁和靈動島不顯示，也不標假名';
        const cb = el('input', 'lrc-title-cb');
        cb.type = 'checkbox';
        cb.checked = r.credit;
        cb.tabIndex = -1;
        credit.append(cb, '非歌詞');
        row.append(btn('play', 'fa-play', '從這句開始播'), time, text, credit,
            btn('add', 'fa-plus', '在下方插入一行（Enter）'), btn('del', 'fa-trash', '刪除這行（Ctrl+Delete）'));
        return row;
    }
    function placeholder(text, ...buttons) {
        const p = el('div', 'editor-placeholder');
        p.append(el('div', '', text));
        for (const [label, fn] of buttons) {
            const b = el('button', 'editor-chip', label);
            b.onclick = fn;
            p.append(b);
        }
        box.replaceChildren(p);
    }
    function render() {
        if (!song || !loaded) return;
        if (!doc.rows.length) {
            placeholder(noLyrics ? '已標記為「無歌詞」，播放時不再自動搜尋，日後被收錄會自動換上。也可以按上方的「取消無歌詞標記」。' : '這首歌沒有歌詞。可以尋找更多歌詞、貼上，或自己打。',
                ['新增第一行', () => insertRow(0, L.makeRow())]);
            return;
        }
        const top = box.scrollTop;
        box.replaceChildren(...doc.rows.map(buildRow));
        box.scrollTop = top;
        nowId = null;
        tick();
    }
    const rowEl = (id) => box.querySelector(`.lrc-row[data-id="${id}"]`);
    function focusRow(id, field = '.lrc-text', caret = null) {
        const inp = rowEl(id)?.querySelector(field);
        if (!inp) return;
        inp.focus();
        const at = caret === null ? inp.value.length : Math.min(caret, inp.value.length);
        inp.setSelectionRange(at, at);
    }
    function syncSel() {
        const i = indexOf(selId);
        box.querySelectorAll('.lrc-row.sel, .lrc-row.cursor').forEach((n) => n.classList.remove('sel', 'cursor'));
        if (i >= 0) rowEl(selId)?.classList.add('sel', 'cursor');
        $('shift-label').textContent = i > 0 ? `第 ${i + 1} 句起平移` : '整首平移';
    }

    function insertRow(index, row, caret = null) {
        doc.rows.splice(index, 0, row);
        selId = row.id;
        commit();
        render();
        syncSel();
        focusRow(row.id, '.lrc-text', caret);
    }
    function removeRow(id) {
        const i = indexOf(id);
        if (i < 0) return;
        const [gone] = doc.rows.splice(i, 1);
        const beforeId = doc.rows[i - 1]?.id;
        const near = doc.rows[i] || doc.rows[i - 1];
        const owner = song;
        selId = near ? near.id : null;
        commit();
        render();
        syncSel();
        if (near) focusRow(near.id);
        // 不直接叫 step(-1):按下去之前可能又改了別句,那樣會復原錯東西
        toastAction('已刪除一行', '復原', () => {
            if (!same(owner, song) || indexOf(gone.id) >= 0) return;
            insertRow(beforeId === undefined ? 0 : indexOf(beforeId) + 1, gone);
        });
    }

    box.addEventListener('input', (e) => {
        const id = Number(e.target.closest('.lrc-row')?.dataset.id);
        const r = doc.rows[indexOf(id)];
        if (!r) return;
        if (e.target.classList.contains('lrc-time')) { r.time = e.target.value; commit(`t${id}`); }
        else if (e.target.classList.contains('lrc-text')) { r.text = e.target.value; commit(`x${id}`); }
        else { r.credit = e.target.checked; commit(); }
    });
    // 離開時間欄:看得懂就整理成 mm:ss.xx,看不懂就標紅
    box.addEventListener('focusout', (e) => {
        if (!e.target.classList.contains('lrc-time')) return;
        const row = e.target.closest('.lrc-row');
        const r = doc.rows[indexOf(Number(row.dataset.id))];
        if (!r) return;
        const t = L.timeOf(r);
        row.classList.toggle('bad', Number.isNaN(t));
        const tidy = t === null ? '' : Number.isNaN(t) ? r.time : L.formatTime(t);
        if (tidy !== r.time) { r.time = tidy; e.target.value = tidy; commit(`t${r.id}`); }
    });
    box.addEventListener('focusin', (e) => {
        const row = e.target.closest('.lrc-row');
        if (row) { selId = Number(row.dataset.id); syncSel(); }
    });
    box.addEventListener('click', (e) => {
        const row = e.target.closest('.lrc-row');
        if (!row) return;
        const id = Number(row.dataset.id);
        const i = indexOf(id);
        if (e.target.closest('.play')) return playFrom(doc.rows[i]);
        if (tapping) { selId = id; syncSel(); return; }
        if (e.target.closest('.add')) insertRow(i + 1, L.makeRow(L.timeForInsert(doc.rows, i + 1)));
        else if (e.target.closest('.del')) removeRow(id);
    });
    box.addEventListener('keydown', (e) => {
        const inp = e.target;
        if (e.isComposing || inp.tagName !== 'INPUT') return;
        const row = inp.closest('.lrc-row');
        if (!row) return;
        const i = indexOf(Number(row.dataset.id));
        const r = doc.rows[i];
        if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
            const to = doc.rows[i + (e.key === 'ArrowUp' ? -1 : 1)];
            e.preventDefault();
            if (to) focusRow(to.id, inp.classList.contains('lrc-time') ? '.lrc-time' : '.lrc-text', inp.selectionStart);
        } else if (e.key === 'Delete' && e.ctrlKey) {
            e.preventDefault();
            removeRow(r.id);
        } else if (e.key === 'Enter' && inp.classList.contains('lrc-text')) {
            e.preventDefault();
            const at = inp.selectionStart;
            if (at === 0 && r.text) return insertRow(i, L.makeRow(L.timeForInsert(doc.rows, i)));   // 句首:往上插一行
            const tail = r.text.slice(inp.selectionEnd);
            const next = L.makeRow(L.timeForInsert(doc.rows, i + 1), tail.trimStart(), tail ? r.credit : false);
            r.text = tail ? r.text.slice(0, at).trimEnd() : r.text.slice(0, at);
            insertRow(i + 1, next, 0);
        } else if (e.key === 'Enter') {
            e.preventDefault();
            focusRow(r.id);
        }
    });

    document.addEventListener('keydown', (e) => {
        if (!e.ctrlKey || e.altKey || e.isComposing || modalStack.length) return;
        const k = e.key.toLowerCase();
        if (k === 's') { e.preventDefault(); if (!saveBtn.disabled) save(); return; }
        if (k !== 'z' && k !== 'y') return;
        // 搜尋框、自訂關鍵字那些欄位用瀏覽器自己的復原
        if (/^(INPUT|TEXTAREA)$/.test(e.target.tagName) && !box.contains(e.target)) return;
        e.preventDefault();
        step(k === 'y' || e.shiftKey ? 1 : -1);
    });

    // ── 平移 ─────────────────────────────────────────────────────────
    document.querySelectorAll('[data-shift]').forEach((b) => {
        b.addEventListener('mousedown', (e) => e.preventDefault());   // 焦點留在歌詞欄
        b.addEventListener('click', () => {
            const i = Math.max(0, indexOf(selId));
            const moved = L.shiftFrom(doc.rows, i, Number(b.dataset.shift));
            if (!moved) return toastBad(doc.rows.slice(i).some(L.isTimed) ? '已經貼著前一句，不能再往前' : '這幾句還沒有時間', 2000);
            doc.rows.forEach((r) => { const t = rowEl(r.id)?.querySelector('.lrc-time'); if (t) t.value = r.time; });
            commit(`shift${selId}`);
        });
    });

    // ── 播放:位置、從這句播、打點 ──────────────────────────────────
    // 廣播一秒才來一次,中間自己內插。歌詞時間 = 播放位置 − 這首的偏移 (歌詞頁的 ±0.1 秒),
    // 不減的話存進去之後歌詞頁會再偏一次。**不要加 WEB_APP_LYRICS_ADVANCE**,那是換行的提前量。
    let media = null;
    let syncOffset = 0;
    let seekMute = 0;
    let nowId = null;
    let tapping = false;
    let userScrollAt = -Infinity;
    const isPlayingSong = () => !!media && same(media, song);
    const lyricPos = () => media.position + (media.playing ? (performance.now() - media.at) / 1000 : 0) - syncOffset;

    window.onMediaMessage((msg) => {
        if ((msg.type === 'media_state' || msg.type === 'init') && msg.state) {
            const s = msg.state;
            const next = { title: s.title || '', artist: s.artist || '', playing: !!s.is_playing, position: s.position || 0, at: performance.now() };
            // 剛 seek 完,播放器還會回報幾次舊位置
            if (same(media, next) && performance.now() < seekMute && Math.abs(next.position - (lyricPos() + syncOffset)) > 1.5) {
                next.position = lyricPos() + syncOffset;
            }
            media = next;
            syncPlayable();
        } else if (msg.type === 'sync_offset_updated' && song) {
            const o = offsetFromMessage(offsetSongKey(song.title, song.artist), msg);
            if (o !== null) syncOffset = o;
        } else if (msg.type === 'lyrics_updated' && same(msg, song) && !saving) {
            checkOutside();
        }
    });

    function syncPlayable() {
        const ok = isPlayingSong();
        if (!ok && tapping) { setTapping(false); toastBad('已經換歌了，打點停止', 2500); }
        $('tap-btn').disabled = !ok;
        if (!tapping) $('tap-hint').textContent = ok ? '邊聽邊按空白鍵，把時間填進每一句' : '播放這首歌才能打點與試聽';
        box.querySelectorAll('.lrc-btn.play').forEach((b) => { b.disabled = !ok || tapping; });
        if (!ok) tick();
    }

    function tick() {
        const i = song && loaded && isPlayingSong() ? L.rowAt(doc.rows, lyricPos()) : -1;
        const id = i >= 0 ? doc.rows[i].id : null;
        if (id === nowId) return;
        rowEl(nowId)?.classList.remove('now');
        nowId = id;
        const row = rowEl(id);
        if (!row) return;
        row.classList.add('now');
        // 在打字、打點、或剛自己捲過就不搶畫面
        if (tapping || !media.playing || box.contains(document.activeElement) || performance.now() - userScrollAt < 4000) return;
        showRow(row);
    }
    // 只捲編輯區自己:scrollIntoView 會連整頁一起捲
    function showRow(row, behavior = 'smooth') {
        const r = row.getBoundingClientRect();
        const b = box.getBoundingClientRect();
        box.scrollTo({ top: box.scrollTop + r.top - b.top - (b.height - r.height) / 2, behavior });
    }
    setInterval(tick, 100);
    ['wheel', 'touchmove', 'pointerdown'].forEach((ev) => box.addEventListener(ev, () => { userScrollAt = performance.now(); }, { passive: true }));

    async function playFrom(r) {
        const t = r && L.timeOf(r);
        if (!isPlayingSong()) return;
        if (!Number.isFinite(t)) return toastBad('這句還沒有時間', 2000);
        const wasPlaying = media.playing;
        media = { ...media, position: Math.max(0, t + syncOffset), at: performance.now() };
        seekMute = performance.now() + 3000;
        try {
            await api('/api/seek', { position: media.position });
            if (!wasPlaying) await api('/api/media-control', { action: 'play' });
        } catch (e) { toastBad('播放器沒有回應', 2500); }
    }

    // 打點模式:空白鍵 = 把現在的時間填進這句、跳到下一句。↑↓ 或點一下換句
    function setTapping(on) {
        if (tapping === on) return;
        tapping = on;
        box.classList.toggle('tapping', on);
        $('tap-btn').classList.toggle('on', on);
        $('tap-btn').setAttribute('aria-pressed', on);
        if (on) {
            optPanel.classList.remove('show');
            if (indexOf(selId) < 0) {
                const first = doc.rows.find((r) => !r.credit && !L.isTimed(r)) || doc.rows.find((r) => !r.credit) || doc.rows[0];
                selId = first.id;
            }
            $('tap-hint').textContent = '唱到綠框那句時按空白鍵。↑↓ 換句，Esc 結束';
            box.focus({ preventScroll: true });
            showRow(rowEl(selId));
        }
        syncSel();
        syncPlayable();
    }
    $('tap-btn').addEventListener('click', () => setTapping(!tapping));
    function moveCursor(dir, skipCredit) {
        let i = indexOf(selId) + dir;
        while (skipCredit && doc.rows[i]?.credit) i += dir;
        if (!doc.rows[i]) return false;
        selId = doc.rows[i].id;
        syncSel();
        showRow(rowEl(selId));
        return true;
    }
    document.addEventListener('keydown', (e) => {
        if (!tapping || e.ctrlKey || e.altKey) return;
        if (e.key === 'ArrowUp' || e.key === 'ArrowDown') { e.preventDefault(); e.stopPropagation(); moveCursor(e.key === 'ArrowUp' ? -1 : 1); return; }
        if (e.key !== ' ') return;
        e.preventDefault();
        e.stopPropagation();
        if (e.repeat) return;
        if (!media.playing) return toastBad('先按播放再打點', 2000);
        const r = doc.rows[indexOf(selId)];
        if (!r) return;
        r.time = L.formatTime(Math.round(lyricPos() * 100) / 100);
        const row = rowEl(r.id);
        row.querySelector('.lrc-time').value = r.time;
        row.classList.remove('bad');
        commit();
        if (!moveCursor(1, true)) { setTapping(false); toastOk('最後一句打完了，記得儲存', 3000); }
    }, true);

    // ── 載入 / 換歌 ──────────────────────────────────────────────────
    function setNotice(text, yes, no) {
        $('editor-notice').classList.toggle('hidden', !text);
        if (!text) return;
        $('editor-notice-text').textContent = text;
        for (const [id, b] of [['editor-notice-yes', yes], ['editor-notice-no', no]]) {
            $(id).textContent = b ? b[0] : '';
            $(id).classList.toggle('hidden', !b);
            $(id).onclick = () => { setNotice(''); if (b && b[1]) b[1](); };
        }
    }

    // 換到另一首。有沒存的修改就先問;回 false = 使用者選擇留下
    async function openSong(next) {
        if (loaded && same(next, song)) return true;
        if (!next.artist) { toastBad('播放器沒有給歌手名，這首沒辦法編輯'); selectInList(); return false; }
        if (isDirty()) {
            const leave = await confirmDialog(`「${song.title}」有沒存的修改。\n換到別首歌會丟掉這些修改。`, { okText: '丟掉並換歌', cancelText: '繼續編輯', danger: true });
            if (!leave) { selectInList(); return false; }
            putDraft(song, null);
            clearTimeout(draftTimer);
        } else flushDraft();   // 趁 song 還是舊的那首;只清計時器的話,剛丟掉的草稿下次又冒出來
        song = { title: next.title, artist: next.artist };
        history.replaceState(null, '', `/editor?${new URLSearchParams(song)}`);
        $('editor-custom-text').value = '';
        syncOffset = 0;
        const mine = song;
        api(`/api/lyrics/offset?${new URLSearchParams(song)}`).then((d) => { if (mine === song) syncOffset = d.offset || 0; }).catch(() => {});
        loadLyrics();
        return true;
    }

    const fetchRaw = (s) => api(`/api/lyrics/raw?${new URLSearchParams({ ...s, plain: 'true' })}`);

    async function loadLyrics() {
        const seq = ++loadSeq;
        loaded = false;
        noLyrics = false;
        isManual = false;
        baseline = '';
        selId = null;
        doc = { meta: [], rows: [] };
        setTapping(false);
        setNotice('');
        closeRef();
        resetOptions();
        saveBtn.textContent = '儲存';
        titleEl.textContent = `${song.title} - ${song.artist}`;
        titleEl.dataset.loaded = '1';
        placeholder('載入中…');
        syncState();
        selectInList();
        let data;
        try {
            data = await fetchRaw(song);
        } catch (e) {
            if (seq === loadSeq) placeholder('讀取失敗', ['重試', loadLyrics]);
            return;
        }
        if (seq !== loadSeq) return;
        adoptSaved(data);
        const draft = readDrafts()[songKey(song)];
        if (draft && draft.text !== baseline) {
            doc = L.parseLrcDoc(draft.text);
            commit();   // 上一步就是存好的那份,Ctrl+Z 也回得去
            setNotice(draft.base === baseline ? '這是上次沒存的修改。' : '這是上次沒存的修改；之後這首歌的歌詞又換過。',
                ['繼續編輯'], ['丟掉，用存好的版本', () => replaceDoc(L.parseLrcDoc(baseline))]);
        }
        render();
        box.scrollTop = 0;
        syncState();
    }
    // 以資料庫那份當起點 (清掉復原紀錄)
    function adoptSaved(data) {
        doc = L.parseLrcDoc(data.lyrics);
        baseline = currentText();
        isManual = !!data.manual;
        noLyrics = !!data.noLyrics;
        loaded = true;
        hist = [{ doc: cloneDoc(doc), focus: null }];
        ptr = 0;
        lastCommit = { key: '', at: 0 };
    }
    function replaceDoc(next) {
        doc = next;
        selId = null;
        commit();
        render();
        box.scrollTop = 0;
        syncSel();
    }

    // 別處換了這首的歌詞 (播放列套用備選、背景自動更新)。不管的話,這裡一存就把它蓋掉
    async function checkOutside() {
        const mine = song;
        let data;
        try { data = await fetchRaw(mine); } catch (e) { return; }
        if (mine !== song || !loaded || saving) return;
        const text = L.serializeDoc(L.parseLrcDoc(data.lyrics));
        if (text === baseline) { isManual = !!data.manual; noLyrics = !!data.noLyrics; syncState(); return; }
        const adopt = () => { if (mine === song) { setTapping(false); selId = null; adoptSaved(data); flushDraft(); render(); syncState(); } };
        if (!isDirty()) { adopt(); toastOk('這首歌的歌詞在別處換過，已更新'); return; }
        setNotice('這首歌的歌詞剛在別處換過，按「儲存」會用你這份蓋掉。', ['改用新的那份', adopt], ['保留我的修改']);
    }

    async function loadPlaying(silent) {
        const btn = $('load-playing-btn');
        btn.disabled = true;
        try {
            // resolving = 歌名還沒還原完,這時的名字存下去會是另一首歌的鍵
            for (let i = 0; i < 10; i++) {
                const d = await api('/api/current-media');
                if (!d || !d.title) { if (!silent) toastBad('目前沒有播放任何歌曲', 2000); return; }
                if (!d.resolving) {
                    if (silent && (song || !d.artist)) return;
                    await openSong({ title: d.title, artist: d.artist || '' });
                    return;
                }
                await new Promise((r) => setTimeout(r, 500));
            }
            if (!silent) toastBad('還在確認歌名，請過幾秒再按一次');
        } catch (e) {
            if (!silent) toastBad('讀取播放狀態失敗', 2000);
        } finally {
            btn.disabled = false;
        }
    }
    $('load-playing-btn').addEventListener('click', () => loadPlaying(false));

    // ── 儲存 / 刪除 / 無歌詞 ─────────────────────────────────────────
    async function save() {
        if (saving || !isDirty()) return;
        const chk = L.checkRows(doc.rows);
        if (chk.empty) return toastBad('歌詞是空的，沒有存。要清掉這首的歌詞請用「刪除歌詞」');
        if (chk.bad.length) {
            chk.bad.forEach((r) => rowEl(r.id)?.classList.add('bad'));
            setTapping(false);
            focusRow(chk.bad[0].id, '.lrc-time');
            return toastBad(`有 ${chk.bad.length} 句的時間看不懂，請改成 01:23.45 這種寫法`);
        }
        if (chk.untimed.length && !(await confirmDialog(`有 ${chk.untimed.length} 句還沒有時間，存檔後這幾句不會顯示出來。\n內容不會遺失，之後可以再補。`, { okText: '照樣儲存', cancelText: '回去補' }))) {
            focusRow(chk.untimed[0].id, '.lrc-time');
            return;
        }
        if (!chk.untimed.length) {
            const sorted = L.sortRows(doc.rows);
            if (sorted.some((r, i) => r !== doc.rows[i])) { doc.rows = sorted; commit(); render(); }
        }
        const mine = song;
        const text = currentText();
        saving = true;
        saveBtn.textContent = '儲存中…';
        syncState();
        try {
            await api('/api/lyrics/update', { ...mine, lyrics: text });
            markInList(mine, { manual: true, noLyrics: false });
            if (mine !== song) return;
            baseline = text;
            isManual = true;
            noLyrics = false;
            setNotice('');
            saveBtn.textContent = '已儲存';
            setTimeout(() => { if (saveBtn.textContent === '已儲存') saveBtn.textContent = '儲存'; }, 2000);
            flushDraft();
            if (optLoaded) refreshOptions();   // 「使用中」跟著換
        } catch (e) {
            if (mine === song) saveBtn.textContent = '儲存';
            toastBad('儲存失敗，修改還在畫面上，請再按一次');
        } finally {
            saving = false;
            syncState();
        }
    }
    saveBtn.addEventListener('click', save);

    const lossText = () => (isManual ? '\n這份包含你自己改過或挑過的歌詞，清掉就救不回來。' : '');

    $('delete-btn').addEventListener('click', async () => {
        const mine = song;
        if (!(await confirmDialog(`確定刪除「${mine.title} - ${mine.artist}」的歌詞？${lossText()}\n手動修過的假名、時間軸微調不受影響，下次播放會重新自動搜尋。`, { okText: '刪除', danger: true }))) return;
        try {
            await api('/api/lyrics/delete', mine);
        } catch (e) { return toastBad('刪除失敗，歌詞沒有更動'); }
        putDraft(mine, null);
        songs = songs.filter((s) => !same(s, mine));
        renderSongs();
        if (mine !== song) return;
        loadSeq++;
        song = null;
        loaded = false;
        doc = { meta: [], rows: [] };
        baseline = '';
        noLyrics = false;
        setNotice('');
        closeRef();
        resetOptions();
        titleEl.textContent = '請選擇歌曲…';
        delete titleEl.dataset.loaded;
        history.replaceState(null, '', '/editor');
        placeholder('已刪除，選另一首繼續編輯');
        syncState();
    });

    $('nolyrics-btn').addEventListener('click', async () => {
        const mine = song;
        const marked = !noLyrics;
        if (marked && !(await confirmDialog(`把「${mine.title} - ${mine.artist}」標記為無歌詞？\n會清掉目前的歌詞，之後播放不再自動搜尋；日後真的被收錄會自動換上。${lossText()}`, { okText: '標記', danger: isManual }))) return;
        try {
            await api('/api/lyrics/no-lyrics', { ...mine, marked });
        } catch (e) { return toastBad(marked ? '標記失敗，歌詞沒有更動' : '取消標記失敗'); }
        if (marked) { putDraft(mine, null); markInList(mine, { manual: false, noLyrics: true }); } else {
            songs = songs.filter((s) => !(same(s, mine) && s.noLyrics));
            renderSongs();
        }
        if (mine === song) loadLyrics();
    });

    // ── 歌曲清單 ─────────────────────────────────────────────────────
    let songs = [];
    const norm = (s) => String(s || '').normalize('NFKC').toLowerCase();
    const optValue = (s) => JSON.stringify({ artist: s.artist, title: s.title });

    async function loadSongs() {
        songSelect.dataset.state = 'loading';
        $('songs-retry').classList.add('hidden');
        try {
            songs = await api('/api/songs');
            renderSongs();
        } catch (e) {
            songSelect.dataset.state = 'error';
            songSelect.replaceChildren(disabledOption('讀取失敗'));
            $('song-count').textContent = '';
            $('songs-retry').classList.remove('hidden');
        }
    }
    function disabledOption(text) { const o = new Option(text); o.disabled = true; return o; }
    function renderSongs() {
        songSelect.dataset.state = 'ready';
        const words = norm($('song-search').value).split(/\s+/).filter(Boolean);
        const hits = songs.filter((s) => { const hay = norm(`${s.title} ${s.artist}`); return words.every((w) => hay.includes(w)); });
        $('song-count').textContent = words.length ? `${hits.length} / ${songs.length} 首` : `${songs.length} 首`;
        songSelect.replaceChildren(...(hits.length
            ? hits.map((s) => new Option(`${s.title} - ${s.artist}${s.noLyrics ? '（無歌詞）' : s.manual ? '・手動' : ''}`, optValue(s)))
            : [disabledOption(songs.length ? '找不到符合的歌曲' : '還沒有存過歌詞的歌')]));
        selectInList();
    }
    // 清單的選取一律跟著「正在編輯的那首」;不在清單裡就不選,不然點它不會有反應
    function selectInList() {
        songSelect.selectedIndex = song ? [...songSelect.options].findIndex((o) => !o.disabled && o.value === optValue(song)) : -1;
    }
    function markInList(s, flags) {
        songs = [{ ...s, ...flags }, ...songs.filter((x) => !same(x, s))];
        renderSongs();
    }
    $('song-search').addEventListener('input', renderSongs);
    $('songs-retry').addEventListener('click', loadSongs);

    // 用方向鍵一路往下按時停下來才載入;滑鼠點的馬上載
    let byKey = false;
    let pickTimer = null;
    songSelect.addEventListener('keydown', () => { byKey = true; });
    songSelect.addEventListener('pointerdown', () => { byKey = false; });
    songSelect.addEventListener('change', () => {
        clearTimeout(pickTimer);
        pickTimer = setTimeout(() => {
            const o = songSelect.selectedOptions[0];
            if (o && !o.disabled) openSong(JSON.parse(o.value));
        }, byKey ? 300 : 0);
    });

    // ── 貼上 / 開檔 / 備選:都只放進編輯區,按「儲存」才寫入 ─────────
    async function loadIntoEditor(raw) {
        const mine = song;
        let text;
        try {
            text = (await api('/api/lyrics/prepare', { title: mine.title, lyrics: raw })).lyrics;
        } catch (e) { toastBad('載入失敗，歌詞沒有更動'); return false; }
        if (mine !== song) return false;
        const next = L.parseLrcDoc(text);
        if (!next.rows.length) { toastBad('這份裡面沒有歌詞'); return false; }
        closeRef();
        replaceDoc(next);
        toastAction(isDirty() ? '已載入，按「儲存」才會生效' : '這份跟存著的一樣', '復原', () => { if (mine === song) step(-1); });
        return true;
    }

    const customText = $('editor-custom-text');
    $('paste-btn').addEventListener('click', () => openModal('custom-lyrics-modal', { focus: 'editor-custom-text' }));
    $('custom-load').addEventListener('click', async () => {
        if (!customText.value.trim()) return toastBad('還沒有貼上歌詞', 2000);
        if (!(await loadIntoEditor(customText.value))) return;   // 失敗時貼的內容留著
        customText.value = '';
        $('editor-lyrics-file').value = '';
        closeModal();
    });
    async function readLyricsFile(file) {
        if (!file) return false;
        if (file.size > 1024 * 1024) { toastBad('檔案太大，這不像歌詞檔'); return false; }
        const text = L.decodeLyrics(await file.arrayBuffer());
        if (text === null) { toastBad('讀不出這個檔案的文字，它可能不是歌詞檔'); return false; }
        customText.value = text;
        return true;
    }
    $('editor-lyrics-file').addEventListener('change', async (e) => { if (!(await readLyricsFile(e.target.files[0]))) e.target.value = ''; });
    // 拖檔案進來。dragover/drop 沒擋的話瀏覽器會直接離開這一頁
    window.addEventListener('dragover', (e) => { if (e.dataTransfer.types.includes('Files')) e.preventDefault(); });
    window.addEventListener('drop', async (e) => {
        if (!e.dataTransfer.types.includes('Files')) return;
        e.preventDefault();
        const file = e.dataTransfer.files[0];
        const top = modalStack[modalStack.length - 1];
        if (top && top.el.id !== 'custom-lyrics-modal') return;
        if (!song || !loaded) return toastBad('先選一首歌，再把歌詞檔拖進來');
        if ((await readLyricsFile(file)) && !modalStack.length) openModal('custom-lyrics-modal', { focus: 'custom-load' });
    });

    // ── 備選歌詞浮層 ─────────────────────────────────────────────────
    let options = [];
    let optLoaded = false;        // 這首已經搜過
    let optTimer = null;
    const optList = $('editor-options-list');
    const optTitle = $('manual-search-title');
    const optArtist = $('manual-search-artist');

    function optIcon(name, active) {
        $('advanced-btn').replaceChildren(icon(name));
        $('advanced-btn').classList.toggle('active', !!active);
    }
    function resetOptions() {
        clearInterval(optTimer);
        optTimer = null;
        optPanel.classList.remove('show');
        options = [];
        optLoaded = false;
        optList.replaceChildren();
        optIcon('fa-list');
    }
    $('advanced-btn').addEventListener('click', () => {
        if (optPanel.classList.toggle('show')) {
            setTapping(false);
            keepPanelInView(optPanel);
            if (!optLoaded) searchOptions(false);
        }
    });
    // 不用 e.target.closest:按鈕的圖示在 click 途中會被換成轉圈,換掉的那顆已經不在 DOM 裡,會被當成點外面
    document.addEventListener('click', (e) => { if (!e.composedPath().includes(optPanel.parentElement)) optPanel.classList.remove('show'); });
    $('opt-refresh').addEventListener('click', () => searchOptions(true));
    $('opt-form').addEventListener('submit', (e) => { e.preventDefault(); searchOptions(true); });

    const drawOptions = (list, state) => { options = list; optList.innerHTML = optionsListHtml(list, { ...state, refButton: true }); };
    async function refreshOptions() {
        const mine = song;
        try {
            const d = await fetchOptionsState(mine);
            if (mine === song && d.status === 'done') drawOptions(d.options, { failed: d.failed });
        } catch (e) { /* 只是標記沒更新 */ }
    }

    // 搜尋在 server 端跑,這裡每 1.2 秒問一次進度,問到幾家就先畫幾家 (同首頁)
    function searchOptions(useInputs) {
        const mine = song;
        const q = new URLSearchParams(mine);
        if (useInputs) {
            q.set('force', '1');   // 不帶的話 server 直接回上一次的結果,換了關鍵字也沒用
            const t = optTitle.value.trim() || mine.title;
            const a = optArtist.value.trim() || mine.artist;
            // 沒改過就不帶:帶了 server 會當成使用者自己打的關鍵字
            if (t !== mine.title || a !== mine.artist) { q.set('searchTitle', t); q.set('searchArtist', a); }
        } else {
            optTitle.value = mine.title;
            optArtist.value = mine.artist;
        }
        optLoaded = true;
        drawOptions([], { searching: true });
        optIcon('fa-spinner fa-spin', true);
        fetch(`/api/lyrics/options?${q}`).catch(() => {});   // 失敗的話下面問進度也會知道
        let misses = 0;
        clearInterval(optTimer);
        const timer = optTimer = setInterval(async () => {
            const stale = () => optTimer !== timer || mine !== song;
            let d;
            try {
                d = await fetchOptionsState(mine);
                misses = 0;
            } catch (e) {
                if (stale() || ++misses < 3) return;
                clearInterval(timer);
                drawOptions([], { error: true });
                optLoaded = false;   // 下次打開再試
                return optIcon('fa-list');
            }
            if (stale()) return clearInterval(timer);
            const searching = d.status === 'searching';
            drawOptions(d.options || [], { searching, failed: d.failed });
            if (searching) return;
            clearInterval(timer);
            const n = options.filter((o) => !o.current).length;
            optIcon(n ? 'fa-check' : 'fa-list', n);
        }, 1200);
    }

    // ── 對照區 ───────────────────────────────────────────────────────
    let refSeq = 0;
    function closeRef() {
        refSeq++;
        $('ref-card').style.display = 'none';
        document.querySelector('.editor-grid').classList.remove('with-ref');
        $('ref-diff-container').replaceChildren();
    }
    $('ref-close').addEventListener('click', closeRef);

    async function openRef(opt) {
        optPanel.classList.remove('show');
        const mine = doc.rows.filter((r) => !r.credit && r.text.trim()).map((r) => ({ ...r }));
        const ref = L.parseLrcDoc(opt.lyrics).rows.filter((r) => !r.credit && r.text.trim());
        if (!mine.length) return toastBad('編輯區還沒有歌詞，沒有東西可以比對');
        const seq = ++refSeq;
        const out = $('ref-diff-container');
        const say = (t) => out.replaceChildren(el('div', 'editor-placeholder', t));
        $('ref-title').textContent = `對照：${opt.provider || '其他來源'}`;
        $('ref-card').style.display = 'flex';
        document.querySelector('.editor-grid').classList.add('with-ref');
        say('比對中…');
        let diffs;
        try {
            ({ diffs } = await api('/api/lyrics/diff', { current: mine.map((r) => r.text), reference: ref.map((r) => r.text) }));
        } catch (e) { if (seq === refSeq) say('比對失敗，請再試一次'); return; }
        if (seq !== refSeq) return;
        if (!diffs.length) return say('歌詞文字完全一樣');
        out.replaceChildren(...diffs.map((d) => diffBlock(d, mine, ref)));
        if (/[\u3040-\u30ff]/.test(ref.map((r) => r.text).join(''))) out.lang = 'ja'; else out.removeAttribute('lang');
    }
    function diffBlock(d, mine, ref) {
        const block = el('div', 'diff-block');
        const head = el('div', 'diff-head');
        const cur = d.curr.map((i) => mine[i]);
        const refs = d.ref.map((i) => ref[i]);
        if (cur.length) {
            const jump = el('button', 'editor-link', cur[0].time || `第 ${indexOf(cur[0].id) + 1} 句`);
            jump.title = '跳到這句';
            jump.onclick = () => {
                if (!rowEl(cur[0].id)) return toastBad('這句已經不在了', 2000);
                setTapping(false);
                showRow(rowEl(cur[0].id));
                rowEl(cur[0].id).querySelector('.lrc-text').focus({ preventScroll: true });
            };
            head.append(jump);
        } else head.append(el('span', '', '你的歌詞沒有這句'));
        if (d.reading) head.append(el('span', '', '讀音相同，寫法不同'));
        else if (!refs.length) head.append(el('span', '', '對照裡沒有這句'));
        if (cur.length && cur.length === refs.length) {
            const use = el('button', 'editor-link', '用這句');
            use.title = '換成對照的文字，時間不動';
            use.onclick = () => {
                const rows = cur.map((c) => doc.rows[indexOf(c.id)]);
                if (rows.includes(undefined)) return toastBad('這句已經不在了', 2000);
                rows.forEach((r, k) => { r.text = refs[k].text; rowEl(r.id).querySelector('.lrc-text').value = r.text; });
                selId = rows[0].id;
                commit();
                setTapping(false);
                showRow(rowEl(selId));
                block.remove();
                if (!$('ref-diff-container').children.length) $('ref-diff-container').replaceChildren(el('div', 'editor-placeholder', '差異都看完了'));
            };
            head.append(use);
        }
        block.append(head);
        const side = (cls, label, rows) => {
            if (!rows.length) return;
            const s = el('div', `diff-side ${cls}`);
            s.append(el('small', '', label), ...rows.map((r) => el('div', '', r.text)));
            block.append(s);
        };
        side('mine', '你的歌詞', cur);
        side('ref', '對照', refs);
        return block;
    }

    // ── 歌手別名 ─────────────────────────────────────────────────────
    const aliasList = $('alias-list');
    $('alias-btn').addEventListener('click', () => {
        $('new-alias').value = song ? song.artist : '';
        $('new-true-name').value = '';
        openModal('alias-modal', { focus: song ? 'new-true-name' : 'new-alias' });
        loadAliases();
    });
    async function loadAliases() {
        aliasList.textContent = '載入中…';
        let rows;
        try { rows = await api('/api/aliases'); } catch (e) { aliasList.textContent = '讀取失敗，請關掉再開一次'; return; }
        if (!rows.length) { aliasList.textContent = '目前還沒有設定任何別名'; return; }
        // 名字是外部字串 (預填播放器給的歌手名):一律 textContent
        aliasList.replaceChildren(...rows.map((r) => {
            const row = el('div', 'alias-row');
            const del = el('button', 'editor-icon-btn');
            del.setAttribute('aria-label', `刪除別名 ${r.alias}`);
            del.append(icon('fa-trash'));
            del.onclick = async () => {
                if (!(await confirmDialog(`確定要刪除「${r.alias}」的別名設定嗎？`, { okText: '刪除', danger: true }))) return;
                try {
                    const res = await fetch(`/api/aliases/${encodeURIComponent(r.alias)}`, { method: 'DELETE' });
                    if (!res.ok) throw new Error(res.status);
                } catch (e) { return toastBad('刪除失敗，別名還在'); }
                loadAliases();
            };
            row.append(el('b', '', r.alias), icon('fa-arrow-right'), el('span', '', r.true_name), del);
            return row;
        }));
    }
    $('alias-form').addEventListener('submit', async (e) => {
        e.preventDefault();
        const alias = $('new-alias').value.trim();
        const wanted = $('new-true-name').value.trim();
        if (!alias || !wanted) return toastBad('兩個名字都要填', 2000);
        try {
            const { true_name } = await api('/api/aliases', { alias, true_name: wanted });
            if (true_name !== wanted) toastOk(`「${wanted}」本身是「${true_name}」的別名，已直接對應到「${true_name}」`, 5000);
        } catch (err) { return toastBad(/[^\d]/.test(err.message) ? `新增失敗：${err.message}` : '新增失敗，請再試一次'); }
        $('new-alias').value = '';
        $('new-true-name').value = '';
        loadAliases();
    });

    // ── 開頁 ─────────────────────────────────────────────────────────
    // lyrics-tools.js (吐司、備選清單) 是 defer 載入的,等它好了再開始
    document.addEventListener('DOMContentLoaded', () => {
        bindOptionsList(optList, async (i) => {
            const opt = options[i];
            if (!opt) return;
            optPanel.classList.remove('show');
            await loadIntoEditor(opt.lyrics);
        }, (i) => options[i] && openRef(options[i]));
        loadSongs();
        const q = new URLSearchParams(location.search);
        if (q.get('title') && q.get('artist')) openSong({ title: q.get('title'), artist: q.get('artist') });
        else loadPlaying(true);
    });
})();
