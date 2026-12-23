// 統計頁的「回顧」分頁。統計全是程式算的 (沒有 AI 也看得到),AI 只多寫三段文字與拼貼詩。
// AI 文字與歌名一律 textContent,不進 innerHTML。
// fmtMin / songHref / statsView / rememberView 在 stats.ejs
(function () {
  const root = document.getElementById('review-section');
  if (!root) return;
  const { emotionColor } = window.ExploreRender;
  const $ = (id) => document.getElementById(id);
  const EMPTY = '這段期間沒有聆聽紀錄';
  const PERIODS = ['month', 'quarter', 'year'];
  let period = PERIODS.includes(statsView.period) ? statsView.period : 'month';
  let offset = 0;          // 往前幾期,0 = 目前這期
  let chart = null;
  let seq = 0;             // 慢回應回來時,期間已經換了就不畫
  let view = null;         // 目前畫的那份 { review, stats, label, hasPrev, later }
  const pending = new Set(); // 正在產生的期間:切走再切回來,按鈕仍然是「產生中」
  const failed = new Map();  // 產生失敗的訊息,人切走了也留著給那一期
  const keyNow = () => period + ':' + offset;

  function showMsg(msg, error) {
    $('review-msg').textContent = msg || '';
    $('review-msg').hidden = !msg;
    $('review-msg').classList.toggle('error', !!error);
  }

  // 小工具:建元素 + textContent (歌詞與 AI 文字都是外部字串,不走 innerHTML)
  function el(tag, text, attrs) {
    const n = document.createElement(tag);
    if (text != null) n.textContent = text;
    if (attrs) Object.assign(n, attrs);
    return n;
  }
  const songA = (o) => el('a', o.title, { href: songHref(o.artist, o.title), lang: 'ja' });
  const empty = (box, msg) => box.replaceChildren(el('div', msg, { className: 'review-empty' }));

  // 收據 (借 Spotify Wrapped 的 Receipts):每一塊的「怎麼算的」—— 規則與實際數字,全是程式算的,不經 AI。
  // 收在各塊右上角的 i 裡,預設收起來
  function receipt(id, lines) {
    $(id).replaceChildren(...lines.map((t) => el('p', t)));
    const btn = root.querySelector('[data-rc="' + id + '"]');
    if (btn) btn.style.display = lines.length ? '' : 'none';
  }
  root.querySelectorAll('.rv-info').forEach((b) => b.addEventListener('click', () => {
    const box = $(b.dataset.rc);
    box.hidden = !box.hidden;
    b.classList.toggle('on', !box.hidden);
    b.setAttribute('aria-expanded', !box.hidden);
  }));
  function closeReceipts() {
    root.querySelectorAll('.rv-receipt').forEach((x) => { x.hidden = true; });
    root.querySelectorAll('.rv-info').forEach((x) => { x.classList.remove('on'); x.setAttribute('aria-expanded', 'false'); });
  }

  const DAYS = ['一', '二', '三', '四', '五', '六', '日'];
  const KICKER = { month: '這個月', quarter: '這三個月', year: '今年' };
  function renderClock(c) {
    const max = Math.max(1, ...c.grid.flat());
    const cells = [el('span')];
    for (let h = 0; h < 24; h++) cells.push(el('span', h % 6 ? '' : String(h), { className: 'rc-hour' }));
    c.grid.forEach((row, d) => {
      cells.push(el('span', DAYS[d], { className: 'rc-day' }));
      row.forEach((n, h) => {
        const box = el('span', null, { className: 'hm-box' + (n ? ' l' + Math.min(4, Math.ceil(n / max * 4)) : '') });
        box.dataset.tip = '星期' + DAYS[d] + ' ' + h + ':00–' + (h + 1) + ':00　' + n + ' 次';
        cells.push(box);
      });
    });
    $('review-clock').replaceChildren(...cells);
    // 一百多個格子逐格唸沒有意義,當成一張圖給一句話
    $('review-clock').setAttribute('role', 'img');
    $('review-clock').setAttribute('aria-label', '聆聽時鐘，星期與小時。最常聽的時段：' + c.peak.label + '，' + c.peak.count + ' 次');
  }

  const setNote = (id, text) => { $(id).textContent = text || ''; $(id).hidden = !text; };

  // 開場:人格當大標題,AI 的開場文字接在下面
  function renderHero(review, s, v) {
    const pe = s.persona;
    $('review-kicker').textContent = pe ? (offset ? v.label : KICKER[period]) + '，你是' : '';
    $('review-persona').textContent = pe ? pe.label : '這段期間的聆聽';
    $('review-persona-desc').textContent = pe ? pe.desc : '';
    setNote('review-text', review.text);
    $('review-meta').textContent = [s.plays + ' 次播放', fmtMin(s.minutes || 0), s.songs + ' 首歌',
      ...(review.created_at ? ['文字寫於 ' + new Date(review.created_at).toLocaleDateString('zh-TW')] : []),
      ...(v.later ? ['之後又聽了 ' + v.later + ' 次'] : [])].join('・');
    receipt('rc-hero', [
      ...(pe ? ['聆聽人格由程式依規則判定：四個指標各有門檻，過門檻的取「值 ÷ 門檻」最大的那個；都沒過就是雜食型。',
        ...pe.metrics.map((m) => (m.hit ? '✔ ' : '・ ') + m.name + '：' + (m.value == null ? '—' : m.value) + '（門檻 ' + m.threshold + '）' + (m.note ? '。' + m.note : ''))] : []),
      ...(review.text ? ['段落文字是 AI 寫的，它拿到的是下面每一塊的統計與判定好的人格。規定只能用資料裡有的事、不准揣測你的心情或生活；歌手名由程式核對拼字。'] : []),
    ]);
  }

  function renderWhen(review, s) {
    setNote('review-when-note', review.whenNote);
    const c = s.clock;
    if (!c || !c.peak) {
      $('review-clock').removeAttribute('role');
      $('review-clock').removeAttribute('aria-label');
      empty($('review-clock'), '沒有資料');
    }
    else renderClock(c);
    const obs = s.obsessions || [];
    if (!obs.length) empty($('review-obs'), c ? '沒有哪首歌在同一天聽了 3 次以上' : '沒有資料');
    else $('review-obs').replaceChildren(...obs.map((o) => {
      const row = el('div');
      const who = el('span');
      who.append(songA(o), ' / ' + o.artist);
      row.append(el('b', o.count + ' 次'), who, el('small', o.date.slice(5).replace('-', '/')));
      return row;
    }));
    receipt('rc-when', c && c.peak ? [
      '聆聽時鐘：依每次播放的時間，星期 × 小時；顏色深淺是相對於最多的那一格。',
      '最常聽的時段：' + c.peak.label + '（' + c.peak.count + ' 次）。深夜（22:00–05:00）佔 ' + Math.round(c.nightShare * 100) + '%。',
      '執念曲：同一天播放 3 次以上，每首歌只留它聽最多的那一天。播放滿 30 秒才算一次。',
    ] : []);
  }

  // 字越大 = 比平常多越多倍 (14~34px,ratio 夾在 8 以內,不然一個 ×20 的字會把其他全壓扁)
  function renderWords(review, s) {
    setNote('review-words-note', review.wordsNote);
    const words = s.words;
    if (!words) { empty($('review-words'), '沒有資料'); receipt('rc-words', []); return; }
    if (!words.length) empty($('review-words'), '這段期間聽的歌還不夠多，看不出特別常出現的字');
    else $('review-words').replaceChildren(...words.map((w) => el('span', w.term, {
      lang: 'ja',
      title: '比平常多 ' + w.ratio + ' 倍・出自 ' + w.songs + ' 首歌，如 ' + w.titles.join('、'),
      style: 'font-size:' + Math.round(14 + (Math.min(w.ratio, 8) - 1.5) / 6.5 * 20) + 'px',
    })));
    receipt('rc-words', [
      '本期播過、有歌詞的歌依播放次數加權，跟整個歌詞庫比較；至少出現在 3 首不同的歌、比平常多 1.5 倍以上才列出。字越大，倍數越高。',
      '漢字後面接助詞、標點或行尾才算一個詞（避免動詞字幹）；程、様、事這類虛詞與中文歌不算。',
      ...words.map((w) => '「' + w.term + '」' + w.songs + ' 首歌、本期播放 ' + w.plays + ' 次、比平常 ×' + w.ratio + '・如 ' + w.titles.join('、')),
    ]);
  }

  function renderPoem(review) {
    const p = review.poem;
    $('review-poem-card').hidden = !p;
    if (!p) return;
    $('review-poem').replaceChildren(el('h5', p.title || '', { className: 'review-poem-title' }), ...p.lines.map((l) => {
      const row = el('p');
      row.append(el('span', l.text, { lang: 'ja' }));
      if (l.trans) row.append(el('small', l.trans + ' '));
      const from = el('small', '— ');
      from.append(songA(l));
      row.append(from);
      return row;
    }));
    receipt('rc-poem', [
      'AI 只拿到最常聽的幾首歌的句子編號清單，回傳的也只有編號；這 ' + p.lines.length + ' 句原文是程式依編號填回去的，所以它改不了、也編不出句子。',
      '不到 4 句就不顯示。標題是 AI 取的。',
    ]);
  }

  // 情緒:分析過的歌不到一半就整塊不出現 —— 那時圖上幾乎全是「未分析」的灰色,主色調與主題也只根據兩三首歌
  function renderEmotion(s) {
    const emo = s.emotions || {};
    const ok = (emo['未分析'] || 0) <= (s.plays || 0) / 2;
    $('review-emotion').hidden = !ok;
    if (chart) { chart.destroy(); chart = null; }
    if (!ok) return;
    const top = Object.entries(emo).filter(([k]) => k !== '未分析').sort((a, b) => b[1] - a[1])[0];
    $('review-top-emotion').textContent = top ? top[0] : '-';
    $('review-top-theme').textContent = (s.themes && s.themes[0] && s.themes[0].theme) || '-';
    $('review-chart').setAttribute('role', 'img');
    $('review-chart').setAttribute('aria-label', '每週各情緒的播放次數。合計：' + Object.entries(emo).sort((a, b) => b[1] - a[1]).map(([k, n]) => k + ' ' + n + ' 次').join('、'));
    const weeks = s.weeks || [];
    const names = [...new Set(weeks.flatMap((w) => Object.keys(w.emotions || {})))];
    chart = new Chart($('review-chart'), {
      type: 'bar',
      data: {
        labels: weeks.map((w) => String(w.weekStart).slice(5)),
        datasets: names.map((n) => ({ label: n, data: weeks.map((w) => (w.emotions || {})[n] || 0), backgroundColor: emotionColor(n) })),
      },
      options: {
        responsive: true, maintainAspectRatio: false,
        scales: { x: { stacked: true, grid: { display: false } }, y: { stacked: true, beginAtZero: true, ticks: { precision: 0 } } },
        plugins: { legend: { position: 'bottom', labels: { boxWidth: 10 } } },
      },
    });
  }

  // 按鈕與說明:產生中 / 可以寫 / 這段期間沒聽歌
  function paintControls() {
    const busy = pending.has(keyNow());
    const wrote = !!(view && view.review && view.review.text);
    const plays = (view && view.stats && view.stats.plays) || 0;
    const btn = $('review-btn');
    btn.disabled = busy || !plays;
    btn.textContent = busy ? '產生中…' : (wrote ? '請 AI 重寫' : '請 AI 寫回顧');
    $('review-cost').textContent = busy ? '約十幾秒' : '會用掉一次 AI 額度';
    $('review-label').textContent = view ? view.label : '';
    $('review-prev').disabled = !(view && view.hasPrev);
    $('review-next').disabled = !offset;
    root.querySelectorAll('[data-period]').forEach((x) => {
      x.classList.toggle('on', x.dataset.period === period);
      x.setAttribute('aria-pressed', x.dataset.period === period);
    });
  }

  function render(v) {
    view = v;
    const s = v.stats, review = v.review || {};
    closeReceipts();
    paintControls();
    $('review-body').style.display = s.plays ? '' : 'none';
    if (!s.plays) return showMsg(EMPTY);
    renderHero(review, s, v);
    renderWhen(review, s);
    renderWords(review, s);
    renderPoem(review);
    renderEmotion(s);
  }

  async function load() {
    const my = ++seq;
    const err = failed.get(keyNow());
    failed.delete(keyNow());
    showMsg(err, true);
    paintControls();
    $('review-body').style.opacity = '.4';   // 舊的留著,新的到了一次換上
    try {
      const r = await fetch('/api/review?period=' + period + '&offset=' + offset);
      const j = await r.json().catch(() => ({}));
      if (my !== seq) return;
      if (r.ok) render(j);
      else showMsg(j.message || '讀取失敗', true);
    } catch (e) { if (my === seq) showMsg('讀取失敗', true); }
    finally { if (my === seq) $('review-body').style.opacity = ''; }
  }
  window.loadReview = load;

  async function generate() {
    const key = keyNow();
    const body = JSON.stringify({ period, offset });
    pending.add(key);
    showMsg('');
    paintControls();
    let code = '';
    try {
      const r = await fetch('/api/review/generate', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body });
      const j = await r.json();
      if (!r.ok) { code = j.error; failed.set(key, j.message || '產生失敗'); }
    } catch (e) { failed.set(key, '產生失敗'); }
    pending.delete(key);
    if (key !== keyNow()) return;   // 人在看別的期間;切回來時 load() 會讀到結果或失敗訊息
    load();
    if (['no_key', 'no_model', 'bad_key'].includes(code)) window.openAiSettings();
  }

  $('review-periods').addEventListener('click', (e) => {
    const b = e.target.closest('[data-period]');
    if (!b) return;
    period = b.dataset.period;
    offset = 0;
    rememberView({ period });
    load();
  });
  $('review-prev').addEventListener('click', () => { offset++; load(); });
  $('review-next').addEventListener('click', () => { offset--; load(); });
  $('review-btn').addEventListener('click', generate);
})();
