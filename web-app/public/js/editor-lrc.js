/*
 * 歌詞編輯器的純邏輯:LRC ↔ 列、時間格式、新行的預設時間、平移、歌詞檔的編碼判斷。
 * 不碰 DOM,獨立成檔的理由同 lrc-parse.js:測試要 require 得到 (node tests/test_editor_lrc.js)。
 *
 * 一列 = { id, time, text, credit }。time 是**使用者看到的字串** ('' = 沒有時間軸),
 * 打錯的時間也原樣留著,存檔前才擋。credit = 製作人員 / 歌名列 (檔案裡的 #TITLE#)。
 */
(function (root) {
    let nextId = 1;
    const makeRow = (time = '', text = '', credit = false) => ({ id: nextId++, time, text, credit });

    const TAG = '\\[\\d+:\\d+(?:[.:]\\d+)?\\]';
    const LINE_RE = new RegExp(`^((?:${TAG}\\s*)+)(.*)$`);
    const META_RE = /^\[[a-zA-Z]+:.*\]$/;

    function formatTime(sec) {
        const ms = Math.max(0, Math.round(sec * 1000));
        const frac = ms % 1000;
        return `${String(Math.floor(ms / 60000)).padStart(2, '0')}:${String(Math.floor(ms / 1000) % 60).padStart(2, '0')}.`
            + (frac % 10 ? String(frac).padStart(3, '0') : String(frac / 10).padStart(2, '0'));
    }

    // 時間欄的字串 → 秒。空的回 null,看不懂回 NaN。strict = 使用者打的,秒數不能超過 60
    function parseTime(str, strict = true) {
        const s = String(str || '').normalize('NFKC').trim();
        if (!s) return null;
        const m = s.match(/^(\d+):(\d{1,2})(?:[.:](\d+))?$/);
        if (!m || (strict && Number(m[2]) >= 60)) return NaN;
        return Number(m[1]) * 60 + Number(m[2]) + (m[3] ? Number(`0.${m[3]}`) : 0);
    }

    const timeOf = (row) => parseTime(row.time);
    const isTimed = (row) => Number.isFinite(timeOf(row));   // null 與 NaN 都不算

    // 沒有時間的列跟著它前面那句走;全都有時間時就是單純的穩定排序
    function sortRows(rows) {
        let last = -1;
        return rows.map((r, i) => { if (isTimed(r)) last = timeOf(r); return { r, i, t: last }; })
            .sort((a, b) => a.t - b.t || a.i - b.i).map((x) => x.r);
    }

    function parseLrcDoc(raw) {
        const meta = [];
        let rows = [];
        let expanded = false;
        for (const rawLine of String(raw || '').split(/\r?\n/)) {
            const line = rawLine.trim();
            if (!line) continue;
            const m = line.match(LINE_RE);
            // 標頭 ([ar:]、[source:]) 不給編,原樣留著存回去。ManualEdit 由 server 存檔時自己加
            if (!m && META_RE.test(line)) { if (line !== '[source:ManualEdit]') meta.push(line); continue; }
            let text = m ? m[2].trim() : line;
            const credit = text.startsWith('#TITLE#');
            if (credit) text = text.slice(7);
            const tags = m ? m[1].match(new RegExp(TAG, 'g')) : [''];
            if (tags.length > 1) expanded = true;   // 副歌共用一行:一個時間一列
            for (const tag of tags) rows.push(makeRow(tag && formatTime(parseTime(tag.slice(1, -1), false)), text, credit));
        }
        if (expanded) rows = sortRows(rows);
        return { meta, rows };
    }

    function serializeDoc({ meta, rows }) {
        return [...meta, ...rows.filter((r) => r.time.trim() || r.text.trim()).map((r) => {
            const t = timeOf(r);
            const tag = t === null ? '' : `[${Number.isFinite(t) ? formatTime(t) : r.time}]`;
            return tag + (r.credit ? '#TITLE#' : '') + r.text.trim();
        })].join('\n');
    }

    // 存檔前檢查。untimed = 其他句有時間、這幾句沒有:各端都不會顯示它們
    function checkRows(rows) {
        const bad = rows.filter((r) => Number.isNaN(timeOf(r)));
        const timed = rows.some(isTimed);
        return {
            empty: !rows.some((r) => r.text.trim()),
            bad,
            untimed: timed ? rows.filter((r) => !r.credit && r.text.trim() && timeOf(r) === null) : [],
        };
    }

    // 插在 index 的新列該填的時間:前後兩句的中間;後面沒有就 +2 秒;整份沒有時間軸就留空
    function timeForInsert(rows, index) {
        const prev = rows.slice(0, index).reverse().find(isTimed);
        const next = rows.slice(index).find(isTimed);
        if (!prev && !next) return '';
        if (!next) return formatTime(timeOf(prev) + 2);
        const a = prev ? timeOf(prev) : 0;
        return formatTime(Math.floor((a + Math.max(0, timeOf(next) - a) / 2) * 100 + 1e-6) / 100);
    }

    // 從 index 起一起平移 (秒)。往前移時不越過前一句,也不小於 0。回傳實際移動的秒數,就地改 rows
    function shiftFrom(rows, index, delta) {
        const moving = rows.slice(index).filter(isTimed);
        if (!moving.length) return 0;
        const prev = rows.slice(0, index).reverse().find(isTimed);
        const first = Math.min(...moving.map(timeOf));
        const floor = prev ? timeOf(prev) : 0;
        const d = delta < 0 ? Math.min(0, Math.max(delta, floor - first)) : delta;
        if (d) for (const r of moving) r.time = formatTime(timeOf(r) + d);
        return d;
    }

    // 位置 t (秒) 唱到哪一列;還沒開始回 -1
    function rowAt(rows, t) {
        let best = -1;
        let bestTime = -1;
        rows.forEach((r, i) => {
            const rt = r.credit ? null : timeOf(r);
            if (rt !== null && rt <= t && rt >= bestTime) { best = i; bestTime = rt; }
        });
        return best;
    }

    // 歌詞檔的編碼:BOM / UTF-8 優先,其餘把解得開的都解一遍,挑最像歌詞的
    const COMMON = new Set('的一是我你不在了有這这他她愛爱們们來来到說说沒没人心天就想要都會会還还那能');
    function textScore(text) {
        let score = 0;
        for (const ch of text) {
            const c = ch.codePointAt(0);
            if (c >= 0x3041 && c <= 0x30fc) score += 2;             // 假名
            else if (COMMON.has(ch)) score += 3;
            else if (c >= 0xff61 && c <= 0xff9f) score -= 3;        // 半形假名:中文檔用 Shift-JIS 解開的典型樣子
            else if (c >= 0xe000 && c <= 0xf8ff) score -= 5;        // 造字區
            else if (c > 0x7f && !(c >= 0x4e00 && c <= 0x9fff) && !(c >= 0x3000 && c <= 0x303f) && !(c >= 0xff00 && c <= 0xff60)) score -= 1;
        }
        return score;
    }
    function decodeLyrics(bytes) {
        const u8 = new Uint8Array(bytes);
        const tryDecode = (enc) => { try { return new TextDecoder(enc, { fatal: true }).decode(u8); } catch (e) { return null; } };
        if (u8[0] === 0xff && u8[1] === 0xfe) return tryDecode('utf-16le');
        if (u8[0] === 0xfe && u8[1] === 0xff) return tryDecode('utf-16be');
        const utf8 = tryDecode('utf-8');
        if (utf8 !== null) return utf8.includes('\0') ? null : utf8;
        const hits = ['shift_jis', 'big5', 'gb18030'].map(tryDecode).filter((t) => t !== null && !t.includes('\0'));
        return hits.length ? hits.sort((a, b) => textScore(b) - textScore(a))[0] : null;
    }

    const api = { makeRow, formatTime, parseTime, isTimed, timeOf, sortRows, parseLrcDoc, serializeDoc, checkRows, timeForInsert, shiftFrom, rowAt, decodeLyrics };
    if (typeof module !== 'undefined' && module.exports) module.exports = api;
    else root.EditorLrc = api;
})(typeof window !== 'undefined' ? window : globalThis);
