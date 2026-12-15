// 歌詞 AI 分析的純函式:行解析、prompt、結果驗證。獨立成檔讓測試 require 得到而不必起 server。
// 「行號」= parseLyricLines 回傳陣列的 index,全系統 (prompt / 回應 / 前端) 共用同一把。
const crypto = require('crypto');
const { stripRuby } = require('./translations');

// 順序即前端顏色順序 (EMOTION_COLORS 要一致,Task 7 測試釘住)
const EMOTIONS = ['懷念', '離別', '戀愛', '孤獨', '熱血', '療癒', '悲傷', '憤怒', '希望', '迷惘'];

const TS = /^\[(\d+):(\d+(?:\.\d+)?)\]/;

function parseLyricLines(lrcHtml) {
  const out = [];
  let last = null;                       // 最近一句歌詞,供 #TRANS# 掛回 (同時間戳才掛)
  for (const raw of String(lrcHtml || '').split(/\r?\n/)) {
    const m = raw.match(TS);
    if (!m) continue;
    const ms = Math.round((Number(m[1]) * 60 + Number(m[2])) * 1000);
    const body = raw.slice(m[0].length);
    if (body.startsWith('#TITLE#') || body.startsWith('#ROMAJI#') || body.startsWith('#WORDS#')) continue;
    if (body.startsWith('#TRANS#')) {
      if (last && last.ms === ms) last.trans = stripRuby(body.slice(7)).trim() || null;
      continue;
    }
    if (!body.trim()) continue;
    last = { ms, html: body, text: stripRuby(body), reading: rubyReading(body), trans: null };
    out.push(last);
  }
  return out;
}

// 注音寫成「漢字(かな)」給 AI 看:讀音跟一般讀法不同的詞 (本気→まじ) 多半是作詞者刻意的當て字。
// 只認 editable-ruby (furigana_inject 的讀音);kata-ruby 是片假名轉平假名,不是讀音資訊。
const RUBY = /<ruby class='editable-ruby'[^>]*>([^<]*)<rt>([^<]*)<\/rt><\/ruby>/g;
const rubyReading = (html) => stripRuby(String(html || '').replace(RUBY, (_, base, kana) => (kana ? `${base}(${kana})` : base)));

// 同一位歌手的其他歌裡反覆出現、本曲也有的漢字詞 —— 給 AI 當「跨曲母題」的線索,資料全是本地歌詞庫。
// 只留「在這位歌手的歌裡比在整個庫裡常見得多」的詞,不然 君/心/夢 這種每首都有的字會洗版。
// ponytail: 漢字連續串當詞,不分詞;要更準得接 fugashi,目前夠用。
const KANJI = /[\u4e00-\u9fff\u3005]+/g;
const termsOf = (lines) => new Set(lines.flatMap((l) => l.text.match(KANJI) || []));
function artistMotifs(lines, artistSongs, allSongs, { max = 8, minSongs = 2, ratio = 2 } = {}) {
  if (artistSongs.length < minSongs) return [];
  const df = (songs) => {
    const m = new Map();
    for (const s of songs) for (const t of termsOf(parseLyricLines(s.lyrics))) m.set(t, (m.get(t) || []).concat(s.title));
    return m;
  };
  const mine = df(artistSongs), all = df(allSongs);
  const out = [];
  for (const t of termsOf(lines)) {
    const titles = mine.get(t) || [];
    if (titles.length < minSongs) continue;
    const rateArtist = titles.length / artistSongs.length;
    const rateAll = (all.get(t) || []).length / Math.max(allSongs.length, 1);
    if (rateArtist >= rateAll * ratio) out.push({ term: t, titles, score: rateArtist / Math.max(rateAll, 1e-9) });
  }
  return out.sort((a, b) => b.titles.length - a.titles.length || b.score - a.score).slice(0, max)
    .map(({ term, titles }) => ({ term, count: titles.length, titles: titles.slice(0, 4) }));
}

const lyricsHash = (lines) => crypto.createHash('sha1').update(lines.map((l) => l.text).join('\n')).digest('hex');

function isChineseSong(lines) {
  const all = lines.map((l) => l.text).join('\n');
  if (/[\u3040-\u30ff]/.test(all)) return false;
  const han = (all.match(/[\u4e00-\u9fff]/g) || []).length;
  const latin = (all.match(/[A-Za-z]/g) || []).length;
  return han > latin;
}

const STR = { type: 'STRING' };
const SONG_SCHEMA = {
  type: 'OBJECT',
  properties: {
    emotions: { type: 'ARRAY', items: { type: 'STRING', enum: EMOTIONS } },
    themes: { type: 'ARRAY', items: STR },
    summary: STR,
    sections: {
      type: 'ARRAY',
      items: {
        type: 'OBJECT',
        properties: { label: STR, start: { type: 'INTEGER' }, end: { type: 'INTEGER' }, note: STR, repeatOf: { type: 'INTEGER', nullable: true } },
        required: ['label', 'start', 'end', 'note'],
      },
    },
    // Gemini responseSchema 不支援自由 key 的 map,改用陣列
    lineNotes: { type: 'ARRAY', items: { type: 'OBJECT', properties: { line: { type: 'INTEGER' }, note: STR }, required: ['line', 'note'] } },
    translations: { type: 'ARRAY', items: { type: 'OBJECT', properties: { line: { type: 'INTEGER' }, text: STR }, required: ['line', 'text'] } },
  },
  required: ['emotions', 'themes', 'summary', 'sections', 'lineNotes'],
};

function buildSongPrompt({ title, artist, lines, needTranslation, motifs = [] }) {
  const body = lines.map((l, i) => `${i}|${l.reading || l.text}|${l.trans || ''}`).join('\n');
  const hasReading = lines.some((l) => l.reading && l.reading !== l.text);
  return [
    `請分析這首歌:《${title}》 / ${artist}。全部用繁體中文,只根據歌詞本身。`,
    '【界線】可以解讀文本 (意象、情緒、敘事、雙關);不可以陳述歌詞以外的事實 —— 創作動機、真實事件、年份、作品的商業合作 (動畫/電影/廣告),即使你自認知道也不要寫。',
    `歌詞格式為「行號|歌詞|既有譯文」${hasReading ? ',漢字後的括號是唱出來的讀音 (人工注音)' : ''}:`,
    body,
    '',
    ...(hasReading ? ['讀音與該詞一般讀法不同的 (當て字,例如「本気(まじ)」「地球(ほし)」),是作詞者刻意讓寫法與讀音各帶一層意思,請在 lineNotes 說明兩層意思。讀音只是一般讀法的,不要特別註解。', ''] : []),
    ...(motifs.length ? [
      `同一位歌手的其他歌也反覆出現、本曲也有的詞 (取自使用者的歌詞庫):${motifs.map((m) => `${m.term} (${m.count || m.titles.length} 首,如 ${m.titles.join('、')})`).join(';')}`,
      '若與本曲意象相關,可在 summary 或 lineNotes 提到跨曲的呼應;不可推論歌曲之間有官方的故事或設定關聯。', '',
    ] : []),
    `1. emotions:從 ${EMOTIONS.join('、')} 挑 2~3 個,不可自創。`,
    '2. themes:最多 5 個主題詞,每個 12 字內。',
    '3. summary:一段話說明整首歌的大意。',
    '4. sections:把歌詞切成段落 (主歌/副歌/橋段…),start/end 是行號 (含頭尾、不重疊),note 說明「這段在講什麼」。重複出現的段落用 repeatOf 指向較早的段落 index,且 note 留空。',
    '5. lineNotes:只給有意象、典故或雙關的句子加註解 (約全曲三分之一),每筆 { line: 行號, note }。',
    ...(needTranslation ? ['6. 【補譯文】歌詞第三欄為空的句子,請在 translations 補上繁體中文譯文 (每筆 { line: 行號, text });已有譯文的不要重複。'] : []),
  ].join('\n');
}

const str = (v) => (typeof v === 'string' ? v.trim() : '');

// prompt 的【界線】之外的第二道:把「陳述歌詞以外事實」的句子剪掉,其餘句子留著。
// ponytail: 關鍵字比對,擋得到常見寫法擋不到換句話說;要更嚴得再跑一次 AI 審查。
const FACT_CLAIM = /\d{4}\s*年|據說|據傳|據報導|創作背景|靈感來自|是寫給|為了紀念|發行於|收錄於|主題曲|插曲|片尾曲|片頭曲|廣告歌|代言|(作者|作詞者|作曲者|歌手|樂團|本人)(曾|在訪談|表示|說過|坦言|透露|提到)/;
const dropFactClaims = (text) => (text.match(/[^。!?!?]+[。!?!?]*/g) || []).filter((s) => !FACT_CLAIM.test(s)).join('').trim();
const clean = (v) => dropFactClaims(str(v));

// 接受 [{line, note|text}] (Gemini 實際回的形狀) 或 {行號: 字串};行號只收非負整數
function noteMap(src, lineCount, filter = (t) => t) {
  const out = {};
  const put = (k, v) => {
    const i = typeof k === 'number' ? k : /^\d+$/.test(k) ? Number(k) : -1;
    const t = filter(str(v));
    if (Number.isInteger(i) && i >= 0 && i < lineCount && t) out[i] = t;
  };
  if (Array.isArray(src)) src.forEach((e) => e && put(e.line, e.note ?? e.text));
  else if (src && typeof src === 'object') Object.entries(src).forEach(([k, v]) => put(k, v));
  return out;
}

// 數字字串 ("0") 轉成數字,其餘原樣留給後面的整數檢查
const toInt = (v) => (typeof v === 'string' && /^\d+$/.test(v.trim()) ? Number(v) : v);

function validateAnalysis(raw, lineCount) {
  const r = raw && typeof raw === 'object' ? raw : {};
  const emotions = [...new Set((Array.isArray(r.emotions) ? r.emotions : []).filter((e) => EMOTIONS.includes(e)))].slice(0, 3);
  const themes = (Array.isArray(r.themes) ? r.themes : []).map(str).filter((t) => t && [...t].length <= 12).slice(0, 5);

  const cand = (Array.isArray(r.sections) ? r.sections : [])
    .map((s, orig) => ({ s: s && typeof s === 'object' ? { ...s, start: toInt(s.start), end: toInt(s.end), repeatOf: toInt(s.repeatOf) } : s, orig }))
    .filter(({ s }) => s && Number.isInteger(s.start) && Number.isInteger(s.end) && s.start >= 0 && s.start <= s.end && s.end < lineCount)
    .sort((a, b) => a.s.start - b.s.start);
  const sections = [];
  const finalIdx = new Map();            // 模型給的原始 index → 最終 index
  for (const { s, orig } of cand) {
    if (sections.length && s.start <= sections[sections.length - 1].end) continue;   // 與前一段重疊
    finalIdx.set(orig, sections.length);
    sections.push({ label: str(s.label), start: s.start, end: s.end, note: clean(s.note), repeatOf: s.repeatOf });
  }
  sections.forEach((s, i) => {
    const f = finalIdx.get(s.repeatOf);
    s.repeatOf = f !== undefined && f < i ? f : null;
  });

  return {
    emotions, themes, summary: clean(r.summary), sections,
    lineNotes: noteMap(r.lineNotes, lineCount, dropFactClaims), translations: noteMap(r.translations, lineCount),
  };
}

// ---- 網路上的解讀 (web_articles.py 爬回來的文章 → AI 整理) ----
// 與歌詞解析相反:這裡可以講事實,但每一點都要指出來源,並附一段**逐字**引文讓程式回查。
// 回查不過的點整個丟掉 —— 「有出處」不是 AI 自己說了算。
const READING_KINDS = ['creator', 'fan'];
const READINGS_SCHEMA = {
  type: 'OBJECT',
  properties: {
    points: {
      type: 'ARRAY',
      items: {
        type: 'OBJECT',
        properties: { text: STR, kind: { type: 'STRING', enum: READING_KINDS }, source: { type: 'INTEGER' }, quote: STR },
        required: ['text', 'kind', 'source', 'quote'],
      },
    },
  },
  required: ['points'],
};

// 日文關鍵字放前面:日文歌的考察與訪談幾乎都是日文寫的 (實測 春泥棒 搜到的 7 篇全是日文),只搜中文會漏掉大半
const readingsSearchPrompt = (title, artist) => [
  `搜尋解讀這首歌歌詞意義的文章:《${title}》 ${artist}。`,
  `先用日文搜尋:「${title} ${artist} 歌詞 考察」「${title} ${artist} 歌詞 意味」「${title} ${artist} インタビュー」;`,
  `再用中文搜尋:「${title} ${artist} 歌詞 解析」。`,
  '要的是考察、解說、創作者訪談;不要只有歌詞全文的網站、影片或購買頁面。',
].join('\n');

function buildReadingsPrompt({ title, artist, articles }) {
  return [
    `以下是網路上關於《${title}》 / ${artist} 的文章,編號 [0]~[${articles.length - 1}]。請整理成 3~6 個重點,全部用繁體中文。`,
    '- 只能根據這些文章的內容,不得補充文章裡沒有的事。',
    '- 每個重點只根據一篇文章:source 填它的編號,quote 從那篇文章**逐字複製**一段 10~60 字的原文 (原文是什麼語言就照抄,不要翻譯) 當作依據。',
    '- kind:重點來自創作者本人的說法 (訪談、官方解說) 填 creator;其他 (樂迷考察、心得) 填 fan。',
    '- 不同文章說法不同時,分成不同重點並列,不要自己判斷誰對。',
    '- 文章與這首歌無關、或沒有任何解讀內容,就回空陣列。',
    '',
    ...articles.map((a, i) => `[${i}] ${a.title || a.site}\n${a.text}`),
  ].join('\n\n');
}

const squash = (s) => String(s || '').normalize('NFKC').replace(/[\s「」『』"'“”‘’]/g, '').toLowerCase();

function validateReadings(raw, articles) {
  const src = articles.map((a) => squash(a.text));
  const seen = new Set();
  const points = [];
  for (const p of (raw && Array.isArray(raw.points) ? raw.points : [])) {
    if (!p || typeof p !== 'object') continue;
    const source = toInt(p.source), text = str(p.text), q = squash(p.quote);
    if (!Number.isInteger(source) || source < 0 || source >= articles.length || !text) continue;
    if ([...q].length < 6 || !src[source].includes(q)) continue;          // 引文在那篇文章裡找不到 = 沒有依據
    if (seen.has(text)) continue;
    seen.add(text);
    if (points.length >= 6) break;
    points.push({ text, kind: READING_KINDS.includes(p.kind) ? p.kind : 'fan', source });
  }
  // 只留有被引用到的來源,編號重排
  const used = [...new Set(points.map((p) => p.source))].sort((a, b) => a - b);
  const remap = new Map(used.map((s, i) => [s, i]));
  return {
    points: points.map((p) => ({ ...p, source: remap.get(p.source) })),
    sources: used.map((i) => ({ url: articles[i].url, site: articles[i].site, title: articles[i].title })),
  };
}

// ---- 聆聽回顧統計 (全用本地時間,不經 toISOString) ----
const pad = n => String(n).padStart(2, '0');
const dayKey = d => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
function parseLocal(str) {
  const m = /^(\d{4})-(\d{2})-(\d{2})(?:[ T](\d{2}):(\d{2}):(\d{2}))?/.exec(str || '');
  return m ? new Date(+m[1], +m[2] - 1, +m[3], +(m[4] || 0), +(m[5] || 0), +(m[6] || 0)) : null;
}

function periodRange(period, now) {
  const back = period === 'quarter' ? 2 : 0;
  const start = period === 'year' ? new Date(now.getFullYear(), 0, 1) : new Date(now.getFullYear(), now.getMonth() - back, 1);
  return { start, key: dayKey(start) };
}

const top = (map, n, mk) => [...map.entries()].sort((a, b) => b[1] - a[1]).slice(0, n).map(([k, v]) => mk(k, v));

function aggregateReview(rows, analysisMap, start) {
  const songs = new Set(), analyzed = new Set(), artists = new Map(), songPlays = new Map();
  const emotions = {}, themes = new Map(), weeks = new Map(), fresh = new Set();
  let seconds = 0;
  for (const r of rows) {
    const key = `${r.artist}|||${r.title}`;
    const a = analysisMap.get(key);
    const emos = a && a.emotions && a.emotions.length ? a.emotions : ['未分析'];
    seconds += r.duration || 0;
    songs.add(key);
    if (a) analyzed.add(key);
    artists.set(r.artist, (artists.get(r.artist) || 0) + 1);
    songPlays.set(key, (songPlays.get(key) || 0) + 1);
    for (const e of emos) emotions[e] = (emotions[e] || 0) + 1;
    for (const t of (a && a.themes) || []) themes.set(t, (themes.get(t) || 0) + 1);
    const d = parseLocal(r.played_at);
    if (d) {
      const ws = new Date(d.getFullYear(), d.getMonth(), d.getDate() - ((d.getDay() + 6) % 7));
      const wk = dayKey(ws);
      const w = weeks.get(wk) || { weekStart: wk, emotions: {} };
      for (const e of emos) w.emotions[e] = (w.emotions[e] || 0) + 1;
      weeks.set(wk, w);
    }
    const f = parseLocal(r.first_play_ever);
    if (f && f >= start) fresh.add(r.artist);
  }
  return {
    plays: rows.length, minutes: Math.round(seconds / 60), songs: songs.size, analyzedSongs: analyzed.size,
    topArtists: top(artists, 5, (artist, plays) => ({ artist, plays })),
    topSongs: top(songPlays, 5, (k, plays) => { const [artist, title] = k.split('|||'); return { artist, title, plays }; }),
    emotions,
    themes: top(themes, 5, (theme, plays) => ({ theme, plays })),
    weeks: [...weeks.values()].sort((a, b) => a.weekStart.localeCompare(b.weekStart)),
    newArtists: [...fresh],
  };
}

function buildReviewPrompt(stats, periodLabel) {
  return `你是音樂聆聽回顧的撰稿人。以下是使用者${periodLabel}的聆聽統計(JSON)。
請用繁體中文寫 150~250 字的回顧:具體引用數字(播放次數、分鐘、歌手、歌曲),並提到各週情緒的變化趨勢。
只能根據統計裡有的資料,不得編造統計裡沒有的事;「未分析」代表尚未分析的歌。語氣自然,不要條列。

${JSON.stringify(stats)}`;
}

module.exports = { READINGS_SCHEMA, readingsSearchPrompt, buildReadingsPrompt, validateReadings, EMOTIONS, parseLyricLines, rubyReading, artistMotifs, dropFactClaims, lyricsHash, isChineseSong, SONG_SCHEMA, buildSongPrompt, validateAnalysis, periodRange, aggregateReview, buildReviewPrompt };
