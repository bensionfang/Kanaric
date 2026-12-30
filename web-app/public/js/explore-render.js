// 探索頁歌詞區的純函式渲染。UMD 同 scroll-zone.js:瀏覽器掛 window.ExploreRender,node 給測試 require。
// lines[i].html 是 furigana_inject 產的 <ruby> 標記 (分詞前已逃逸),原樣插入;
// 其餘 AI 產出的文字 (段落卡、註解、AI 譯文、label) 一律 escapeHtml。
(function (root) {
    // 順序必須與 web-app/lib/analysis.js 的 EMOTIONS 一致 (tests/test_explore_render.js 釘住)
    const EMOTION_ORDER = ['喜悅', '喜愛', '安心', '昂揚', '希望', '懷念', '悲傷', '不安', '憤怒', '厭惡'];
    const EMOTION_COLORS = ['#fff176', '#f48fb1', '#5eead4', '#ff9e40', '#fdc23e', '#1DB954', '#5b9bd5', '#a78bfa', '#f25c54', '#b8a98a'];
    // 第 3 版以前的分類:舊分析還沒重做時照樣要有顏色
    const OLD_COLORS = { 離別: '#8ab4f8', 戀愛: '#f48fb1', 孤獨: '#a78bfa', 熱血: '#ff9e40', 療癒: '#5eead4', 迷惘: '#b8a98a' };

    function escapeHtml(s) {
        return String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
    }

    function emotionColor(name) {
        const i = EMOTION_ORDER.indexOf(name);
        return i < 0 ? OLD_COLORS[name] || '#555' : EMOTION_COLORS[i];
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
        // 段名最寬只能到隔壁那個點 (高度差很多的不會撞到,不算),超過就截短;全名在 title 與滑過時
        const room = (i) => Math.max(5, Math.min(24, ...[pts[i - 1], pts[i + 1]].filter((q) => q && Math.abs(q.y - pts[i].y) < 16).map((q) => Math.abs(q.x - pts[i].x) / W * 100)));
        const dots = pts.map((p, i) => {
            const label = secLabel(p.s, sections);
            return `<button class="ex-seg${p.s.intensity === 1 ? ' up' : ''}" data-start="${p.s.start}" data-end="${p.s.end}" style="left:${r(p.x / W * 100)}%;top:${r(p.y)}%;--c:${emotionColor(p.s.emotion)};--w:${r(room(i))}"`
                + ` title="${escapeHtml(label)}・${escapeHtml(p.s.emotion)}・強度 ${p.s.intensity}/5" aria-label="${escapeHtml(label)}・${escapeHtml(p.s.emotion)}・強度 ${p.s.intensity}/5"><span>${escapeHtml(label)}</span></button>`;
        }).join('');
        const used = [...new Set(secs.map((s) => s.emotion))];
        return `<div class="ex-curve-wrap"><div class="ex-band-y"><span>強</span><span>弱</span></div><div class="ex-curve">`
            + `<svg viewBox="0 0 ${W} ${H}" preserveAspectRatio="none"><defs><linearGradient id="ex-cg" gradientUnits="userSpaceOnUse" x1="0" x2="${W}" y1="0" y2="0">${stops}</linearGradient>`
            + `<linearGradient id="ex-fade" x1="0" x2="0" y1="0" y2="1"><stop offset="0" stop-color="#fff" stop-opacity=".35"/><stop offset="1" stop-color="#fff" stop-opacity="0"/></linearGradient>`
            + `<mask id="ex-cm"><rect width="${W}" height="${H}" fill="url(#ex-fade)"/></mask></defs>`
            + `<path d="${d} L${W},${H} L0,${H} Z" fill="url(#ex-cg)" mask="url(#ex-cm)"/>`
            + `<path d="${d}" fill="none" stroke="url(#ex-cg)" stroke-width="3" vector-effect="non-scaling-stroke"/></svg>${dots}</div></div>`
            + `<div class="ex-band-legend">${used.map((e) => `<span style="--c:${emotionColor(e)}">${escapeHtml(e)}</span>`).join('')}</div>`;
    }

    // 主要心情＋次要心情;第 4 版沒有依據的段落寫「依據不足」(舊版沒有 evidence 欄位,不寫)
    const moodText = (s) => (s.emotion ? s.emotion + (s.emotion2 ? `＋${s.emotion2}` : '') : s.evidence ? '依據不足' : '');
    const jump = (line, html) => `<button type="button" class="ex-jump" data-line="${Number(line)}">${html}</button>`;
    // 說明文字本身就點得到根據的那句 (第一句)。不要把「第 N 句」列出來:整片都是編號,看不到內容
    const linked = (text, lines) => (lines && lines.length && lines[0] != null ? `<button type="button" class="ex-linked" data-line="${Number(lines[0])}" title="看歌詞裡的那一句">${escapeHtml(text)}</button>` : escapeHtml(text));
    // 引文:點了跳到那一句。lang 由呼叫端給 (' lang="ja"' 或空字串)
    const cited = (e, lang) => jump(e.line, `<q${lang || ''}>${escapeHtml(e.quote)}</q>`);

    // 逐句註解:第 4 版是 { type, quote, ref, note },舊版是純文字
    function noteHtml(note, lang) {
        if (!note) return '';
        if (typeof note === 'string') return `<p class="ex-nc-note">${escapeHtml(note)}</p>`;
        return `<div class="ex-nc-type"><b>${escapeHtml(note.type)}</b><q${lang || ''}>${escapeHtml(note.quote)}</q>${note.ref ? `<i aria-hidden="true">↔</i>${cited(note.ref, lang)}` : ''}</div>`
            + `<p class="ex-nc-note">${escapeHtml(note.note)}</p>`;
    }

    // 這一段的心情根據哪幾句
    function evidenceHtml(s, lang) {
        const ev = (s && s.evidence) || [];
        if (!ev.length) return '';
        return `<div class="ex-nc-ctx"><b>心情的依據</b><ul class="ex-ev">${ev.map((e) => `<li>${cited(e, lang)}<span>${escapeHtml(e.why)}${s.emotion2 ? `（${escapeHtml(e.emotion)}）` : ''}</span></li>`).join('')}</ul></div>`;
    }

    // 整首說明與敘事視角:第 4 版是帶行號的欄位,舊版是一整段文字
    function summaryHtml(summary) {
        if (!Array.isArray(summary)) return summary ? `<div class="ex-ai">${escapeHtml(summary).replace(/\n+/g, '<br><br>')}</div>` : '';
        return summary.map((p) => `<div class="ex-row2"><em>${escapeHtml(p.kind)}</em><p>${linked(p.text, p.lines)}</p></div>`).join('');
    }
    function perspectiveHtml(p) {
        if (!p) return '';
        const row = (k, v) => `<div class="ex-row2"><em>${k}</em><p>${v}</p></div>`;
        if (typeof p === 'string') return row('敘事者', escapeHtml(p));
        return [['speaker', '誰在說'], ['addressee', '對誰說'], ['situation', '情境']].filter(([k]) => p[k])
            .map(([k, label]) => row(label, linked(p[k].text, [p[k].line]))).join('');
    }

    // 一句的中文:手改的 > AI (逐行翻的) > 平台 (常跨行錯位,只補 AI 沒翻到的)
    const transOf = (l, a, i) => { const t = (a && a.translations || {})[i]; return !l.edited && t != null ? t : l.trans; };

    function renderLyrics(lines, analysis, opts) {
        const a = analysis || {};
        const sections = Array.isArray(a.sections) ? a.sections : [];
        const notes = a.lineNotes || {};
        const showTrans = !!(opts && opts.showTrans);
        const byStart = new Map(sections.map((s) => [s.start, s]));
        let out = '', cur = null;
        (lines || []).forEach((l, i) => {
            const s = byStart.get(i);
            if (s) {
                cur = s;
                const c = s.emotion ? ` style="--c:${emotionColor(s.emotion)}"` : '';
                out += `<div class="ex-sec${isRepeat(s) ? ' ex-repeat' : ''}"${c}><div class="ex-sec-label">${escapeHtml(secLabel(s, sections))}${isRepeat(s) ? '(重複)' : ''}${moodText(s) ? `・${escapeHtml(moodText(s))}` : ''}</div></div>`;
            }
            if (cur && i > cur.end) cur = null;
            // 螢光筆:整段塗上那段的情緒色;有註解的句子另外加虛線底線 (註解本身在右欄的註解卡)
            const mk = cur && cur.emotion ? ` style="--c:${emotionColor(cur.emotion)}"` : '';
            const note = notes[i];
            const tr = showTrans ? transOf(l, a, i) : null;
            out += `<div class="ex-line${note ? ' has-note' : ''}" data-i="${i}" role="button" tabindex="${i ? -1 : 0}">`
                + `<div class="ex-ly"><span class="ex-mk${note ? ' ex-hl' : ''}"${mk}>${l.html}</span></div>`
                + (tr ? `<div class="ex-tr"><span>${escapeHtml(tr)}</span>${l.edited ? ' <i class="fa-solid fa-pen ex-ed" role="img" title="你改過的翻譯" aria-label="你改過的翻譯"></i>' : ''}</div>` : '')
                + '</div>';
        });
        return out;
    }

    const api = { EMOTION_ORDER, EMOTION_COLORS, escapeHtml, emotionColor, transOf, renderLyrics, renderCurve, moodText, linked, cited, noteHtml, evidenceHtml, summaryHtml, perspectiveHtml };
    if (typeof module !== 'undefined' && module.exports) module.exports = api;
    else root.ExploreRender = api;
})(typeof window !== 'undefined' ? window : this);
