// 歌詞 AI 分析的純函式:行解析、prompt、結果驗證。獨立成檔讓測試 require 得到而不必起 server。
// 「行號」= parseLyricLines 回傳陣列的 index,全系統 (prompt / 回應 / 前端) 共用同一把。
const crypto = require('crypto');
const { stripRuby, normalizeLine } = require('./translations');
const { toTaiwanPhrases, fixJapaneseForms } = require('./s2t');

// 順序即前端顏色順序 (EMOTION_COLORS 要一致,Task 7 測試釘住)
const EMOTIONS = ['懷念', '離別', '戀愛', '孤獨', '熱血', '療癒', '悲傷', '憤怒', '希望', '迷惘'];

const TS = /^\[(\d+):(\d+(?:\.\d+)?)\]/;

function parseLyricLines(lrcHtml) {
  const out = [];
  const rows = String(lrcHtml || '').split(/\r?\n/);
  // 整份都沒有時間戳 = 純文字歌詞:一行一句、ms 是 null (不能跟著播放,但照樣能讀、能分析)
  const plain = !rows.some((r) => TS.test(r));
  let last = [];                         // 最近一句歌詞 (一行多個時間戳就有好幾份),供 #TRANS# 掛回 (同時間戳才掛)
  let multi = false;
  for (const raw of rows) {
    const times = [];
    let body = raw;
    for (let m; (m = body.match(TS)); body = body.slice(m[0].length)) times.push(Math.round((Number(m[1]) * 60 + Number(m[2])) * 1000));
    if (plain) { if (/^\[[a-z]+:/i.test(body)) continue; times.push(null); }   // [ar:…] 這種標頭不是歌詞
    if (!times.length) continue;
    if (body.startsWith('#TITLE#') || body.startsWith('#ROMAJI#') || body.startsWith('#WORDS#')) continue;
    if (body.startsWith('#TRANS#')) {
      for (const l of last) if (times.includes(l.ms)) l.trans = stripRuby(body.slice(7)).trim() || null;
      continue;
    }
    if (!body.trim()) continue;
    last = times.map((ms) => ({ ms, html: body, text: stripRuby(body), reading: rubyReading(body), trans: null }));
    if (last.length > 1) multi = true;
    out.push(...last);
  }
  return multi ? out.sort((a, b) => a.ms - b.ms) : out;   // [00:10][00:50]副歌:展開之後照時間排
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

// 分析過的歌,歌詞區/靈動島/行動版整首改用 AI 譯文 (平台譯文常跨行重組、錯位)。
// 回傳 mergeTranslations 吃的 {正規化行: 譯文};歌詞換過 (hash 不同) 或沒有譯文就回 null,呼叫端退回平台譯文。
// **整首換,不逐行混用**:兩份譯文的人稱、語氣不同,混著接起來前後句讀不順。
function aiTranslationMap(stored, lyricsHashStored, html) {
  const tr = stored && stored.translations;
  if (!tr || !Object.keys(tr).length) return null;
  const lines = parseLyricLines(html);
  if (!lines.length || lyricsHash(lines) !== lyricsHashStored) return null;
  const map = {};
  lines.forEach((l, i) => { if (tr[i]) map[normalizeLine(l.text)] = tr[i]; });
  return Object.keys(map).length ? map : null;
}

function isChineseSong(lines) {
  const all = lines.map((l) => l.text).join('\n');
  if (/[\u3040-\u30ff]/.test(all)) return false;
  const han = (all.match(/[\u4e00-\u9fff]/g) || []).length;
  const latin = (all.match(/[A-Za-z]/g) || []).length;
  return han > latin;
}

// 情緒的定義:只給十個詞的話,相近的幾組 (孤獨/悲傷、離別/懷念) 界線全看 AI 當下的手感,
// 換一次模型或重跑一次就換一個答案 (實測 Haiku 與 Gemini 5 段只有 2 段相同)
const EMOTION_DEFS = {
  懷念: '回頭看已經過去的人事物,帶著珍惜',
  離別: '正在或即將和某人、某段關係分開 (重點在「分開」這件事)',
  戀愛: '喜歡、心動、兩人之間的親密',
  孤獨: '身邊沒有人,或沒有人懂自己 (重點在「一個人」)',
  熱血: '鬥志、衝勁、要往前衝',
  療癒: '被安慰、放下、平靜下來',
  悲傷: '失去之後的難過與痛 (重點在「痛」)',
  憤怒: '不滿、反抗,對人或世界生氣',
  希望: '相信之後會變好、往前看',
  迷惘: '不知道該怎麼辦,對自己或未來感到困惑',
};
// 強度的基準:沒有基準的話曲線高低全憑手感,每段都落在 3~4,曲線就是一條平線
const INTENSITY_GUIDE = '1 = 平淡敘述,交代場景、幾乎不帶情緒;2 = 輕微,情緒藏在字裡行間;3 = 明顯但克制;4 = 強烈、直接說出口 (吶喊、哭訴、告白);5 = 全曲最激烈的高點,整首最多兩段給 5。看的是歌詞本身的情緒張力,不是旋律。';

const STR = { type: 'STRING' };
const SONG_SCHEMA = {
  type: 'OBJECT',
  properties: {
    emotions: { type: 'ARRAY', items: { type: 'STRING', enum: EMOTIONS } },
    themes: { type: 'ARRAY', items: STR },
    summary: STR,
    perspective: STR,
    keywords: { type: 'ARRAY', items: { type: 'OBJECT', properties: { word: STR, line: { type: 'INTEGER' }, note: STR }, required: ['word', 'line', 'note'] } },
    sections: {
      type: 'ARRAY',
      items: {
        type: 'OBJECT',
        properties: {
          label: STR, start: { type: 'INTEGER' }, end: { type: 'INTEGER' }, note: STR, repeatOf: { type: 'INTEGER', nullable: true },
          emotion: { type: 'STRING', enum: EMOTIONS }, intensity: { type: 'INTEGER' },
        },
        required: ['label', 'start', 'end', 'note', 'emotion', 'intensity'],
      },
    },
    // Gemini responseSchema 不支援自由 key 的 map,改用陣列
    lineNotes: { type: 'ARRAY', items: { type: 'OBJECT', properties: { line: { type: 'INTEGER' }, note: STR }, required: ['line', 'note'] } },
    translations: { type: 'ARRAY', items: { type: 'OBJECT', properties: { line: { type: 'INTEGER' }, text: STR }, required: ['line', 'text'] } },
  },
  required: ['emotions', 'themes', 'summary', 'perspective', 'keywords', 'sections', 'lineNotes'],
  // 先讀懂再翻:AI 照欄位順序一路寫下去,譯文排最後,寫到譯文時整首的解析已經在它眼前。
  // Gemini 不給這個就照字母排 (lineNotes 會排在 summary 前面)
  propertyOrdering: ['summary', 'perspective', 'themes', 'emotions', 'sections', 'keywords', 'lineNotes', 'translations'],
};

// Gemini 會偷懶 (實測 68 句只給 6 則註解、一段 18 行):依歌詞行數算出最低數量,寫進 schema 的 minItems 也寫進 prompt
// 下限是為了擋偷懶 (實測 68 句只給 6 則),但壓太高會逼出換句話說的湊數註解 (4 成時實測約一半是空話),所以取 1/3
const minNotes = (n) => Math.max(3, Math.ceil(n / 3));
const minSections = (n) => Math.max(2, Math.ceil(n / 8));
// 要翻的句子 = 每種不同的歌詞只翻第一次 (副歌重複的照抄,validateAnalysis 補回去)
const firstOccurrences = (lines) => {
  const seen = new Set();
  return lines.map((l, i) => [i, String(l.text || '').trim()]).filter(([, t]) => t && !seen.has(t) && seen.add(t)).map(([i]) => i);
};
// translate:這首要不要 AI 逐句翻 (中文歌不用)。譯文不給 minItems:幾十句的下限會讓 Gemini 回 400
// "schema produces a constraint that has too many states",要翻哪幾句改由 prompt 列行號
function songSchema(lineCount, translate = 0) {
  const p = { ...SONG_SCHEMA.properties,
    sections: { ...SONG_SCHEMA.properties.sections, minItems: minSections(lineCount) },
    lineNotes: { ...SONG_SCHEMA.properties.lineNotes, minItems: minNotes(lineCount) },
    keywords: { ...SONG_SCHEMA.properties.keywords, minItems: 4, maxItems: 6 },
  };
  // properties 也照 propertyOrdering 排:OpenAI 相容格式看不懂 propertyOrdering,只看 JSON 裡的順序
  const properties = Object.fromEntries(SONG_SCHEMA.propertyOrdering.map((k) => [k, p[k]]));
  return { ...SONG_SCHEMA, required: translate ? [...SONG_SCHEMA.required, 'translations'] : SONG_SCHEMA.required, properties };
}

function buildSongPrompt({ title, artist, lines, needTranslation, motifs = [] }) {
  // 不附平台譯文:那是使用者上傳的,常跨行錯位、誤譯 (アポトーシス 67 句有 32 句有問題),給了 AI 會照抄
  const body = lines.map((l, i) => `${i}|${l.reading || l.text}`).join('\n');
  const toTranslate = firstOccurrences(lines);
  const hasReading = lines.some((l) => l.reading && l.reading !== l.text);
  return [
    `請分析這首歌:《${title}》 / ${artist}。全部用繁體中文,只根據歌詞本身。`,
    '說明裡不要直接沿用日文詞彙,要換成中文的說法 (土台→基礎、大事→重要、気持ち→心情、言葉→話語);要提原文就放進「」。',
    '【界線】可以解讀文本 (意象、情緒、敘事、雙關);不可以陳述歌詞以外的事實 —— 創作動機、真實事件、年份、作品的商業合作 (動畫/電影/廣告),即使你自認知道也不要寫。',
    `歌詞格式為「行號|歌詞」${hasReading ? ',漢字後的括號是唱出來的讀音 (人工注音)' : ''}:`,
    body,
    '',
    ...(hasReading ? ['讀音與該詞一般讀法不同的 (當て字,例如「本気(まじ)」「地球(ほし)」),是作詞者刻意讓寫法與讀音各帶一層意思,請在 lineNotes 說明兩層意思。讀音只是一般讀法的,不要特別註解。', ''] : []),
    ...(motifs.length ? [
      `同一位歌手的其他歌也反覆出現、本曲也有的詞 (取自使用者的歌詞庫):${motifs.map((m) => `${m.term} (${m.count || m.titles.length} 首,如 ${m.titles.join('、')})`).join(';')}`,
      '若與本曲意象相關,可在 summary 或 lineNotes 提到跨曲的呼應;不可推論歌曲之間有官方的故事或設定關聯。', '',
    ] : []),
    `情緒的定義 (emotions 與每段 emotion 共用,意思相近時照定義的重點選):\n${EMOTIONS.map((e) => `   ${e}:${EMOTION_DEFS[e]}`).join('\n')}`,
    `1. emotions:從上面十個挑 2~3 個,不可自創。`,
    '2. themes:最多 5 個主題詞,每個 12 字內。',
    '3. summary:兩三段話說明整首歌:在講什麼、情緒從哪裡走到哪裡、結尾停在什麼狀態。',
    '4. perspective:一句話 (40 字內) 說明誰在說話、對誰說、身處什麼情境;歌詞看不出來的部分寫「不明」,不要猜。',
    '5. keywords:4~6 個撐起整首歌的關鍵意象詞,每筆 { word: 歌詞裡原樣出現的詞, line: 它第一次出現的行號, note: 它在這首歌裡象徵什麼、前後出現時意思有沒有變 }。',
    `6. sections:把歌詞切成段落 (主歌A/主歌B/前副歌/副歌/橋段/尾聲…),至少 ${minSections(lines.length)} 段、每段最多 8 行,start/end 是行號 (含頭尾、不重疊),`
      + 'note 說明「這段在講什麼、跟上一段比情緒怎麼轉」。重複出現的歌詞 (例如副歌) 要切成和第一次出現時**相同的範圍**、自成一段,用 repeatOf 指向較早的那段 index,且 note 留空;只有幾句重複的不必切開。',
    `   每一段 (含重複段) 都要給 emotion (從上面十個挑一個) 與 intensity (情緒強度 1~5 的整數);重複的副歌若前後文讓它更強或更弱,強度可以不同。整首歌通常不只一種情緒:相鄰兩段要選同一個情緒前,先確認那段的重點真的沒有轉 (例如從狂熱轉成質問、求救)。`,
    `   intensity 的基準:${INTENSITY_GUIDE}`,
    `7. lineNotes:至少 ${minNotes(lines.length)} 筆 (全曲 ${lines.length} 句),給有意象、典故、雙關、語氣轉折或文法上值得一提的句子加註解,每筆 { line: 行號, note }。`,
    '   line 是被註解那一句的行號,「」裡引用的字詞必須原樣出自那一行 (不要把下一句的內容掛在上一句)。',
    '   每則註解都要講出譯文看不到的東西,至少一項:修辭 (比喻/反諷/對比) 怎麼運作、這個詞和歌裡其他句子的呼應 (指出行號)、為什麼用這個詞而不用更普通的說法、語氣或文法透露的態度。',
    '   不合格的寫法:只把那句換句話說 (例:「「溫暖的手」指對方溫暖的手」)、「點出核心主題」「凸顯孤寂」這種換到哪首歌都成立的空話。沒有東西可說的句子就不要註解。',
    ...(needTranslation ? [
      `8. translations:**寫完上面的解析之後**,依照你對整首歌的理解逐句翻成繁體中文,每筆 { line: 行號, text }。要翻的行號:${toTranslate.join(',')} (共 ${toTranslate.length} 句;其餘是重複的句子,不用翻)。`,
      '   譯文要與 summary/sections/lineNotes 的解讀一致。每句只翻那一行自己的內容,不可以把前後句的意思搬進來或拆到別行 —— 畫面上每句中文就放在那句日文正下方。',
      '   用字:台灣慣用的白話,不用文言與四字成語堆砌 (不要「泫然欲泣」「驀然」這類);不加原文沒有的描寫;長度接近原句;',
      '   要讀起來像中文,不要逐字直譯 (「時が来た」譯「時候到了」,不要譯成「當時刻到來的時候到來」);一句話跨兩行時,依中文語序分給兩行,但每行仍只放那一行日文的內容。',
      '   人稱整首一致 (あなた/君 → 你,私/僕/俺 → 我);片假名的英文外來語 (ダーリン) 寫回英文原字並拼對 (Darling);當て字依讀音表達的意思翻。中文也通用的漢字詞 (一等星、生誕祭) 直接沿用;不要加原文沒有的形容詞 (膿 就是膿,不要寫成惡臭膿瘡)。註解裡「」引用的歌詞一字不改照抄原文,不要附讀音。',
    ] : []),
  ].join('\n');
}

const str = (v) => (typeof v === 'string' ? v.trim() : '');

// prompt 的【界線】之外的第二道:把「陳述歌詞以外事實」的句子剪掉,其餘句子留著。
// ponytail: 關鍵字比對,擋得到常見寫法擋不到換句話說;要更嚴得再跑一次 AI 審查。
const FACT_CLAIM = /\d{4}\s*年|據說|據傳|據報導|創作背景|靈感來自|是寫給|為了紀念|發行於|收錄於|主題曲|插曲|片尾曲|片頭曲|廣告歌|代言|(作者|作詞者|作曲者|歌手|樂團|本人)(曾|在訪談|表示|說過|坦言|透露|提到)/;
const dropFactClaims = (text) => (text.match(/[^。!?!?]+[。!?!?]*/g) || []).filter((s) => !FACT_CLAIM.test(s)).join('').trim();
// 漢字後面的讀音括號:prompt 送的歌詞是「漢字(かな)」,AI 引用時常整段照抄 (私(わたし)が居(い)る)
const stripReadings = (t) => t.replace(/([\u3400-\u9fff々〆ヶ])[(（][\u3041-\u309fー]+[)）]/g, '$1');
// 中文說明文字:「」與《》裡是引用的原文,原樣留著 (只剝讀音);外面的日文字形換成中文 (煩悩 → 煩惱)
// AI 偶爾打錯字又在括號裡自己更正:「教ソ（教祖）」→ 留括號裡的。只認「帶片假名的詞 + 全漢字括號」,ダーリン（Darling）這種不動
const selfCorrect = (t) => t.replace(/([\u3400-\u9fff]*)([\u30a1-\u30f6]+[\u3400-\u9fff]*)[(（]([\u3400-\u9fff]+)[)）]/g,
  (all, pre, typo, fix) => { for (let i = 0; i <= pre.length; i++) if ((pre.slice(i) + typo).length === fix.length) return pre.slice(0, i) + fix; return all; });
const prose = (t) => selfCorrect(stripReadings(t)).split(/(「[^」]*」|《[^》]*》)/).map((x, i) => (i % 2 ? x : fixJapaneseForms(x))).join('');
const clean = (v) => prose(dropFactClaims(str(v)));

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

// 分析格式的版本:舊版存的分析沒有情緒走向/關鍵意象,前端據此提示重新分析
const ANALYSIS_VERSION = 3;   // 3:每句都有 AI 譯文 (先理解再翻)

// lineCount 可以傳數字 (舊呼叫) 或歌詞行文字的陣列 —— 關鍵詞要回查歌詞才需要文字
function validateAnalysis(raw, linesOrCount) {
  const lines = Array.isArray(linesOrCount) ? linesOrCount.map((l) => String((l && l.text) ?? l ?? '')) : [];
  const lineCount = Array.isArray(linesOrCount) ? lines.length : linesOrCount;
  const r = raw && typeof raw === 'object' ? raw : {};
  const emotions = [...new Set((Array.isArray(r.emotions) ? r.emotions : []).filter((e) => EMOTIONS.includes(e)))].slice(0, 3);
  const themes = (Array.isArray(r.themes) ? r.themes : []).map((t) => prose(str(t))).filter((t) => t && [...t].length <= 12).slice(0, 5);

  const cand = (Array.isArray(r.sections) ? r.sections : [])
    .map((s, orig) => ({ s: s && typeof s === 'object' ? { ...s, start: toInt(s.start), end: toInt(s.end), repeatOf: toInt(s.repeatOf) } : s, orig }))
    .filter(({ s }) => s && Number.isInteger(s.start) && Number.isInteger(s.end) && s.start >= 0 && s.start <= s.end && s.end < lineCount)
    .sort((a, b) => a.s.start - b.s.start);
  const sections = [];
  const finalIdx = new Map();            // 模型給的原始 index → 最終 index
  for (const { s, orig } of cand) {
    if (sections.length && s.start <= sections[sections.length - 1].end) continue;   // 與前一段重疊
    finalIdx.set(orig, sections.length);
    const n = toInt(s.intensity);
    sections.push({
      label: str(s.label), start: s.start, end: s.end, note: clean(s.note), repeatOf: s.repeatOf,
      emotion: EMOTIONS.includes(s.emotion) ? s.emotion : null,
      intensity: Number.isInteger(n) ? Math.min(5, Math.max(1, n)) : null,
    });
  }
  sections.forEach((s, i) => {
    const f = finalIdx.get(s.repeatOf);
    s.repeatOf = f !== undefined && f < i ? f : null;
  });
  // AI 常漏標重複段 (實測 11 段一個都沒標):歌詞逐句一樣的段落由程式補上,指向第一次出現的那段
  if (lines.length) {
    const body = (s) => lines.slice(s.start, s.end + 1).map((t) => t.trim()).join('\n');
    sections.forEach((s, i) => {
      if (s.repeatOf !== null) return;
      const j = sections.findIndex((o, k) => k < i && o.repeatOf === null && body(o) === body(s));
      if (j >= 0) s.repeatOf = j;
    });
  }

  // 關鍵詞必須真的出現在它指的那一行 (行號錯就往全曲找第一次出現的地方),找不到就丟:AI 不准發明歌詞
  const keywords = [];
  for (const k of Array.isArray(r.keywords) ? r.keywords : []) {
    const word = str(k && k.word).replace(/[(（][^)）]*[)）]/g, ''), note = clean(k && k.note);   // 剝掉 prompt 裡的讀音括號
    if (!word || !note || keywords.some((x) => x.word === word)) continue;
    let line = toInt(k.line);
    if (!(Number.isInteger(line) && lines[line] && lines[line].includes(word))) line = lines.findIndex((t) => t.includes(word));
    if (line >= 0) keywords.push({ word, line, note });
  }

  return {
    v: ANALYSIS_VERSION,
    emotions, themes, summary: clean(r.summary), perspective: clean(r.perspective), keywords: keywords.slice(0, 6), sections,
    lineNotes: fixQuotes(fixNoteLines(noteMap(r.lineNotes, lineCount, (t) => prose(dropFactClaims(t))), lines), lines), ...fixTranslations(noteMap(r.translations, lineCount, (t) => fixJapaneseForms(toTaiwanPhrases(t))), lines),
  };
}

// 註解掛錯行 (實測アポトーシス第 15 句的註解引的是第 16 句「お祭りの後みたいに」):
// 「」裡第一段引文不在那一行、卻在前後兩行內的某一行,而那行還沒有註解,就搬過去。
// 跨行的引文 (「ひどく怯えないで」橫跨兩行) 單一行都找不到,所以不動
function fixNoteLines(notes, lines) {
  if (!lines.length) return notes;
  const norm = (t) => String(t).replace(/[(（][^)）]*[)）]/g, '').replace(/[\s　]/g, '');
  const out = { ...notes };
  for (const [k, note] of Object.entries(notes)) {
    const i = Number(k);
    const m = /「([^」]+)」/.exec(note);
    if (!m) continue;
    const q = norm(m[1]);
    const has = (j) => lines[j] !== undefined && norm(lines[j]).includes(q);
    if (!q || has(i)) continue;   // 跨行的引文任何單一行都找不到,下面自然不會搬
    const to = [i + 1, i - 1, i + 2, i - 2].find((j) => has(j) && out[j] === undefined);
    if (to === undefined) continue;
    out[to] = note;
    delete out[i];
  }
  return out;
}

// 註解的「」引文抄錯字 (實測:死にたい 寫成「死のたい」、教祖 寫成「教そ」、廃り流行り 少一個字):
// 引文不在那一行時,在那一行裡找長度相近、差最少字的片段;差得夠少 (≤ 引文長度的 1/4,最多 3 字) 就換成原文。
// 差太多的不動 —— 那多半是 AI 在轉述而不是抄錯
function fixQuotes(notes, lines) {
  if (!lines.length) return notes;
  const out = {};
  for (const [k, note] of Object.entries(notes)) {
    const line = String(lines[k] || '');
    out[k] = note.replace(/「([^」]+)」/g, (all, q) => {
      if (!line || line.includes(q)) return all;
      const n = [...q].length, L = [...line];
      let best = null, bd = Infinity;
      for (let len = Math.max(1, n - 1); len <= n + 1; len++) {
        for (let s = 0; s + len <= L.length; s++) {
          const cand = L.slice(s, s + len).join('');
          const dd = editDistance(q, cand);
          if (dd < bd) { bd = dd; best = cand; }
        }
      }
      return best && bd <= Math.min(3, Math.max(1, Math.floor(n / 4))) ? `「${best}」` : all;
    });
  }
  return out;
}
function editDistance(a, b) {
  const x = [...a], y = [...b];
  let prev = Array.from({ length: y.length + 1 }, (_, j) => j);
  for (let i = 1; i <= x.length; i++) {
    const cur = [i];
    for (let j = 1; j <= y.length; j++) cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (x[i - 1] === y[j - 1] ? 0 : 1));
    prev = cur;
  }
  return prev[y.length];
}

// 譯文的程式檢查:(1) 同一句歌詞的譯文統一成第一次出現的那份 (重複的副歌只翻一次,在這裡抄回去);
// (2) 比原句長 2.5 倍以上的記進 transLong —— 多半是加料,先記下來,累積夠多再決定要不要重翻
function fixTranslations(tr, lines) {
  if (!lines.length) return { translations: tr };
  const first = new Map();
  lines.forEach((t, i) => { const k = t.trim(); if (k && tr[i] && !first.has(k)) first.set(k, tr[i]); });
  const out = {};
  const transLong = [];
  lines.forEach((t, i) => {
    const v = first.get(t.trim());
    if (!v) return;
    out[i] = v;
    if ([...v].length > [...t.trim()].length * 2.5 && [...v].length > 12) transLong.push(i);
  });
  return { translations: out, transLong };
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
// 寫給 Gemma 4 (免費方案唯一有搜尋額度的模型):它自己決定要不要搜,只丟關鍵字時會憑記憶亂答
// (實測把 Chevon 編成遊戲角色);明令要搜之後才真的搜。英文指令它比較照做 (它的思考過程全是英文),
// 關鍵字維持日文。它不給 groundingChunks,網址從回答文字抓 (ai.searchWeb),所以格式寫死、不要多餘文字
// 搜尋關鍵字跟著歌的語言走:解讀文章多半用那首歌的語言寫
const READING_QUERIES = { ja: ['歌詞 考察', '歌詞 意味'], zh: ['歌詞 解析', '歌詞 意思'], en: ['lyrics meaning', 'lyrics explained'] };
const songLang = (lines, chinese) => (chinese ? 'zh' : lines.some((l) => /[\u3040-\u30ff]/.test(l.text)) ? 'ja' : 'en');
const readingsSearchPrompt = (title, artist, lang = 'ja') => [
  `Use Google Search to find web pages that interpret the lyrics of the song 《${title}》 by ${artist}.`,
  'You MUST search before answering. Never answer from memory or guess URLs.',
  '',
  'Search these queries:',
  ...READING_QUERIES[lang].map((w) => `- ${title} ${artist} ${w}`),
  '',
  'Wanted: lyric interpretations, reviews, creator interviews.',
  'Skip: pages that only show lyrics (歌ネット, UtaTen, J-Lyric), videos, streaming or store pages.',
  '',
  'Output only URLs from your search results, copied exactly as given (do not shorten or rewrite them), one per line, at most 8:',
  'URL | page title',
  'If nothing relevant was found, output exactly: NONE',
  'No other text.',
].join('\n');

function buildReadingsPrompt({ title, artist, articles }) {
  return [
    `以下是網路上關於《${title}》 / ${artist} 的文章,編號 [0]~[${articles.length - 1}]。請整理成 3~6 個重點,全部用繁體中文。`,
    '說明裡不要直接沿用日文詞彙,要換成中文的說法 (土台→基礎、大事→重要、気持ち→心情、言葉→話語);要提原文就放進「」。',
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

// 版本無關歌名:剝掉第一個括號 (半形或全形) 起的尾綴。與 server.js 的 listening_history.base_title 定義相同
const baseTitle = (t) => { const i = String(t).replace(/（/g, '(').indexOf('('); return (i > 0 ? String(t).slice(0, i) : String(t)).trim(); };

// offset = 往前幾期 (月/季一次一個月,年一次一年)。key 是起始日,也是 listening_reviews 的 range_key;end 不含
function periodRange(period, now, offset = 0) {
  const y = now.getFullYear(), m = now.getMonth();
  const year = period === 'year';
  const start = year ? new Date(y - offset, 0, 1) : new Date(y, m - offset - (period === 'quarter' ? 2 : 0), 1);
  const end = year ? new Date(y - offset + 1, 0, 1) : new Date(y, m - offset + 1, 1);
  const last = new Date(end.getFullYear(), end.getMonth() - 1, 1);
  const ym = (d) => `${d.getFullYear()} 年 ${d.getMonth() + 1} 月`;
  const label = year ? `${start.getFullYear()} 年` : period === 'quarter' ? `${ym(start)}～${ym(last)}` : ym(start);
  return { start, end, key: dayKey(start), endKey: dayKey(end), label };
}

const top = (map, n, mk) => [...map.entries()].sort((a, b) => b[1] - a[1]).slice(0, n).map(([k, v]) => mk(k, v));

function aggregateReview(rows, analysisMap, start) {
  const songs = new Set(), analyzed = new Set(), artists = new Map(), songPlays = new Map();
  const emotions = {}, themes = new Map(), weeks = new Map(), fresh = new Set();
  const titles = new Map();   // 合併後的歌 → 各個完整歌名的次數;查歌詞要用完整歌名
  let seconds = 0;
  for (const r of rows) {
    const key = `${r.artist}|||${baseTitle(r.title)}`;   // Live / feat. 算同一首,同統計頁與排行榜
    const a = analysisMap.get(`${r.artist}|||${r.title}`);
    const emos = a && a.emotions && a.emotions.length ? a.emotions : ['未分析'];
    seconds += r.duration || 0;
    songs.add(key);
    if (a) analyzed.add(key);
    artists.set(r.artist, (artists.get(r.artist) || 0) + 1);
    songPlays.set(key, (songPlays.get(key) || 0) + 1);
    if (!titles.has(key)) titles.set(key, new Map());
    titles.get(key).set(r.title, (titles.get(key).get(r.title) || 0) + 1);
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
    topSongs: top(songPlays, 5, (k, plays) => ({ artist: k.split('|||')[0], title: top(titles.get(k), 1, (t) => t)[0], plays })),
    emotions,
    themes: top(themes, 5, (theme, plays) => ({ theme, plays })),
    weeks: [...weeks.values()].sort((a, b) => a.weekStart.localeCompare(b.weekStart)),
    newArtists: [...fresh],
  };
}

// 漢字串後面接送り仮名的多半是動詞/形容詞的字幹 (叫んだ→叫、慣れた→慣、似合う→似合),全庫實測洗滿整份清單;
// 只在後面接助詞、標點或行尾時才算 (夜に、夢を、空。、簡単な)。
// ponytail: 不分詞的近似;に 同時是送り仮名 (死に),接受這點雜訊,要更準得接 fugashi
const PARTICLE_AFTER = /^($|[のがをはへとにでもやねな\s、。!?！？…・」』)）])/;
// 形式名詞/虛詞:接助詞的規則擋不到 (程に、様な、事を),本身沒有意象
const FUNCTION_KANJI = new Set([..."程様事為物所此其方中内共達等毎"]);
function nounishTerms(lines) {
  const out = new Set();
  for (const l of lines) {
    for (const m of l.text.matchAll(KANJI)) {
      if (!FUNCTION_KANJI.has(m[0]) && PARTICLE_AFTER.test(l.text.slice(m.index + m[0].length))) out.add(m[0]);
    }
  }
  return out;
}

// 本期的字:本期播過的歌詞依播放次數加權,跟整個歌詞庫比,挑「這段期間特別常聽到」的詞。
// 至少要出現在 minSongs 首不同的歌裡 —— 不然一首單曲循環的歌就把整份清單洗成它的歌詞。
// 中文歌整首不算:它的漢字在日文為主的庫裡全是「罕見詞」,我/你 會洗版。
function periodWords(rows, cacheRows, { max = 8, minSongs = 3, ratio = 1.5, maxLen = 4 } = {}) {
  const termsCache = new Map();
  const terms = (key, lyrics) => {
    if (!termsCache.has(key)) {
      const lines = parseLyricLines(lyrics);
      termsCache.set(key, isChineseSong(lines) ? null : [...nounishTerms(lines)].filter((t) => [...t].length <= maxLen));
    }
    return termsCache.get(key);
  };
  // 中文歌連分母都不算 (播放次數與全庫首數),不然它們會把每個日文詞的比例稀釋掉
  const lyricsOf = new Map(cacheRows.filter((r) => r.lyrics && terms(`${r.artist}|||${r.title}`, r.lyrics))
    .map((r) => [`${r.artist}|||${r.title}`, r.lyrics]));
  const plays = new Map();
  for (const r of rows) {
    const k = `${r.artist}|||${r.title}`;
    if (lyricsOf.has(k)) plays.set(k, (plays.get(k) || 0) + 1);
  }
  const total = [...plays.values()].reduce((a, b) => a + b, 0);
  if (!total || !lyricsOf.size) return [];
  const df = new Map();
  for (const [k, lyr] of lyricsOf) for (const t of terms(k, lyr)) df.set(t, (df.get(t) || 0) + 1);
  const hit = new Map();
  for (const [k, n] of plays) {
    for (const t of terms(k, lyricsOf.get(k))) {
      const h = hit.get(t) || { plays: 0, songs: [] };
      h.plays += n;
      // 錄音室版與 Live 版算同一首,不然一首歌的兩個版本就湊到 minSongs
      const [artist, title] = k.split('|||');
      const same = h.songs.find((s) => s.artist === artist && baseTitle(s.title) === baseTitle(title));
      if (same) same.n += n;
      else h.songs.push({ artist, title, n });
      hit.set(t, h);
    }
  }
  const out = [];
  for (const [term, h] of hit) {
    if (h.songs.length < minSongs) continue;
    const r = (h.plays / total) / (df.get(term) / lyricsOf.size);
    if (r < ratio) continue;
    out.push({ term, plays: h.plays, songs: h.songs.length, ratio: Math.round(r * 10) / 10, titles: h.songs.sort((a, b) => b.n - a.n).slice(0, 3).map((s) => s.title) });
  }
  return out.sort((a, b) => b.plays - a.plays || b.ratio - a.ratio).slice(0, max);
}

// 執念曲:同一天聽了 min 次以上的歌。每首歌只留它聽最多的那一天
function obsessions(rows, { min = 3, max = 3 } = {}) {
  const day = new Map();
  for (const r of rows) {
    const d = parseLocal(r.played_at);
    if (!d) continue;
    const k = `${dayKey(d)}|||${r.artist}|||${baseTitle(r.title)}`;
    if (!day.has(k)) day.set(k, { title: r.title, count: 0 });
    day.get(k).count++;
  }
  const best = new Map();
  for (const [k, { title, count }] of day) {
    const [date, artist, base] = k.split('|||');
    const s = `${artist}|||${base}`;
    if (!best.has(s) || best.get(s).count < count) best.set(s, { date, artist, title, count });
  }
  return [...best.values()].filter((e) => e.count >= min)
    .sort((a, b) => b.count - a.count || a.date.localeCompare(b.date)).slice(0, max);
}

// 拼貼詩的候選句:每首歌不重複、夠長的句子,全部編號。AI 只回編號,原句由程式填回 —— 它改不了也編不出句子
function poemCandidates(songs, { perSong = 30, minLen = 4 } = {}) {
  const out = [];
  for (const s of songs) {
    const seen = new Set();
    for (const l of s.lines || []) {
      const text = String(l.text || '').trim();
      if ([...text].length < minLen || seen.has(text)) continue;
      seen.add(text);
      out.push({ text, trans: l.trans || null, title: s.title, artist: s.artist });
      if (seen.size >= perSong) break;
    }
  }
  return out;
}

function validatePoem(raw, cands, { min = 4, max = 8 } = {}) {
  const seen = new Set();
  const lines = [];
  for (const x of (raw && Array.isArray(raw.poemLines) ? raw.poemLines : [])) {
    const i = toInt(x);
    if (!Number.isInteger(i) || i < 0 || i >= cands.length || seen.has(i)) continue;
    seen.add(i);
    lines.push(cands[i]);
    if (lines.length >= max) break;
  }
  if (lines.length < min) return null;
  return { title: fixJapaneseForms([...str(raw.poemTitle)].slice(0, 20).join('')), lines };
}

// 聆聽時鐘:星期 (週一 = 0) × 24 小時的播放次數。深夜 = 22:00~04:59
const NIGHT_HOURS = new Set([22, 23, 0, 1, 2, 3, 4]);
function listeningClock(rows) {
  const grid = Array.from({ length: 7 }, () => Array(24).fill(0));
  let n = 0, night = 0;
  for (const r of rows) {
    const d = parseLocal(r.played_at);
    if (!d) continue;
    grid[(d.getDay() + 6) % 7][d.getHours()]++;
    n++;
    if (NIGHT_HOURS.has(d.getHours())) night++;
  }
  let peak = null;
  grid.forEach((row, day) => row.forEach((count, hour) => { if (count && (!peak || count > peak.count)) peak = { day, hour, count }; }));
  // label 給 AI 看:只給 day 索引的話它會讀錯 (實測 day=1 寫成「週一」)
  if (peak) peak.label = `星期${'一二三四五六日'[peak.day]} ${peak.hour} 點`;
  return { grid, peak, nightShare: n ? Math.round(night / n * 100) / 100 : 0 };
}

// 聆聽人格 (借 Spotify Wrapped 的 Sound Status):全由規則算,AI 只拿結果去寫。
// 每條規則是「指標 / 門檻」,過門檻的取比值最大的;都沒過 = 雜食型。門檻與指標原樣存進 stats 給「收據」顯示
const PERSONAS = {
  obsessed: { label: '執念型', desc: '同一首歌會反覆聽很多次' },
  loyal: { label: '專一型', desc: '大部分時間都在聽一兩位歌手' },
  explorer: { label: '探險型', desc: '這段期間認識了很多新歌手' },
  night: { label: '夜行型', desc: '深夜 (22 點~隔天 5 點) 是主要的聽歌時間' },
  omnivore: { label: '雜食型', desc: '各種歌手、各個時段都聽,沒有特別偏一邊' },
};
// hasEarlier:這段期間之前有沒有聆聽紀錄。沒有的話每位歌手都是「新的」,探險型的指標沒有意義 (實測今年 = 100%)
function listeningPersona(stats, rows, clock, { minPlays = 10, hasEarlier = true } = {}) {
  const plays = stats.plays || 0;
  if (plays < minPlays) return null;
  const fresh = new Set(stats.newArtists || []);
  const top2 = (stats.topArtists || []).slice(0, 2).reduce((n, a) => n + a.plays, 0);
  const pct = (x) => Math.round(x * 100);
  const metrics = [
    { type: 'obsessed', name: '每首歌平均聽幾次', value: Math.round(plays / Math.max(stats.songs, 1) * 10) / 10, threshold: 2.5 },
    { type: 'loyal', name: '前兩位歌手佔的比例 (%)', value: pct(top2 / plays), threshold: 50 },
    { type: 'explorer', name: '新歌手的播放比例 (%)', value: hasEarlier ? pct(rows.filter((r) => fresh.has(r.artist)).length / plays) : null, threshold: 30, note: hasEarlier ? '' : '紀錄從這段期間才開始,分不出誰是新歌手' },
    { type: 'night', name: '深夜播放比例 (%)', value: pct(clock ? clock.nightShare : 0), threshold: 40 },
  ].map((m) => ({ ...m, hit: m.value != null && m.value >= m.threshold }));
  const best = metrics.filter((m) => m.hit).sort((a, b) => b.value / b.threshold - a.value / a.threshold)[0];
  const type = best ? best.type : 'omnivore';
  return { type, ...PERSONAS[type], metrics };
}

// AI 把羅馬字歌手名抄錯 (實測 flash-lite 連兩次把 Chevon 寫成 Chevorn / Cheveon,prompt 叫它照抄也沒用):
// 文字裡的英文單字跟資料裡某個名字只差一兩個字母、開頭相同,就換回原名。
// ponytail: 只修單一單字的名字;Official髭男dism、back number 這種要多詞比對,目前沒踩到
function fixNames(text, names) {
  const words = [...new Set(names.filter((n) => /^[A-Za-z][\w.'&-]{3,}$/.test(n)))];
  if (!words.length) return text;
  return String(text).replace(/[A-Za-z][\w.'&-]{3,}/g, (w) => {
    if (words.includes(w)) return w;
    const hit = words.find((n) => n[0].toLowerCase() === w[0].toLowerCase()
      && editDistance(n.toLowerCase(), w.toLowerCase()) <= Math.max(1, Math.floor(n.length / 4)));
    return hit || w;
  });
}
const reviewNames = (stats) => [
  ...(stats.topArtists || []).map((a) => a.artist), ...(stats.topSongs || []).flatMap((x) => [x.artist, x.title]),
  ...(stats.obsessions || []).flatMap((o) => [o.artist, o.title]), ...(stats.words || []).flatMap((w) => w.titles),
];

function buildReviewPrompt(stats, periodLabel, cands = []) {
  const emo = stats.emotions || {};
  const unanalyzed = (emo['未分析'] || 0) > (stats.plays || 0) / 2;
  const persona = stats.persona || { label: '' };
  return `你是音樂聆聽回顧的撰稿人。以下是使用者${periodLabel}的聆聽資料(JSON)。全部用繁體中文,用「你」稱呼使用者。

畫面是一篇有段落的回顧,三段文字各放在它在講的那一塊上方,所以**不要互相重複**,圖表上已經看得到的數字也不必全念:
- text (開場,40~80 字):接在大標題「你是 ${persona.label}」下面。用 persona.metrics 裡過了門檻的數字說明為什麼是這個人格,只能用 metrics 的數字,不要自己發明理由。沒有 persona 就簡短總結這段期間聽了什麼。
- whenNote (40~80 字):放在聆聽時鐘與執念曲上方。講什麼時候聽 (clock.peak.label 是最常聽的時段、clock.nightShare 是深夜 22~04 點的比例) 與 obsessions (哪一天把哪首歌聽了 count 次)。
- wordsNote (40~80 字):放在「本期的字」上方。從 words 挑兩三個有意思的詞 (意象、名詞;「程」「事」這種虛詞跳過),講它們出自哪幾首歌、比平常多幾倍。
規則:
- 歌名、歌手名一個字都不能改,照資料原樣抄。
${unanalyzed ? '- 情緒資料大多是「未分析」,不要談情緒。\n' : '- 開場可以提一句情緒;「未分析」代表尚未分析的歌。\n'}- 只能根據資料裡有的事,不得編造;不要揣測使用者的心情、壓力或生活 (「你當時正被焦慮攫取」這種不行),只描述歌詞與聆聽本身。語氣自然,不要條列。

二、拼貼詩:從下面編號的歌詞句子裡挑 6~8 句,排成一首有起承轉合的短詩。poemLines 依詩的順序填編號,只能用清單裡的編號;poemTitle 是 12 字以內的中文標題。沒有候選句就回空陣列。

${JSON.stringify(stats, (k, v) => (k === 'grid' ? undefined : v))}

候選句:
${cands.map((c, i) => `[${i}] 《${c.title}》 ${c.text}`).join('\n') || '(無)'}`;
}

module.exports = { songLang, firstOccurrences, ANALYSIS_VERSION, READINGS_SCHEMA, readingsSearchPrompt, buildReadingsPrompt, validateReadings, EMOTIONS, parseLyricLines, rubyReading, artistMotifs, dropFactClaims, lyricsHash, aiTranslationMap, isChineseSong, SONG_SCHEMA, songSchema, buildSongPrompt, validateAnalysis, baseTitle, periodRange, aggregateReview, buildReviewPrompt, periodWords, obsessions, poemCandidates, validatePoem, prose, listeningClock, listeningPersona, fixNames, reviewNames };
