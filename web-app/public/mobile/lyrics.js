/**
 * 行動版的歌詞解析 (規格 §4.1 / §5.1)。純函式,獨立成檔的理由同 playback.js:
 * 測試 require 得到,瀏覽器則當一般 <script> 載入。
 *
 * 吃的是 /api/lyrics 回的 LRC 字串,行內已經是注音好的 <ruby> HTML
 * (furigana_inject.py 分詞前就 html.escape 過了,所以 innerHTML 畫它是安全的)。
 */

/**
 * LRC → [{ ms, html, trans, romaji }],依時間排序。一行可以掛多個時間戳 (副歌重複),
 * 各自展開成一句。
 *
 * `#TRANS#` 是 mergeTranslations 插進來的譯文行,時間戳與它要翻的那句**完全相同**,
 * 所以用時間當鍵掛回去、不自成一句。`#ROMAJI#` (羅馬拼音) 與 `#WORDS#` (逐字時間)
 * 同理,分別掛成 `l.romaji` 與 `l.words`。只有 `#TITLE#` (製作人員列) 整行吃掉 ——
 * 那不是歌詞。
 */
function parseLrc(text) {
  const out = [];
  const trans = new Map();
  const romaji = new Map();
  const words = new Map();
  for (const line of String(text || '').split('\n')) {
    const m = line.match(/^((?:\[\d+:\d+(?:\.\d+)?\])+)(.*)$/);
    if (!m) continue;
    const html = m[2].trim();
    if (html.startsWith('#TITLE#')) continue;
    const isTrans = html.startsWith('#TRANS#');
    const isRomaji = html.startsWith('#ROMAJI#');
    const isWords = html.startsWith('#WORDS#');
    for (const tag of m[1].match(/\[\d+:\d+(?:\.\d+)?\]/g) || []) {
      const [mm, ss] = tag.slice(1, -1).split(':');
      const ms = (parseInt(mm, 10) * 60 + parseFloat(ss)) * 1000;
      if (isTrans) trans.set(ms, html.slice(7));
      else if (isRomaji) romaji.set(ms, html.slice(8));
      else if (isWords) {
        words.set(ms, html.slice(7).split(',').map((p) => {
          const [i, t] = p.split(':');
          return [parseInt(i, 10), parseInt(t, 10)];
        }).filter(([i, t]) => Number.isFinite(i) && Number.isFinite(t)));
      }
      else out.push({ ms, html });
    }
  }
  // 掛譯文/逐字要等整份掃完 —— 那兩種行在歌詞行後面,邊掃邊掛也可以,但同一個時間戳
  // 可能先出現它們再出現歌詞 (來源沒有保證順序),掃完再掛才不會漏
  for (const l of out) {
    if (trans.has(l.ms)) l.trans = trans.get(l.ms);
    if (romaji.has(l.ms)) l.romaji = romaji.get(l.ms);
    if (words.has(l.ms)) l.words = words.get(l.ms);
  }
  return out.sort((a, b) => a.ms - b.ms);
}

/**
 * 沒有時間軸的純文字歌詞 → 一行一個 HTML 字串 (server 找不到有時間軸的版本時會給這種)。
 * parseLrc 對它一行都認不出來,以前因此顯示成「找不到歌詞」。
 * **不要塞進 parseLrc 的結果給 ms: null**:`null <= pos` 是 true,activeIndex 會直接跳到最後一句。
 */
function plainLines(text) {
  const all = String(text || '').split('\n').map((l) => l.trim());
  if (all.some((l) => /^\[\d+:\d+/.test(l))) return [];
  const out = all.filter((l) => l && !l.startsWith('#') && !/^\[[a-z]+:.*\]$/i.test(l));
  return out;
}

/**
 * 目前唱到第幾句 (最後一句時間 <= pos)。第一句還沒到就回 -1,那時不高亮任何一行。
 *
 * `hint` 是「上一幀的答案」。rAF 每幀都會問一次,而答案幾乎永遠是上一次或它的下一個,
 * 從那裡往前/往後走就好 —— 每幀重掃整首歌是 100 行 × 120fps = 每秒一萬多次比較,
 * 而這一頁的 Wake Lock 正壓著螢幕不熄,那些都是白燒的電。
 * **傳錯不會算錯**,只是退回原本的線性掃描 (從 -1 往後走)。
 */
function activeIndex(lines, posMs, hint) {
  const n = lines.length;
  if (!n) return -1;
  let i = (Number.isInteger(hint) && hint >= -1 && hint < n) ? hint : -1;
  while (i + 1 < n && lines[i + 1].ms <= posMs) i++;   // 往後:下一句的時間已經到了
  while (i >= 0 && lines[i].ms > posMs) i--;           // 往回:seek 往前、或偏移改了
  return i;
}

/**
 * 「一句多長」= 全曲相鄰時間戳的**中位數**。平均值會被尾段間奏 (最後一句到歌末) 拉爆,
 * 中位數不會。只算正的間隔:同一時間戳的重複行 (副歌) 差是 0,算進去會把中位數壓到 0。
 */
function medianGap(lines) {
  const gaps = [];
  for (let i = 1; i < lines.length; i++) {
    const d = lines[i].ms - lines[i - 1].ms;
    if (d > 0) gaps.push(d);
  }
  if (!gaps.length) return 0;
  gaps.sort((a, b) => a - b);
  return gaps[Math.floor(gaps.length / 2)];
}

/**
 * 循環到哪裡:B 唱完 = 下一句開頭;B 已是最後一句就唱到歌曲結束。
 * 間奏防護:B 到下一句若遠超「一句長 × 1.6」(= 尾段間奏),提早在那裡跳回,
 * 不讓整段間奏跟著循環。數學照桌面的 loopEndTime() (app.js)。
 */
const LOOP_TAIL_FACTOR = 1.6;
function loopEndMs(lines, b, gapMs, durationMs) {
  const next = lines[b + 1];
  const hardEnd = next ? next.ms : (durationMs > 0 ? durationMs : Infinity);
  const cap = lines[b].ms + gapMs * LOOP_TAIL_FACTOR;
  return hardEnd > cap ? cap : hardEnd;
}

/**
 * lrclib 備援 (規格 §4.2) 的歌詞沒有經過 `furigana_inject.py`,**沒有人幫它逃逸過**,
 * 而畫面是 innerHTML 畫的 —— 不逃逸等於讓任何人上傳的歌詞在同源執行腳本。
 * 逃逸整份 LRC 字串再交給 parseLrc 就好:時間戳是 ASCII,不受影響。
 */
const HTML_ESCAPES = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#x27;' };
function escapeHtml(text) {
  return String(text == null ? '' : text).replace(/[&<>"']/g, (c) => HTML_ESCAPES[c]);
}

/**
 * 歌詞快取 (規格 §4.3)。**用 localStorage 而不是 IndexedDB**:一首幾 KB,
 * 配額大約放得下 100 首 (一首帶注音約 2 萬字元),不值得為它引入非同步的 API。
 *
 * 整份存成**一個鍵底下的 map** (id → /api/lyrics 的回應),不是一首一個鍵 ——
 * 這樣淘汰最舊的只要靠物件的鍵順序,不必掃整個 localStorage。
 */
const CACHE_KEY = 'kanaric.mobile.lyrics';
const CACHE_MAX = 100;

function readCache(store, id) {
  try {
    return (JSON.parse(store.getItem(CACHE_KEY) || '{}'))[id] || null;
  } catch (e) {
    return null;   // 內容壞掉就當沒快取,下次寫入會整份蓋掉
  }
}

function writeCache(store, id, data) {
  let all;
  try { all = JSON.parse(store.getItem(CACHE_KEY) || '{}'); } catch (e) { all = {}; }
  delete all[id];   // 先刪再寫才會排到最後面 (鍵的順序 = 新舊)
  all[id] = data;
  // 使用者親手挑的備選歌詞 (picked) 最後才丟:其他的隨時能重抓,挑過的重抓回來就不是那份了
  const oldest = () => {
    const keys = Object.keys(all).filter((k) => k !== id);
    return keys.find((k) => !(all[k] && all[k].picked)) || keys[0];
  };
  while (Object.keys(all).length > CACHE_MAX) delete all[oldest()];
  for (;;) {
    try { return store.setItem(CACHE_KEY, JSON.stringify(all)); } catch (e) {
      // 配額滿了:一次丟十首最舊的再試,不要整份清空
      if (!oldest()) return;
      for (let i = 0; i < 10 && oldest(); i++) delete all[oldest()];
    }
  }
}

/**
 * 本機的假名修正 (桌面 word_corrections 的手機版)。雲端是 GET-only 而且刻意不帶使用者手打的
 * 資料,所以修正存手機自己的 localStorage,畫面前套在 server 給的注音 HTML 上 ——
 * 快取裡存的仍是原樣,刪掉修正就回到自動讀音,不必重抓。
 *
 * 單位與桌面相同:**整個斷詞** (`data-orig`,= furigana_inject 的 root_orig,前後的送り仮名
 * 已削掉)。一個斷詞可能被拆成好幾顆 ruby (噛み締め → 噛(か) み 締(し)),所以比對的是
 * 「詞頭那顆 (data-hs='0' 或沒有 hs) + 後面同一個詞的幾顆與夾在中間的假名」整組,
 * 再用 splitInternalKana 依新讀音重新切 —— 數學照 furigana_inject.split_internal_kana。
 * `corr` 的值是空字串 = 「這個詞不要標假名」(同桌面:那是一筆修正,不是刪除)。
 */
const KANA_SEG = /[\u3040-\u30ff]+|[^\u3040-\u30ff]+/g;
const IS_KANA = /^[\u3040-\u30ff]+$/;
// _KANA_EQ 的那幾組 (づ/ず、は/わ…) 只影響「能不能對齊」,手打的讀音不會碰到羅馬字損失,這裡不做
const toHira = (s) => s.replace(/[\u30a1-\u30f6]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0x60));
const escRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

function rubyTag(chunk, hiraChunk, orig, hira, hs) {
  return `<ruby class='editable-ruby' data-orig='${orig}' data-hira='${hira}' ` +
    `data-hs='${hs}' data-hlen='${hiraChunk.length}'>${chunk}<rt>${hiraChunk}</rt></ruby>`;
}

function splitInternalKana(orig, hira) {
  if (!hira) return `<ruby class='editable-ruby' data-orig='${orig}' data-hira=''>${orig}</ruby>`;
  const segs = orig.match(KANA_SEG) || [];
  const pattern = segs.map((s) => IS_KANA.test(s) ? escRe(toHira(s)) : '(.+?)').join('');
  const m = pattern.includes('(') ? new RegExp(`^${pattern}$`, 'd').exec(toHira(hira)) : null;
  if (!m) return rubyTag(orig, hira, orig, hira, 0);
  let gi = 0;
  return segs.map((s) => {
    if (IS_KANA.test(s)) return s;
    const [a, b] = m.indices[++gi];
    return rubyTag(s, hira.slice(a, b), orig, hira, a);
  }).join('');
}

const WORD_GROUP = new RegExp(
  "<ruby class='editable-ruby' data-orig='([^']*)' data-hira='[^']*'(?: data-hs='0' data-hlen='\\d+')?>" +
  "[^<]*(?:<rt>[^<]*</rt>)?</ruby>" +
  "(?:[\\u3040-\\u30ff]*<ruby class='editable-ruby' data-orig='\\1' data-hira='[^']*' data-hs='[1-9]\\d*' " +
  "data-hlen='\\d+'>[^<]*<rt>[^<]*</rt></ruby>)*", 'g');

function applyCorrections(text, corr) {
  if (!text || !corr || !Object.keys(corr).length) return text;
  return text.replace(WORD_GROUP, (all, orig) =>
    Object.prototype.hasOwnProperty.call(corr, orig)
      // 讀音是使用者打的字,innerHTML 畫之前一定要逃逸 (歌詞本體是 python 逃逸過的)
      ? splitInternalKana(orig, escapeHtml(corr[orig]))
      : all);
}

if (typeof module !== 'undefined') {
  module.exports = { parseLrc, plainLines, activeIndex, medianGap, loopEndMs, escapeHtml, readCache, writeCache, CACHE_KEY, CACHE_MAX,
                     applyCorrections };
}
