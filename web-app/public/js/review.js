// 統計頁「AI 聆聽回顧」。AI 文字一律 textContent,不進 innerHTML。
(function () {
  const root = document.getElementById('review-section');
  if (!root) return;
  const { emotionColor } = window.ExploreRender;
  const $ = (id) => document.getElementById(id);
  const EMPTY = '這段期間沒有聆聽紀錄';
  let period = 'month';
  let chart = null;
  let seq = 0; // 慢回應回來時,期間已經換了就不畫

  function setBusy(on) { $('review-btn').disabled = on; }

  function showMsg(msg) {
    $('review-msg').textContent = msg || '';
    $('review-msg').style.display = msg ? '' : 'none';
  }

  function render(review) {
    const body = $('review-body');
    const btn = $('review-btn');
    const s = (review && review.stats) || {};
    // 0 次播放要排在「沒有文字」前面:server 對 0 播放回空字串、不打 Gemini
    if (review && review.stats && !s.plays) { body.style.display = 'none'; btn.textContent = '重新產生'; showMsg(EMPTY); return; }
    if (!review || !review.text) {
      body.style.display = 'none';
      btn.textContent = '產生回顧';
      return;
    }
    body.style.display = '';
    btn.textContent = '重新產生';
    $('review-text').textContent = review.text;
    $('review-meta').textContent = `根據 ${s.plays} 次播放、已分析 ${s.analyzedSongs} / ${s.songs} 首歌・產生於 ${new Date(review.created_at).toLocaleDateString('zh-TW')}`;

    const top = Object.entries(s.emotions || {}).filter(([k]) => k !== '未分析').sort((a, b) => b[1] - a[1])[0];
    $('review-top-emotion').textContent = top ? top[0] : '-';
    $('review-top-theme').textContent = (s.themes && s.themes[0] && s.themes[0].theme) || '-';
    $('review-new-artists').textContent = `${(s.newArtists || []).length} 位`;

    const weeks = s.weeks || [];
    const names = [...new Set(weeks.flatMap((w) => Object.keys(w.emotions || {})))];
    if (chart) chart.destroy();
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

  async function load() {
    const my = ++seq;
    showMsg('');
    render(null);
    try {
      const r = await fetch('/api/review?period=' + period);
      const j = await r.json().catch(() => ({}));
      if (my !== seq) return;
      if (!r.ok) { showMsg(j.message || '讀取失敗'); return; }
      render(j.review);
    } catch (e) { if (my === seq) showMsg('讀取失敗'); }
  }

  async function generate() {
    const my = ++seq;
    setBusy(true);
    showMsg('產生中…');
    try {
      const r = await fetch('/api/review/generate', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ period }) });
      const j = await r.json();
      if (my !== seq) return;
      if (!r.ok) { showMsg(j.message || '產生失敗'); return; }
      const rv = j.review;
      if (rv && rv.stats && !rv.stats.plays) { render(rv); return; }
      if (!rv || !rv.text) { showMsg('AI 沒有回傳內容，請再試一次'); return; }
      showMsg('');
      render(rv);
    } catch (e) { if (my === seq) showMsg('產生失敗'); }
    finally { setBusy(false); }
  }

  root.querySelectorAll('.review-seg [data-period]').forEach((b) => b.addEventListener('click', () => {
    root.querySelectorAll('.review-seg [data-period]').forEach((x) => x.classList.toggle('on', x === b));
    period = b.dataset.period;
    setBusy(false);
    load();
  }));
  $('review-btn').addEventListener('click', generate);
  load();
})();
