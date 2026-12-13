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
    last = { ms, html: body, text: stripRuby(body), trans: null };
    out.push(last);
  }
  return out;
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

function buildSongPrompt({ title, artist, lines, needTranslation }) {
  const body = lines.map((l, i) => `${i}|${l.text}|${l.trans || ''}`).join('\n');
  return [
    `請分析這首歌:《${title}》 / ${artist}。全部用繁體中文,只根據歌詞本身,不要編造創作背景。`,
    `歌詞格式為「行號|歌詞|既有譯文」:`,
    body,
    '',
    `1. emotions:從 ${EMOTIONS.join('、')} 挑 2~3 個,不可自創。`,
    '2. themes:最多 5 個主題詞,每個 12 字內。',
    '3. summary:一段話說明整首歌的大意。',
    '4. sections:把歌詞切成段落 (主歌/副歌/橋段…),start/end 是行號 (含頭尾、不重疊),note 說明「這段在講什麼」。重複出現的段落用 repeatOf 指向較早的段落 index,且 note 留空。',
    '5. lineNotes:只給有意象、典故或雙關的句子加註解 (約全曲三分之一),每筆 { line: 行號, note }。',
    ...(needTranslation ? ['6. 【補譯文】歌詞第三欄為空的句子,請在 translations 補上繁體中文譯文 (每筆 { line: 行號, text });已有譯文的不要重複。'] : []),
  ].join('\n');
}

const str = (v) => (typeof v === 'string' ? v.trim() : '');

// 接受 [{line, note|text}] (Gemini 實際回的形狀) 或 {行號: 字串};行號只收非負整數
function noteMap(src, lineCount) {
  const out = {};
  const put = (k, v) => {
    const i = typeof k === 'number' ? k : /^\d+$/.test(k) ? Number(k) : -1;
    if (Number.isInteger(i) && i >= 0 && i < lineCount && str(v)) out[i] = str(v);
  };
  if (Array.isArray(src)) src.forEach((e) => e && put(e.line, e.note ?? e.text));
  else if (src && typeof src === 'object') Object.entries(src).forEach(([k, v]) => put(k, v));
  return out;
}

function validateAnalysis(raw, lineCount) {
  const r = raw && typeof raw === 'object' ? raw : {};
  const emotions = [...new Set((Array.isArray(r.emotions) ? r.emotions : []).filter((e) => EMOTIONS.includes(e)))].slice(0, 3);
  const themes = (Array.isArray(r.themes) ? r.themes : []).map(str).filter((t) => t && [...t].length <= 12).slice(0, 5);

  const cand = (Array.isArray(r.sections) ? r.sections : [])
    .map((s, orig) => ({ s, orig }))
    .filter(({ s }) => s && Number.isInteger(s.start) && Number.isInteger(s.end) && s.start >= 0 && s.start <= s.end && s.end < lineCount)
    .sort((a, b) => a.s.start - b.s.start);
  const sections = [];
  const finalIdx = new Map();            // 模型給的原始 index → 最終 index
  for (const { s, orig } of cand) {
    if (sections.length && s.start <= sections[sections.length - 1].end) continue;   // 與前一段重疊
    finalIdx.set(orig, sections.length);
    sections.push({ label: str(s.label), start: s.start, end: s.end, note: str(s.note), repeatOf: s.repeatOf });
  }
  sections.forEach((s, i) => {
    const f = finalIdx.get(s.repeatOf);
    s.repeatOf = f !== undefined && f < i ? f : null;
  });

  return {
    emotions, themes, summary: str(r.summary), sections,
    lineNotes: noteMap(r.lineNotes, lineCount), translations: noteMap(r.translations, lineCount),
  };
}

module.exports = { EMOTIONS, parseLyricLines, lyricsHash, isChineseSong, SONG_SCHEMA, buildSongPrompt, validateAnalysis };
