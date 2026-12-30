// 歌詞 AI 分析的純函式:行解析、prompt、結果驗證。獨立成檔讓測試 require 得到而不必起 server。
// 「行號」= parseLyricLines 回傳陣列的 index,全系統 (prompt / 回應 / 前端) 共用同一把。
const crypto = require('crypto');
const { stripRuby, normalizeLine } = require('./translations');
const { toTaiwanPhrases, fixJapaneseForms } = require('./s2t');

// 順序即前端顏色順序 (EMOTION_COLORS 要一致,Task 7 測試釘住)
const EMOTIONS = ['喜悅', '喜愛', '安心', '昂揚', '希望', '懷念', '悲傷', '不安', '憤怒', '厭惡'];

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

// 情緒的定義。core 是文獻的核心意義 (Lazarus 1993 表 1;懷念 = Hepper et al. 2024;昂揚 = PO-EMO 的 Vitality),
// need/clue/versus 是依它推出來的操作規則。只給十個詞的話,相近的幾組界線全看 AI 當下的手感
const EMOTION_DEFS = {
  喜悅: { core: '正朝想要的目標前進,或已經得到', need: '好事正在發生或已經發生,說話者因此高興', clue: '笑、慶祝、滿足、覺得當下很好', versus: '好事還沒發生是「希望」;重點在衝勁是「昂揚」' },
  喜愛: { core: '渴望或正在感受與對方的情感', need: '有明確的對象,對他有好感、深情或想親近', clue: '告白、想觸碰、珍惜對方', versus: '對象已成過去、重點在回想是「懷念」' },
  安心: { core: '原本的痛苦或擔心變好、消失了', need: '看得出先前有痛苦或擔心,現在減輕了', clue: '終於、不用再怕、被接住、可以休息', versus: '沒有先前的痛苦,只是高興,是「喜悅」' },
  昂揚: { core: '充滿活力、熱切,被推著去行動', need: '有高漲的能量,朝向行動或前進', clue: '奔跑、吶喊、出發、不停下、鼓舞', versus: '有責怪的對象是「憤怒」;只盼望、沒有行動的能量是「希望」' },
  希望: { core: '擔心最壞的情況,仍盼望變好', need: '現況還不好或不確定,仍盼望或相信會變好', clue: '總有一天、還來得及、等天亮、祈求', versus: '已經變好是「安心」或「喜悅」;只有擔心是「不安」' },
  懷念: { core: '對自己過去珍惜的人事物的眷戀', need: '說的是過去,帶著珍惜或想念', clue: '那時候、回憶、舊地、季節或氣味勾起往事', versus: '只有失去的痛、沒有珍惜是「悲傷」' },
  悲傷: { core: '經歷了無法挽回的失去', need: '有失去或缺少的東西 (包含寂寞:缺少陪伴),覺得挽不回或無能為力', clue: '哭、空掉、再也不能、只剩一個人', versus: '壞事還沒發生、只是擔心是「不安」' },
  不安: { core: '面對不確定的威脅', need: '威脅或結果還不確定,說話者擔心、害怕或不知所措 (包含迷惘)', clue: '不知道怎麼辦、怕失去、睡不著、迷路', versus: '失去已成定局是「悲傷」;擔心之餘仍相信會好是「希望」' },
  憤怒: { core: '自己或自己人被冒犯、傷害', need: '有可以責怪的對象 (人、社會、世界),有不滿或反抗', clue: '質問、指責、咒罵、拒絕服從', versus: '只想遠離、沒有責怪是「厭惡」' },
  厭惡: { core: '太靠近令人無法接受的東西或想法', need: '有令人反感的對象 (可以是自己),想排斥或遠離', clue: '噁心、骯髒、受不了、討厭這樣的自己', versus: '重點在追究對方是「憤怒」' },
};
// 逐句註解的類型。refs = 一定要有第二段引文。比喻 = MIP (Pragglejaz 2007)、反諷 = VIP (Burgers 2011),
// 其餘整理自 Leech & Short 的文體檢查表。押韻與節奏不收:AI 只看得到文字
const NOTE_TYPES = {
  比喻: { need: '這個詞在這裡的意思,跟它更基本、更具體的意思不同,而且要靠兩者的比較才懂。note 說出兩個意思' },
  反諷: { need: '字面的評價跟整首的語境不合,而且能對應到相反的真正評價。note 說出真正的評價' },
  重複與對比: { need: '相同句型或字詞刻意重複,或兩個相反的東西並列。quote 與 ref 各引一段 (可以同一行)', refs: true },
  前後呼應: { need: '隔開的兩句用了相同或相關的詞,意思因此改變或加深。ref 引另一句 (不同行、歌詞不可以完全相同)', refs: true },
  '特殊讀音・雙關': { need: '寫法與唱法不同,或一個詞同時有兩個都說得通的意思。note 說出兩層意思' },
  用詞: { need: '少見、古老、專門或帶特別語感的詞。note 說出換成普通說法會少了什麼' },
  語氣與說話者: { need: '命令、反問、句尾語氣、人稱或說話對象的改變,透露了態度。note 說出是什麼態度' },
};
// 強度的基準:沒有基準的話曲線高低全憑手感,每段都落在 3~4,曲線就是一條平線
const INTENSITY_GUIDE = '1 = 平淡敘述,交代場景、幾乎不帶情緒;2 = 輕微,情緒藏在字裡行間;3 = 明顯但克制;4 = 強烈、直接說出口 (吶喊、哭訴、告白);5 = 全曲最激烈的高點,整首最多兩段給 5。看的是歌詞本身的情緒張力,不是旋律。';

const STR = { type: 'STRING' };
const INT = { type: 'INTEGER' };
// 欄位順序就是 AI 思考的順序 (先舉證再下判斷)。Gemini 不給 propertyOrdering 就照字母排,每一層都要給;
// properties 本身也照同一順序寫,給看不懂 propertyOrdering 的 OpenAI 相容格式
const obj = (properties, optional = []) => {
  const keys = Object.keys(properties);
  return { type: 'OBJECT', properties, required: keys.filter((k) => !optional.includes(k)), propertyOrdering: keys };
};
const list = (items) => ({ type: 'ARRAY', items });
const EMO = { type: 'STRING', enum: EMOTIONS };
const SUMMARY_KINDS = ['處境', '轉折', '結尾'];
const CITED = obj({ line: INT, quote: STR, text: STR });
const SONG_SCHEMA = obj({
  perspective: obj({ speaker: CITED, addressee: CITED, situation: CITED }),
  sections: list(obj({
    label: STR, start: INT, end: INT,
    evidence: list(obj({ line: INT, quote: STR, why: STR, emotion: EMO })),
    emotion: { ...EMO, nullable: true }, emotion2: { ...EMO, nullable: true }, intensity: INT, note: STR, repeatOf: { ...INT, nullable: true },
  }, ['emotion', 'emotion2', 'repeatOf'])),
  themeRefs: list(obj({ lines: list(INT), text: STR })),
  keywords: list(obj({ word: STR, line: INT, support: obj({ line: INT, quote: STR }), note: STR })),
  // Gemini responseSchema 不支援自由 key 的 map,改用陣列
  lineNotes: list(obj({ line: INT, type: { type: 'STRING', enum: Object.keys(NOTE_TYPES) }, quote: STR, ref: { ...obj({ line: INT, quote: STR }), nullable: true }, note: STR }, ['ref'])),
  // 分段舉證完才寫整首的結論
  summary: list(obj({ kind: { type: 'STRING', enum: SUMMARY_KINDS }, lines: list(INT), text: STR })),
});
// 譯文是另一次請求 (buildTranslationPrompt)。先寫 story 再翻:倒過來就是逐句直譯。
// 不給 minItems:幾十句的下限會讓 Gemini 回 400 "schema produces a constraint that has too many states",要翻哪幾句由 prompt 列行號
const TRANSLATION_SCHEMA = obj({ story: STR, translations: list(obj({ line: INT, text: STR })) });

// 段落給最低數量擋偷懶 (實測 68 句時一段 18 行)。註解不給:給了會逼出換句話說的湊數註解
const minSections = (n) => Math.max(2, Math.ceil(n / 8));
// 要翻的句子 = 每種不同的歌詞只翻第一次 (副歌重複的照抄,validateAnalysis 補回去)
const firstOccurrences = (lines) => {
  const seen = new Set();
  return lines.map((l, i) => [i, String(l.text || '').trim()]).filter(([, t]) => t && !seen.has(t) && seen.add(t)).map(([i]) => i);
};
function songSchema(lineCount) {
  const p = SONG_SCHEMA.properties;
  return { ...SONG_SCHEMA, properties: { ...p, sections: { ...p.sections, minItems: minSections(lineCount) }, keywords: { ...p.keywords, maxItems: 6 } } };
}

/**
 * 逐句翻譯,跟歌詞解析分開問 (2026-12-23)。合在同一次時小模型只會照字面翻:
 * 「Moon don't shine till you're part of this pack」→「直到你成為這個群體的一部分月亮便不會放光明」;
 * 同一個模型單獨翻就是「唯有成為我們的一員,月亮才會為你閃耀」。在合併的 prompt 裡加規則、多加一欄「真正的意思」都試過,沒有用。
 * 不附平台譯文:那是使用者上傳的,給了會照抄 (三首實測,一首 35 句抄了 35 句)。
 */
function buildTranslationPrompt({ title, artist, lines }) {
  const todo = firstOccurrences(lines);
  return `你是台灣的歌詞譯者。把《${title}》/ ${artist} 翻成繁體中文,放在每句原文正下方給聽歌的人看。
先讀完整首,在 story 用兩三句寫下:誰在對誰說、發生什麼事、主要的比喻各代表什麼。再依這個理解逐句翻。

翻譯原則 (依重要性):
1. 意思正確:肯定與否定、誰對誰做、時間先後不可以翻反。專有名詞與食物名照原文,不要換成相近的東西。
2. 翻意思,不翻字面:比喻、慣用語、倒裝、省略,先想清楚說話者真正要說的,用中文自然的語序說出來。意象中文讀者看得懂就留著,看不懂就說出它的意思。例:「背中を押す」→「給我勇氣」;「a chip on my shoulder」→「憋著一口氣」;「You won't X till Y」→「只有 Y,你才能 X」。
3. 像中文歌詞:精煉、有畫面、有節奏;能省的主詞與「的」就省;不要說明書口吻,也不要堆成語或文言 (「泫然欲泣」「驀然」這類)。
4. 每行只放那一行的內容,不可以搬到別行;不編原文沒有的情節;長度接近原句。
5. 對象一律寫「你」(不要「妳」),全首人稱一致。片假名的英文外來語 (ダーリン) 寫回英文原字並拼對 (Darling);當て字依讀音表達的意思翻。只用台灣繁體字。

歌詞 (行號|歌詞,漢字後的括號是唱出來的讀音):
${lines.map((l, i) => `${i}|${l.reading || l.text}`).join('\n')}

translations 每筆 { line: 行號, text },要翻的行號:${todo.join(',')} (共 ${todo.length} 句;其餘是重複的句子,不用翻)。`;
}

function buildSongPrompt({ title, artist, lines, motifs = [] }) {
  const body = lines.map((l, i) => `${i}|${l.reading || l.text}`).join('\n');
  const hasReading = lines.some((l) => l.reading && l.reading !== l.text);
  return [
    `請分析這首歌:《${title}》 / ${artist}。全部用繁體中文,只根據歌詞本身。`,
    '說明裡不要直接沿用日文詞彙,要換成中文的說法 (土台→基礎、大事→重要、気持ち→心情、言葉→話語);要提原文就放進「」。',
    '【界線】可以解讀文本 (意象、情緒、敘事、雙關);不可以陳述歌詞以外的事實 —— 創作動機、真實事件、年份、作品的商業合作 (動畫/電影/廣告),即使你自認知道也不要寫。',
    `歌詞格式為「行號|歌詞」${hasReading ? ',漢字後的括號是唱出來的讀音 (人工注音)' : ''}:`,
    body,
    '',
    ...(hasReading ? ['讀音與該詞一般讀法不同的 (當て字,例如「本気(まじ)」「地球(ほし)」),是作詞者刻意讓寫法與讀音各帶一層意思,請在 lineNotes 用「特殊讀音・雙關」說明兩層意思。讀音只是一般讀法的,不要特別註解。', ''] : []),
    ...(motifs.length ? [
      `同一位歌手的其他歌也反覆出現、本曲也有的詞 (取自使用者的歌詞庫):${motifs.map((m) => `${m.term} (${m.count || m.titles.length} 首,如 ${m.titles.join('、')})`).join(';')}`,
      '若與本曲意象相關,可在 keywords 或 lineNotes 的 note 提到跨曲的呼應;不可推論歌曲之間有官方的故事或設定關聯。', '',
    ] : []),
    '【依據】讀完整首再開始寫。每一則說明都要做到「看到什麼 (引用歌詞) → 所以有什麼意思」:只有前半是翻譯,只有後半是空話。',
    '   quote 只能引一行之內的歌詞,一字不改照抄原文、不附讀音,line 是它真正所在的行號;程式會逐字回查,對不上的整則丟掉。只有一個假名不算引文,句尾語氣要連前面的詞一起引 (引「そうなのさ」,不要只引「さ」)。',
    '   換到別首歌也成立的話 (「凸顯孤寂」「點出核心主題」)、只是換句話說的,都不要寫。拿不準就不寫,寧可少。',
    '   判斷的是歌詞裡說話者表達的情緒,不是你讀了的感受,也不是創作者本人的心情。',
    '情緒的定義 (「必要條件」全部成立才能選;線索只是舉例,不是關鍵字:出現「涙」不等於悲傷):',
    ...EMOTIONS.map((e) => { const d = EMOTION_DEFS[e]; return `   ${e}:${d.core}。必要條件:${d.need}。線索:${d.clue}。區別:${d.versus}。`; }),
    '1. perspective:speaker 誰在說、addressee 對誰說、situation 身處什麼情境,每欄 { line, quote, text }。歌詞看不出來的,text 寫「不明」、quote 留空,不要猜。',
    `2. sections:把歌詞切成段落 (主歌A/主歌B/前副歌/副歌/橋段/尾聲…),至少 ${minSections(lines.length)} 段、每段最多 8 行,start/end 是行號 (含頭尾、不重疊)。label 8 個字以內。`,
    '   evidence:先從這一段找 1~3 處最能看出情緒的歌詞,每處 { line, quote, why, emotion }:why 用一句話說明它符合哪個情緒的哪個必要條件,emotion 是它支持的情緒。沒有直說時可以引間接的描寫;留意否定、加強、減弱的說法;反話與比喻看整首的意思。',
    '   emotion:依 evidence 選一個主要情緒。emotion2:另一種情緒的必要條件也成立、而且有自己的 evidence 才填,否則 null。兩種都成立時,證據較多的當主要。都不成立就填 null,不要勉強。',
    '   每段各自依證據判斷:沒有依據不要換情緒,也不要為了有變化而換。',
    `   intensity 是情緒強度 1~5 的整數。基準:${INTENSITY_GUIDE}`,
    '   note:最多兩句,這段在講什麼;跟上一段差在哪 (第一段不寫這句)。',
    '   重複出現的歌詞 (例如副歌) 要切成和第一次出現時**相同的範圍**、自成一段,用 repeatOf 指向較早的那段 index (第一段是 0),note 留空;情緒跟第一次相同時 evidence 給空陣列,前後文讓它變了才自己舉證。強度可以不同。只有幾句重複的不必切開。',
    '3. themeRefs:最多 5 個主題,每個 { lines: 根據的 1~3 個行號, text: 12 字內 }。離別、戀愛、孤獨這類「題材」寫在這裡,不是情緒。',
    '4. keywords:最多 6 個撐起整首歌的關鍵意象詞,每筆 { word: 歌詞裡原樣出現的詞, line: 它第一次出現的行號, support: 另一句支持這個解讀的歌詞 { line, quote }, note: 它在這首歌裡代表什麼 }。找不到另一句支持的不要列。',
    '5. lineNotes:逐段用下面七種類型檢查一遍,符合的句子才寫,選不出類型就不寫。每句最多一則,note 60 字內,要講出譯文看不到的東西。',
    ...Object.entries(NOTE_TYPES).map(([t, d]) => `   ${t}:${d.need}。`),
    '   每筆 { line, type, quote, ref: 第二段引文 { line, quote } 或 null, note }。',
    `6. summary:三點說明整首歌,每點 { kind, lines: 根據的 1~3 個行號, text: 一兩句 }。處境 = 誰遇到什麼事;轉折 = 哪裡開始變、變成什麼 (沒有就寫「從頭到尾沒有明顯轉折」);結尾 = 停在什麼狀態,lines 至少一個在最後一段裡。`,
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
const ANALYSIS_VERSION = 4;   // 4:情緒與說明文字都要附歌詞引文

// lineCount 可以傳數字 (舊呼叫) 或歌詞行文字的陣列 —— 關鍵詞要回查歌詞才需要文字
function validateAnalysis(raw, linesOrCount) {
  const lines = Array.isArray(linesOrCount) ? linesOrCount.map((l) => String((l && l.text) ?? l ?? '')) : [];
  const lineCount = Array.isArray(linesOrCount) ? lines.length : linesOrCount;
  const r = raw && typeof raw === 'object' ? raw : {};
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
      evidence: Array.isArray(s.evidence) ? s.evidence : [],
      emotion: EMOTIONS.includes(s.emotion) ? s.emotion : null, emotion2: EMOTIONS.includes(s.emotion2) ? s.emotion2 : null,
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

  sections.forEach((s, i) => {
    // AI 指錯段 (實測把 index 從 1 算起):跟指到的那段沒有一句相同就不算
    if (lines.length && s.repeatOf !== null && !sharedLines(s, sections[s.repeatOf], lines)) s.repeatOf = null;
    const { intensity } = s;
    settleEmotion(s, sections, lines);
    // 沒有依據的段落,多半是切得跟第一次差幾行的副歌,AI 漏標了重複 (實測 20 首 11 段沒有依據、7 段是這種)。
    // 六成以上的句子相同就當成重複,沿用第一次的;證據仍然要在這一段裡找得到 (settleEmotion)
    if (s.emotion || s.repeatOf !== null || !lines.length) return;
    const best = sections.slice(0, i).map((o, k) => ({ k, n: o.repeatOf === null && o.emotion ? sharedLines(s, o, lines) : 0 })).sort((x, y) => y.n - x.n)[0];
    if (!best || best.n < 0.6) return;
    s.repeatOf = best.k;
    settleEmotion(s, sections, lines);
    if (s.emotion) s.intensity = intensity ?? sections[best.k].intensity;
    else s.repeatOf = null;
  });

  // 關鍵詞必須真的出現在它指的那一行 (行號錯就往全曲找第一次出現的地方),找不到就丟:AI 不准發明歌詞
  const keywords = [];
  for (const k of Array.isArray(r.keywords) ? r.keywords : []) {
    const word = str(k && k.word).replace(/[(（][^)）]*[)）]/g, ''), note = clean(k && k.note);   // 剝掉 prompt 裡的讀音括號
    if (!word || !note || keywords.some((x) => x.word === word)) continue;
    let line = toInt(k.line);
    if (!(Number.isInteger(line) && lines[line] && lines[line].includes(word))) line = lines.findIndex((t) => t.includes(word));
    if (line < 0) continue;
    // 還要另一句歌詞支持這個解讀,不然「象徵什麼」可以隨便說
    const support = cite(k.support, lines);
    if (support && support.line !== line && !sameText(lines, support.line, line)) keywords.push({ word, line, note, support });
  }

  const themeRefs = (Array.isArray(r.themeRefs) ? r.themeRefs : [])
    .map((t) => ({ text: prose(str(t && t.text)), lines: lineRefs(t && t.lines, lineCount) }))
    .filter((t) => t.text && [...t.text].length <= 12 && t.lines.length).slice(0, 5);
  const last = sections[sections.length - 1];
  const summary = SUMMARY_KINDS.map((kind) => {
    const p = (Array.isArray(r.summary) ? r.summary : []).find((x) => x && x.kind === kind) || {};
    return { kind, text: clean(p.text), lines: lineRefs(p.lines, lineCount) };
  }).filter((p) => p.text && (p.kind === '轉折' && /沒有明顯(的)?轉折/.test(p.text) ? true
    : p.lines.length && (p.kind !== '結尾' || !last || p.lines.some((i) => i >= last.start && i <= last.end))));
  const perspective = Object.fromEntries(['speaker', 'addressee', 'situation'].map((k) => {
    const p = (r.perspective && r.perspective[k]) || {};
    const text = clean(p.text), at = cite(p, lines);
    return [k, text && at ? { text, ...at } : { text: '不明', line: null, quote: '' }];
  }));

  return {
    v: ANALYSIS_VERSION,
    emotions: songEmotions(sections), themes: themeRefs.map((t) => t.text), themeRefs, summary, perspective, keywords: keywords.slice(0, 6), sections,
    lineNotes: checkNotes(r.lineNotes, lines), ...fixTranslations(noteMap(r.translations, lineCount, (t) => fixJapaneseForms(toTaiwanPhrases(t)).replace(/妳/g, '你')), lines),
  };
}

const lineRefs = (v, lineCount) => [...new Set((Array.isArray(v) ? v : []).map(toInt))].filter((i) => Number.isInteger(i) && i >= 0 && i < lineCount).slice(0, 3);
// 段落 a 的句子有幾成也出現在段落 b
function sharedLines(a, b, lines) {
  const set = (s) => new Set(lines.slice(s.start, s.end + 1).map(squeeze).filter(Boolean));
  const x = set(a), y = set(b);
  return x.size ? [...x].filter((t) => y.has(t)).length / x.size : 0;
}
const sameText = (lines, a, b) => String(lines[a]).trim() === String(lines[b]).trim();

// 比對用的正規化:剝掉漢字後面的讀音括號 (含片假名的当て字「氷菓(アイス)」,歌詞原文本來就有的也算)、空白、大小寫與全半形。
// at[i] = 第 i 個字在原字串的位置,對上之後才切得回原文
const READING = /(?<=[\u3400-\u9fff々〆ヶ])(?:[(（][\u3041-\u30ff]+[)）])+/g;
function normKey(t) {
  const s = String(t).replace(READING, (m) => ' '.repeat(m.length));
  let key = '';
  const at = [];
  for (let i = 0; i < s.length; i++) for (const c of s[i].normalize('NFKC').toLowerCase()) if (!/\s/.test(c)) { key += c; at.push(i); }
  return { key, at };
}
const squeeze = (t) => normKey(t).key;
// 在一行歌詞裡找這段引文,回歌詞原文的那個片段 (沒有回 null)。存的一律是原文片段,再驗一次才會得到同一段
function sliceOf(line, quote) {
  const q = squeeze(quote), l = normKey(line), i = q ? l.key.indexOf(q) : -1;
  return i < 0 ? null : String(line).slice(l.at[i], l.at[i + q.length - 1] + 1);
}

// 引文回查:回 { line, quote } 或 null。先看 AI 說的那一行,再往前後找 (lo~hi,預設前後兩行)。
// 都沒有但別行真的有:沒限定範圍而且只有一行有才搬過去,否則丟掉 —— 不可以當成抄錯字,
// 「胸で」與「腕で」只差一字,會改成另一句歌詞。整首都沒有才看是不是抄錯一兩個字
function cite(e, lines, lo, hi) {
  const line = toInt(e && e.line);
  const quote = str(e && e.quote).replace(/^「([^「」]*)」$/, '$1');
  if (!Number.isInteger(line) || !/\p{Script=Han}|[\p{L}\p{N}].*[\p{L}\p{N}]/u.test(squeeze(quote))) return null;   // 單一個假名或標點不算引文
  const from = Math.max(0, lo === undefined ? line - 2 : lo), to = Math.min(lines.length - 1, hi === undefined ? line + 2 : hi);
  const hits = lines.map((l, i) => i).filter((i) => sliceOf(lines[i], quote)).sort((a, b) => Math.abs(a - line) - Math.abs(b - line));
  const hit = hits.find((i) => i >= from && i <= to) ?? (lo === undefined && hits.length === 1 ? hits[0] : undefined);
  if (hit !== undefined) return { line: hit, quote: sliceOf(lines[hit], quote) };
  const fixed = !hits.length && line >= from && line <= to && squeeze(quote).length >= 4 ? nearestSlice(lines[line], quote.replace(READING, '')) : null;
  const slice = fixed && sliceOf(lines[line], fixed);
  return slice ? { line, quote: slice } : null;
}

// 段落的心情要有證據撐著:每筆要引得到這一段的歌詞、說得出原因、支持選的那個心情。
// 主要心情沒有證據 = 依據不足 (null);重複段沒有自己的證據就沿用第一次那段的 (心情也一起)
function settleEmotion(s, sections, lines) {
  if (s.emotion2 === s.emotion || !s.emotion) s.emotion2 = null;
  const raw = s.evidence;
  s.evidence = raw.map((e) => {
    const why = clean(e && e.why), at = cite(e, lines, s.start, s.end);
    return at && why && s.emotion && [s.emotion, s.emotion2].includes(e.emotion) ? { ...at, why, emotion: e.emotion } : null;
  }).filter(Boolean).sort((a, b) => (b.emotion === s.emotion) - (a.emotion === s.emotion)).slice(0, 3);   // 主要心情的證據在前,截斷時才不會被擠掉
  const src = s.repeatOf !== null ? sections[s.repeatOf] : null;
  if (!s.evidence.some((e) => e.emotion === s.emotion) && src && src.emotion) {
    // 兩段切的範圍常差一行,平移後對不上就在這一段裡找
    const got = src.evidence.map((e) => { const at = cite({ line: s.start + e.line - src.start, quote: e.quote }, lines, s.start, s.end); return at && { ...e, ...at }; }).filter(Boolean);
    const main = got.filter((e) => e.emotion === s.emotion);
    // 心情跟第一次一樣、只為新的次要心情舉證:主要的證據沿用,自己舉的留著
    if (s.evidence.length && s.emotion === src.emotion && main.length) s.evidence = [...main.slice(0, 2), ...s.evidence].slice(0, 3);
    else if (got.length) Object.assign(s, { evidence: got, emotion: src.emotion, emotion2: src.emotion2 });
  }
  const backed = (e) => s.evidence.some((x) => x.emotion === e);
  if (!backed(s.emotion)) Object.assign(s, { emotion: null, emotion2: null, intensity: null, evidence: [] });
  else if (!backed(s.emotion2)) s.emotion2 = null;
}

// 整首的情緒由各段加總 (主要與次要都算,依行數),取前三名 —— 一定追得到各段的證據
function songEmotions(sections) {
  const n = new Map();
  for (const s of sections) for (const e of [s.emotion, s.emotion2]) if (e) n.set(e, (n.get(e) || 0) + s.end - s.start + 1);
  return [...n].sort((a, b) => b[1] - a[1]).slice(0, 3).map(([e]) => e);
}

// 逐句註解:類型要在表內、引文要在歌詞裡、需要兩段的兩段都要有;一句最多一則。
// 只驗得到引文真假與格式,驗不到解讀對不對
function checkNotes(src, lines) {
  const out = {};
  const arr = Array.isArray(src) ? src : Object.entries(src && typeof src === 'object' ? src : {}).map(([line, n]) => ({ ...n, line }));
  for (const n of arr) {
    const type = n && Object.hasOwn(NOTE_TYPES, n.type) ? n.type : null;
    const at = cite(n, lines), text = clean(n && n.note);
    if (!type || !at || !text || out[at.line]) continue;
    const ref = n.ref ? cite(n.ref, lines) : null;
    if (NOTE_TYPES[type].refs && !ref) continue;
    if (type === '前後呼應' && (ref.line === at.line || sameText(lines, ref.line, at.line))) continue;
    // 同一行引同一段 = 說它重複,那就真的要出現兩次
    if (type === '重複與對比' && ref.line === at.line && squeeze(ref.quote) === squeeze(at.quote) && squeeze(lines[at.line]).split(squeeze(at.quote)).length < 3) continue;
    out[at.line] = { type, quote: at.quote, ref, note: fixQuotes(text, at.line, lines) };
  }
  return out;
}

// 說明裡「」引文抄錯字 (實測:死にたい 寫成「死のたい」、教祖 寫成「教そ」) 就換成那一行的原文。
// 別行真的有這段的不動 —— 那是在引另一句 (「胸で」與「腕で」只差一字)
const fixQuotes = (note, k, lines) => note.replace(/「([^」]+)」/g, (all, q) => {
  if (lines.some((l) => squeeze(l).includes(squeeze(q)))) return all;
  const best = nearestSlice(lines[k], q);
  return best ? `「${best.replace(READING, '').trim()}」` : all;
});
// 在那一行找長度相近、差最少字的片段;差超過 1/4 (最多 3 字) 回 null —— 那多半是轉述不是抄錯
function nearestSlice(line, q) {
  const n = [...q].length, L = [...String(line || '')];
  let best = null, bd = Infinity;
  for (let len = Math.max(1, n - 1); len <= n + 1; len++) {
    for (let s = 0; s + len <= L.length; s++) {
      const cand = L.slice(s, s + len).join('');
      const dd = editDistance(q, cand);
      if (dd < bd) { bd = dd; best = cand; }
    }
  }
  return best && bd <= Math.min(3, Math.max(1, Math.floor(n / 4))) ? best : null;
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
// 先叫 AI 說這段在講哪首歌、講什麼,程式只留前三種。只在 prompt 裡叫它「不要寫」沒用,它照樣拿新聞與樂團介紹湊數
const READING_TOPICS = ['歌詞的意思', '創作想法', '這首歌的唱法與編曲', '發行與宣傳', '整張專輯', '歌手或樂團', '其他'];
const READING_KEEP = READING_TOPICS.slice(0, 3);
const READINGS_V = 2;   // 整理規則改了就加一,存著的舊版會用原本的網址重爬重整
const READINGS_SCHEMA = {
  type: 'OBJECT',
  properties: {
    points: {
      type: 'ARRAY',
      items: {
        type: 'OBJECT',
        properties: { source: { type: 'INTEGER' }, quote: STR, song: STR, topic: { type: 'STRING', enum: READING_TOPICS }, kind: { type: 'STRING', enum: READING_KINDS }, text: STR },
        required: ['source', 'quote', 'song', 'topic', 'kind', 'text'],
        propertyOrdering: ['source', 'quote', 'song', 'topic', 'kind', 'text'],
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
    `以下是網路上關於《${title}》 / ${artist} 的文章,編號 [0]~[${articles.length - 1}]。請挑出其中對《${title}》這首歌的解讀,最多 6 點,全部用繁體中文。只有一點就寫一點,沒有就回空陣列,不要湊數。`,
    '說明裡不要直接沿用日文詞彙,要換成中文的說法 (土台→基礎、大事→重要、気持ち→心情、言葉→話語);要提原文就放進「」。',
    '- 只能根據這些文章的內容,不得補充文章裡沒有的事。',
    '- 每個重點只根據一篇文章:source 填它的編號,quote 從那篇文章**逐字複製**一段 10~60 字的原文 (原文是什麼語言就照抄,不要翻譯) 當作依據。',
    `- song:quote 那段話在講哪一首歌,寫出歌名。一篇文章常常介紹好幾首歌,先看那段話屬於哪一首的段落;只有在講《${title}》的才寫進來。整張專輯或樂團的話填空字串。`,
    `- topic:這一點在講什麼,從 ${READING_TOPICS.join('、')} 選一個。只需要前三種;何時發行、公開影片、收錄在哪張專輯、曲序、樂團多厲害,都不是解讀,不要寫。`,
    '- text 要講出具體內容 (哪個詞是什麼意思、為什麼這樣寫、想表達什麼),不要只寫「歌詞很厲害」「評價很高」。',
    '- kind:重點來自創作者本人的說法 (訪談、官方解說) 填 creator;其他 (樂迷考察、心得) 填 fan。',
    '- 不同文章說法不同時,分成不同重點並列,不要自己判斷誰對。',
    '- 文章與這首歌無關、或沒有任何解讀內容,就回空陣列。',
    '',
    ...articles.map((a, i) => `[${i}] ${a.title || a.site}\n${a.text}`),
    `以上是文章。每一篇都要看過,創作者本人談《${title}》的話優先挑。text 一定要寫成繁體中文,文章是日文也要翻成中文,只有 quote 照抄原文。`,
  ].join('\n\n');
}

// 只比文字不比標點:AI 抄原文時常把「、」寫成「，」,只差標點也算逐字
const squash = (s) => String(s || '').normalize('NFKC').replace(/[^\p{L}\p{N}\p{M}]/gu, '').toLowerCase();

// 這段引文是不是在講這首歌:引文自己有歌名、整篇就是在講這首 (頁面標題有歌名),或往前最近提到的歌是這首。
// others = 這位歌手的其他歌。歌單文常常順口提到這首、實際在講別首 (薄明光線 拿到的三點都是 ノックブーツ 的)
function aboutSong(article, text, q, { title, artist, others = [] }) {
  const t = squash(baseTitle(title));
  if (q.includes(t) || squash(article.title).includes(t)) return true;
  const before = text.slice(0, text.indexOf(q)), a = squash(artist);
  const names = others.map((o) => squash(baseTitle(o))).filter((o) => [...o].length >= 2 && !o.includes(t) && !t.includes(o) && !a.includes(o));
  const own = before.lastIndexOf(t);
  return own >= 0 && names.every((o) => before.lastIndexOf(o) < own);
}

// 說明整句是日文 (「」《》裡的引文與零星的片假名詞不算)。小模型偶爾整批照抄日文 (實測 antlion)
const inJapanese = (t) => { const s = String(t || '').replace(/[「『《].*?[」』》]/g, ''); return (s.match(/[\u3040-\u30fa]/g) || []).length > s.length * 0.2; };

function validateReadings(raw, articles, song) {
  const src = articles.map((a) => squash(a.text)), name = squash(baseTitle(song.title));
  const seen = new Set();
  const points = [];
  for (const p of (raw && Array.isArray(raw.points) ? raw.points : [])) {
    if (!p || typeof p !== 'object') continue;
    const source = toInt(p.source), text = str(p.text), q = squash(p.quote);
    if (!Number.isInteger(source) || source < 0 || source >= articles.length || !text || inJapanese(text)) continue;
    if ([...q].length < 6 || !src[source].includes(q)) continue;          // 引文在那篇文章裡找不到 = 沒有依據
    if (!READING_KEEP.includes(p.topic) || !squash(p.song).includes(name) || !aboutSong(articles[source], src[source], q, song)) continue;
    if (seen.has(text)) continue;
    seen.add(text);
    if (points.length >= 6) break;
    points.push({ text, kind: READING_KINDS.includes(p.kind) ? p.kind : 'fan', source });
  }
  // 只留有被引用到的來源,編號重排
  const used = [...new Set(points.map((p) => p.source))].sort((a, b) => a - b);
  const remap = new Map(used.map((s, i) => [s, i]));
  return {
    v: READINGS_V,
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
  obsessed: { label: '執念型', desc: (v) => `每首歌平均聽 ${v} 次` },
  loyal: { label: '專一型', desc: (v) => `${v}% 的播放來自前兩位歌手` },
  explorer: { label: '探險型', desc: (v) => `${v}% 的播放來自第一次聽的歌手` },
  night: { label: '夜行型', desc: (v) => `${v}% 的播放在晚上 10 點到清晨 5 點` },
  omnivore: { label: '雜食型', desc: () => '歌手、歌曲、時段都沒有特別偏一邊' },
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
    { type: 'night', name: '深夜播放比例 (%)', value: pct(clock ? clock.nightShare : 0), threshold: 50 },
  ].map((m) => ({ ...m, hit: m.value != null && m.value >= m.threshold }));
  const best = metrics.filter((m) => m.hit).sort((a, b) => b.value / b.threshold - a.value / a.threshold)[0];
  const type = best ? best.type : 'omnivore';
  // 說明寫實際數字,不寫「主要」「大部分」
  return { type, label: PERSONAS[type].label, desc: PERSONAS[type].desc(best && best.value), metrics };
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

三段文字會分開顯示在不同的卡片上,每一段都要單獨讀得懂,也**不要互相重複**,圖表上已經看得到的數字也不必全念:
- text (總結,2 句):第一句直接說出聆聽人格「${persona.label}」。用 persona.metrics 裡過了門檻的數字說明為什麼是這個人格,只能用 metrics 的數字,不要自己發明理由。沒有 persona 就簡短總結這段期間聽了什麼。
- whenNote (2 句):講什麼時候聽 (clock.peak.label 是最常聽的時段、clock.nightShare 是深夜 22~04 點的比例) 與 obsessions (哪一天把哪首歌聽了 count 次)。
- wordsNote (2~3 句):從 words 挑兩三個有意思的詞 (意象、名詞;「程」「事」這種虛詞跳過),講它們出自哪幾首歌、比平常多幾倍。
規則:
- 每句 35 字以內,一句只講一件事,第一句講最重要的。一段最多兩個數字;不要把排行榜或次數一個接一個唸出來。
- 歌名用《》框起來。歌名、歌手名一個字都不能改,照資料原樣抄。
${unanalyzed ? '- 情緒資料大多是「未分析」,不要談情緒。\n' : '- 開場可以提一句情緒;「未分析」代表尚未分析的歌。\n'}- 只能根據資料裡有的事,不得編造;不要揣測使用者的心情、壓力或生活 (「你當時正被焦慮攫取」這種不行),只描述歌詞與聆聽本身。語氣自然,不要條列。

二、拼貼詩:從下面編號的歌詞句子裡挑 6~8 句,排成一首有起承轉合的短詩。poemLines 依詩的順序填編號,只能用清單裡的編號;poemTitle 是 12 字以內的中文標題。沒有候選句就回空陣列。

${JSON.stringify(stats, (k, v) => (k === 'grid' ? undefined : v))}

候選句:
${cands.map((c, i) => `[${i}] 《${c.title}》 ${c.text}`).join('\n') || '(無)'}`;
}

module.exports = { inJapanese, songLang, firstOccurrences, ANALYSIS_VERSION, READINGS_V, READINGS_SCHEMA, readingsSearchPrompt, buildReadingsPrompt, validateReadings, EMOTIONS, EMOTION_DEFS, NOTE_TYPES, parseLyricLines, rubyReading, artistMotifs, dropFactClaims, lyricsHash, aiTranslationMap, isChineseSong, SONG_SCHEMA, TRANSLATION_SCHEMA, songSchema, buildSongPrompt, buildTranslationPrompt, validateAnalysis, baseTitle, periodRange, aggregateReview, buildReviewPrompt, periodWords, obsessions, poemCandidates, validatePoem, prose, cite, listeningClock, listeningPersona, fixNames, reviewNames, nounishTerms };
