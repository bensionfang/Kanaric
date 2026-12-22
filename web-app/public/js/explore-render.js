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

    // 情緒曲線:每段一個點 (x = 段落在全曲的位置、y = 強度、顏色 = 情緒),用 Catmull-Rom 接成平滑曲線,
    // 線與底下的面積用橫向漸層依各段情緒上色。SVG 拉伸填滿寬度,點與段名用 HTML 疊上去 (才不會被拉成橢圓)
    function renderCurve(sections, lineCount) {
        const secs = (sections || []).filter((s) => s.emotion && s.intensity);
        if (secs.length < 2 || !lineCount) return '';
        const W = 1000, H = 100;
        const pts = secs.map((s) => ({ s, x: ((s.start + s.end + 1) / 2 / lineCount) * W, y: 92 - ((s.intensity - 1) / 4) * 80 }));
        const all = [{ x: 0, y: pts[0].y }, ...pts, { x: W, y: pts[pts.length - 1].y }];
        const r = (n) => Math.round(n * 10) / 10;
        const clampY = (y) => Math.min(H - 1, Math.max(1, y));
        let d = `M0,${r(all[0].y)}`;
        for (let i = 0; i < all.length - 1; i++) {
            const p0 = all[i - 1] || all[i], p1 = all[i], p2 = all[i + 1], p3 = all[i + 2] || p2;
            d += ` C${r(p1.x + (p2.x - p0.x) / 6)},${r(clampY(p1.y + (p2.y - p0.y) / 6))} ${r(p2.x - (p3.x - p1.x) / 6)},${r(clampY(p2.y - (p3.y - p1.y) / 6))} ${r(p2.x)},${r(p2.y)}`;
        }
        const stops = pts.map((p) => `<stop offset="${r(p.x / W * 100)}%" stop-color="${emotionColor(p.s.emotion)}"/>`).join('');
        const dots = pts.map((p) => {
            const label = secLabel(p.s, sections);
            return `<button class="ex-seg${p.s.intensity === 1 ? ' up' : ''}" data-start="${p.s.start}" data-end="${p.s.end}" style="left:${r(p.x / W * 100)}%;top:${r(p.y)}%;--c:${emotionColor(p.s.emotion)}"`
                + ` title="${escapeHtml(label)}・${escapeHtml(p.s.emotion)}・強度 ${p.s.intensity}/5" aria-label="${escapeHtml(label)}・${escapeHtml(p.s.emotion)}・強度 ${p.s.intensity}/5"><span>${escapeHtml(label)}</span></button>`;
        }).join('');
        const used = EMOTION_ORDER.filter((e) => secs.some((s) => s.emotion === e));
        return `<div class="ex-curve-wrap"><div class="ex-band-y"><span>強</span><span>弱</span></div><div class="ex-curve">`
            + `<svg viewBox="0 0 ${W} ${H}" preserveAspectRatio="none"><defs><linearGradient id="ex-cg" gradientUnits="userSpaceOnUse" x1="0" x2="${W}" y1="0" y2="0">${stops}</linearGradient>`
            + `<linearGradient id="ex-fade" x1="0" x2="0" y1="0" y2="1"><stop offset="0" stop-color="#fff" stop-opacity=".35"/><stop offset="1" stop-color="#fff" stop-opacity="0"/></linearGradient>`
            + `<mask id="ex-cm"><rect width="${W}" height="${H}" fill="url(#ex-fade)"/></mask></defs>`
            + `<path d="${d} L${W},${H} L0,${H} Z" fill="url(#ex-cg)" mask="url(#ex-cm)"/>`
            + `<path d="${d}" fill="none" stroke="url(#ex-cg)" stroke-width="3" vector-effect="non-scaling-stroke"/></svg>${dots}</div></div>`
            + `<div class="ex-band-legend">${used.map((e) => `<span style="--c:${emotionColor(e)}">${escapeHtml(e)}</span>`).join('')}</div>`;
    }

    function renderLyrics(lines, analysis, opts) {
        const a = analysis || {};
        const sections = Array.isArray(a.sections) ? a.sections : [];
        const notes = a.lineNotes || {};
        const aiTrans = a.translations || {};
        const showTrans = !!(opts && opts.showTrans);
        const byStart = new Map(sections.map((s) => [s.start, s]));
        let out = '', cur = null;
        (lines || []).forEach((l, i) => {
            const s = byStart.get(i);
            if (s) {
                cur = s;
                const c = s.emotion ? ` style="--c:${emotionColor(s.emotion)}"` : '';
                out += `<div class="ex-sec${isRepeat(s) ? ' ex-repeat' : ''}"${c}><div class="ex-sec-label">${escapeHtml(secLabel(s, sections))}${isRepeat(s) ? '(重複)' : ''}${s.emotion ? `・${escapeHtml(s.emotion)}` : ''}</div></div>`;
            }
            if (cur && i > cur.end) cur = null;
            // 螢光筆:整段塗上那段的情緒色;有註解的句子另外加虛線底線 (註解本身在右欄的註解卡)
            const mk = cur && cur.emotion ? ` style="--c:${emotionColor(cur.emotion)}"` : '';
            const note = notes[i];
            // AI 譯文優先:它是逐行翻的,平台譯文常跨行錯位;舊分析沒翻到的句子才退回平台譯文
            const tr = showTrans ? (aiTrans[i] != null ? aiTrans[i] : l.trans) : null;
            out += `<div class="ex-line${note ? ' has-note' : ''}" data-i="${i}"${note ? ' role="button" tabindex="0"' : ''}>`
                + `<div class="ex-ly"><span class="ex-mk${note ? ' ex-hl' : ''}"${mk}>${l.html}</span></div>`
                + (tr ? `<div class="ex-tr"><span>${escapeHtml(tr)}</span></div>` : '')
                + '</div>';
        });
        return out;
    }

    const api = { EMOTION_ORDER, EMOTION_COLORS, escapeHtml, emotionColor, renderLyrics, renderCurve };
    if (typeof module !== 'undefined' && module.exports) module.exports = api;
    else root.ExploreRender = api;
})(typeof window !== 'undefined' ? window : this);
