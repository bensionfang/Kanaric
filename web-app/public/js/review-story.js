// 聆聽回顧的故事卡:選哪些卡片 (純函式)、封面與取色、全螢幕播放器。資料全部來自 GET /api/review。
// 歌名、歌手、AI 文字一律 textContent;只有歌詞的 html 用 innerHTML (furigana_inject 分詞前就逃逸過)。
(function (root) {
  'use strict';

  // ── AI 文字:拆成短句、分頁。一頁放得下,不必捲動 ──
  // 中文與英數之間補空白;歌手名本身帶句號的 (ずっと真夜中でいいのに。) 不可以從那裡斷句
  function sentences(text, names = []) {
    let s = String(text || '').replace(/\s+/g, ' ').trim();
    const dotted = names.filter((n) => /[。；！？]/.test(n));
    dotted.forEach((n, i) => { s = s.split(n).join(`\u0001${i}\u0002`); });
    s = s.replace(/([\u3040-\u30ff\u3400-\u9fff])([A-Za-z0-9])/g, '$1 $2').replace(/([A-Za-z0-9%])([\u3040-\u30ff\u3400-\u9fff])/g, '$1 $2');
    return (s.match(/[^。；！？]+[。；！？]*[」』》〉）]*/g) || [])
      .map((x) => x.trim().replace(/；$/, '。').replace(/\u0001(\d+)\u0002/g, (_, i) => dotted[i])).filter(Boolean);
  }
  const namesOf = (d) => [...d.artists.map((a) => a.artist), ...d.songs.map((x) => x.title)];
  const PAGE_CHARS = 110, PAGE_LINES = 3, POEM_LINES = 4;
  function aiPages(review, names) {
    const pages = [];
    for (const [title, text] of [['總結', review.text], ['什麼時候聽', review.whenNote], ['聽到的字', review.wordsNote]]) {
      let page = null;
      for (const line of sentences(text, names)) {
        if (!page || page.lines.length >= PAGE_LINES || page.lines.join('').length + line.length > PAGE_CHARS) pages.push(page = { title, lines: [] });
        page.lines.push(line);
      }
    }
    const p = review.poem;
    if (p) for (let i = 0; i < p.lines.length; i += POEM_LINES) pages.push({ title: p.title || '歌詞拼貼詩', poem: p.lines.slice(i, i + POEM_LINES) });
    return pages;
  }

  // ── 選卡片 ──
  const MIN_PLAYS = 10, MIN_SONGS = 5;
  function storyCards({ stats, detail: d, review }) {
    if (!d || d.totals.plays < MIN_PLAYS || d.totals.songs < MIN_SONGS) return [];
    const a = d.artists;
    return [
      ['intro', true],
      ['first', d.first],
      ['quiz', a.length >= 4 && a[0].plays > a[1].plays],   // 同分就沒有唯一答案
      ['artists', d.totals.artists >= 3, Math.min(5, a.length)],
      ['songs', d.songs.length],
      ['when', stats.clock && stats.clock.peak],
      ['months', d.months.filter((m) => m.plays).length >= 3],
      ['lyric', d.lyric],
      ['fresh', d.fresh.length],
      ['ai', review && review.text, review && aiPages(review, namesOf(d)).length],
      ['end', true],
    ].filter((c) => c[1]).map(([type, , steps = 1]) => ({ type, steps }));
  }

  // ── 顏色:第一名歌曲封面的色相,亮度拉到在黑底上讀得清楚 ──
  const BG_LUM = 0.0033;   // #0a0a0c
  const GREEN = { h: 141, s: 73, l: 42 };
  function toHsl([r, g, b]) {
    r /= 255; g /= 255; b /= 255;
    const max = Math.max(r, g, b), min = Math.min(r, g, b), c = max - min, l = (max + min) / 2;
    if (!c) return { h: 0, s: 0, l: l * 100 };
    const h = max === r ? ((g - b) / c + 6) % 6 : max === g ? (b - r) / c + 2 : (r - g) / c + 4;
    return { h: Math.round(h * 60), s: Math.round(c / (1 - Math.abs(2 * l - 1)) * 100), l: Math.round(l * 100) };
  }
  function contrast({ h, s, l }) {
    const a = s / 100 * Math.min(l / 100, 1 - l / 100);
    const ch = (n) => { const k = (n + h / 30) % 12, v = l / 100 - a * Math.max(-1, Math.min(k - 3, 9 - k, 1)); return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; };
    return (0.2126 * ch(0) + 0.7152 * ch(8) + 0.0722 * ch(4) + 0.05) / (BG_LUM + 0.05);
  }
  function accentFor(rgb) {
    let c = rgb && toHsl(rgb);
    if (!c || c.s < 12 || c.l < 4 || c.l > 97) c = GREEN;   // 黑白封面沒有色相可用
    c = { h: c.h, s: Math.max(55, Math.min(90, c.s)), l: Math.max(50, Math.min(72, c.l)) };
    while (contrast(c) < 5) c.l++;
    return c;
  }

  const api = { storyCards, sentences, aiPages, namesOf, accentFor, contrast, MIN_PLAYS, MIN_SONGS };
  if (typeof module !== 'undefined' && module.exports) { module.exports = api; return; }
  root.ReviewStory = api;

  // ── 建元素 ──
  // h('p.a.b', 子元素或字串...);字串走 textContent,有假名就標日文
  function h(tag, ...kids) {
    const [name, ...cls] = tag.split('.');
    const n = document.createElement(name);
    if (cls.length) n.className = cls.join(' ');
    for (const k of kids.flat()) if (k != null && k !== false) n.append(k);
    if (kids.length === 1 && typeof kids[0] === 'string' && hasKana(kids[0])) n.lang = 'ja';
    return n;
  }
  const num = (n) => Number(n).toLocaleString('en-US');
  const DAYS = '日一二三四五六';
  const dateOf = (s) => { const [y, m, d] = s.slice(0, 10).split('-').map(Number); return new Date(y, m - 1, d); };
  const fmtDay = (s) => { const d = dateOf(s); return `${d.getMonth() + 1} 月 ${d.getDate()} 日`; };
  const fmtFull = (s) => `${dateOf(s).getFullYear()} 年 ${fmtDay(s)}`;
  const monthName = (k) => Number(k.slice(5)) + ' 月';
  // 比上一期多或少;null = 沒有前一期可比
  const diffText = (now, before, unit, fmt = num) => (now === before ? '一樣' : `${now > before ? '多' : '少'} ${fmt(Math.abs(now - before))}${unit}`);

  // ── 封面:一次只問一張 (server 對 iTunes 排隊,同時問只是佔住連線);畫面上要的插隊到最前面 ──
  const coverUrls = new Map();
  const queue = [];
  let asking = false;
  async function drain() {
    if (asking) return;
    asking = true;
    while (queue.length) {
      const q = queue.shift();
      let url = '';
      try {
        const r = await fetch('/api/explore/artist-image?' + new URLSearchParams(q.title ? { name: q.artist, title: q.title } : { name: q.artist }));
        url = (await r.json()).image || '';
      } catch (e) { /* 沒有封面就留著色塊 */ }
      q.done(url);
    }
    asking = false;
  }
  function coverUrl(artist, title, first) {
    const key = artist + '|||' + (title || '');
    if (!coverUrls.has(key)) {
      coverUrls.set(key, new Promise((done) => queue.push({ key, artist, title, done })));
      setTimeout(drain);
    }
    if (first) {
      const i = queue.findIndex((q) => q.key === key);
      if (i > 0) queue.unshift(queue.splice(i, 1)[0]);
    }
    return coverUrls.get(key);
  }
  // 封面還沒來 (或根本沒有) 時是印著第一個字的色塊
  function cover(artist, title) {
    const box = h('div.st-cover', h('span', [...(title || artist)][0] || '♪'));
    box.setAttribute('aria-hidden', 'true');
    coverUrl(artist, title, true).then((url) => {
      if (!url) return;
      const img = new Image();
      img.alt = '';
      img.onload = () => { box.append(img); requestAnimationFrame(() => img.classList.add('on')); };
      img.src = url;
    });
    return box;
  }
  function prefetch(d) {
    if (d.songs[0]) coverUrl(d.songs[0].artist, d.songs[0].title);
    d.artists.slice(0, 5).forEach((a) => coverUrl(a.artist));
    if (d.first) coverUrl(d.first.artist, d.first.title);
    d.months.forEach((m) => m.artist && coverUrl(m.artist));
    d.fresh.slice(0, 4).forEach((a) => coverUrl(a.artist));
  }
  // 從封面取色寫進 target 的 CSS 變數。鮮豔的像素權重大,不然平均出來都是灰的
  async function paintAccent(d, targets, stillCurrent) {
    const set = (c) => targets.forEach((t) => { t.style.setProperty('--h', c.h); t.style.setProperty('--s', c.s + '%'); t.style.setProperty('--l', c.l + '%'); });
    set(accentFor(null));
    const top = d && d.songs[0];
    const url = top && await coverUrl(top.artist, top.title);
    if (!url || !stillCurrent()) return;
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = () => {
      if (!stillCurrent()) return;
      try {
        const cv = document.createElement('canvas');
        cv.width = cv.height = 32;
        const ctx = cv.getContext('2d');
        ctx.drawImage(img, 0, 0, 32, 32);
        const px = ctx.getImageData(0, 0, 32, 32).data;
        const sum = [0, 0, 0];
        let w = 0;
        for (let i = 0; i < px.length; i += 4) {
          const c = (Math.max(px[i], px[i + 1], px[i + 2]) - Math.min(px[i], px[i + 1], px[i + 2])) ** 2 + 1;
          for (let k = 0; k < 3; k++) sum[k] += px[i + k] * c;
          w += c;
        }
        set(accentFor(sum.map((v) => v / w)));
      } catch (e) { /* 取不到色就維持綠色 */ }
    };
    img.src = url;
  }

  // ── 總表與故事卡共用的區塊 ──
  function monthBars(counts, months, max) {
    const box = h('span.rk-months', counts.map((n) => { const b = h('i'); b.style.height = n ? Math.max(12, n / max * 100) + '%' : '0'; return b; }));
    const text = counts.map((n, i) => `${monthName(months[i].key)} ${n} 次`).join('、');
    box.title = text;
    box.setAttribute('role', 'img');
    box.setAttribute('aria-label', text);
    return box;
  }
  function move(x) {
    const d = x.prevRank == null ? null : x.prevRank - x.rank;
    const m = h('small.rk-move', d == null ? '新' : d > 0 ? '▲' + d : d < 0 ? '▼' + -d : '–');
    m.title = d == null ? '上一期沒聽' : d ? `上一期第 ${x.prevRank} 名` : '跟上一期同名次';
    m.setAttribute('aria-label', m.title);
    m.setAttribute('role', 'img');
    if (d > 0 || d == null) m.classList.add('up');
    return m;
  }
  // kind: 'artists' | 'songs'。href 給總表用,故事卡裡不放連結
  function rankList(kind, d, href) {
    const items = d[kind], max = Math.max(1, ...items.flatMap((x) => x.months));
    return h('ol.rk', items.map((x) => {
      const main = kind === 'songs' ? x.title : x.artist;
      const name = href ? h('a', main) : h('span', main);
      if (href) name.href = href(x);
      return h('li', h('b.rk-n', String(x.rank)), d.prev && move(x),
        h('span.rk-name', name, h('small', kind === 'songs' ? x.artist : `${x.songs} 首歌・${x.days} 天`)),
        d.months.length > 1 && monthBars(x.months, d.months, max), h('span.rk-c', `${x.plays} 次`));
    }));
  }
  function clock(c) {
    const max = Math.max(1, ...c.grid.flat());
    const cells = [h('span')];
    for (let i = 0; i < 24; i++) cells.push(h('span.rc-hour', i % 6 ? '' : String(i)));
    c.grid.forEach((row, d) => {
      const day = '一二三四五六日'[d];
      cells.push(h('span.rc-day', day));
      row.forEach((n, i) => {
        const box = h('span.hm-box' + (n ? '.l' + Math.min(4, Math.ceil(n / max * 4)) : ''));
        box.dataset.tip = `星期${day} ${i}:00–${i + 1}:00　${n} 次`;
        cells.push(box);
      });
    });
    const box = h('div.review-clock', cells);
    box.setAttribute('role', 'img');   // 一百多個格子逐格唸沒有意義
    box.setAttribute('aria-label', `聆聽時鐘，星期與小時。最常聽的時段：${c.peak.label}，${c.peak.count} 次`);
    return box;
  }
  function wordRows(d, href) {
    return h('ul.rv-words', d.wordLines.map((w) => {
      const from = href ? h('a', w.title) : h('span', w.title);
      if (href) from.href = href(w);
      return h('li', h('b', w.term), h('span', h('span.rv-line', w.text), h('small', from, ' / ' + w.artist)));
    }));
  }
  const poemLines = (lines) => lines.map((l) => h('p', h('span.rv-line', l.text), l.trans && h('small', l.trans), h('small', `— ${l.title} / ${l.artist}`)));
  const poem = (p) => h('div.rv-poem', h('h5', p.title || '歌詞拼貼詩'), poemLines(p.lines));
  function freshRows(d, href) {
    return h('ul.rv-fresh', d.fresh.map((a) => {
      const song = href ? h('a', a.title) : h('span', a.title);
      if (href) song.href = href(a);
      return h('li', h('b', a.artist), h('span', '第一首是 ', song), h('small', `${fmtDay(a.at)}・${a.plays} 次`));
    }));
  }
  // 看完整也是一頁放得下:太多就列前幾筆,寫出還有幾筆
  const capped = (list, n, unit) => (list.length > n ? h('p.st-dim', `還有 ${list.length - n} ${unit}`) : null);
  const freshShare = (d) => Math.round(d.fresh.reduce((n, a) => n + a.plays, 0) / d.totals.plays * 100);
  const obsessionText = (o) => `${fmtDay(o.date)}把《${o.title}》聽了 ${o.count} 次`;
  // 每位歌手一條小面積圖:同一個顏色、共用縱軸,名字直接寫在旁邊,不必靠顏色對圖例
  function artistAreas(d) {
    const list = d.artists.slice(0, 5), n = d.months.length;
    const max = Math.max(1, ...list.flatMap((a) => a.months));
    const row = (a) => {
      const x = (i) => i / (n - 1) * 100, y = (v) => 30 - v / max * 28;
      const line = a.months.map((v, i) => `${x(i)},${y(v)}`).join(' L');
      const wrap = h('div.ar-plot');
      wrap.innerHTML = `<svg viewBox="0 0 100 30" preserveAspectRatio="none" aria-hidden="true"><path class="fill" d="M0,30 L${line} L100,30 Z"/><path class="line" d="M${line}"/></svg>`;   // 只有數字
      wrap.append(h('div.ar-nums', a.months.map(String).map((t) => h('span', t))));
      const r = h('div.ar-row', h('b', a.artist), wrap);
      r.setAttribute('role', 'img');
      r.setAttribute('aria-label', `${a.artist}：` + a.months.map((v, i) => `${monthName(d.months[i].key)} ${v} 次`).join('、'));
      return r;
    };
    return h('div.ar', list.map(row), h('div.ar-row', h('b'), h('div.ar-nums', d.months.map((m) => h('span', monthName(m.key))))));
  }

  // ── 每張卡片:front(step) 正面、more() 看完整、how 怎麼算的 ──
  const lead = (t) => h('p.st-lead', t);
  const ans = (...k) => h('div.st-ans', ...k);
  // 名字越長字越小,最小 34px 還放不下就換行
  function big(text, max = 104) {
    const n = h('h2.st-big', text);
    const len = [...text].reduce((s, c) => s + (c.charCodeAt(0) < 0x2000 ? 0.58 : 1), 0);
    n.style.fontSize = `clamp(34px, calc(62vw / ${Math.max(len, 2).toFixed(1)}), ${max}px)`;
    return n;
  }
  const PLAY_RULE = '播放滿 30 秒才算一次；Live、feat. 等版本跟原曲算同一首。';
  function buildCard(type, v) {
    const { stats: s, detail: d, review } = v, t = d.totals, p = d.prev;
    const compareRule = p ? `比較對象：${d.compareLabel}。這期還沒過完時，只取前一期同樣的天數。` : '沒有可以比較的前一期：聆聽紀錄還沒涵蓋到那時候。';
    const rankRule = `依播放次數排，同次數同名次。${p ? `▲▼ 是跟 ${d.compareLabel} 比的名次，「新」是那時沒聽。` : ''}`;
    return {
      intro: () => ({
        front: () => [lead(`${v.label}，你播放了`), ans(h('div.st-num', h('b', num(t.plays)), '次'),
          h('p', `一共 ${fmtMin(t.minutes)}，分布在 ${t.days} 天`),
          p && h('p.st-chip', `${t.plays === p.plays ? '跟' : '比'} ${d.compareLabel}${diffText(t.plays, p.plays, ' 次')}`))],
        more: () => {
          const rows = [['播放次數', 'plays', num], ['總時間', 'minutes', fmtMin], ['聽歌的天數', 'days', num], ['歌曲', 'songs', num], ['歌手', 'artists', num]];
          return h('table.st-table', h('thead', h('tr', h('th'), h('th', v.label), p && h('th', d.compareLabel))),
            h('tbody', rows.map(([name, k, f]) => h('tr', h('th', name), h('td', f(t[k])), p && h('td', f(p[k]))))));
        },
        how: [PLAY_RULE, compareRule],
      }),
      first: () => ({
        front: () => [lead('一切從這首歌開始'), ans(h('div.st-hero', cover(d.first.artist, d.first.title), h('div', big(d.first.title, 64), h('p', d.first.artist),
          h('p.st-dim', `${fmtDay(d.first.at)} 星期${DAYS[dateOf(d.first.at).getDay()]} ${d.first.at.slice(11, 16)}`))))],
        more: d.first.sameDay.length ? () => [h('h3', '那天還聽了'), h('ul.st-list.st-2col', d.first.sameDay.slice(0, 16).map((x) => h('li', h('span', x.title), h('small', x.artist), h('small', `${x.plays} 次`)))), capped(d.first.sameDay, 16, '首')].filter(Boolean) : null,
        how: ['這段期間第一筆聆聽紀錄。' + PLAY_RULE],
      }),
      quiz: () => {
        const options = d.artists.slice(0, 4).map((a) => a.artist).sort(() => Math.random() - 0.5);
        let picked = null;
        const front = () => {
          const top = d.artists[0];
          const result = h('p.st-result');
          result.setAttribute('role', 'status');
          const btns = options.map((name) => { const b = h('button', name); b.type = 'button'; b.onclick = () => { picked = name; show(); }; return b; });
          const show = () => {
            btns.forEach((b, i) => { b.disabled = true; b.classList.toggle('right', options[i] === top.artist); b.classList.toggle('wrong', options[i] === picked && picked !== top.artist); });
            result.textContent = `${picked === top.artist ? '答對了' : '答案是 ' + top.artist}，${top.plays} 次`;
            dlg.focus();   // 停用的按鈕留不住焦點,→ 鍵會沒反應
          };
          if (picked) setTimeout(show);
          return [lead('先猜一猜'), ans(big('你最常聽的是誰？', 64), h('div.st-quiz', btns), result)];
        };
        return { front, more: null, how: ['四個選項是這期播放次數的前四名。'] };
      },
      artists: () => ({
        front: (step) => {
          const a = d.artists[step];
          return [lead(step ? `第 ${a.rank} 名` : '你最常聽的歌手'), ans(h('div.st-hero', h('div.st-stack', d.artists.slice(step, step + 3).reverse().map((x) => cover(x.artist))),
            h('div', big(a.artist, 72), h('p', h('b.st-ac', `${a.plays} 次`), `・${a.days} 天・${a.songs} 首歌`), h('p.st-dim', '最常聽 ', h('span', a.title)),
              d.prev && h('p.st-dim', a.prevRank == null ? '上一期沒聽' : a.prevRank === a.rank ? '跟上一期同名次' : `上一期第 ${a.prevRank} 名`))))];
        },
        more: () => [h('h3', `歌手前 ${d.artists.length} 名`), rankList('artists', d)],
        how: [rankRule, '圖片是那位歌手在 iTunes 上的專輯封面。'],
      }),
      songs: () => {
        const top = d.songs[0], once = top.plays < 2;
        return {
          front: () => (once ? [lead('沒有重複'), ans(h('div.st-num', h('b', num(t.songs)), '首歌'), h('p', '每一首都只聽了一次'))]
            : [lead('重播最多次的是'), ans(h('div.st-hero', cover(top.artist, top.title), h('div', big(top.title, 64), h('p', top.artist),
              h('p', h('b.st-ac', `${top.plays} 次`), `・分布在 ${top.days} 天`), h('p.st-dim', `紀錄中第一次聽：${fmtFull(top.first)}`),
              h('ol.st-mini', d.songs.slice(1, 5).map((x) => h('li', h('b', String(x.rank)), h('span', x.title), h('small', `${x.plays} 次`))))))) ]),
          more: () => [h('h3', `歌曲前 ${d.songs.length} 名`), rankList('songs', d)],
          how: [PLAY_RULE, rankRule, '「第一次聽」指的是 Kanaric 開始記錄之後。'],
        };
      },
      when: () => ({
        front: () => [lead('你最常在這個時候聽歌'), ans(big(s.clock.peak.label, 84), h('p', `這個時段播放了 ${s.clock.peak.count} 次`),
          s.persona && h('div.st-persona', h('small', '你是'), h('b', s.persona.label), h('span', s.persona.desc)))],
        more: () => [h('h3', '星期與小時'), clock(s.clock), h('h3', '同一天聽了好幾次'), s.obsessions.length ? h('ul.st-list', s.obsessions.map((o) => h('li', h('span', obsessionText(o)), h('small', o.artist)))) : h('p.st-dim', '沒有哪首歌在同一天聽了 3 次以上')],
        how: personaRule(s),
      }),
      months: () => ({
        front: () => [lead('每個月的主角'), ans(h('ol.st-months', d.months.map((m) => h('li', h('small', monthName(m.key)), m.artist ? cover(m.artist) : h('div.st-cover'), h('b', m.artist || '—'), h('small', m.artist ? `${m.artistPlays} 次` : '沒有紀錄')))))],
        more: () => [h('h3', '前五名歌手，各月播放次數'), artistAreas(d)],
        how: ['每個月播放次數最多的歌手；同次數取那個月先聽到的。只列有紀錄的第一個月到最後一個月。'],
      }),
      lyric: () => ({
        front: () => {
          const l = d.lyric, len = [...l.text].length, tall = len <= 24;
          const line = h('blockquote.st-lyric' + (tall ? '.tall' : ''));
          line.lang = 'ja';
          if (l.html) line.innerHTML = l.html; else line.textContent = l.text;
          line.style.setProperty('--len', tall ? (len > 13 ? Math.ceil(len / 2) + 2.6 : len + 0.6) : Math.min(len, 16));
          return [lead('這期的一句歌詞'), ans(h('div.st-lyrics', line, h('div', l.trans && h('p', l.trans), h('p.st-dim', h('span', l.title), ' / ' + l.artist),
            h('p.st-dim', '這期特別常聽到的字：', h('b.st-ac', l.terms.join('、'))))))];
        },
        more: () => [h('h3', '本期的字'), wordRows(d)],
        how: ['本期的字：這期聽過的歌依播放次數加權，跟整個歌詞庫比，至少出現在 3 首歌、比平常多 1.5 倍以上。', '這一句：從最常聽的 20 首歌裡，挑包含最多「本期的字」的一句；一樣多就取比較常聽的歌。'],
      }),
      fresh: () => ({
        front: () => {
          const a = d.fresh[0], n = d.fresh.length;
          return [lead(n > 1 ? `新認識了 ${n} 位歌手` : '新認識的歌手'), ans(h('div.st-hero', h('div.st-stack', d.fresh.slice(0, 3).reverse().map((x) => cover(x.artist))),
            h('div', big(a.artist, 72), h('p', '從 ', h('span', a.title), ' 開始'), h('p.st-dim', `${fmtDay(a.at)}・這期聽了 ${a.plays} 次`),
              h('p.st-chip', `新歌手佔這期播放的 ${freshShare(d)}%`))))];
        },
        more: () => [h('h3', '第一次聽的歌手'), freshRows({ fresh: d.fresh.slice(0, 16) }), capped(d.fresh, 16, '位')].filter(Boolean),
        how: ['在 Kanaric 的紀錄裡，第一次播放落在這段期間的歌手。之前在別處聽過的，這裡不會知道。'],
      }),
      ai: () => ({
        front: (step) => {
          const pg = aiPages(review, namesOf(d))[step];
          return [lead('AI 寫的回顧・' + pg.title), ans(pg.poem ? h('div.rv-poem.st-poem', poemLines(pg.poem)) : h('div.st-ai', pg.lines.map((x) => h('p', x))))];
        },
        more: null,
        how: [`文字寫於 ${new Date(review.created_at).toLocaleDateString('zh-TW')}，之後的播放不會算進去。`, ...(review.poem ? ['拼貼詩的每一句都是歌詞原文：AI 只挑句子的編號，原文由程式填回。'] : [])],
      }),
      end: () => ({
        front: () => {
          const col = (title, list) => h('div', h('h3', title), h('ol.st-mini', list.map(([rank, name, c]) => h('li', h('b', String(rank)), h('span', name), h('small', `${c} 次`)))));
          const done = h('button.st-done', '看總表');
          done.type = 'button';
          done.onclick = () => closeModal();
          return [lead(v.label), ans(h('div.st-end', h('div.st-mosaic', d.artists.slice(0, 4).map((a) => cover(a.artist))),
            h('div', h('p.st-endnum', h('b', num(t.plays)), ` 次・${fmtMin(t.minutes)}`, s.persona && `・${s.persona.label}`),
              h('div.st-cols', col('歌手', d.artists.slice(0, 5).map((a) => [a.rank, a.artist, a.plays])), col('歌曲', d.songs.slice(0, 5).map((x) => [x.rank, x.title, x.plays]))), done)))];
        },
        more: null,
        how: [PLAY_RULE],
      }),
    }[type]();
  }
  const personaRule = (s) => (s.persona ? ['四個指標各有門檻，過門檻的取「值 ÷ 門檻」最大的那個；都沒過就是雜食型。',
    ...s.persona.metrics.map((m) => `${m.hit ? '✔' : '・'} ${m.name}：${m.value == null ? '—' : m.value}（門檻 ${m.threshold}）${m.note ? '。' + m.note : ''}`)] : ['播放不到 10 次，不判定聆聽人格。'])
    .concat('最常聽的時段是星期 × 小時裡次數最多的那一格。');

  // ── 播放器 ──
  let dlg, stage, panel, bar, moreBtn, howBtn, prevBtn, nextBtn, count;
  let cards = [], at = 0, step = 0, shown = null;   // shown = null | 'more' | 'how'
  function button(cls, label, icon, onclick) {
    const b = h('button.' + cls);
    b.type = 'button';
    b.setAttribute('aria-label', label);
    b.title = label;
    b.innerHTML = `<i class="fa-solid ${icon}" aria-hidden="true"></i>`;
    b.onclick = onclick;
    return b;
  }
  function build() {
    stage = h('div.st-stage');
    stage.setAttribute('aria-live', 'polite');
    panel = h('div.st-panel');
    panel.tabIndex = 0;
    bar = h('div.st-bar');
    bar.setAttribute('aria-hidden', 'true');
    count = h('span.st-count');
    moreBtn = h('button.st-more', '看完整');
    moreBtn.type = 'button';
    moreBtn.onclick = () => toggle('more');
    howBtn = button('st-icon', '怎麼算的', 'fa-info', () => toggle('how'));
    prevBtn = button('st-side.prev', '上一張', 'fa-chevron-left', () => go(-1));
    nextBtn = button('st-side.next', '下一張', 'fa-chevron-right', () => go(1));
    const glow = h('div.st-glow', h('i'), h('i'), h('i'));
    const tools = h('div.st-tools', count, howBtn, button('st-icon', '離開', 'fa-xmark', () => closeModal()));
    dlg = h('div.modal-overlay.st', glow, h('div.st-grain'), bar, prevBtn, stage, panel, nextBtn, moreBtn, tools);
    dlg.id = 'review-story';
    dlg.tabIndex = -1;
    dlg.setAttribute('role', 'dialog');
    dlg.setAttribute('aria-modal', 'true');
    document.body.append(dlg);
    // 捕獲階段:要比 common.js 的 Esc 與首頁快捷鍵早拿到
    window.addEventListener('keydown', (e) => {
      if (!dlg.classList.contains('show') || e.ctrlKey || e.altKey || e.metaKey) return;
      if (e.key === 'Escape') { if (shown) { e.stopImmediatePropagation(); toggle(shown); } return; }
      const onButton = e.target.closest && e.target.closest('button');
      const dir = e.key === 'ArrowRight' ? 1 : e.key === 'ArrowLeft' ? -1 : e.key === ' ' && !onButton && !shown ? 1 : 0;
      if (!dir) return;
      e.preventDefault();
      e.stopImmediatePropagation();
      if (!e.repeat) go(dir);
    }, true);
  }
  function toggle(which) {
    shown = shown === which ? null : which;
    const c = cards[at];
    panel.replaceChildren(...(shown === 'more' ? [c.more()].flat() : shown === 'how' ? [h('h3', '怎麼算的'), ...c.how.map((x) => h('p', x))] : []));
    dlg.classList.toggle('open', !!shown);
    stage.inert = !!shown;
    moreBtn.textContent = shown === 'more' ? '收起' : '看完整';
    moreBtn.setAttribute('aria-expanded', shown === 'more');
    howBtn.setAttribute('aria-expanded', shown === 'how');
    if (shown) { panel.scrollTop = 0; panel.focus({ preventScroll: true }); } else dlg.focus();
  }
  function go(dir) {
    const c = cards[at];
    if (step + dir >= 0 && step + dir < c.steps) step += dir;
    else if (cards[at + dir]) { at += dir; step = dir > 0 ? 0 : cards[at].steps - 1; } else return;
    paint(dir);
  }
  function paint(dir = 1) {
    if (shown) toggle(shown);
    const c = cards[at];
    stage.replaceChildren(h('div.st-card.' + c.type, c.front(step)));
    stage.firstChild.style.setProperty('--dir', dir);
    stage.firstChild.classList.toggle('sub', c.steps > 1 && (dir > 0 ? step > 0 : step < c.steps - 1));   // 同一張裡翻歌手,不必每次都等引言
    dlg.style.setProperty('--pose', at);
    dlg.dataset.pose = at % 4;
    [...bar.children].forEach((b, i) => { b.firstChild.style.transform = `scaleX(${i < at ? 1 : i > at ? 0 : (step + 1) / c.steps})`; });
    count.textContent = `${at + 1} / ${cards.length}`;
    moreBtn.hidden = !c.more;
    prevBtn.disabled = !at && !step;
    nextBtn.disabled = at === cards.length - 1 && step === c.steps - 1;
    if (document.activeElement === document.body || (document.activeElement && document.activeElement.disabled)) dlg.focus();
  }
  function open(view, accentFrom) {
    if (!dlg) build();
    cards = storyCards(view).map((c) => ({ ...c, ...buildCard(c.type, view) }));
    if (!cards.length) return;
    at = step = 0;
    shown = null;
    dlg.setAttribute('aria-label', view.label + '的聆聽回顧');
    dlg.style.cssText = '';
    for (const k of ['--h', '--s', '--l']) dlg.style.setProperty(k, accentFrom.style.getPropertyValue(k));
    bar.replaceChildren(...cards.map(() => h('span', h('i'))));
    openModal('review-story', { focus: 'review-story', keepOpen: () => true, onClose: () => { stage.replaceChildren(); panel.replaceChildren(); dlg.classList.remove('open'); } });
    paint();
  }

  Object.assign(api, { open, h, num, diffText, prefetch, paintAccent, rankList, clock, wordRows, freshRows, freshShare, poem, personaRule, fmtDay });
})(typeof window !== 'undefined' ? window : globalThis);
