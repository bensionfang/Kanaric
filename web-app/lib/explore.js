// 探索頁的 server 端:歌詞 AI 解析、Wikipedia 資料 (爬蟲 + AI 摘要)、樂團頁、聆聽回顧。
// 依賴全部注入 (db / ai / getLyrics / runWiki),測試不必起 server 或 python。
// 新表全是可重建資料 (CLEAR_TARGETS.analysis);AI 譯文只存在 song_analysis,絕不寫進 cache / lyrics_translations。
const A = require('./analysis');
const R = require('./review-stats');
const { AiError } = require('./ai');

const STR = { type: 'STRING' };
const SUMMARY_SCHEMA = { type: 'OBJECT', properties: { summary: STR }, required: ['summary'] };
const REVIEW_SCHEMA = {
  type: 'OBJECT',
  // text = 開場;whenNote / wordsNote 各放在對應的區塊上方 (見 buildReviewPrompt)
  properties: { text: STR, whenNote: STR, wordsNote: STR, poemTitle: STR, poemLines: { type: 'ARRAY', items: { type: 'INTEGER' } } },
  required: ['text', 'whenNote', 'wordsNote', 'poemTitle', 'poemLines'],
};
const PERIOD_LABEL = { month: '本月', quarter: '近三個月', year: '今年' };

const summaryPrompt = (what, text) => `以下是從 Wikipedia 爬到的${what}原文。請用繁體中文整理成兩三句話。
只能根據提供的文字,不得補充文字裡沒有的事;文字裡沒有可整理的內容就回空字串。
日文的一般詞彙 (例如「ピアノポップバンド」「所属事務所」) 一律寫成中文;只有歌名、專輯名、人名、團名、公司與廠牌名這類專有名詞保留原文,歌名與專輯名用《》框起來。
可能同時有日文版與中文版:兩版各自多寫的內容都可以用,互相矛盾時以日文版為準。

${text}`;

// 與 server.js 的 listening_history.base_title 定義相同:剝掉第一個括號 (半形或全形) 起的尾綴
const BASE_TITLE_SQL = "TRIM(CASE WHEN instr(replace(title, '（', '('), '(') > 1 THEN substr(title, 1, instr(replace(title, '（', '('), '(') - 1) ELSE title END)";
const { baseTitle } = A;

// 網路解讀找不到時,隔這麼久才再搜一次 (搜尋與爬蟲都花時間和額度;但新文章會出現,不能永久負快取)
const READINGS_RETRY_MS = 7 * 24 * 3600 * 1000;
// Wikipedia 查無此頁:新歌過一陣子常常就有頁面了
const WIKI_RETRY_MS = 30 * 24 * 3600 * 1000;
// 搜尋滿載/逾時 (Gemma 免費方案常態) 時背景重試的間隔:滿載是一陣一陣的,幾分鐘後常常就過了
const READINGS_BACKOFF_MS = (process.env.READINGS_BACKOFF_MS || '300000,900000,1800000').split(',').map(Number);

function createExplore({ db, ai, getLyrics, runWiki, runArticles = async () => ({ articles: [] }), hasKey = () => true, onAnalyzed = () => {} }) {
  const q = (fn, sql, p) => new Promise((res, rej) => db[fn](sql, p, (e, r) => (e ? rej(e) : res(r))));
  const get = (sql, p = []) => q('get', sql, p);
  const all = (sql, p = []) => q('all', sql, p);
  const run = (sql, p = []) => q('run', sql, p);
  const parse = (s) => { try { return JSON.parse(s); } catch (e) { return null; } };

  const canSearch = () => !!ai.searchWeb && (!ai.canSearch || ai.canSearch());
  const inflight = new Map();
  const analyzeStart = new Map();   // 分析中的歌 -> 開始時間:離開再回來的頁面要接得上進度
  const once = (key, fn) => {
    if (!inflight.has(key)) inflight.set(key, fn().finally(() => inflight.delete(key)));
    return inflight.get(key);
  };

  function init() {
    const log = (e) => { if (e) console.error('explore 建表失敗:', e.message); };
    db.run('CREATE TABLE IF NOT EXISTS song_analysis (artist TEXT, title TEXT, data TEXT, lyrics_hash TEXT, model TEXT, created_at INTEGER, PRIMARY KEY (artist, title))', log);
    db.run('CREATE TABLE IF NOT EXISTS song_info (artist TEXT, title TEXT, data TEXT, fetched_at INTEGER, PRIMARY KEY (artist, title))', log);
    db.run('CREATE TABLE IF NOT EXISTS artist_info (artist TEXT PRIMARY KEY, data TEXT, fetched_at INTEGER)', log);
    db.run('CREATE TABLE IF NOT EXISTS song_readings (artist TEXT, title TEXT, data TEXT, fetched_at INTEGER, PRIMARY KEY (artist, title))', log);
    db.run('CREATE TABLE IF NOT EXISTS listening_reviews (period TEXT, range_key TEXT, data TEXT, created_at INTEGER, PRIMARY KEY (period, range_key))', log);
  }

  async function loadSong(artist, title) {
    const r = await getLyrics(title, artist);
    const lines = A.parseLyricLines(r && r.lyrics);
    return { title: (r && r.title) || title, artist: (r && r.artist) || artist, lines, chinese: A.isChineseSong(lines) };
  }

  // 情緒與註解類型的定義:給頁面的 ⓘ 看,跟 prompt 用同一份
  const full = (t) => t.replace(/[,:;] ?/g, (c) => ({ ',': '，', ':': '：', ';': '；' })[c[0]]).replace(/ ?\(/g, '（').replace(/\) ?/g, '）');
  const GUIDE = {
    emotions: A.EMOTIONS.map((name) => ({ name, core: full(A.EMOTION_DEFS[name].core), need: full(A.EMOTION_DEFS[name].need) })),
    noteTypes: Object.entries(A.NOTE_TYPES).map(([name, d]) => ({ name, need: full(d.need).replace(/。?\s*(note|quote|ref) .*$/, '') })),
  };
  // 情緒統計只算現在這版的分析:舊版是另一套分類,混在一起沒有意義
  const current = (d) => (d && d.v === A.ANALYSIS_VERSION ? d : null);

  async function songView(artist, title) {
    const s = await loadSong(artist, title);
    // 版本無關歌名 (Live / feat. 算同一首),跟統計頁、排行榜的 base_title 同一條規則 —— 兩頁的次數才對得起來。
    // 直接寫運算式不用 base_title 欄位:那是 server.js 開機時 ALTER 加上的,這支模組不該假設它在
    const st = await get(`SELECT COUNT(*) AS plays, datetime(MIN(played_at), 'localtime') AS firstPlayed
                          FROM listening_history WHERE artist = ? AND ${BASE_TITLE_SQL} = ?`, [s.artist, baseTitle(s.title)]).catch(() => null);
    const stats = { plays: (st && st.plays) || 0, firstPlayed: (st && st.firstPlayed) || null };
    const keyOk = !!hasKey();
    if (!s.lines.length) return { title: s.title, artist: s.artist, lines: [], noLyrics: true, chinese: false, analysis: null, stale: false, stats, hasKey: keyOk };
    const row = await get('SELECT data, lyrics_hash FROM song_analysis WHERE artist = ? AND title = ?', [s.artist, s.title]);
    const rd = await get('SELECT data, fetched_at FROM song_readings WHERE artist = ? AND title = ?', [s.artist, s.title]).catch(() => null);
    const stored = row ? parse(row.data) : null;
    const stale = !!row && row.lyrics_hash !== A.lyricsHash(s.lines);
    const key = `${s.artist}|||${s.title}`;
    const started = analyzeStart.get(key);
    return {
      analyzingMs: started ? Date.now() - started : 0,
      title: s.title, artist: s.artist, lines: s.lines, chinese: s.chinese, hasKey: keyOk,
      readings: rd ? parse(rd.data) : null,
      readingsPending: inflight.has(`readings:${key}`) || (readingRetries.has(key) && 'retry'),   // 'retry' = 剛才失敗,幾分鐘後背景再試
      readingsDue: !rd || readingsExpired(parse(rd.data), rd.fetched_at),
      // 讀出來再過一次程式檢查:之後加的修正 (引文錯字、日文字形) 舊分析也吃得到,不必重新分析。版本號照存的
      analysis: stored && !stale && stored.v === A.ANALYSIS_VERSION ? A.validateAnalysis(stored, s.lines) : stored,
      stale, guide: GUIDE,
      outdated: !!row && (stored || {}).v !== A.ANALYSIS_VERSION,
      stats,
    };
  }

  // DB 沒有才爬;ok:true (含空 {} 負快取) 才寫,null / ok:false 是暫時失敗,回 null 不寫
  function cachedWiki(kind, artist, title) {
    const sel = kind === 'song'
      ? ['SELECT data, fetched_at FROM song_info WHERE artist = ? AND title = ?', [artist, title]]
      : ['SELECT data, fetched_at FROM artist_info WHERE artist = ?', [artist]];
    return once(`wiki:${kind}:${artist}|||${title || ''}`, async () => {
      const row = await get(...sel);
      const old = row && (parse(row.data) || {});
      // 改版前存的沒有 zh 鍵 (那時還不查中文版),非空的舊資料重爬一次;空 {} 是負快取,隔 WIKI_RETRY_MS 才重查
      if (old && (Object.keys(old).length ? 'zh' in old : Date.now() - row.fetched_at < WIKI_RETRY_MS)) return old;
      const r = await runWiki(kind, artist, title);
      const who = kind === 'song' ? `歌曲 ${artist} - ${title}` : `歌手 ${artist}`;
      if (!r || !r.ok) { console.log(`Wikipedia ${who} → 暫時抓不到`); return old || null; }   // 補抓失敗就先用舊的
      const data = r.data && typeof r.data === 'object' ? r.data : {};
      console.log(`Wikipedia ${who} → ${Object.keys(data).length ? (data.zh ? '找到（含中文版）' : '找到') : '查無此頁'}`);
      if (kind === 'song') await run('INSERT OR REPLACE INTO song_info (artist, title, data, fetched_at) VALUES (?, ?, ?, ?)', [artist, title, JSON.stringify(data), Date.now()]);
      else await run('INSERT OR REPLACE INTO artist_info (artist, data, fetched_at) VALUES (?, ?, ?)', [artist, JSON.stringify(data), Date.now()]);
      return data;
    });
  }

  async function info(artist, title) {
    const [song, art] = await Promise.all([title ? cachedWiki('song', artist, title) : {}, cachedWiki('artist', artist)]);
    return { song, artist: art };
  }

  // 網路上的解讀:Gemini 搜尋拿網址 → web_articles.py 爬正文並驗證 → AI 整理、引文回查 (analysis.validateReadings)。
  // 回 null = 這次沒有結果可說 (服務商不支援搜尋、爬蟲沒跑起來),不寫 DB;空結果寫進去但 READINGS_RETRY_MS 後重搜。
  const readingsExpired = (d, at) => !d || !Array.isArray(d.points) || (!d.points.length && Date.now() - at >= READINGS_RETRY_MS);
  function readings(artist, title, lang) {
    return once(`readings:${artist}|||${title}`, async () => {
      const row = await get('SELECT data, fetched_at FROM song_readings WHERE artist = ? AND title = ?', [artist, title]);
      const cached = row && parse(row.data);
      if (row && !readingsExpired(cached, row.fetched_at)) return cached;
      if (!canSearch()) return null;
      const hits = await ai.searchWeb(A.readingsSearchPrompt(title, artist, lang));
      if (hits === null) return null;
      const got = hits.length ? await runArticles(hits.map((h) => h.uri), artist, title) : { articles: [] };
      if (!got || !Array.isArray(got.articles)) return null;
      const data = got.articles.length
        ? A.validateReadings(await ai.generateJson(A.buildReadingsPrompt({ title, artist, articles: got.articles }), A.READINGS_SCHEMA), got.articles)
        : { points: [], sources: [] };
      await run('INSERT OR REPLACE INTO song_readings (artist, title, data, fetched_at) VALUES (?, ?, ?, ?)', [artist, title, JSON.stringify(data), Date.now()]);
      return data;
    });
  }

  // 網路解讀 + 失敗時背景重試。只有滿載 (busy) 與逾時/失敗 (failed) 會重試;429 是方案沒額度、key 問題重試也沒用。
  // 重試期間 /api/explore/song 的 readingsPending 維持 true,頁面繼續等,搜到就自動顯示
  const readingRetries = new Map();
  const readingsTried = new Set();   // 這次開程式已經搜過的歌:打開歌曲頁時的補搜一首只做一次
  function readingsWithRetry(artist, title, lang, n = 0) {
    const key = `${artist}|||${title}`;
    readingsTried.add(key);
    return readings(artist, title, lang).then((r) => { readingRetries.delete(key); return r; }, (e) => {
      readingRetries.delete(key);
      if (e.code === 'quota') { console.warn('網路解讀略過：這個帳號的 Gemini 方案沒有網路搜尋額度（429）'); return null; }   // 搜尋的 429 不是「今天用完了」:免費方案 Gemini 3 以後的搜尋額度上限是 0
      const wait = ['busy', 'failed'].includes(e.code) ? READINGS_BACKOFF_MS[n] : undefined;
      console.warn(`網路解讀失敗：${e.message}${e.code ? `（${e.code}）` : ''}${wait ? `，${Math.round(wait / 60000)} 分鐘後重試` : ''}`);
      if (wait) {
        const t = setTimeout(() => readingsWithRetry(artist, title, lang, n + 1), wait);
        if (t.unref) t.unref();
        readingRetries.set(key, t);
      }
      return null;
    });
  }

  // 歌詞解析一成功就先存;後面的背景摘要失敗 (多半是額度) 只少那一段,下次分析會補
  function analyze(artist, title) {
    const key = `${artist}|||${title}`;
    if (!analyzeStart.has(key)) analyzeStart.set(key, Date.now());
    return once(`analyze:${key}`, () => analyzeNow(artist, title).finally(() => analyzeStart.delete(key)));
  }
  async function analyzeNow(artist, title) {
      const s = await loadSong(artist, title);
      if (!s.lines.length) throw new AiError('failed', '這首歌沒有歌詞，無法分析');
      // 網路解讀跟歌詞解析並行 (它要搜尋 + 爬好幾頁,最慢);失敗只少一塊,不擋分析
      // 也不等它:Gemma 搜一次要一兩分鐘,它在背景寫進 DB,頁面自己輪詢
      void readingsWithRetry(s.artist, s.title, A.songLang(s.lines, s.chinese));
      // 跨曲母題:這位歌手在歌詞庫裡的其他歌 vs 整個庫。查詢失敗就不給,不擋分析
      const motifs = await all("SELECT artist, title, lyrics FROM cache WHERE lyrics IS NOT NULL AND lyrics != ''")
        .then((rows) => A.artistMotifs(s.lines, rows.filter((r) => r.artist === s.artist && r.title !== s.title), rows))
        .catch(() => []);
      const raw = await ai.generateJson(A.buildSongPrompt({ title: s.title, artist: s.artist, lines: s.lines, needTranslation: !s.chinese, motifs }), A.songSchema(s.lines.length, s.chinese ? 0 : A.firstOccurrences(s.lines).length));
      const analysis = A.validateAnalysis(raw, s.lines);
      if (!analysis.summary.length && !analysis.sections.length) throw new AiError('failed');   // 形狀全錯的空殼不快取
      await run('INSERT OR REPLACE INTO song_analysis (artist, title, data, lyrics_hash, model, created_at) VALUES (?, ?, ?, ?, ?, ?)',
        [s.artist, s.title, JSON.stringify(analysis), A.lyricsHash(s.lines), ai.model(), Date.now()]);
      autoPausedUntil = 0;             // AI 又能用了,自動分析恢復
      onAnalyzed(s.artist, s.title);   // 歌詞區/島改用 AI 譯文:正在播的這首要立刻重推

      // 走 info():DB 沒有就爬,跟同時進行的爬蟲共用同一個 once()
      const { song: songData, artist: artistData } = await info(s.artist, s.title).catch(() => ({}));
      const summarize = async (data, field, what) => {
        if (!data || data.summary || !String(data[field] || (data.zh && data.zh.text) || '').trim()) return { text: (data && data.summary) || '', fresh: false };
        // 中日兩版一起給:兩版常常各有對方沒寫的段落,只給一版摘要就少一塊
        const zh = data.zh && data.zh.text ? `\n\n【中文版】\n${data.zh.text}` : '';
        const r = await ai.generateJson(summaryPrompt(what, `【日文版】\n${data[field]}${zh}`), SUMMARY_SCHEMA);
        return { text: String((r && r.summary) || '').trim(), fresh: true };
      };
      const skip = (e) => { console.warn(`背景摘要略過：${e.message}`); return { text: '', fresh: false }; };
      const songSum = await summarize(songData, 'background', '歌曲背景').catch(skip);
      const artistSum = await summarize(artistData, 'bio', '歌手/樂團介紹').catch(skip);
      if (songSum.fresh) await run('UPDATE song_info SET data = ? WHERE artist = ? AND title = ?', [JSON.stringify({ ...songData, summary: songSum.text }), s.artist, s.title]);
      if (artistSum.fresh) await run('UPDATE artist_info SET data = ? WHERE artist = ?', [JSON.stringify({ ...artistData, summary: artistSum.text }), s.artist]);
      return { analysis, songSummary: songSum.text, artistSummary: artistSum.text };
  }

  async function artistView(name) {
    const [infoRow, analyzedRows, playRows, cacheRows, first] = await Promise.all([
      get('SELECT data FROM artist_info WHERE artist = ?', [name]),
      all('SELECT title, data FROM song_analysis WHERE artist = ?', [name]),
      all(`SELECT ${BASE_TITLE_SQL} AS title, COUNT(*) AS plays FROM listening_history WHERE artist = ? GROUP BY 1`, [name]),   // Live / feat. 併成同一首,同 songView
      all("SELECT title FROM cache WHERE artist = ? AND lyrics IS NOT NULL AND lyrics != ''", [name]),
      get("SELECT datetime(MIN(played_at), 'localtime') AS t FROM listening_history WHERE artist = ?", [name]),
    ]);
    const byTitle = new Map(playRows.map((r) => [r.title, r.plays]));
    const plays = { get: (t) => byTitle.get(baseTitle(t)) };
    const emotions = {};
    const analyzed = analyzedRows.map((r) => {
      const d = current(parse(r.data)) || {};
      for (const e of d.emotions || []) emotions[e] = (emotions[e] || 0) + 1;
      return { title: r.title, outdated: !d.v, emotions: d.emotions || [], plays: plays.get(r.title) || 0 };
    }).sort((a, b) => b.plays - a.plays);
    const done = new Set(analyzedRows.map((r) => r.title));
    const pending = cacheRows.filter((r) => !done.has(r.title)).map((r) => ({ title: r.title, plays: plays.get(r.title) || 0 })).sort((a, b) => b.plays - a.plays);
    const top = playRows.slice().sort((a, b) => b.plays - a.plays)[0];
    return {
      artist: name, hasKey: !!hasKey(), info: (infoRow && parse(infoRow.data)) || {}, emotions,
      analyzed, pending,
      plays: playRows.reduce((n, r) => n + r.plays, 0), topSong: top ? top.title : null, firstPlayed: (first && first.t) || null,
    };
  }

  // 回顧的統計全是程式算的,不需要 AI 也不寫 DB —— 沒設 key 的人照樣看得到
  const historyRows = (range) => all(`SELECT h.artist, h.title, h.duration, datetime(h.played_at, 'localtime') AS played_at, f.t AS first_play_ever
      FROM listening_history h
      JOIN (SELECT artist, datetime(MIN(played_at), 'localtime') AS t FROM listening_history GROUP BY artist) f ON f.artist = h.artist
      WHERE datetime(h.played_at, 'localtime') >= ? AND datetime(h.played_at, 'localtime') < ?`, [range.key, range.endKey]);
  async function reviewStats(range, rows) {
    const analysisMap = new Map((await all('SELECT artist, title, data FROM song_analysis')).map((r) => [`${r.artist}|||${r.title}`, current(parse(r.data))]));
    const stats = A.aggregateReview(rows, analysisMap, range.start);
    if (!stats.plays) return stats;
    const cacheRows = await lyricRows();
    stats.words = A.periodWords(rows, cacheRows);
    stats.obsessions = A.obsessions(rows);
    stats.clock = A.listeningClock(rows);
    stats.persona = A.listeningPersona(stats, rows, stats.clock, { hasEarlier: await hasEarlier(range) });
    return stats;
  }
  const lyricRows = () => all("SELECT artist, title, lyrics FROM cache WHERE lyrics IS NOT NULL AND lyrics != ''").catch(() => []);

  // 故事卡與總表的明細 (review-stats.js)。跟 stats 分開回:stats 會整份送給 AI
  async function reviewDetail(range, period, offset, rows, words) {
    const cmp = R.compareRange(period, new Date(), offset);
    // 前一期開頭時還沒開始記錄 = 那一期不完整,比出來的「多 N 次」會騙人
    const start = (await get("SELECT date(MIN(played_at), 'localtime') AS d FROM listening_history")).d;
    const prevRows = start <= cmp.key ? await historyRows(cmp) : null;
    const firsts = await all(`SELECT artist, ${BASE_TITLE_SQL} AS base, datetime(MIN(played_at), 'localtime') AS t FROM listening_history GROUP BY 1, 2`);
    const detail = R.reviewDetail(rows, prevRows, { startKey: range.key, hasEarlier: await hasEarlier(range), firstPlays: new Map(firsts.map((f) => [`${f.artist}|||${f.base}`, f.t])) });
    detail.compareLabel = detail.prev ? cmp.label : '';
    const lyrics = new Map((await lyricRows()).map((r) => [`${r.artist}|||${r.title}`, r.lyrics]));
    const songs = detail.songs.map((s) => ({ ...s, lines: A.parseLyricLines(lyrics.get(`${s.artist}|||${s.title}`)) }))
      .filter((s) => s.lines.length && !A.isChineseSong(s.lines));
    detail.wordLines = R.wordLines(words || [], songs);
    detail.lyric = R.pickLyric(words || [], songs);
    if (detail.lyric) {   // 注音與譯文走探索頁同一條;拿不到就只有原文
      const l = (await loadSong(detail.lyric.artist, detail.lyric.title).catch(() => ({ lines: [] }))).lines.find((x) => x.text === detail.lyric.text);
      if (l) Object.assign(detail.lyric, { html: l.html, trans: l.trans });
    }
    return detail;
  }
  const hasEarlier = async (range) => !!(await get("SELECT 1 AS x FROM listening_history WHERE datetime(played_at, 'localtime') < ? LIMIT 1", [range.key]));

  async function readReview(period, offset) {
    const range = A.periodRange(period, new Date(), offset);
    const row = await get('SELECT data FROM listening_reviews WHERE period = ? AND range_key = ?', [period, range.key]);
    const review = row ? parse(row.data) : null;
    // 統計一律現算,舊的 AI 文字可能跟現在的數字對不上,所以畫面會寫出撰寫日期
    const rows = await historyRows(range);
    const stats = await reviewStats(range, rows);
    const detail = stats.plays ? await reviewDetail(range, period, offset, rows, stats.words) : null;
    const later = review ? (await get(`SELECT COUNT(*) AS n FROM listening_history
      WHERE CAST(strftime('%s', played_at) AS INTEGER) > ? AND datetime(played_at, 'localtime') < ?`, [Math.floor(review.created_at / 1000), range.endKey])).n : 0;
    return { review, stats, detail, label: range.label, hasPrev: await hasEarlier(range), later };
  }

  async function generateReview(period, offset) {
    const range = A.periodRange(period, new Date(), offset);
    const stats = await reviewStats(range, await historyRows(range));
    if (!stats.plays) return { text: '', stats, created_at: Date.now() };   // 沒聽歌就不花 AI 額度,也不存
    // 拼貼詩的材料:最常聽的那幾首,走 getLyrics (探索頁同一份,簡轉繁、平台譯文都處理過);拿不到的跳過
    const songs = [];
    for (const t of stats.topSongs) songs.push(await loadSong(t.artist, t.title).catch(() => ({ lines: [] })));
    const cands = A.poemCandidates(songs);
    const r = await ai.generateJson(A.buildReviewPrompt(stats, offset ? range.label : PERIOD_LABEL[period], cands), REVIEW_SCHEMA);
    const clean = (k) => A.fixNames(A.prose(String((r && r[k]) || '').trim()), A.reviewNames(stats));
    const review = { text: clean('text'), whenNote: clean('whenNote'), wordsNote: clean('wordsNote'), poem: A.validatePoem(r, cands), stats, created_at: Date.now() };
    if (!review.text) throw new AiError('failed');   // 空的不存,不然會蓋掉原本那份
    await run('INSERT OR REPLACE INTO listening_reviews (period, range_key, data, created_at) VALUES (?, ?, ?, ?)', [period, range.key, JSON.stringify(review), review.created_at]);
    return review;
  }

  let autoPausedUntil = 0;   // 額度用完或設定壞了:停一陣子,不要每換一首歌都白打一次
  // 背景跑,錯誤只 warn;沒 key 或已有未過期的分析就不動
  function autoAnalyze(artist, title) {
    if (!artist || !title || !hasKey() || Date.now() < autoPausedUntil) return;
    (async () => {
      const v = await songView(artist, title);
      if (!v.lines.length || (v.analysis && !v.stale)) return;
      await analyze(v.artist, v.title);
    })().catch((e) => {
      if (['quota', 'bad_key', 'no_model', 'bad_model'].includes(e.code)) autoPausedUntil = Date.now() + (e.retryAfter ? e.retryAfter * 1000 : 3600000);
      console.warn(`自動分析失敗：${e.message}${e.code ? `（${e.code}）` : ''}`);
    });
  }

  function register(app) {
    const fail = (res, e) => {
      if (e instanceof AiError) return res.status(400).json({ error: e.code, message: e.message });
      console.error('explore 失敗:', e.message);
      res.status(500).json({ error: 'failed', message: '讀取失敗，請稍後再試' });
    };
    const need = (res, ...v) => { if (v.every((x) => x)) return true; res.status(400).json({ error: 'missing params' }); return false; };
    const validPeriod = (p) => Object.prototype.hasOwnProperty.call(PERIOD_LABEL, p);

    app.get('/api/explore/song', async (req, res) => {
      const { artist, title } = req.query;
      if (!need(res, artist, title)) return;
      try {
        const v = await songView(String(artist), String(title));
        // 分析過但還沒有網路解讀 (當時搜尋失敗、關掉程式,或上次沒找到已經過了一週):背景補搜。
        // 只放在這裡不放 songView —— autoAnalyze 也會呼叫那支
        if (v.analysis && v.readingsDue && !v.readingsPending && v.hasKey && canSearch() && !readingsTried.has(`${v.artist}|||${v.title}`)) {
          void readingsWithRetry(v.artist, v.title, A.songLang(v.lines, v.chinese));
          v.readingsPending = true;
        }
        res.json(v);
      } catch (e) { fail(res, e); }
    });
    app.get('/api/explore/info', async (req, res) => {
      const { artist, title } = req.query;
      if (!need(res, artist)) return;
      try { res.json(await info(String(artist), title ? String(title) : '')); } catch (e) { fail(res, e); }
    });
    app.post('/api/explore/analyze', async (req, res) => {
      const { artist, title, join } = req.body || {};
      if (!need(res, artist, title)) return;
      // join = 頁面離開又回來,只是要接上正在跑的那次。已經跑完就直接回,不可以再花一次額度
      if (join && !inflight.has(`analyze:${artist}|||${title}`)) return res.json({ done: true });
      try { res.json(await analyze(String(artist), String(title))); } catch (e) { fail(res, e); }
    });
    app.get('/api/explore/artists', async (req, res) => {
      // 歌庫列的是「有歌詞的歌」而不是「分析過的歌」—— 只列分析過的話,新安裝或沒設 key 的人看到的是一整頁空白
      try {
        res.json(await all(`SELECT c.artist, COUNT(*) AS songs,
            (SELECT COUNT(*) FROM song_analysis a WHERE a.artist = c.artist) AS analyzed,
            (SELECT COUNT(*) FROM listening_history h WHERE h.artist = c.artist) AS plays
          FROM cache c WHERE c.lyrics IS NOT NULL AND c.lyrics != ''
          GROUP BY c.artist ORDER BY plays DESC, songs DESC`));
      } catch (e) { fail(res, e); }
    });
    app.get('/api/explore/artist', async (req, res) => {
      if (!need(res, req.query.name)) return;
      try { res.json(await artistView(String(req.query.name))); } catch (e) { fail(res, e); }
    });
    // offset = 往前幾期,0 = 目前這期
    const reviewArgs = (src) => {
      const offset = Number((src && src.offset) || 0);
      return src && validPeriod(src.period) && Number.isInteger(offset) && offset >= 0 && offset <= 1200 ? [src.period, offset] : null;
    };
    app.get('/api/review', async (req, res) => {
      const args = reviewArgs(req.query);
      if (!args) return res.status(400).json({ error: 'bad period' });
      try { res.json(await readReview(...args)); } catch (e) { fail(res, e); }
    });
    app.post('/api/review/generate', async (req, res) => {
      const args = reviewArgs(req.body);
      if (!args) return res.status(400).json({ error: 'bad period' });
      try { res.json({ review: await once(`review:${args.join(':')}`, () => generateReview(...args)) }); } catch (e) { fail(res, e); }
    });
  }

  return { register, autoAnalyze, init };
}

module.exports = { createExplore };
