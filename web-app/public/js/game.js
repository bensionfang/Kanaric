// 猜歌小遊戲 (邊聽邊猜)。
// 題目就是「現在正在播的那首歌」—— 這一頁負責藏答案、出選項、計分,切歌走既有的
// /api/media-control (登入 Spotify 的全曲目玩法則直接點播)。遊戲狀態全在這裡,
// server 不記錄局面 (只記每題結果與整局成績)。
//
// **一局是一台狀態機** (S.phase),換歌通知 (WebSocket) 與計時器都只推 step() 一個入口:
//   wait    已經送出切歌,等播放器換到下一首
//   loading 換好了,正在抓選項、把播放位置對到起點
//   ask     作答中
//   reveal  揭曉中
// await 之後一律要確認「還是同一局、同一題」(S.running / S.answer !== mine) 才能往下做,
// 不然按了結束之後舊的那題會自己活過來 (碼表繼續跑、繼續送 seek)。
//
// 這支排在 footer 之後載入:要用 common.js 的 onMediaMessage / sendMediaSocket / confirmDialog。
(function () {
  const $ = (id) => document.getElementById(id);
  const el = {
    setup: $('game-setup'), play: $('game-play'), over: $('game-over'),
    modes: $('game-modes'), start: $('game-start'), again: $('game-again'),
    progress: $('game-progress'), score: $('game-score'), lives: $('game-lives'), timer: $('game-timer'),
    streak: $('game-streak'), offline: $('game-offline'), live: $('game-live'),
    stage: $('game-stage'), options: $('game-options'), reveal: $('game-reveal'),
    paused: $('game-paused'), resume: $('game-resume'),
    log: $('game-log'), track: $('game-track'), trackFill: $('game-track-fill'),
    trackPos: $('game-track-pos'), trackDur: $('game-track-dur'),
    skip: $('game-skip'), quit: $('game-quit'),
    resultScore: $('game-result-score'), resultLine: $('game-result-line'), best: $('game-result-best'),
    wrong: $('game-wrong'), missing: $('game-missing'),
    remode: $('game-remode'), starts: $('game-starts'), guide: $('game-guide'),
    now: $('game-now'), direct: $('game-direct'),
    artName: $('game-artist-name'), artLoad: $('game-artist-load'),
    artStatus: $('game-artist-status'), artClear: $('game-artist-clear'),
    artPick: $('game-artist-pick'), artCard: $('game-artist-card'), artImg: $('game-artist-img'),
    artTitle: $('game-artist-title'), artCount: $('game-artist-count'),
    artRecent: $('game-artist-recent'), artOther: $('game-artist-other'), artCands: $('game-artist-cands'),
  };

  const TOTAL = 10;              // 「10 題一局」的題數
  const LIVES = 3;               // 「三條命」的命數
  const REVEAL_MS = 3000;        // 揭曉後自動切下一題
  const FULL_SKIP_LIMIT = 25;    // 連續跳過幾首就問要不要繼續 (清單沒涵蓋全曲目時會一直跳)
  const REPEAT_SKIP_LIMIT = 8;   // 其他玩法:連續跳過幾首考過的,就當清單已經輪完一圈、允許重複
  const SWITCH_TIMEOUT_MS = 8000;// 送出切歌後多久沒換,就當作沒切成
  const RESUME_WINDOW_MS = 6000; // 切完歌之後的這段時間內播放器停下來,就補一次 play
  const CUE_MAX_MS = 3000;       // 等播放位置就定位的上限,到了就直接開始計時
  const LOOP_MARGIN_SEC = 5;
  const MIN_TAIL_SEC = 20;       // 隨機起點至少要留這麼多秒,繞的那一圈才夠聽
  // 計分公式在 game-score.js (答對 = 基本 1 + 速度 + 連勝;答錯 −1;跳過 0)

  const PREFS_KEY = 'kanaric.game.prefs';   // 玩法、起點、玩過沒 (說明要不要預設展開)
  const RECENT_KEY = 'kanaric.game.artists';
  const RECENT_MAX = 3;
  const readJson = (key, fallback) => {
    try { return JSON.parse(localStorage.getItem(key)) || fallback; } catch (e) { return fallback; }
  };
  const writeJson = (key, v) => { try { localStorage.setItem(key, JSON.stringify(v)); } catch (e) {} };

  const prefs = { mode: '10', start: 'intro', played: false, ...readJson(PREFS_KEY, {}) };
  const savePrefs = () => writeJson(PREFS_KEY, prefs);

  let poolTracks = [];        // 指定歌手的曲目:干擾選項的來源,也是「是不是這位歌手的歌」的依據
  let artistNames = [];       // 這位歌手的已知寫法 (正規名 + 使用者打的字,例如 ヨルシカ / Yorushika)
  let last = { ...(window.__initialMedia || {}) };   // 最後一次看到的播放狀態
  let shuffleOn = false;      // 播放器現在的隨機播放狀態 (shuffle 是 toggle,要先知道現況)
  let track = { at: 0, base: 0, dur: 0, playing: false };
  let S = { running: false, phase: 'over', log: [] };

  const newGame = () => ({
    running: true, phase: 'wait', q: 0, score: 0, lives: LIVES, streak: 0, best: 0, log: [],
    answer: null,        // 這一題 {artist, title, label, key};換題就換一個物件,非同步靠它認人
    songId: '',          // 這一題 (或切歌前) 播的那首,見 songId()
    changedAt: 0, waitFrom: 0, retries: 0, fails: 0, skips: 0,
    asked: new Set(), notOnSpotify: new Set(),
    askedAt: 0, pausedAt: 0, startPos: 0, loopGuard: 0, resumeUntil: 0,
    tickId: setInterval(tick, 100), revealId: null, revealAt: 0, next: null,
    direct: canPlayDirect(), target: null, started: false, turnedOnShuffle: false, dialog: false,
  });

  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  function escapeHtml(text) {
    return String(text == null ? '' : text).replace(/[&<>"']/g, (m) => (
      { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#039;' }[m]
    ));
  }
  // 整頁是 zh-TW,日文歌名不標 lang 的話缺的字會換字型,同一排選項粗細不一。
  // 看整份曲目池而不是逐首看有沒有假名:「盗作」沒有假名,但它也是日文
  const titleHtml = (t, cls) => `<span class="${cls}"${
    poolTracks.some((x) => /[\u3040-\u30ff]/.test(x.title)) ? ' lang="ja"' : ''}>${escapeHtml(t)}</span>`;
  // 「換歌了沒」比的是**還原前**的歌名:還原後的名字會中途變 (iTunes 還原、失敗後的重試),
  // 拿它比會把同一首歌當成換了一首。resolving 時 original_title 還是上一首的,不能看
  const songId = (m) => ((m.resolving || !m.artist) ? m.title : (m.original_title || m.title)) || '';
  // 分數是小數 (速度分吃實際秒數),但整數就別多印一個 .0
  const fmtPts = (n) => (Number.isInteger(n) ? String(n) : n.toFixed(1));
  // 有正負號的版本:負數自己帶著 -,只有正數要補 +
  const fmtDelta = (n) => (n > 0 ? '+' : '') + fmtPts(n);
  const fmtSec = (ms) => (Math.max(0, ms) / 1000).toFixed(1);
  const post = (url, body, signal) => fetch(url, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body), signal,
  });

  // ── 播放器指令 ──
  // **一定要排隊**:server 每個指令各開一個 python,不等前一個做完的話誰先到不一定 ——
  // 剛切題就按結束,pause 可能比 next 早到,音樂就停不下來。逾時是免得一個卡死整條
  let queue = Promise.resolve();
  const enqueue = (fn) => (queue = queue.then(fn));
  const sendNow = async (url, body) => {
    try { return (await post(url, body, AbortSignal.timeout(5000))).ok; } catch (e) { return false; }
  };
  const send = (url, body) => enqueue(() => sendNow(url, body));
  const control = (action) => send('/api/media-control', { action, wait: true });
  const seek = (position) => send('/api/seek', { position, wait: true });

  // ── 播放狀態 ──
  // 走每頁共用的那條連線,不自己開。「遊戲進行中」旗標綁在它上面:關頁/重整就自動解除,
  // server 不必做逾時 (見 server.js isGameActive);sticky = 重連後自動重送
  window.onMediaMessage((msg) => {
    if (msg.type === 'init' || msg.type === 'media_state') onMediaState(msg.state || {});
  });
  const sendActive = (active) => window.sendMediaSocket({ type: 'game_active', active }, 'game');
  window.addEventListener('kanaric-media-socket-close', () => el.offline.classList.remove('hidden'));
  window.addEventListener('kanaric-media-socket-open', () => el.offline.classList.add('hidden'));

  function onMediaState(m) {
    last = m;
    if (typeof m.shuffle === 'boolean') shuffleOn = m.shuffle;
    // 進度條的基準點。廣播一秒才來一次,所以畫的時候要自己內插
    if (typeof m.position === 'number') {
      track = { at: Date.now(), base: m.position, dur: Number(m.duration) || 0, playing: !!m.is_playing };
    }
    if (S.running) step(); else paintNow();
  }

  const trackPos = () => {
    const pos = track.base + (track.playing ? (Date.now() - track.at) / 1000 : 0);
    return Math.max(0, track.dur ? Math.min(track.dur, pos) : pos);
  };

  // ── 主流程 ──
  function step() {
    const m = last;
    if (!S.running || S.dialog) return;
    const id = songId(m);

    if (S.phase === 'loading' || S.phase === 'ask') {
      // 題目就是正在播的那首,歌被換掉 (播完了、使用者在播放器切歌) 這題就不算:
      // 不扣命、不斷連勝,直接拿現在這首重新出題
      if (id && id !== S.songId) return voidQuestion();
      if (!id) return;
      if (!m.is_playing) {
        if (!keepPlaying() && S.phase === 'ask') setPaused(true);
      } else if (S.phase === 'ask') setPaused(false);
      return;
    }
    if (S.phase !== 'wait') return;

    if (!id) return setWait('播放器沒有在播放，開起來放歌就會繼續', 'fa-volume-xmark');
    if (!m.is_playing && id !== S.songId) keepPlaying();   // 切到了但沒在播 (廣告也算,不播完就卡住)
    // resolving = 歌名還沒定案 (日文原名還原中)。不等它的話答案會在作答途中被換掉
    if (m.resolving) return;
    if (isAd(m)) {
      S.waitFrom = Date.now();
      return setWait('廣告播放中，播完就繼續', 'fa-bullhorn');
    }
    if (id === S.songId) {
      const waited = Date.now() - S.waitFrom;
      if (waited < SWITCH_TIMEOUT_MS) return;
      // 清單只有一首時 next 會切回同一首:位置有歸零就是真的切了。沒歸零 = 播放器沒理我們,
      // 不可以拿它出題 —— 開局前播放列就寫著它的歌名
      if (trackPos() > waited / 1000 + 2) return retrySwitch();
      if (!S.direct) S.asked.clear();
    }

    if (S.direct) {
      // 點播的那首不必再驗歌手或考過沒,但要確定真的換到它了 (換歌第一刻的長度可能還是上一首的)
      const t = S.target;
      if (!t) return;
      const right = titleKey(t) === titleKey(m) || titleKey(t) === titleKey({ title: m.original_title })
        || (t.ms && Math.abs(track.dur - t.ms / 1000) <= 2);
      if (!right) {
        return Date.now() - S.waitFrom > SWITCH_TIMEOUT_MS ? retrySwitch() : undefined;
      }
      return askQuestion(m, t);
    }

    const hit = findInPool(m, poolTracks);
    if (!isArtistSong(m, poolTracks, artistNames)) return skipSong(`不是 ${artistNames[0]} 的歌，跳過`);
    if (S.asked.has(titleKey(hit || m))) {
      if (prefs.mode !== 'full' && S.skips >= REPEAT_SKIP_LIMIT) S.asked.clear();
      else return skipSong('考過的歌，跳過');
    }
    S.skips = 0;
    askQuestion(m, hit);
  }

  // 我們剛切完歌,播放器有時會自己停下來 (或本來就是暫停的)。**補完立刻關窗、窗外一律不補** ——
  // 使用者自己按暫停時不能跟他搶
  function keepPlaying() {
    if (Date.now() >= S.resumeUntil) return false;
    S.resumeUntil = 0;
    control('play');
    return true;
  }

  function setWait(text, icon = 'fa-forward') {
    if (el.options.dataset.wait === text) return;   // 每秒會重問好幾次,沒變就不重畫
    el.options.dataset.wait = text;
    el.options.innerHTML = `<div class="game-waiting"><i class="fa-solid ${icon}"></i> ${escapeHtml(text)}</div>`;
  }

  function enterWait(text = '切歌中…') {
    S.phase = 'wait';
    S.answer = null;
    S.pausedAt = 0;
    S.waitFrom = Date.now();
    // 記「現在正在播的那首」而不是上一題:揭曉那幾秒裡播放器可能已經自己換過歌,
    // 記上一題的話那首會被當成新題目,接著 next 生效又被判定換歌,一路連鎖下去
    S.songId = songId(last);
    el.reveal.classList.add('hidden');
    el.paused.classList.add('hidden');
    el.stage.classList.remove('revealed');
    setWait(text);
    updateHud();
  }

  // 切到下一首 (或點播下一首還沒考過的)
  async function switchSong() {
    const g = S;
    const turn = g.turn = {};
    g.resumeUntil = 0;
    g.target = null;
    const alive = () => S === g && g.running && g.turn === turn && g.phase === 'wait';
    if (g.direct) {
      const ok = await playUnasked(alive);
      if (ok === 'done' && alive()) return endGame();
      if (ok !== true) return;            // 沒點成:逾時後 retrySwitch 會再試
    } else await control('next');
    if (S !== g || g.turn !== turn) return;
    // 換歌通知常常比指令的回覆先到、這時已經在出題了,保護窗照樣要開
    g.resumeUntil = Date.now() + RESUME_WINDOW_MS;
    if (g.phase === 'wait') g.waitFrom = Date.now();
  }

  function retrySwitch() {
    if (S.retries >= 2) return setWait('播放器沒有切歌，請在播放器手動換一首', 'fa-triangle-exclamation');
    S.retries++;
    S.waitFrom = Date.now();
    switchSong();
  }

  async function skipSong(why) {
    const g = S;
    if (++g.skips > FULL_SKIP_LIMIT) {
      g.dialog = true;
      const go = await confirmDialog(
        `連續跳過 ${FULL_SKIP_LIMIT} 首了。播放清單裡可能沒有其他沒考過的 ${artistNames[0]} 的歌。`,
        { okText: '再找找看', cancelText: '結算' });
      if (S !== g || !g.running) return;
      g.dialog = false;
      if (!go) return endGame();
      g.skips = 1;
    }
    g.retries = 0;
    enterWait(`${why}（第 ${g.skips} 首）`);
    switchSong();
  }

  // 歌在載入或作答途中被換掉。題號不動、考過的紀錄收回
  function voidQuestion() {
    if (S.phase === 'ask') showToast('歌被換掉了，這題不算', 'fa-solid fa-circle-info', 3000);
    S.asked.delete(S.answer.key);
    const old = S.songId;
    enterWait();
    if (S.direct) return switchSong();
    S.songId = old;       // 現在這首就是新題目
    step();
  }

  async function askQuestion(m, hit) {
    const g = S;
    const label = hit ? hit.title : m.title;
    const mine = g.answer = { artist: m.artist, title: m.title, label, key: titleKey({ title: label }) };
    g.phase = 'loading';
    g.retries = 0;
    g.songId = songId(m);
    const since = Date.now();
    // 出過就算考過 (答錯也算),不然答錯的歌會一直回來,永遠跑不完全曲目
    g.asked.add(mine.key);
    const stale = () => S !== g || !g.running || g.answer !== mine;

    let d;
    try {
      // original_title 一起送:還原前後可能是不同的寫法,不排掉答案會以兩種寫法同時出現
      d = await (await post('/api/game/options', {
        title: m.title, artist: m.artist, label, original_title: m.original_title || '',
        pool: poolTracks.map((t) => ({ artist: t.artist, title: t.title, asked: g.asked.has(titleKey(t)) })),
      })).json();
    } catch (e) { d = {}; }
    if (stale()) return;

    if (!d.options) {
      if (d.error === 'not_enough' || ++g.fails >= 3) {
        showToast(d.error === 'not_enough' ? '這位歌手的曲目太少，湊不出選項' : '一直拿不到選項，先結算',
          'fa-solid fa-triangle-exclamation', 4000);
        return endGame();
      }
      g.asked.delete(mine.key);
      return nextQuestion();
    }
    g.fails = 0;

    await cue(since, stale);
    if (stale()) return;

    delete el.options.dataset.wait;
    const refocus = document.activeElement === document.body || el.options.contains(document.activeElement);
    el.options.innerHTML = d.options.map((o, i) => `
      <button class="game-option">
        <kbd class="game-option-key">${i + 1}</kbd>
        ${titleHtml(o.label, 'game-option-title')}
      </button>`).join('');
    g.options = d.options;
    // 按鈕整批換掉,焦點會掉回頁面最上面。**不要 focus 第一個選項** —— 空白鍵是「跳過」,
    // 焦點在選項上就變成選了它
    if (refocus) el.options.focus({ preventScroll: true });

    g.phase = 'ask';
    g.askedAt = Date.now();
    updateHud();
    step();
  }

  // 把播放位置對到這題的起點,聲音就定位了才開始計時。
  // 前奏 = 回到 0 秒;隨機時間 = 10%~95% 之間。沒有時長 (瀏覽器來源) 就不動,亂 seek 只會跳到歌尾
  async function cue(since, stale) {
    // 換歌第一刻的長度常常還是上一首的,拿它算隨機起點會跳過歌尾
    await sleep(Math.max(0, 400 - (Date.now() - since)));
    if (stale()) return;
    const random = prefs.start === 'random' && track.dur > 30;
    // **要留下 MIN_TAIL_SEC 的尾巴**:繞的那一圈比 LOOP_MARGIN_SEC 還短的話,一跳回去就又
    // 判定「快播完」,變成在最後幾秒之間來回彈
    S.startPos = random
      ? Math.max(0, Math.min(Math.round(track.dur * (0.1 + Math.random() * 0.85)), Math.round(track.dur) - MIN_TAIL_SEC))
      : 0;
    S.loopGuard = 0;
    const needSeek = random || (trackPos() > 3 && track.dur > 0);
    if (needSeek) {
      S.resumeUntil = Date.now() + RESUME_WINDOW_MS;
      await seek(S.startPos);
    }
    const until = Date.now() + CUE_MAX_MS;
    while (!stale() && Date.now() < until
      && !(track.playing && (!needSeek || Math.abs(trackPos() - S.startPos) < 3))) await sleep(100);
  }

  // 播放器停了就停碼表。使用者可能是自己按的,所以不自動續播,只給一顆鈕 ——
  // 播放列在遊戲中是收起來的,沒有這顆就只能切去播放器
  function setPaused(on) {
    if (on === !!S.pausedAt) return;
    if (on) S.pausedAt = Date.now();
    else { S.askedAt += Date.now() - S.pausedAt; S.pausedAt = 0; }
    el.paused.classList.toggle('hidden', !on);
  }
  const elapsed = () => (S.pausedAt || Date.now()) - S.askedAt;

  function answer(i) {
    if (S.phase !== 'ask') return;
    const ms = elapsed();
    S.phase = 'reveal';
    S.pausedAt = 0;
    el.paused.classList.add('hidden');
    const skipped = i === null;      // 倒扣只掛在真的選錯上 (見 game-score.js)
    const correct = !skipped && S.options[i].answer;
    S.streak = correct ? S.streak + 1 : 0;
    S.best = Math.max(S.best, S.streak);
    const sc = correct ? scoreFor(ms, S.streak) : null;
    const gained = gainFor({ correct, skipped, elapsedMs: ms, streak: S.streak });
    // 累加也要收一次小數 —— 不收的話 0.1 + 0.2 那種浮點誤差會一路長出 17.400000000000002
    S.score = round1(S.score + gained);
    if (!correct) S.lives--;

    el.timer.textContent = `${fmtSec(ms)} 秒`;
    el.options.querySelectorAll('.game-option').forEach((b, n) => {
      b.disabled = true;
      const mark = S.options[n].answer ? ['is-answer', 'fa-check'] : (n === i ? ['is-wrong', 'fa-xmark'] : null);
      if (!mark) return;
      b.classList.add(mark[0]);
      b.insertAdjacentHTML('beforeend', `<i class="fa-solid ${mark[1]}" aria-hidden="true"></i>`);
    });
    el.stage.classList.add('revealed');
    const verdict = correct ? `答對 +${fmtPts(gained)}` : (skipped ? '跳過' : `答錯 ${fmtDelta(gained)}`);
    el.reveal.innerHTML = `
      <div class="game-reveal-mark ${correct ? 'ok' : (skipped ? 'skip' : 'no')}">
        <i class="fa-solid ${correct ? 'fa-circle-check' : (skipped ? 'fa-forward' : 'fa-circle-xmark')}"></i>
        ${verdict}
      </div>
      ${sc ? `<div class="game-reveal-breakdown">基本 +1${
        sc.speed ? ` ・ ${fmtSec(ms)} 秒 +${fmtPts(sc.speed)}` : ''}${
        sc.streak ? ` ・ 連勝 ${S.streak} +${sc.streak}` : ''}</div>` : ''}
      <div class="game-reveal-song">${titleHtml(S.answer.label, '')}<small>${escapeHtml(S.answer.artist)}</small></div>`;
    el.reveal.classList.remove('hidden');
    el.live.textContent = `${verdict}，答案是 ${S.answer.label}`;
    S.log.push({
      correct, skipped, ms, gained, title: S.answer.label, artist: S.answer.artist, key: S.answer.key,
      chosen: skipped ? '' : S.options[i].label,
    });
    S.q++;
    renderLog();
    updateHud();

    post('/api/game/result', {
      artist: S.answer.artist, title: S.answer.title, correct, skipped, answer_ms: ms, mode: prefs.mode,
    }).catch(() => {});

    const done = (prefs.mode === '10' && S.q >= TOTAL) || (prefs.mode === 'lives' && S.lives <= 0)
      || (prefs.mode === 'full' && !remainingTracks().length);
    S.next = done ? () => endGame(true) : nextQuestion;
    S.revealAt = Date.now();
    S.revealId = setTimeout(S.next, REVEAL_MS);
  }

  // 「跳過」在揭曉時變成「下一題」。頭 0.3 秒不收:連按兩下空白鍵會把答案直接按掉
  function skipOrNext() {
    if (S.phase === 'ask') return answer(null);
    if (S.phase !== 'reveal' || Date.now() - S.revealAt < 300) return;
    clearTimeout(S.revealId);
    S.next();
  }

  function nextQuestion() {
    clearTimeout(S.revealId);
    enterWait();
    switchSong();
  }

  // ── 全曲目玩法 ──
  // 分母只算歌手本人的曲目:標了 `extra` 的是 search 補回來的連動曲,**只當干擾選項** ——
  // 那批沒有 lookup 乾淨 (客串、合輯漏網),算進來覆蓋率永遠差幾首。
  // **比對的是 iTunes 的曲目清單而不是使用者的播放清單** —— 兩邊本來就對不齊,100% 常常到不了。
  // 所以結算一定要把「沒考到的」列出來,而且隨時可以按結束收攤
  const mainTracks = () => poolTracks.filter((t) => !t.extra);
  const remainingTracks = () => mainTracks().filter((t) => !S.asked.has(titleKey(t)));

  // ── Spotify 點播 (登入後的全曲目) ──
  // 用使用者的播放清單只能「播到什麼考什麼」;登入後可以指定,全曲目才真的跑得完。
  // 代價是蓋掉他原本的播放佇列 (開始畫面有寫)
  const spotify = () => window.KanaricSpotify;
  const canPlayDirect = () => prefs.mode === 'full' && !!spotify() && spotify().status().loggedIn
    && /spotify/i.test(last.source || '');

  /** 點播一首還沒考過的。true = 送出了、false = 沒點成、'done' = 剩下的 Spotify 都沒有 */
  async function playUnasked(alive) {
    const g = S;
    try {
      for (;;) {
        const left = remainingTracks().filter((t) => !g.notOnSpotify.has(titleKey(t)));
        if (!left.length) return 'done';
        // 避開正在播的那首:點了它歌名不會變,等不到換歌通知
        const others = left.filter((t) => t !== findInPool(last, left));
        const pick = others.length ? others : left;
        const t = pick[Math.floor(Math.random() * pick.length)];
        const q = `${baseTitle(t.title)} ${artistNames[0]}`;
        const d = await spotify().get('/search?' + new URLSearchParams({ q, type: 'track', limit: '10' }));
        if (!alive()) return false;
        const hit = pickSpotifyTrack(d.tracks && d.tracks.items, t, artistNames);
        if (!hit) { g.notOnSpotify.add(titleKey(t)); continue; }
        g.target = { ...t, ms: hit.duration_ms || t.ms };
        await spotify().play('', hit.uri);
        g.started = true;
        return true;
      }
    } catch (e) {
      if (!alive()) return false;
      showToast(e.message, 'fa-solid fa-triangle-exclamation', 4000);
      // 一首都還沒點成 (不是 Premium、沒有裝置) 就退回一般玩法;點過之後他的佇列已經被換掉,
      // 退回去按下一首只會播到 Spotify 推薦的別人的歌
      if (!g.started) {
        g.direct = false;
        await ensureShuffle(g);
        if (alive()) switchSong();
      }
      return false;
    }
  }

  // ── 計分板 ──
  function updateHud() {
    if (prefs.mode === 'full') {
      const total = mainTracks().length;
      el.progress.textContent = `${total - remainingTracks().length} / ${total} 首`;
    } else {
      const n = S.phase === 'reveal' ? S.q : S.q + 1;
      el.progress.textContent = prefs.mode === '10' ? `第 ${Math.min(n, TOTAL)} 題 / ${TOTAL}` : `第 ${n} 題`;
    }
    el.score.textContent = `${fmtPts(S.score)} 分`;
    const lives = Math.max(0, S.lives);
    el.lives.classList.toggle('hidden', prefs.mode !== 'lives');
    el.lives.innerHTML = '<i class="fa-solid fa-heart"></i>'.repeat(lives)
      + '<i class="fa-regular fa-heart"></i>'.repeat(LIVES - lives);
    el.lives.setAttribute('aria-label', `剩 ${lives} 條命`);
    // 連勝只在真的連起來 (2 題以上) 時才出現,平常不佔位置
    el.streak.classList.toggle('hidden', S.streak < 2);
    el.streak.innerHTML = `<i class="fa-solid fa-fire"></i> ${S.streak} 連勝`;
    const reveal = S.phase === 'reveal';
    el.skip.disabled = !reveal && S.phase !== 'ask';
    el.skip.innerHTML = `<i class="fa-solid fa-forward"></i> ${reveal ? '下一題' : '跳過'}`;
    if (S.phase === 'wait' || S.phase === 'loading') el.timer.textContent = '0.0 秒';
  }

  function tick() {
    if (!S.running) return;
    paintTrack();
    if (S.phase === 'ask' && !S.pausedAt) {
      el.timer.textContent = `${fmtSec(elapsed())} 秒`;
      keepQuestionPlaying();
    }
    step();   // 廣播可能停住 (播放器當掉、斷線),切歌逾時要靠自己的鐘
  }

  // 題目就是「正在播的那首」,所以作答中不能讓它播完 —— 播完播放器會自己跳下一首。
  // 快到尾巴就跳回這題的起點,讓它一直繞。seek 之後 track.base 要等下一則廣播才更新,
  // 期間會一直判定成「快播完」—— 沒有 loopGuard 就是每 100ms 送一次 seek
  function keepQuestionPlaying() {
    if (!track.dur || !track.playing) return;
    if (trackPos() < track.dur - LOOP_MARGIN_SEC || Date.now() < S.loopGuard) return;
    S.loopGuard = Date.now() + 5000;
    S.resumeUntil = Date.now() + RESUME_WINDOW_MS;
    seek(S.startPos);
  }

  // ── 播放進度條 ──
  // 歌名藏起來了,但「這首有多長、播到哪」不會洩答案。沒有時長 (瀏覽器來源) 就整條收起來
  const fmtClock = (sec) => `${Math.floor(sec / 60)}:${String(Math.floor(sec % 60)).padStart(2, '0')}`;
  function paintTrack() {
    el.track.classList.toggle('hidden', !track.dur);
    if (!track.dur) return;
    const pos = trackPos();
    el.trackFill.style.width = `${(pos / track.dur) * 100}%`;
    el.trackPos.textContent = fmtClock(pos);
    el.trackDur.textContent = fmtClock(track.dur);
  }

  // ── 本局戰績 ──
  // 一題一列往下疊。答完 3 秒就換下一題,沒有這份紀錄來不及回想剛剛錯在哪
  function renderLog() {
    el.log.innerHTML = S.log.map((r, i) => {
      const [cls, icon] = r.correct ? ['ok', 'fa-check'] : (r.skipped ? ['skip', 'fa-forward'] : ['no', 'fa-xmark']);
      return `
      <div class="game-log-row ${cls}">
        <span class="game-log-n">${i + 1}</span>
        <i class="fa-solid ${icon}" role="img" aria-label="${{ ok: '答對', skip: '跳過', no: '答錯' }[cls]}"></i>
        <span class="game-log-sec">${fmtSec(r.ms)}s</span>
        ${titleHtml(r.title, 'game-log-title')}
        <span class="game-log-pt">${r.gained ? fmtDelta(r.gained) : ''}</span>
      </div>`;
    }).join('');
    el.log.scrollTop = el.log.scrollHeight;
  }

  el.options.addEventListener('click', (e) => {
    const b = e.target.closest('.game-option');
    if (b) answer([...el.options.querySelectorAll('.game-option')].indexOf(b));
  });
  el.skip.addEventListener('click', skipOrNext);
  el.resume.addEventListener('click', () => control('play'));
  el.quit.addEventListener('click', async () => {
    const g = S;
    // 無限本來就靠這顆鈕收尾,不問
    if (g.log.length && prefs.mode !== 'endless'
      && !await confirmDialog('要結束這一局嗎？會直接結算目前的成績。', { okText: '結束', cancelText: '繼續玩' })) return;
    if (S === g && g.running) endGame();   // 對話框開著時可能已經自己打完了
  });
  document.addEventListener('keydown', (e) => {
    if (!S.running || e.repeat || e.ctrlKey || e.altKey || e.metaKey) return;
    if (document.querySelector('.modal-overlay.show')) return;
    if (/^[1-4]$/.test(e.key)) return answer(Number(e.key) - 1);
    // 焦點在按鈕上時空白鍵本來就會按下它,再處理一次就變成按兩下
    if (e.key !== ' ' || (document.activeElement && document.activeElement.closest('button'))) return;
    e.preventDefault();
    skipOrNext();
  });

  // ── 開始畫面 ──
  const pickTab = (box, key, attr) => {
    const paint = () => {
      box.querySelectorAll('.mode-tab').forEach((x) => {
        const on = x.dataset[attr] === prefs[key];
        x.classList.toggle('active', on);
        x.setAttribute('aria-pressed', on);
      });
      paintNow();
    };
    if (!box.querySelector(`[data-${attr}="${CSS.escape(prefs[key])}"]`)) prefs[key] = box.querySelector('.mode-tab').dataset[attr];
    box.addEventListener('click', (e) => {
      const b = e.target.closest('.mode-tab');
      if (!b) return;
      prefs[key] = b.dataset[attr];
      savePrefs();
      paint();
    });
    paint();
  };

  // 開局前先說清楚現在播的對不對,不要等開局才發現放錯。只提醒不擋
  function paintNow() {
    if (el.setup.classList.contains('hidden')) return;
    const m = last;
    let icon = 'fa-music', text = `正在播：${m.title}`, cls = '';
    if (!m.title) { icon = 'fa-volume-xmark'; text = '播放器還沒放歌，先放這位歌手的歌'; }
    else if (poolTracks.length && !m.resolving) {
      const ok = isArtistSong(m, poolTracks, artistNames);
      icon = ok ? 'fa-check' : 'fa-circle-exclamation';
      cls = ok ? 'ok' : 'warn';
      if (!ok) text += `（不是 ${artistNames[0]} 的歌）`;
    }
    el.now.className = `game-now ${cls}`;
    el.now.innerHTML = `<i class="fa-solid ${icon}"></i> <span>${escapeHtml(text)}</span>`;
    el.direct.classList.toggle('hidden', !canPlayDirect());
  }

  // ── 題庫來源:指定一位歌手 (必填) ──
  // 最近載入過的三位存在 localStorage。只存歌手名 + 封面,點下去重跑一次 loadArtist ——
  // 曲目本身不存,免得清單過期而使用者看不出來
  const readRecent = () => { const v = readJson(RECENT_KEY, []); return Array.isArray(v) ? v : []; };
  function pushRecent(a) {
    const list = readRecent().filter((x) => x && x.artist !== a.artist);
    list.unshift({ artist: a.artist, image: a.image || '', id: a.id || 0 });
    writeJson(RECENT_KEY, list.slice(0, RECENT_MAX));
    renderRecent();
  }
  const imgOrIcon = (src) => (src ? `<img src="${escapeHtml(src)}" alt="">` : '<i class="fa-solid fa-user"></i>');
  function renderRecent() {
    const list = readRecent();
    el.artRecent.classList.toggle('hidden', !list.length);
    el.artRecent.innerHTML = '<span class="game-artist-recent-label">最近</span>' + list.map((a) => `
      <button class="game-artist-chip" data-name="${escapeHtml(a.artist)}" data-id="${Number(a.id) || 0}">
        ${imgOrIcon(a.image)}<span>${escapeHtml(a.artist)}</span>
      </button>`).join('');
    el.artRecent.querySelectorAll('img').forEach((img) => {
      img.onerror = () => { img.outerHTML = imgOrIcon(''); };
    });
  }
  const chipClick = (box) => box.addEventListener('click', (e) => {
    const b = e.target.closest('.game-artist-chip');
    if (b) loadArtist(b.dataset.name, Number(b.dataset.id));
  });
  chipClick(el.artRecent);
  chipClick(el.artCands);
  el.artImg.onerror = () => { el.artImg.hidden = true; };

  function renderCandidates(list, query) {
    el.artCands.innerHTML = (list || []).map((c) => `
      <button class="game-artist-chip" data-name="${escapeHtml(query)}" data-id="${Number(c.id)}">
        <i class="fa-solid fa-user"></i><span>${escapeHtml(c.artist)}<small>${escapeHtml(c.sample)}</small></span>
      </button>`).join('');
  }

  // 卡片與輸入區互斥 —— 兩個都攤開的話這一欄會長到要捲動
  function clearArtist() {
    poolTracks = [];
    artistNames = [];
    el.artCard.classList.add('hidden');
    el.artCands.classList.add('hidden');
    el.artPick.classList.remove('hidden');
    paintNow();
  }

  let loading = null;   // 進行中的那次載入;新的一次會中止舊的,慢的不會蓋掉快的
  function setLoading(ctrl) {
    loading = ctrl;
    el.artLoad.textContent = ctrl ? '取消' : '載入';
    if (ctrl) el.artStatus.textContent = '載入中…';
  }
  async function loadArtist(name, id = 0) {
    name = String(name || '').trim();
    if (!name) { el.artStatus.textContent = '請先輸入歌手名'; return el.artName.focus(); }
    if (loading) loading.abort();
    const ctrl = new AbortController();
    el.artName.value = name;
    clearArtist();
    setLoading(ctrl);
    let d;
    try { d = await (await post('/api/game/artist', { name, id }, ctrl.signal)).json(); }
    catch (e) { d = { error: 'fetch_failed' }; }
    if (loading !== ctrl) return;   // 被取消,或已經換成載入另一位
    setLoading(null);
    renderCandidates(d.candidates, name);
    if (!d.tracks) {
      el.artStatus.textContent = {
        no_artist: '找不到這位歌手，換個寫法試試',
        no_tracks: 'iTunes 上找不到這位歌手的歌',
        too_few: '這位歌手的曲目不到 4 首，湊不出選項',
        quota: '查太頻繁了，一分鐘後再試',
        unreachable: '連不上 iTunes，檢查網路後再試',
      }[d.error] || '載入失敗，稍後再試';
      if (d.candidates && d.candidates.length) {
        el.artStatus.textContent += '。是不是這幾位？';
        el.artCands.classList.remove('hidden');
      }
      return;
    }
    poolTracks = d.tracks;
    // 從候選挑的時候,打的字是別人的名字,不能拿來認歌手
    artistNames = id ? [d.artist] : [d.artist, name];
    el.artTitle.textContent = d.artist;
    el.artCount.textContent = `${d.count} 首曲目${d.capped ? '（iTunes 最多給 200 筆，可能不全）' : ''}`;
    el.artImg.hidden = !d.image;
    if (d.image) el.artImg.src = d.image;
    el.artOther.classList.toggle('hidden', !(d.candidates && d.candidates.length));
    el.artCard.classList.remove('hidden');
    el.artPick.classList.add('hidden');
    el.artStatus.textContent = '';
    pushRecent({ ...d, id });
    paintNow();
  }
  el.artLoad.addEventListener('click', () => {
    if (!loading) return loadArtist(el.artName.value);
    loading.abort();
    setLoading(null);
    el.artStatus.textContent = '';
  });
  // isComposing:日文輸入法選字也是按 Enter
  el.artName.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !e.isComposing) loadArtist(el.artName.value);
  });
  el.artClear.addEventListener('click', () => {
    clearArtist();
    el.artName.value = '';
    el.artName.focus();
  });
  el.artOther.addEventListener('click', () => el.artCands.classList.toggle('hidden'));

  // ── 開始 / 結束 ──
  el.start.addEventListener('click', startGame);
  el.again.addEventListener('click', startGame);
  // 回開始畫面重選模式 (結算完最常見的下一步就是換個玩法)
  el.remode.addEventListener('click', () => {
    el.over.classList.add('hidden');
    el.setup.classList.remove('hidden');
    el.modes.querySelector(`[data-mode="${prefs.mode}"]`)?.focus();
    paintNow();
  });

  // 不隨機的話 next 會照專輯順序跑,題目很好猜。**已經開著就不要送** —— pytools 那支是
  // toggle 不是 setter,再送一次等於關掉,然後 next 照順序走到最後一首就自己停下來
  async function ensureShuffle(g) {
    await queue;   // 上一局收尾的「關回隨機」可能還沒做完
    if (shuffleOn || S !== g || !g.running) return;
    if (await control('shuffle')) { shuffleOn = true; g.turnedOnShuffle = true; }
  }

  async function startGame() {
    const no = (text) => showToast(text, 'fa-solid fa-circle-info', 3000);
    // 歌手是必填的:沒有它就沒有干擾選項來源
    if (!poolTracks.length) { no('先填一位歌手並按「載入」'); return el.artName.focus(); }
    if (!last.title) return no('先在播放器放這位歌手的歌');
    if (S.running) return;

    const g = S = newGame();
    prefs.played = true;
    savePrefs();
    el.guide.open = false;
    el.setup.classList.add('hidden');
    el.over.classList.add('hidden');
    el.play.classList.remove('hidden');
    el.live.textContent = '';
    renderLog();
    paintTrack();
    enterWait();
    // 播放列與封面也寫著答案。syncPlayerBar 每秒把歌名寫回 DOM,所以用 class 讓 CSS 去遮
    document.body.classList.add('game-masked');
    sendActive(true);
    if (!g.direct) await ensureShuffle(g);
    if (S === g && g.running) switchSong();
  }

  /** completed = 照規則打完的 (不是按結束),只有這種才比最佳成績 */
  function endGame(completed = false) {
    if (!S.running) return;
    const g = S;
    g.running = false;
    g.phase = 'over';
    g.answer = null;
    clearTimeout(g.revealId);
    clearInterval(g.tickId);
    // 一局結束就把音樂停下來 —— 不停的話播放器會自己接著跑下一首
    control('pause');
    // 隨機播放是我們開的才關回去;中途使用者自己關掉的話不要再切一次 (這是 toggle)
    if (g.turnedOnShuffle) {
      enqueue(async () => {
        if (shuffleOn && await sendNow('/api/media-control', { action: 'shuffle', wait: true })) shuffleOn = false;
      });
    }
    document.body.classList.remove('game-masked');
    sendActive(false);
    el.play.classList.add('hidden');
    el.over.classList.remove('hidden');
    renderResult(g, completed);
    // 焦點停在分數上 (會唸出來)。不放「再玩一局」:剛才還在按空白鍵跳過的人會直接開下一局
    el.resultScore.focus();
  }

  async function renderResult(g, completed) {
    const n = g.log.length;
    const right = g.log.filter((r) => r.correct);
    const skipped = g.log.filter((r) => r.skipped).length;
    el.resultScore.textContent = `${fmtPts(g.score)} 分`;
    const left = prefs.mode === 'full' ? remainingTracks() : [];
    const parts = [];
    if (prefs.mode === 'full') { const t = mainTracks().length; parts.push(`考過 ${t - left.length} / ${t} 首`); }
    parts.push(n ? `答對 ${right.length} / ${n} 題` : '這局沒有作答');
    if (skipped) parts.push(`跳過 ${skipped} 題`);
    if (right.length) parts.push(`答對平均 ${fmtSec(right.reduce((s, r) => s + r.ms, 0) / right.length)} 秒`);
    // 連勝用出題畫面那組橘色標記,不要混在灰字裡
    el.resultLine.innerHTML = parts.join('　') + (g.best >= 2
      ? `　<span class="game-result-streak"><i class="fa-solid fa-fire"></i> 最長 ${g.best} 連勝</span>` : '');

    // 同一首錯好幾次併成一列,顯示最後一次選的
    const missed = new Map();
    for (const r of g.log.filter((x) => !x.correct)) {
      missed.set(r.key, { ...r, times: ((missed.get(r.key) || {}).times || 0) + 1 });
    }
    el.wrong.innerHTML = missed.size ? '<h3>沒認出來的歌</h3>' + [...missed.values()].map((r) => `
      <div class="game-wrong-row">${titleHtml(r.title, 'game-wrong-title')}${r.times > 1 ? `<b>×${r.times}</b>` : ''}
        <small>${r.skipped ? '跳過' : `你選了 ${titleHtml(r.chosen, '')}`}・${fmtSec(r.ms)} 秒</small></div>`).join('') : '';

    // 全曲目:沒考到的多半是播放清單裡沒有的歌,列出來才知道要補什麼
    el.missing.innerHTML = left.length ? `<h3>還沒考到的 ${left.length} 首</h3>` + left.map((t) => `
      <div class="game-wrong-row">${titleHtml(t.title, 'game-wrong-title')}${
        g.notOnSpotify.has(titleKey(t)) ? '<small>Spotify 上找不到</small>' : ''}</div>`).join('') : '';

    el.best.classList.add('hidden');
    if (!completed || !['10', 'lives'].includes(prefs.mode)) return;
    try {
      const d = await (await post('/api/game/score', {
        artist: artistNames[0], mode: prefs.mode, start: prefs.start, score: g.score,
      })).json();
      if (S !== g || d.best === undefined) return;
      const record = d.best === null || g.score > d.best;
      el.best.classList.toggle('record', record);
      el.best.innerHTML = record
        ? `<i class="fa-solid fa-trophy"></i> ${d.best === null ? '第一筆紀錄' : `新紀錄！之前最佳 ${fmtPts(d.best)} 分`}`
        : `最佳 ${fmtPts(d.best)} 分`;
      el.best.classList.remove('hidden');
    } catch (e) { /* 成績沒存到不影響結算 */ }
  }

  pickTab(el.modes, 'mode', 'mode');
  pickTab(el.starts, 'start', 'start');
  el.guide.open = !prefs.played;
  renderRecent();
  if (spotify()) spotify().onStatus(paintNow);
})();
