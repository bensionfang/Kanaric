// 探索頁兩個跟 AI 對話的功能:「問這首歌」與「用一句話找歌」。純函式 (prompt、schema、結果把關),路由在 explore.js
const A = require('./analysis');

const STR = { type: 'STRING' }, INT = { type: 'INTEGER' };
const obj = (properties) => ({ type: 'OBJECT', properties, required: Object.keys(properties), propertyOrdering: Object.keys(properties) });
const list = (items) => ({ type: 'ARRAY', items });

// ---- 問這首歌 ----
// 證據排在回答前面:先找到根據再下結論,同歌詞解析
const ASK_SCHEMA = obj({ points: list(obj({ cites: list(obj({ source: INT, line: INT, quote: STR })), text: STR })), unsure: STR });

// sources:[{ label, text }],歌詞以外的資料 (Wikipedia、網路解讀)。編號從 1 開始,0 是歌詞
function buildAskPrompt({ title, artist, lines, line, question, sources = [], history = [] }) {
  const picked = line != null && lines[line] ? `\n使用者點選的是第 ${line} 行「${lines[line].text}」,問題裡的「這句」指的是它。` : '';
  return `你在跟聽歌的人聊《${title}》/ ${artist}。讀完整首歌詞與資料,再回答最後的問題。全部用台灣的繁體中文。

歌詞 (行號|歌詞,漢字後的括號是唱出來的讀音):
${lines.map((l, i) => `${i}|${l.reading || l.text}`).join('\n')}
${sources.map((s, i) => `\n【資料 ${i + 1}:${s.label}】\n${s.text}`).join('\n')}
${history.length ? `\n之前聊過:\n${history.map((h) => `問:${h.q}\n答:${h.a}`).join('\n')}\n` : ''}
【規則】
1. points 是回答,1~4 點,每點一兩句。第一點就直接回答問題,不要重述問題、不要開場白,像跟朋友說話。
2. 每一點先在 cites 列出根據,再寫 text。根據是歌詞:source 填 0、line 填行號、quote 一字不改照抄那一行裡的原文 (不附讀音)。根據是資料:source 填資料編號、line 填 0、quote 照抄那份資料裡至少 8 個字。程式會逐字回查,對不上的整點丟掉。
3. text 用中文講意思。畫面上會自動列出 cites 的原文,text 裡不要再抄一遍,只有在講某個用詞本身時才放進「」。不要在 text 裡寫行號或資料編號。
4. 創作動機、真實事件、年份、作品合作這類歌詞以外的事,只有資料裡寫到才可以說。
5. 歌詞與資料都看不出來的,不要猜:寫進 unsure,一句話說明看不出什麼。都答得出來就給空字串。跟這首歌無關的問題,points 給空陣列,unsure 說只能聊這首歌。
6. 解讀不只一種時,說出最有根據的那種,再說另一種。
${picked}
問題:${question}`;
}

const squash = (s) => String(s || '').normalize('NFKC').replace(/[\s「」『』"'“”‘’]/g, '').toLowerCase();

// 引文回查:歌詞走 cite() (同歌詞解析),資料比子字串。一點都對不上的整點丟掉
function validateAnswer(raw, lines, sources = []) {
  const texts = lines.map((l) => l.text), src = sources.map((s) => squash(s.text));
  const points = [];
  for (const p of (raw && Array.isArray(raw.points) ? raw.points : [])) {
    const cites = [], from = new Set();
    for (const c of (p && Array.isArray(p.cites) ? p.cites : [])) {
      const n = Number(c && c.source);
      if (n === 0) { const at = A.cite(c, texts); if (at && !cites.some((x) => x.line === at.line)) cites.push(at); }
      else if (src[n - 1]) { const q = squash(c.quote); if ([...q].length >= 6 && src[n - 1].includes(q)) from.add(n - 1); }
    }
    if (!cites.length && !from.size) continue;
    let text = A.prose(String((p && p.text) || '').trim());
    if (!from.size) text = A.dropFactClaims(text);   // 只引歌詞的那點不准講歌詞以外的事實
    if (text && points.length < 4) points.push({ text, cites: cites.slice(0, 4), sources: [...from].map((i) => ({ label: sources[i].label, url: sources[i].url || '' })) });
  }
  const unsure = A.dropFactClaims(A.prose(String((raw && raw.unsure) || '').trim()));   // 這一欄沒有引文,更不能夾帶事實
  return { points, unsure: unsure || (points.length ? '' : '歌詞和手上的資料都看不出答案') };
}

// ---- 用一句話找歌 ----
// 先讓 AI 把歌庫每首看過一遍、寫下幾十個字 (song_tags),找歌時只送那份清單 —— 整個歌庫的歌詞一次送不完
const TAG_SCHEMA = obj({ songs: list(obj({ id: INT, story: STR, moods: list(STR), scene: STR })) });
const TAG_LYRICS_MAX = 1200;

function buildTagPrompt(songs) {
  return `為下面每首歌寫一筆簡短的索引,之後要讓人用一句話 (例如「失戀但不想太沉重」「適合深夜一個人走路」) 找到它。歌詞是日文或英文,但 story、moods、scene **一律用台灣的繁體中文寫,不可以寫成日文**。只根據歌詞本身,不要寫旋律、節奏,也不要寫歌詞以外的事實。
- story:這首在講什麼,30 字以內。說出誰、對誰、發生什麼事、最後怎麼樣,要能跟別首分得開,不要寫「表達了對愛情的感受」這種每首都成立的話。
- moods:2~4 個詞,心情與語氣。輕重也要看得出來 (例如「輕快的失戀」與「絕望」不同)。
- scene:什麼時候、什麼心境聽,15 字以內,不用寫「適合」兩個字。
每首都要有一筆,id 照抄。

${songs.map((s) => `### id ${s.id}《${s.title}》/ ${s.artist}\n${s.text}`).join('\n\n')}`;
}
const tagText = (lines) => {
  const seen = new Set();
  return lines.map((l) => l.text.trim()).filter((t) => t && !seen.has(t) && seen.add(t)).join('\n').slice(0, TAG_LYRICS_MAX);
};
function validateTags(raw, ids) {
  const out = new Map();
  for (const s of (raw && Array.isArray(raw.songs) ? raw.songs : [])) {
    const id = Number(s && s.id), story = A.prose(String((s && s.story) || '').trim()).slice(0, 80);
    const all = `${story}${(Array.isArray(s.moods) ? s.moods : []).join('')}${s.scene || ''}`;
    if (!ids.includes(id) || out.has(id) || !story || /[\u3041-\u309f].*[\u3041-\u309f]/s.test(all)) continue;   // 整批寫成日文發生過 (實測 5 批裡 1 批):當沒做,晚點重來
    const moods = (Array.isArray(s.moods) ? s.moods : []).map((m) => A.prose(String(m).trim())).filter(Boolean).slice(0, 4);
    out.set(id, { story, moods, scene: A.prose(String(s.scene || '').trim()).slice(0, 40) });
  }
  return out;
}

const FIND_SCHEMA = obj({ picks: list(obj({ id: INT, why: STR })), note: STR });
function buildFindPrompt(query, songs) {
  return `使用者想從自己的歌庫找歌。從下面的清單挑出最符合的 3~8 首,最符合的排前面。
- 要同時符合他說的每個條件,包含「不要…」。沒有真的符合的就少挑,不要湊數;一首都沒有就給空陣列。
- why:對他說話,一句話說明為什麼這首符合他要的,根據那首的內容講具體的事,30 字以內。不要編清單裡沒有的內容。
- 這份清單只看過歌詞,沒有聽過音樂。他問的是旋律、節奏、樂器、嗓音、曲風的話,**不可以猜**:picks 給空陣列,note 說只看得懂歌詞、換個講心情或內容的說法試試。
- note:只有一部分符合時用一句話說明,否則空字串。
全部用台灣的繁體中文,稱呼對方用「你」。

清單 (id|歌名|歌手|在講什麼|心情|適合|使用者聽過幾次):
${songs.map((s) => `${s.id}|${s.title}|${s.artist}|${s.story}|${s.moods.join('、')}|${s.scene}|${s.plays}`).join('\n')}

使用者說:${query}`;
}
function validatePicks(raw, songs) {
  const byId = new Map(songs.map((s) => [s.id, s])), seen = new Set(), picks = [];
  for (const p of (raw && Array.isArray(raw.picks) ? raw.picks : [])) {
    const s = byId.get(Number(p && p.id));
    if (!s || seen.has(s.id) || picks.length >= 8) continue;
    seen.add(s.id);
    picks.push({ artist: s.artist, title: s.title, moods: s.moods, why: A.prose(String(p.why || '').trim()) || s.story });
  }
  return { picks, note: A.prose(String((raw && raw.note) || '').trim()) };
}

// ---- 歌手的創作剖析 ----
// 講的是「好幾首歌都這樣」,所以每一點至少要引得到兩首不同的歌;只有「例外的一首」引一首就好
const ESSAY_KINDS = ['常寫的事', '反覆出現的意象', '說話的方式', '寫法習慣', '例外的一首'];
const ESSAY_SONGS = 15, ESSAY_MIN_SONGS = 5;
const ESSAY_SCHEMA = obj({ points: list(obj({ kind: { type: 'STRING', enum: ESSAY_KINDS }, cites: list(obj({ song: INT, line: INT, quote: STR })), title: STR, text: STR })) });

// songs:[{ title, lines }]。重複的句子只列一次,行號照原本的
function buildEssayPrompt({ artist, songs, motifs = [] }) {
  const body = (lines) => { const seen = new Set(); return lines.map((l, i) => [i, l.text.trim()]).filter(([, t]) => t && !seen.has(t) && seen.add(t)).map(([i, t]) => `${i}|${t}`).join('\n'); };
  return `下面是 ${artist} 的 ${songs.length} 首歌詞。把它們放在一起讀,寫出這些歌詞共同的習慣,給聽了很多首的歌迷看:要講出一首一首聽的時候不容易發現的事。全部用台灣的繁體中文。

${songs.map((s, i) => `### 歌 ${i}《${s.title}》\n${body(s.lines)}`).join('\n\n')}
${motifs.length ? `\n程式算出來、在這位歌手的歌裡特別常出現的詞 (可以參考,不必每個都寫):${motifs.join('、')}\n` : ''}
【規則】
1. points 寫 3~6 點,寧可少寫也不要硬湊,kind 從這幾種選,每種最多兩點:
   - 常寫的事:反覆寫哪一種處境、關係或心情,他的寫法跟一般情歌、勵志歌差在哪裡。
   - 反覆出現的意象:同一個東西或景象在不同首歌裡各代表什麼。
   - 說話的方式:誰在對誰說話、怎麼自稱與稱呼對方、口氣。
   - 寫法習慣:用詞、重複、對比、擬聲、造詞、句子怎麼收尾。
   - 例外的一首:跟其他首明顯不同的一首,差在哪裡。
2. 每一點先列 cites 再寫 title 與 text。cites 列 2~4 段引文,**來自至少兩首不同的歌** (例外的一首可以只引那一首);song 是歌的編號,line 是行號,quote 一字不改照抄那一行裡的原文。程式會逐字回查,對不上的丟掉,剩不到兩首歌的整點不顯示。
3. 引文要真的撐得起那一點:單看那一句就看得出 title 說的事 (說「交通工具」,那句裡就要有車或路),只是氣氛相近的不要列,找不到第二首就換一點寫。同一個字在兩首歌裡意思不同,就說出哪裡不同,不要硬說成一樣。
4. title 是一句完整的話,20 字以內,直接講出發現 (好:「道歉的人總是先自嘲」;不好:「對愛情的描寫」)。
5. text 兩三句,說明那幾段引文怎麼看得出這件事,各首的差別在哪。提到歌名用《》。不要再抄一遍引文 (畫面上會自動列出來),不要寫歌的編號、行號,也不要寫「幾首裡有幾首」「每首都」這種數量。title 與 text 除了《》裡的歌名,都不要夾日文單字,翻成中文。
6. 只講歌詞本身。不要講旋律、歌手的生平、發行年份、創作動機,也不要說早期或晚期 (你不知道這些歌的先後)。
7. 不要寫放到哪位歌手身上都成立的話 (「情感細膩」「引起共鳴」「展現對愛的渴望」)。`;
}

// songs:[{ title, lines }];cites 的 song 可以是編號 (AI 剛回的) 或歌名 (存起來的,每次讀出來再驗一次)
function validateEssay(raw, songs) {
  const texts = songs.map((s) => s.lines.map((l) => l.text)), points = [], count = {};
  for (const p of (raw && Array.isArray(raw.points) ? raw.points : [])) {
    if (!p || !ESSAY_KINDS.includes(p.kind) || (count[p.kind] || 0) >= 2 || points.length >= 6) continue;
    const cites = [];
    for (const c of (Array.isArray(p.cites) ? p.cites : [])) {
      const i = c && typeof c.title === 'string' ? songs.findIndex((s) => s.title === c.title) : Number(c && c.song);
      const at = texts[i] && A.cite(c, texts[i]);
      if (at && !cites.some((x) => x.title === songs[i].title && x.line === at.line)) cites.push({ title: songs[i].title, ...at });
    }
    const title = A.prose(String(p.title || '').trim()).replace(/。$/, ''), text = A.dropFactClaims(A.prose(String(p.text || '').trim()));
    if (!title || !text || new Set(cites.map((c) => c.title)).size < (p.kind === '例外的一首' ? 1 : 2)) continue;
    count[p.kind] = (count[p.kind] || 0) + 1;
    points.push({ kind: p.kind, title, text, cites: cites.slice(0, 4) });
  }
  return { points };
}

module.exports = { ESSAY_SONGS, ESSAY_MIN_SONGS, ESSAY_SCHEMA, buildEssayPrompt, validateEssay, ASK_SCHEMA, buildAskPrompt, validateAnswer, TAG_SCHEMA, buildTagPrompt, tagText, validateTags, FIND_SCHEMA, buildFindPrompt, validatePicks };
