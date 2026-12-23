// 統計頁的「回顧」分頁:總表。全螢幕故事卡與兩邊共用的區塊在 review-story.js。
// 統計全是程式算的 (沒有 AI 也看得到),AI 只多寫三段文字與拼貼詩。
// AI 文字與歌名一律 textContent,不進 innerHTML。
// fmtMin / songHref / statsView / rememberView 在 stats.ejs
(function () {
  const root = document.getElementById('review-section');
  if (!root) return;
  const { emotionColor } = window.ExploreRender;
  const S = window.ReviewStory;
  const $ = (id) => document.getElementById(id);
  const EMPTY = '這段期間沒有聆聽紀錄';
  const PERIODS = ['month', 'quarter', 'year'];
  let period = PERIODS.includes(statsView.period) ? statsView.period : 'month';
  let offset = 0;          // 往前幾期,0 = 目前這期
  let chart = null;
  let seq = 0;             // 慢回應回來時,期間已經換了就不畫
  let view = null;         // 目前畫的那份 { review, stats, detail, label, hasPrev, later }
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

  // AI 文字一句一行;舊的長文也一樣
  const setNote = (id, text) => {
    $(id).replaceChildren(...S.sentences(text, view ? S.namesOf(view.detail) : []).map((x) => el('p', x)));
    $(id).hidden = !text;
  };
  const href = (o) => songHref(o.artist, o.title);

  function renderHero(s, v) {
    const { totals: t, prev: p } = v.detail;
    const cell = (name, k, fmt = S.num) => {
      const box = el('div');
      box.append(el('dt', name), el('dd', fmt(t[k])));
      if (p) box.lastChild.append(el('small', S.diffText(t[k], p[k], '', fmt)));
      return box;
    };
    $('review-totals').replaceChildren(cell('播放次數', 'plays'), cell('總時間', 'minutes', fmtMin), cell('歌曲', 'songs'), cell('歌手', 'artists'), cell('天數', 'days'));
    const pe = s.persona;
    const sub = $('review-persona');
    sub.replaceChildren(...(pe ? ['你是', el('b', pe.label), '：' + pe.desc + '。'] : []), ...(p ? ['多或少是跟 ' + v.detail.compareLabel + ' 比。'] : []));
    sub.hidden = !sub.textContent;
    const can = S.storyCards(v).length > 0;
    $('review-play').hidden = !can;
    $('review-few').hidden = can;
    $('review-few').textContent = '聽滿 ' + S.MIN_PLAYS + ' 次、' + S.MIN_SONGS + ' 首歌，就可以播放這期回顧';
    receipt('rc-hero', ['播放滿 30 秒才算一次。這期還沒過完時，只跟前一期同樣的天數比；前一期沒有完整的紀錄就不比。', ...S.personaRule(s)]);
  }

  function renderRanks(d) {
    $('review-artists').replaceChildren(S.rankList('artists', d, (a) => '/explore#/artist/' + encodeURIComponent(a.artist)));
    $('review-songs').replaceChildren(S.rankList('songs', d, href));
    const rule = '依播放次數排前 20 名，同次數同名次。' + (d.prev ? '▲▼ 是跟 ' + d.compareLabel + ' 比的名次，「新」是那時沒聽。' : '') + (d.months.length > 1 ? '小長條是各月的播放次數。' : '');
    receipt('rc-artists', [rule]);
    receipt('rc-songs', [rule, 'Live、feat. 等版本跟原曲算同一首。']);
  }

  function renderWhen(review, s) {
    setNote('review-when-note', review.whenNote);
    $('review-clock').replaceChildren(S.clock(s.clock));
    if (!s.obsessions.length) empty($('review-obs'), '沒有哪首歌在同一天聽了 3 次以上');
    else $('review-obs').replaceChildren(...s.obsessions.map((o) => {
      const row = el('div');
      const who = el('span');
      who.append(songA(o), ' / ' + o.artist);
      row.append(el('b', o.count + ' 次'), who, el('small', S.fmtDay(o.date)));
      return row;
    }));
    receipt('rc-when', [
      '依每次播放的時間，星期 × 小時；顏色深淺是相對於最多的那一格。',
      '最常聽的時段：' + s.clock.peak.label + '（' + s.clock.peak.count + ' 次）。深夜（22:00–05:00）佔 ' + Math.round(s.clock.nightShare * 100) + '%。',
      '同一天播放 3 次以上才列出，每首歌只留聽最多的那一天。',
    ]);
  }

  function renderWords(review, s, d) {
    setNote('review-words-note', review.wordsNote);
    if (!d.wordLines.length) empty($('review-words'), '這段期間聽的歌還不夠多，看不出特別常出現的字');
    else $('review-words').replaceChildren(S.wordRows(d, href));
    receipt('rc-words', [
      '本期播過、有歌詞的歌依播放次數加權，跟整個歌詞庫比較；至少出現在 3 首不同的歌、比平常多 1.5 倍以上才列出。',
      '漢字後面接助詞、標點或行尾才算一個詞（避免動詞字幹）；程、様、事這類虛詞與中文歌不算。',
      ...s.words.map((w) => '「' + w.term + '」' + w.songs + ' 首歌、本期播放 ' + w.plays + ' 次、比平常 ×' + w.ratio + '・如 ' + w.titles.join('、')),
    ]);
  }

  function renderFresh(d) {
    $('review-fresh-card').hidden = !d.fresh.length;
    if (!d.fresh.length) return;
    $('review-fresh').replaceChildren(S.freshRows(d, href));
    receipt('rc-fresh', ['在 Kanaric 的紀錄裡，第一次播放落在這段期間的歌手，佔這期播放的 ' + S.freshShare(d) + '%。之前在別處聽過的，這裡不會知道。']);
  }

  function renderAi(review, later) {
    $('review-ai-card').hidden = !review.text;
    if (!review.text) return;
    setNote('review-text', review.text);
    $('review-poem').replaceChildren(...(review.poem ? [S.poem(review.poem)] : []));
    receipt('rc-ai', [
      '寫於 ' + new Date(review.created_at).toLocaleDateString('zh-TW') + (later ? '，之後又聽了 ' + later + ' 次，所以文字裡的數字可能跟現在不同。' : '。'),
      '文字是 AI 依這一頁的統計寫的，規定只能用資料裡有的事、不准揣測你的心情或生活。',
      ...(review.poem ? ['拼貼詩：AI 只挑句子的編號，原文由程式填回去，所以它改不了、也編不出句子。'] : []),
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
    const mine = () => view === v;
    renderHero(s, v);
    renderRanks(v.detail);
    renderWhen(review, s);
    renderWords(review, s, v.detail);
    renderFresh(v.detail);
    renderAi(review, v.later);
    renderEmotion(s);
    S.paintAccent(v.detail, [root], mine);
    if (S.storyCards(v).length) S.prefetch(v.detail);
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
  $('review-play').addEventListener('click', (e) => { e.currentTarget.focus(); S.open(view, root); });   // 關掉後焦點回到這顆
})();
