// 探索頁歌詞區的純函式渲染。UMD 同 scroll-zone.js:瀏覽器掛 window.ExploreRender,node 給測試 require。
// lines[i].html 是 furigana_inject 產的 <ruby> 標記 (分詞前已逃逸),原樣插入;
// 其餘 AI 產出的文字 (段落卡、註解、AI 譯文、label) 一律 escapeHtml。
(function (root) {
    // 順序必須與 web-app/analysis.js 的 EMOTIONS 一致 (tests/test_explore_render.js 釘住)
    const EMOTION_ORDER = ['懷念', '離別', '戀愛', '孤獨', '熱血', '療癒', '悲傷', '憤怒', '希望', '迷惘'];
    const EMOTION_COLORS = ['#1DB954', '#8ab4f8', '#f48fb1', '#a78bfa', '#ff9e40', '#5eead4', '#4f7cac', '#f25c54', '#fdd663', '#b8a98a'];

    function escapeHtml(s) {
        return String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
    }

    function emotionColor(name) {
        const i = EMOTION_ORDER.indexOf(name);
        return i < 0 ? '#555' : EMOTION_COLORS[i];
    }

    const isRepeat = (s) => s.repeatOf !== null && s.repeatOf !== undefined;
    const secLabel = (s, sections) => (isRepeat(s) ? (sections[s.repeatOf] || {}).label || s.label : s.label);

    // 情緒色帶 (參考 The Pudding《Hamilton》的橫向時間軸):整首歌一條,每段一塊,
    // 寬 = 行數、高 = 強度、顏色 = 情緒;段落沒涵蓋的行留空位,位置才跟歌詞對得上。少於兩段就不畫
    function renderBand(sections, lineCount) {
        const secs = (sections || []).filter((s) => s.emotion && s.intensity);
        if (secs.length < 2 || !lineCount) return '';
        let out = '', at = 0;
        secs.forEach((s) => {
            if (s.start > at) out += `<span class="ex-gap" style="flex:${s.start - at}"></span>`;
            const label = secLabel(s, sections);
            out += `<button class="ex-seg" data-start="${s.start}" data-end="${s.end}" style="flex:${s.end - s.start + 1};--c:${emotionColor(s.emotion)};--h:${s.intensity * 20}%"`
                + ` title="${escapeHtml(label)}・${escapeHtml(s.emotion)}・強度 ${s.intensity}/5"><i></i><span>${escapeHtml(label)}</span></button>`;
            at = s.end + 1;
        });
        if (lineCount > at) out += `<span class="ex-gap" style="flex:${lineCount - at}"></span>`;
        const used = EMOTION_ORDER.filter((e) => secs.some((s) => s.emotion === e));
        return `<div class="ex-band-wrap"><div class="ex-band-y"><span>強</span><span>弱</span></div><div class="ex-band">${out}</div></div>`
            + `<div class="ex-band-legend">${used.map((e) => `<span style="--c:${emotionColor(e)}">${escapeHtml(e)}</span>`).join('')}<em>每段一塊・寬 = 長度・高 = 情緒強度・點了跳到那段</em></div>`;
    }

    function renderLyrics(lines, analysis, opts) {
        const a = analysis || {};
        const sections = Array.isArray(a.sections) ? a.sections : [];
        const notes = a.lineNotes || {};
        const aiTrans = a.translations || {};
        const showTrans = !!(opts && opts.showTrans);
        const byStart = new Map(sections.map((s) => [s.start, s]));
        let out = '';
        (lines || []).forEach((l, i) => {
            const s = byStart.get(i);
            if (s) {
                const c = s.emotion ? ` style="--c:${emotionColor(s.emotion)}"` : '';
                out += `<div class="ex-sec${isRepeat(s) ? ' ex-repeat' : ''}"${c}><div class="ex-sec-label">${isRepeat(s) ? '同' : ''}${escapeHtml(secLabel(s, sections))}</div>`
                    + (s.note && !isRepeat(s) ? `<div class="ex-sec-note"><b>這段在講</b>:${escapeHtml(s.note)}</div>` : '') + '</div>';
            }
            const note = notes[i];
            const tr = showTrans ? (l.trans != null ? l.trans : aiTrans[i]) : null;
            out += `<div class="ex-line${note ? ' has-note' : ''}" data-i="${i}">`
                + `<div class="ex-ly">${note ? `<span class="ex-hl">${l.html}</span>` : l.html}</div>`
                + (tr ? `<div class="ex-tr">${escapeHtml(tr)}</div>` : '')
                + (note ? `<div class="ex-note">${escapeHtml(note)}</div>` : '')
                + '</div>';
        });
        return out;
    }

    const api = { EMOTION_ORDER, EMOTION_COLORS, escapeHtml, emotionColor, renderLyrics, renderBand };
    if (typeof module !== 'undefined' && module.exports) module.exports = api;
    else root.ExploreRender = api;
})(typeof window !== 'undefined' ? window : this);
