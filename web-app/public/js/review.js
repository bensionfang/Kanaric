// 統計頁的「回顧」分頁:只有播放入口。內容一律等播放才看得到,看過了也一樣 ——
// 這裡直接列出來等於先破梗 (類型、第一名、封面、用封面取的顏色都算)。故事卡在 review-story.js。
// statsView / rememberView 在 stats.ejs
(function () {
  const root = document.getElementById('review-section');
  if (!root) return;
  const S = window.ReviewStory;
  const $ = (id) => document.getElementById(id);
  const PERIODS = ['month', 'quarter', 'year'];
  let period = PERIODS.includes(statsView.period) ? statsView.period : 'month';
  let offset = 0;          // 往前幾期,0 = 目前這期
  let seq = 0;             // 慢回應回來時,期間已經換了就不用
  let view = null;         // 這一期的 { review, stats, detail, label, hasPrev, later };null = 還沒讀到
  const pending = new Set(); // 正在產生的期間:切走再切回來,按鈕仍然是「產生中」
  const failed = new Map();  // 產生失敗的訊息,人切走了也留著給那一期
  const keyNow = () => period + ':' + offset;

  function showMsg(msg) {
    $('review-msg').textContent = msg || '';
    $('review-msg').hidden = !msg;
  }

  function paint() {
    const busy = pending.has(keyNow());
    const wrote = !!(view && view.review && view.review.text);
    const can = !!view && S.storyCards(view).length > 0;
    $('review-label').textContent = view ? view.label : '讀取中…';
    $('review-play').disabled = !can;
    $('review-few').textContent = !view || can ? '' : !view.stats.plays ? '這段期間沒有聆聽紀錄'
      : '聽滿 ' + S.MIN_PLAYS + ' 次、' + S.MIN_SONGS + ' 首歌，就可以播放';
    $('review-ai').hidden = !can;
    $('review-btn').disabled = busy;
    $('review-btn').textContent = busy ? '產生中…' : (wrote ? '請 AI 重寫' : '請 AI 加寫一段');
    $('review-cost').textContent = busy ? '約十幾秒'
      : wrote ? 'AI 寫的文字放在回顧後半' + (view.later ? '，寫完之後你又聽了 ' + view.later + ' 次' : '')
      : '不寫也能播放。會用掉一次 AI 額度';
    $('review-prev').disabled = !(view && view.hasPrev);
    $('review-next').disabled = !offset;
    root.querySelectorAll('[data-period]').forEach((x) => {
      x.classList.toggle('on', x.dataset.period === period);
      x.setAttribute('aria-pressed', x.dataset.period === period);
    });
  }

  async function load() {
    const my = ++seq, key = keyNow();
    showMsg(failed.get(key));
    failed.delete(key);
    view = null;
    paint();
    try {
      const r = await fetch('/api/review?period=' + period + '&offset=' + offset);
      const j = await r.json().catch(() => ({}));
      if (my !== seq) return;
      if (!r.ok) throw new Error(j.message);
      view = j;
    } catch (e) {
      if (my !== seq) return;
      showMsg(e.message && !(e instanceof TypeError) ? e.message : '讀取失敗');
      $('review-label').textContent = '—';
      return;
    }
    paint();
    if (!S.storyCards(view).length) return;
    // 封面與顏色先準備好,按下播放就不用等。顏色只寫在變數裡,這一頁不會用到
    S.paintAccent(view.detail, [root], () => my === seq);
    S.prefetch(view.detail);
  }
  window.loadReview = load;

  async function generate() {
    const key = keyNow();
    const body = JSON.stringify({ period, offset });
    pending.add(key);
    showMsg('');
    paint();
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
