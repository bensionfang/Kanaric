// 探索頁的 server 端:歌詞 AI 解析、Wikipedia 資料 (爬蟲 + AI 摘要)、樂團頁、聆聽回顧。
// 依賴全部注入 (db / ai / getLyrics / runWiki),測試不必起 server 或 python。
// 新表全是可重建資料 (CLEAR_TARGETS.analysis);AI 譯文只存在 song_analysis,絕不寫進 cache / lyrics_translations。
const A = require('./analysis');
const R = require('./review-stats');
const Q = require('./explore-ask');
const { AiError } = require('./ai');
const { normalizeLine } = require('./translations');
const { toTraditional } = require('./s2t');

const STR = { type: 'STRING' };
const SUMMARY_SCHEMA = { type: 'OBJECT', properties: { summary: STR }, required: ['summary'] };
const REVIEW_SCHEMA = {
  type: 'OBJECT',
  // text = 開場;whenNote / wordsNote 各放在對應的區塊上方 (見 buildReviewPrompt)
  properties: { text: STR, whenNote: STR, wordsNote: STR, poemTitle: STR, poemLines: { type: 'ARRAY', items: { type: 'INTEGER' } } },
  required: ['text', 'whenNote', 'wordsNote', 'poemTitle', 'poemLines'],
};
const PERIOD_LABEL = { month: '本月', quarter: '近三個月', year: '今年' };

const RULES = `只能根據提供的文字,不得補充文字裡沒有的事。
日文的一般詞彙一律寫成中文,包含動物、物品與職稱 (「ヤギ」寫「山羊」、「ピアノポップバンド」寫「鋼琴流行樂團」);只有歌名、專輯名、人名、團名、公司與廠牌名這類專有名詞保留原文,歌名與專輯名用《》框起來。
可能同時有日文版與中文版:兩版各自多寫的內容都可以用,互相矛盾時以日文版為準。`;
const summaryPrompt = (what, text) => `以下是從 Wikipedia 爬到的${what}原文。請用繁體中文整理成兩三句話。
${RULES}
文字裡沒有可整理的內容就回空字串。

${text}`;

// 歌手介紹是一整塊讀的:分成有標題的短段落,年份另外列成年表 (擠在同一段裡沒有人讀得下去)
const INTRO_TITLES = ['簡介', '名稱由來', '創作方式', '風格與評價'];
const INTRO_SCHEMA = {
  type: 'OBJECT', required: ['sections', 'timeline'], propertyOrdering: ['sections', 'timeline'],
  properties: {
    sections: { type: 'ARRAY', items: { type: 'OBJECT', properties: { title: { type: 'STRING', enum: INTRO_TITLES }, text: STR }, required: ['title', 'text'], propertyOrdering: ['title', 'text'] } },
    timeline: { type: 'ARRAY', items: { type: 'OBJECT', properties: { when: STR, text: STR }, required: ['when', 'text'], propertyOrdering: ['when', 'text'] } },
  },
};
const introPrompt = (text) => `以下是從 Wikipedia 爬到的歌手/樂團介紹原文。請用台灣的繁體中文整理成好讀的介紹。
${RULES}

- sections:每種標題最多一段,每段一到三句。原文沒提到的那種就不要寫,不要湊字數。
  - 簡介:是怎樣的歌手或樂團、每個人負責什麼。事務所、唱片公司、粉絲俱樂部不用寫。
  - 名稱由來:名字的意思、怎麼取的。
  - 創作方式:誰寫詞、誰寫曲、怎麼合作。
  - 風格與評價:音樂風格、外界的評價。
- timeline:最重要的 3~7 件事,照時間先後 (怎麼開始的、代表作、出道、重要的轉折)。when 寫「2021年6月」或「2021年」,text 一句話 25 字以內,不用再寫年份。不要逐條列出每一場演出與每一次發行。寫進 timeline 的事不要在 sections 重複。

${text}`;
// 年表的年份要在原文裡找得到,AI 寫錯年份的那條丟掉。照抄日文的句子也丟 (實測 back number 的名稱由來),bad = 丟了幾句
function validateIntro(raw, source, artist) {
  let bad = 0;
  const chinese = (t) => t.split(/(?<=。)/).filter((x) => !A.inJapanese(x.split(artist).join('')) || !++bad).join('').trim();   // 團名本身可能全是假名,先拿掉再看
  const list = (v) => (Array.isArray(v) ? v : []).filter((x) => x && typeof x.text === 'string' && x.text.trim());
  const src = String(source).normalize('NFKC'), used = new Set();
  const sections = list(raw && raw.sections).filter((x) => INTRO_TITLES.includes(x.title) && !used.has(x.title) && used.add(x.title))
    .map((x) => ({ title: x.title, text: chinese(x.text) })).filter((x) => x.text).sort((a, b) => INTRO_TITLES.indexOf(a.title) - INTRO_TITLES.indexOf(b.title));
  const timeline = list(raw && raw.timeline).map((x) => ({ when: String(x.when || '').normalize('NFKC').replace(/\s+/g, ''), text: chinese(x.text) }))
    .filter((x) => { if (!x.text) return false; const y = /\d{4}/.exec(x.when); return y && src.includes(y[0]); }).slice(0, 8);
  return { intro: sections.length ? { sections, timeline } : null, bad };
}

// 與 server.js 的 listening_history.base_title 定義相同:剝掉第一個括號 (半形或全形) 起的尾綴
const BASE_TITLE_SQL = "TRIM(CASE WHEN instr(replace(title, '（', '('), '(') > 1 THEN substr(title, 1, instr(replace(title, '（', '('), '(') - 1) ELSE title END)";
const { baseTitle } = A;

// 網路解讀找不到時,隔這麼久才再搜一次 (搜尋與爬蟲都花時間和額度;但新文章會出現,不能永久負快取)
const READINGS_RETRY_MS = 7 * 24 * 3600 * 1000;
// Wikipedia 查無此頁:新歌過一陣子常常就有頁面了
const WIKI_ARTIST_V = 2;   // = wiki_info.py 的 ARTIST_V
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

  const stopped = (signal) => new Promise((r) => (signal.aborted ? r({}) : signal.addEventListener('abort', () => r({}), { once: true })));

  function init() {
    const log = (e) => { if (e) console.error('explore 建表失敗:', e.message); };
    db.run('CREATE TABLE IF NOT EXISTS song_analysis (artist TEXT, title TEXT, data TEXT, lyrics_hash TEXT, model TEXT, created_at INTEGER, PRIMARY KEY (artist, title))', log);
    db.run('CREATE TABLE IF NOT EXISTS song_info (artist TEXT, title TEXT, data TEXT, fetched_at INTEGER, PRIMARY KEY (artist, title))', log);
    db.run('CREATE TABLE IF NOT EXISTS artist_info (artist TEXT PRIMARY KEY, data TEXT, fetched_at INTEGER)', log);
    // 合作曲的全部歌手 (JSON 陣列,第一位 = artist)。歌詞與播放紀錄都只記在第一位底下,這張表讓其他人也找得到
    db.run('CREATE TABLE IF NOT EXISTS song_artists (artist TEXT, title TEXT, names TEXT, PRIMARY KEY (artist, title))', log);
    // 使用者手改的譯文,line = normalizeLine(歌詞行)。跟 word_corrections 同一類:親手打的,任何清除都不碰,重新分析也不會蓋掉
    db.run('CREATE TABLE IF NOT EXISTS translation_edits (artist TEXT, title TEXT, line TEXT, text TEXT, PRIMARY KEY (artist, title, line))', log);
    db.run('CREATE TABLE IF NOT EXISTS song_readings (artist TEXT, title TEXT, data TEXT, fetched_at INTEGER, PRIMARY KEY (artist, title))', log);
    db.run('CREATE TABLE IF NOT EXISTS artist_essays (artist TEXT PRIMARY KEY, data TEXT, created_at INTEGER)', log);
    db.run('CREATE TABLE IF NOT EXISTS listening_reviews (period TEXT, range_key TEXT, data TEXT, created_at INTEGER, PRIMARY KEY (period, range_key))', log);
  }

  // 媒體監控每 0.1 秒更新一次,同一首只寫一次
  const remembered = new Map();
  function rememberArtists(title, names) {
    const key = `${names[0]}|||${title}`, value = JSON.stringify(names);
    if (remembered.get(key) === value) return;
    remembered.set(key, value);
    db.run('INSERT OR REPLACE INTO song_artists (artist, title, names) VALUES (?, ?, ?)', [names[0], title, value],
      (e) => { if (e) { remembered.delete(key); console.error('合作歌手寫入失敗:', e.message); } });
  }
  // 有歌詞的合作曲 × 掛名的其他歌手:[{ guest, artist, title, plays, analyzed, data }]
  async function guestSongs(name) {
    const rows = await all(`SELECT s.artist, s.title, s.names, a.data FROM song_artists s
      JOIN cache c ON c.artist = s.artist AND c.title = s.title AND c.lyrics IS NOT NULL AND c.lyrics != ''
      LEFT JOIN song_analysis a ON a.artist = s.artist AND a.title = s.title`);
    const out = [];
    for (const r of rows) {
      const guests = [...new Set(parse(r.names) || [])].filter((n) => n !== r.artist && (!name || n === name));
      if (!guests.length) continue;
      const h = await get(`SELECT COUNT(*) AS plays, datetime(MIN(played_at), 'localtime') AS first FROM listening_history
        WHERE artist = ? AND ${BASE_TITLE_SQL} = ?`, [r.artist, baseTitle(r.title)]);
      for (const guest of guests) out.push({ guest, artist: r.artist, title: r.title, data: r.data, plays: h.plays, first: h.first });
    }
    return out;
  }

  // {正規化歌詞行: 手改的譯文}
  const translationEdits = (artist, title) => all('SELECT line, text FROM translation_edits WHERE artist = ? AND title = ?', [artist, title])
    .then((rows) => Object.fromEntries(rows.map((r) => [r.line, r.text])), () => ({}));

  async function loadSong(artist, title) {
    const r = await getLyrics(title, artist);
    const lines = A.parseLyricLines(r && r.lyrics);
    const s = { title: (r && r.title) || title, artist: (r && r.artist) || artist, lines, chinese: A.isChineseSong(lines) };
    const edits = await translationEdits(s.artist, s.title);
    // edited:畫面上優先於 AI 譯文,也才知道要不要給「還原」
    for (const l of lines) { const t = edits[normalizeLine(l.text)]; if (t) { l.trans = t; l.edited = true; } }
    return s;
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
    const na = await get('SELECT names FROM song_artists WHERE artist = ? AND title = ?', [s.artist, s.title]).catch(() => null);
    const artists = (na && parse(na.names)) || [s.artist];
    if (!s.lines.length) return { title: s.title, artist: s.artist, artists, lines: [], noLyrics: true, chinese: false, analysis: null, stale: false, stats, hasKey: keyOk };
    const row = await get('SELECT data, lyrics_hash FROM song_analysis WHERE artist = ? AND title = ?', [s.artist, s.title]);
    const rd = await get('SELECT data, fetched_at FROM song_readings WHERE artist = ? AND title = ?', [s.artist, s.title]).catch(() => null);
    const stored = row ? parse(row.data) : null;
    const stale = !!row && row.lyrics_hash !== A.lyricsHash(s.lines);
    const key = `${s.artist}|||${s.title}`;
    const started = analyzeStart.get(key);
    return {
      analyzingMs: started ? Date.now() - started : 0,
      title: s.title, artist: s.artist, artists, lines: s.lines, chinese: s.chinese, hasKey: keyOk,
      readings: rd && !readingsOld(parse(rd.data)) ? parse(rd.data) : null,   // 舊版規則的可能在講別首歌,重整好之前不顯示
      readingsPending: readingsPending(key, !!rd && readingsOld(parse(rd.data))),
      readingsDue: !rd ? 'new' : readingsOld(parse(rd.data)) ? 'redo' : readingsExpired(parse(rd.data), rd.fetched_at) && 'new',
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
      if (old && (Object.keys(old).length ? 'zh' in old && (kind === 'song' || old.v >= WIKI_ARTIST_V) : Date.now() - row.fetched_at < WIKI_RETRY_MS)) return old;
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
  const readingsOld = (d) => !!(d && Array.isArray(d.points) && d.points.length && d.v !== A.READINGS_V);
  const readingsExpired = (d, at) => !d || !Array.isArray(d.points) || readingsOld(d) || (!d.points.length && Date.now() - at >= READINGS_RETRY_MS);
  function readings(artist, title, lang, signal) {
    const key = `${artist}|||${title}`, stage = (x) => readingStage.set(key, x);
    return once(`readings:${key}`, async () => {
      const row = await get('SELECT data, fetched_at FROM song_readings WHERE artist = ? AND title = ?', [artist, title]);
      const cached = row && parse(row.data);
      if (row && !readingsExpired(cached, row.fetched_at)) return cached;
      if (!canSearch()) return null;
      // 舊版規則整理的:文章網址還在,重爬重整就好,不必再搜一次 (爬不到才重搜)
      const redo = readingsOld(cached) && await runArticles((cached.sources || []).map((s) => s.url), artist, title);
      let got = redo && Array.isArray(redo.articles) && redo.articles.length ? redo : null;
      if (!got) {
        stage('search');
        const hits = await ai.searchWeb(A.readingsSearchPrompt(title, artist, lang), signal);
        if (hits === null) return null;
        stage('read');
        got = hits.length ? await runArticles(hits.map((h) => h.uri), artist, title) : { articles: [] };
      }
      if (!got || !Array.isArray(got.articles)) return null;
      const others = (await all('SELECT title FROM cache WHERE artist = ? AND title <> ?', [artist, title])).map((r) => r.title);
      let data = { v: A.READINGS_V, points: [], sources: [] };
      // 有幾點被檢查擋掉 (引文抄錯篇、說明寫成日文) 就重問一次,留通過比較多的那份;重問失敗不影響第一份
      for (let i = 0; got.articles.length && i < 2; i++) {
        const raw = await ai.generateJson(A.buildReadingsPrompt({ title, artist, articles: got.articles }), A.READINGS_SCHEMA, signal)
          .catch((e) => { if (!i || e.code === 'stopped') throw e; return null; });
        const one = A.validateReadings(raw, got.articles, { title, artist, others });
        if (one.points.length > data.points.length) data = one;
        if (!raw || !Array.isArray(raw.points) || one.points.length === raw.points.length) break;
      }
      await run('INSERT OR REPLACE INTO song_readings (artist, title, data, fetched_at) VALUES (?, ?, ?, ?)', [artist, title, JSON.stringify(data), Date.now()]);
      return data;
    }).finally(() => readingStage.delete(key));
  }

  // 網路解讀排成一條隊伍,一次只搜一首。滿載是整個搜尋服務滿載,所以一首碰到就整隊一起等,不是每首各自重試 ——
  // 「全部分析」跑二十幾首時,各自搜、各自重試會變成幾十次注定失敗的請求。
  // 只有滿載 (busy) 與逾時/失敗 (failed) 會重試;429 是方案沒額度、key 問題重試也沒用。
  const readingQueue = [];   // { key, artist, title, lang, n: 試過幾次, batch }
  const readingsTried = new Set();   // 這次開程式已經搜過的歌:打開歌曲頁時的補搜一首只做一次
  let readingNow = null, readingPause = null, readingFails = 0;
  const resumeReadings = () => { clearTimeout(readingPause); readingPause = null; void pumpReadings(); };
  // 頁面照這個寫現在到底在做什麼:queue 排隊、search 搜尋、read 整理找到的文章、retry 服務太忙等重試。
  // redo = 有舊版整理的文章:那次不搜尋,直接重讀 (以前一律寫「正在搜尋」,其實根本沒在搜)
  const readingStage = new Map();
  function readingsPending(key, redo) {
    if (inflight.has(`readings:${key}`)) return readingStage.get(key) || (redo ? 'read' : 'search');
    return readingQueue.some((j) => j.key === key) && (readingPause ? 'retry' : 'queue');
  }
  // batch = 全部分析排的:排隊尾、等滿載過去。單獨開的那首使用者正在看,插隊而且馬上試
  function queueReadings(artist, title, lang, batch = false) {
    const key = `${artist}|||${title}`;
    readingsTried.add(key);
    if (readingNow && readingNow.key === key) { if (!batch) readingNow.batch = false; return; }
    const at = readingQueue.findIndex((j) => j.key === key);
    if (batch) { if (at < 0) readingQueue.push({ key, artist, title, lang, n: 0, batch }); return void pumpReadings(); }
    if (at >= 0) readingQueue.splice(at, 1);
    readingQueue.unshift({ key, artist, title, lang, n: 0, batch });
    resumeReadings();
  }
  async function pumpReadings() {
    if (readingNow || readingPause || !readingQueue.length) return;
    const job = readingNow = readingQueue.shift();
    try {
      await readings(job.artist, job.title, job.lang, job.batch ? batchStop.signal : undefined);
      readingFails = 0;
    } catch (e) {
      if (e.code === 'stopped') {
        if (job.batch) readingsTried.delete(job.key);   // 之後打開那首歌還可以補搜
        else readingQueue.unshift(job);                 // 途中被使用者單獨打開過:還要,重搜
      }
      else if (e.code === 'quota') console.warn('網路解讀略過：這個帳號的 Gemini 方案沒有網路搜尋額度（429）');   // 搜尋的 429 不是「今天用完了」:免費方案 Gemini 3 以後的搜尋額度上限是 0
      else {
        const wait = ['busy', 'failed'].includes(e.code) ? READINGS_BACKOFF_MS[Math.min(readingFails++, READINGS_BACKOFF_MS.length - 1)] : 0;
        if (wait && job.n++ < READINGS_BACKOFF_MS.length) readingQueue.push(job);
        console.warn(`網路解讀失敗：${e.message}${e.code ? `（${e.code}）` : ''}${wait && readingQueue.length ? `，${Math.round(wait / 60000)} 分鐘後再試，還有 ${readingQueue.length} 首在等` : ''}`);
        if (wait && readingQueue.length) { readingPause = setTimeout(resumeReadings, wait); if (readingPause.unref) readingPause.unref(); }
      }
    }
    readingNow = null;
    void pumpReadings();
  }

  // 「全部分析」的停止:中斷跑到一半的那首、它的 AI 請求,以及它排的網路搜尋。單獨分析的歌不受影響
  let batchStop = new AbortController();
  function stopBatch() {
    batchStop.abort();
    batchStop = new AbortController();
    for (let i = readingQueue.length - 1; i >= 0; i--) if (readingQueue[i].batch) readingsTried.delete(readingQueue.splice(i, 1)[0].key);
    if (!readingQueue.length) { clearTimeout(readingPause); readingPause = null; }
  }

  // 中日兩版一起給:兩版常常各有對方沒寫的段落,只給一版摘要就少一塊
  const wikiText = (data, field) => ((data && [['日文版', data[field]], ['中文版', data.zh && data.zh.text]]) || [])
    .filter(([, t]) => String(t || '').trim()).map(([k, t]) => `【${k}】\n${t}`).join('\n\n');
  async function songSummary(data, signal) {
    const text = wikiText(data, 'background');
    if (!text || data.summary) return { text: (data && data.summary) || '', fresh: false };
    const r = await ai.generateJson(summaryPrompt('歌曲背景', text), SUMMARY_SCHEMA, signal);
    return { text: String((r && r.summary) || '').trim(), fresh: true };
  }
  // 歌手介紹:分析歌曲時順便做,歌手頁還沒有時也會自己要 (只花一次請求,做完就存著)。
  // 以前存的 summary 是一整段,沒有 intro 就重新整理;整理好之前頁面先顯示舊的
  function artistIntro(artist, data, signal) {
    return once(`summary:${artist}`, async () => {
      const text = wikiText(data, 'bio');
      if (!text || data.intro) return (data && data.intro) || null;
      const ask = async () => validateIntro(await ai.generateJson(introPrompt(text), INTRO_SCHEMA, signal), text, artist);
      let r = await ask();
      if (r.bad) {   // 有整句日文就重問一次,重問失敗或更糟就用第一次的
        const again = await ask().catch((e) => { if (e.code === 'stopped') throw e; return r; });
        if (again.intro && (!r.intro || again.bad < r.bad)) r = again;
      }
      const { intro } = r;
      if (intro) await run('UPDATE artist_info SET data = ? WHERE artist = ?', [JSON.stringify({ ...data, intro }), artist]);
      return intro;
    });
  }

  // 歌詞解析一成功就先存;後面的背景摘要失敗 (多半是額度) 只少那一段,下次分析會補
  function analyze(artist, title, batch = false) {
    const key = `${artist}|||${title}`;
    if (!analyzeStart.has(key)) analyzeStart.set(key, Date.now());
    return once(`analyze:${key}`, () => analyzeNow(artist, title, batch).finally(() => analyzeStart.delete(key)));
  }
  async function analyzeNow(artist, title, batch) {
      const signal = batch ? batchStop.signal : undefined;
      const s = await loadSong(artist, title);
      if (!s.lines.length) throw new AiError('failed', '這首歌沒有歌詞，無法分析');
      // 網路解讀跟歌詞解析並行 (它要搜尋 + 爬好幾頁,最慢);失敗只少一塊,不擋分析
      // 也不等它:Gemma 搜一次要一兩分鐘,它在背景寫進 DB,頁面自己輪詢
      if (!(signal && signal.aborted)) queueReadings(s.artist, s.title, A.songLang(s.lines, s.chinese), batch);
      // 跨曲母題:這位歌手在歌詞庫裡的其他歌 vs 整個庫。查詢失敗就不給,不擋分析
      const motifs = await all("SELECT artist, title, lyrics FROM cache WHERE lyrics IS NOT NULL AND lyrics != ''")
        .then((rows) => A.artistMotifs(s.lines, rows.filter((r) => r.artist === s.artist && r.title !== s.title), rows))
        .catch(() => []);
      const raw = await ai.generateJson(A.buildSongPrompt({ title: s.title, artist: s.artist, lines: s.lines, motifs }), A.songSchema(s.lines.length), signal);
      // 翻譯另外問一次 (理由見 buildTranslationPrompt)。失敗不丟掉已經花掉的解析:歌詞沒變就沿用上次的譯文,不然退回平台譯文
      const tr = s.chinese ? null : await ai.generateJson(A.buildTranslationPrompt(s), A.TRANSLATION_SCHEMA, signal).catch(async (e) => {
        if (e.code === 'stopped') throw e;   // 按了停止:不存缺翻譯的半份,那首留在「還沒分析」
        console.warn(`AI 翻譯略過：${e.message}`);
        const old = await get('SELECT data, lyrics_hash FROM song_analysis WHERE artist = ? AND title = ?', [s.artist, s.title]);
        return old && old.lyrics_hash === A.lyricsHash(s.lines) ? parse(old.data) : null;
      });
      const analysis = A.validateAnalysis({ ...raw, translations: tr && tr.translations }, s.lines);
      if (!analysis.summary.length && !analysis.sections.length) throw new AiError('failed');   // 形狀全錯的空殼不快取
      await run('INSERT OR REPLACE INTO song_analysis (artist, title, data, lyrics_hash, model, created_at) VALUES (?, ?, ?, ?, ?, ?)',
        [s.artist, s.title, JSON.stringify(analysis), A.lyricsHash(s.lines), ai.model(), Date.now()]);
      analyzeStart.delete(`${artist}|||${title}`);   // 結果已經讀得到:這時打開頁面的人不該再看到「分析中」,後面只剩背景摘要
      autoPausedUntil = 0;             // AI 又能用了,自動分析恢復
      onAnalyzed(s.artist, s.title);   // 歌詞區/島改用 AI 譯文:正在播的這首要立刻重推

      // 走 info():DB 沒有就爬,跟同時進行的爬蟲共用同一個 once()
      const { song: songData, artist: artistData } = await (signal ? Promise.race([info(s.artist, s.title), stopped(signal)]) : info(s.artist, s.title)).catch(() => ({}));   // 爬蟲停不下來,按了停止就不等它
      const skip = (e) => { console.warn(`背景摘要略過：${e.message}`); return { text: '', fresh: false }; };
      const songSum = await songSummary(songData, signal).catch(skip);
      await artistIntro(s.artist, artistData, signal).catch(skip);
      if (songSum.fresh) await run('UPDATE song_info SET data = ? WHERE artist = ? AND title = ?', [JSON.stringify({ ...songData, summary: songSum.text }), s.artist, s.title]);
      return { analysis, songSummary: songSum.text };
  }

  async function artistView(name) {
    const [guests, infoRow, analyzedRows, playRows, cacheRows, first] = await Promise.all([
      guestSongs(name),
      get('SELECT data FROM artist_info WHERE artist = ?', [name]),
      all('SELECT title, data FROM song_analysis WHERE artist = ?', [name]),
      all(`SELECT ${BASE_TITLE_SQL} AS title, COUNT(*) AS plays FROM listening_history WHERE artist = ? GROUP BY 1`, [name]),   // Live / feat. 併成同一首,同 songView
      all("SELECT title FROM cache WHERE artist = ? AND lyrics IS NOT NULL AND lyrics != ''", [name]),
      get("SELECT datetime(MIN(played_at), 'localtime') AS t FROM listening_history WHERE artist = ?", [name]),
    ]);
    const byTitle = new Map(playRows.map((r) => [r.title, r.plays]));
    const playsOf = (r) => (r.guest ? r.plays : byTitle.get(baseTitle(r.title))) || 0;
    // 合作曲帶著自己的 artist:連結與分析都要用歌詞存在的那個名字
    const by = (r) => (r.guest ? { artist: r.artist } : {});
    const emotions = {};
    const analyzed = [...analyzedRows, ...guests.filter((g) => g.data)].map((r) => {
      const d = current(parse(r.data)) || {};
      for (const e of d.emotions || []) emotions[e] = (emotions[e] || 0) + 1;
      return { title: r.title, ...by(r), outdated: !d.v, emotions: d.emotions || [], plays: playsOf(r) };
    }).sort((a, b) => b.plays - a.plays);
    const done = new Set(analyzedRows.map((r) => r.title));
    const pending = [...cacheRows.filter((r) => !done.has(r.title)), ...guests.filter((g) => !g.data)].map((r) => ({ title: r.title, ...by(r), plays: playsOf(r) })).sort((a, b) => b.plays - a.plays);
    const heard = [...playRows, ...guests];
    const top = heard.slice().sort((a, b) => b.plays - a.plays)[0];
    return {
      artist: name, hasKey: !!hasKey(), info: (infoRow && parse(infoRow.data)) || {}, emotions,
      analyzed, pending,
      plays: heard.reduce((n, r) => n + r.plays, 0), topSong: top && top.plays ? top.title : null,
      firstPlayed: [first && first.t, ...guests.map((g) => g.first)].filter(Boolean).sort()[0] || null,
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

  // ---- 問這首歌 ----
  // 對話留在頁面 (sessionStorage),這裡不存;每問一次一個請求
  async function ask({ artist, title, line, question, history }) {
    const s = await loadSong(artist, title);
    if (!s.lines.length) throw new AiError('failed', '這首歌沒有歌詞，沒辦法回答');
    const one = async (sql, p) => { const r = await get(sql, p).catch(() => null); return (r && parse(r.data)) || {}; };
    const [song, art, rd] = await Promise.all([
      one('SELECT data FROM song_info WHERE artist = ? AND title = ?', [s.artist, s.title]),
      one('SELECT data FROM artist_info WHERE artist = ?', [s.artist]),
      one('SELECT data FROM song_readings WHERE artist = ? AND title = ?', [s.artist, s.title]).then((d) => (readingsOld(d) ? {} : d)),
    ]);
    const cut = (t) => String(t || '').trim().slice(0, 2500);
    const sources = [
      { label: '歌曲背景', text: cut(song.background), url: song.url },
      { label: '歌曲背景', text: cut(song.zh && song.zh.text), url: song.zh && song.zh.url },
      { label: '歌手介紹', text: cut(art.bio), url: art.url },
      { label: '歌手介紹', text: cut(art.zh && art.zh.text), url: art.zh && art.zh.url },
      ...(rd.sources || []).map((x, i) => ({ label: x.site || '網路解讀', url: x.url, text: (rd.points || []).filter((p) => p.source === i).map((p) => p.text).join('\n') })),
    ].filter((x) => x.text);
    const raw = await ai.generateJson(Q.buildAskPrompt({ ...s, line, question, sources, history }), Q.ASK_SCHEMA);
    return Q.validateAnswer(raw, s.lines, sources);
  }

  // ---- 歌手的創作剖析 ----
  // 同一首的 Live / feat. 只留歌名最短的那份,播放次數加總;常聽的在前
  function oneVersion(rows) {
    const best = new Map();
    for (const r of rows) {
      const k = `${r.artist}|||${baseTitle(r.title)}`, b = best.get(k);
      if (!b) best.set(k, r);
      else { const keep = r.title.length < b.title.length ? r : b; keep.plays = r.plays + b.plays; best.set(k, keep); }
    }
    return [...best.values()].sort((a, b) => b.plays - a.plays);
  }
  const essaySongs = async (name) => oneVersion(await all(`SELECT c.artist, c.title, c.lyrics,
      (SELECT COUNT(*) FROM listening_history h WHERE h.artist = c.artist AND h.title = c.title) AS plays
    FROM cache c WHERE c.artist = ? AND c.lyrics IS NOT NULL AND c.lyrics != ''`, [name]))
    .map((r) => ({ ...r, lyrics: toTraditional(r.lyrics) }))   // 同其他讀取點:cache 裡的舊歌詞可能是簡體
    .map((r) => ({ title: r.title, lyrics: r.lyrics, lines: A.parseLyricLines(r.lyrics) })).filter((s) => s.lines.length);
  // 存著的每次讀出來都對現在的歌詞再驗一次:歌詞換過、歌名改過的引文不可以留著
  async function essayView(name) {
    const songs = await essaySongs(name), row = await get('SELECT data, created_at FROM artist_essays WHERE artist = ?', [name]).catch(() => null);
    const d = row && parse(row.data), points = d ? Q.validateEssay(d, songs).points : [];
    return { songs: songs.length, min: Q.ESSAY_MIN_SONGS, max: Q.ESSAY_SONGS, essay: points.length ? { points, used: d.used, titles: Array.isArray(d.titles) ? d.titles : [], newer: Math.max(0, songs.length - d.songs) } : null };
  }
  const essayStart = new Map();
  async function writeEssay(name) {
    const songs = await essaySongs(name);
    if (songs.length < Q.ESSAY_MIN_SONGS) throw new AiError('failed', `要有 ${Q.ESSAY_MIN_SONGS} 首以上的歌詞才看得出習慣`);
    const used = songs.slice(0, Q.ESSAY_SONGS);
    const motifs = A.artistMotifs(used.flatMap((s) => s.lines), used, await lyricRows(), { max: 15, minSongs: 3 }).map((m) => m.term);
    const { points } = Q.validateEssay(await ai.generateJson(Q.buildEssayPrompt({ artist: name, songs: used, motifs }), Q.ESSAY_SCHEMA), used);
    if (points.length < 2) throw new AiError('failed', 'AI 這次沒有寫出有根據的內容，請再試一次');   // 不蓋掉原本那份
    await run('INSERT OR REPLACE INTO artist_essays (artist, data, created_at) VALUES (?, ?, ?)', [name, JSON.stringify({ points, used: used.length, titles: used.map((s) => s.title), songs: songs.length }), Date.now()]);
    return essayView(name);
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
          queueReadings(v.artist, v.title, A.songLang(v.lines, v.chinese));
          v.readingsPending = readingsPending(`${v.artist}|||${v.title}`, v.readingsDue === 'redo');
        }
        res.json(v);
      } catch (e) { fail(res, e); }
    });
    app.get('/api/explore/info', async (req, res) => {
      const { artist, title } = req.query;
      if (!need(res, artist)) return;
      try { res.json(await info(String(artist), title ? String(title) : '')); } catch (e) { fail(res, e); }
    });
    app.post('/api/explore/artist-intro', async (req, res) => {
      const name = String((req.body || {}).name || '');
      if (!need(res, name)) return;
      try { res.json({ intro: await artistIntro(name, await cachedWiki('artist', name)) }); } catch (e) { fail(res, e); }
    });
    app.post('/api/explore/analyze', async (req, res) => {
      const { artist, title, join, batch } = req.body || {};
      if (!need(res, artist, title)) return;
      // join = 頁面離開又回來,只是要接上正在跑的那次。已經跑完就直接回,不可以再花一次額度
      if (join && !inflight.has(`analyze:${artist}|||${title}`)) return res.json({ done: true });
      try { res.json(await analyze(String(artist), String(title), !!batch)); } catch (e) { fail(res, e); }
    });
    app.post('/api/explore/analyze/stop', (req, res) => { stopBatch(); res.json({ ok: true }); });
    app.post('/api/explore/ask', async (req, res) => {
      const { artist, title, line, question, history } = req.body || {};
      const text = String(question || '').trim().slice(0, 300);
      if (!need(res, artist, title, text)) return;
      const past = (Array.isArray(history) ? history : []).slice(-3).map((h) => ({ q: String((h && h.q) || '').slice(0, 300), a: String((h && h.a) || '').slice(0, 800) }));
      try { res.json(await ask({ artist: String(artist), title: String(title), line: Number.isInteger(line) ? line : null, question: text, history: past })); } catch (e) { fail(res, e); }
    });
    app.get('/api/explore/artist-essay', async (req, res) => {
      if (!need(res, req.query.name)) return;
      const name = String(req.query.name);
      try { res.json({ ...(await essayView(name)), busyMs: essayStart.has(name) ? Date.now() - essayStart.get(name) : 0 }); } catch (e) { fail(res, e); }
    });
    app.post('/api/explore/artist-essay', async (req, res) => {
      if (!need(res, req.body && req.body.name)) return;
      const name = String(req.body.name);
      if (!essayStart.has(name)) essayStart.set(name, Date.now() - 1);   // 頁面離開又回來時接得上秒數 (0 = 沒在跑,所以先扣 1)
      try { res.json(await once(`essay:${name}`, () => writeEssay(name).finally(() => essayStart.delete(name)))); } catch (e) { fail(res, e); }
    });
    // 手改一句譯文。text 是空的 = 還原成自動翻譯。重複的歌詞共用同一筆
    app.post('/api/explore/translation', async (req, res) => {
      const { artist, title, line, text } = req.body || {};
      const key = normalizeLine(typeof line === 'string' ? line : '');
      if (!need(res, artist, title, key)) return;
      const t = String(text || '').replace(/\s+/g, ' ').trim().slice(0, 300);
      try {
        const pk = [String(artist), String(title), key];
        if (t) await run('INSERT OR REPLACE INTO translation_edits (artist, title, line, text) VALUES (?, ?, ?, ?)', [...pk, t]);
        else await run('DELETE FROM translation_edits WHERE artist = ? AND title = ? AND line = ?', pk);
        res.json({ success: true });
        onAnalyzed(pk[0], pk[1]);   // 正在播的話,歌詞區與島立刻換
      } catch (e) { fail(res, e); }
    });
    app.get('/api/explore/artists', async (req, res) => {
      // 歌庫列的是「有歌詞的歌」而不是「分析過的歌」—— 只列分析過的話,新安裝或沒設 key 的人看到的是一整頁空白
      try {
        const list = await all(`SELECT c.artist, COUNT(*) AS songs,
            (SELECT COUNT(*) FROM song_analysis a WHERE a.artist = c.artist) AS analyzed,
            (SELECT COUNT(*) FROM listening_history h WHERE h.artist = c.artist) AS plays
          FROM cache c WHERE c.lyrics IS NOT NULL AND c.lyrics != ''
          GROUP BY c.artist`);
        // own* = 自己掛主歌手的。合作曲同時列在好幾位底下,加總要用這個才不會重複算
        for (const r of list) { r.ownSongs = r.songs; r.ownAnalyzed = r.analyzed; }
        const byName = new Map(list.map((r) => [r.artist, r]));
        for (const g of await guestSongs()) {
          if (!byName.has(g.guest)) { byName.set(g.guest, { artist: g.guest, songs: 0, analyzed: 0, plays: 0, ownSongs: 0, ownAnalyzed: 0 }); list.push(byName.get(g.guest)); }
          const r = byName.get(g.guest);
          r.songs++; r.plays += g.plays; if (g.data) r.analyzed++;
        }
        res.json(list.sort((a, b) => b.plays - a.plays || b.songs - a.songs));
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

  return { register, autoAnalyze, init, rememberArtists, translationEdits };
}

module.exports = { createExplore };
