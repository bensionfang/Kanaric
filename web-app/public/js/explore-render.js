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
                if (s.repeatOf !== null && s.repeatOf !== undefined) {
                    const orig = sections[s.repeatOf];
                    out += `<div class="ex-sec ex-repeat">同${escapeHtml((orig && orig.label) || s.label)}</div>`;
                } else {
                    out += `<div class="ex-sec"><div class="ex-sec-label">${escapeHtml(s.label)}</div>`
                        + (s.note ? `<div class="ex-sec-note"><b>這段在講</b>:${escapeHtml(s.note)}</div>` : '') + '</div>';
                }
            }
            const note = notes[i];
            const tr = showTrans ? (l.trans != null ? l.trans : aiTrans[i]) : null;
            out += `<div class="ex-line${note ? ' has-note' : ''}" data-i="${i}">`
                + `<div class="ex-ly">${l.html}${note ? '<span class="ex-dot">●</span>' : ''}</div>`
                + (tr ? `<div class="ex-tr">${escapeHtml(tr)}</div>` : '')
                + (note ? `<div class="ex-note">${escapeHtml(note)}</div>` : '')
                + '</div>';
        });
        return out;
    }

    const api = { EMOTION_ORDER, EMOTION_COLORS, escapeHtml, emotionColor, renderLyrics };
    if (typeof module !== 'undefined' && module.exports) module.exports = api;
    else root.ExploreRender = api;
})(typeof window !== 'undefined' ? window : this);
