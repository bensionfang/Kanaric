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

    // 段落標題旁的情緒:「・熱血 ●●●○○」
    function secMood(s) {
        if (!s.emotion) return '';
        const n = s.intensity || 0;
        return `<span class="ex-mood" style="--c:${emotionColor(s.emotion)}">・${escapeHtml(s.emotion)} `
            + (n ? `<i>${'●'.repeat(n)}</i><i class="off">${'●'.repeat(5 - n)}</i>` : '') + '</span>';
    }

    // 情緒走向:每一段一個點,x = 段落在全曲的位置 (行號中點)、y = 強度,顏色 = 情緒。少於兩段就不畫
    function renderArc(sections, lineCount) {
        const pts = (sections || []).filter((s) => s.intensity && s.emotion);
        if (pts.length < 2 || !lineCount) return '';
        const W = 300, H = 96, top = 12, bottom = 78;
        const xy = pts.map((s) => [Math.round(8 + ((s.start + s.end + 1) / 2 / lineCount) * (W - 16)), Math.round(bottom - ((s.intensity - 1) / 4) * (bottom - top))]);
        const grid = [1, 3, 5].map((v) => { const y = Math.round(bottom - ((v - 1) / 4) * (bottom - top)); return `<line x1="0" x2="${W}" y1="${y}" y2="${y}" class="g"/>`; }).join('');
        const dots = pts.map((s, i) => `<circle cx="${xy[i][0]}" cy="${xy[i][1]}" r="5" fill="${emotionColor(s.emotion)}" data-start="${s.start}">`
            + `<title>${escapeHtml(s.label)}・${escapeHtml(s.emotion)}・強度 ${s.intensity}</title></circle>`).join('');
        const used = [...new Set(pts.map((s) => s.emotion))];
        return `<svg class="ex-arc" viewBox="0 0 ${W} ${H}">${grid}`
            + `<polyline points="${xy.map((p) => p.join(',')).join(' ')}" class="l"/>${dots}`
            + `<text x="0" y="${H - 2}">開頭</text><text x="${W}" y="${H - 2}" text-anchor="end">結尾</text></svg>`
            + `<div class="ex-arc-legend">${used.map((e) => `<span style="--c:${emotionColor(e)}">${escapeHtml(e)}</span>`).join('')}</div>`;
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
                    out += `<div class="ex-sec ex-repeat">同${escapeHtml((orig && orig.label) || s.label)}${secMood(s)}</div>`;
                } else {
                    out += `<div class="ex-sec"><div class="ex-sec-label">${escapeHtml(s.label)}${secMood(s)}</div>`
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

    const api = { EMOTION_ORDER, EMOTION_COLORS, escapeHtml, emotionColor, renderLyrics, renderArc };
    if (typeof module !== 'undefined' && module.exports) module.exports = api;
    else root.ExploreRender = api;
})(typeof window !== 'undefined' ? window : this);
