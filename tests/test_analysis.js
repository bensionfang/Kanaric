// web-app/lib/analysis.js 的回歸測試:歌詞行解析 + AI 分析結果驗證。
// 執行: node tests/test_analysis.js  (repo 根目錄)
const A = require('../web-app/lib/analysis');
let fails = 0;
const check = (name, ok, extra = '') => { console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${extra ? ': ' + extra : ''}`); if (!ok) fails++; };

const lrc = [
  '[00:01.00]#TITLE#作詞：n-buna',
  '[00:10.00]<ruby class=\'editable-ruby\' data-orig=\'花\'>花<rt>はな</rt></ruby>びら',
  '[00:10.00]#TRANS#花瓣',
  '[00:10.00]#ROMAJI#hanabira',
  '[00:12.00]',
  '[00:15.00]春の泥棒',
].join('\n');
const lines = A.parseLyricLines(lrc);
check('跳過 TITLE/空行', lines.length === 2);
check('trans 掛回同一句', lines[0].trans === '花瓣');
check('text 去掉 rt', lines[0].text === '花びら');
check('ms', lines[1].ms === 15000);
const plain = A.parseLyricLines('[ar:某人]\n#TITLE#作詞：某人\n夢を見た\n\n君の声');
check('沒有時間軸的歌詞照樣讀得到', plain.length === 2 && plain[0].ms === null && plain[1].text === '君の声', JSON.stringify(plain));
const multi = A.parseLyricLines('[00:10.00][00:50.00]副歌\n[00:10.00][00:50.00]#TRANS#譯\n[00:20.00]主歌');
check('一行多個時間戳展開並排序', multi.map((l) => l.text + l.ms).join() === '副歌10000,主歌20000,副歌50000' && multi[2].trans === '譯', JSON.stringify(multi));
check('搜尋關鍵字跟語言走', A.readingsSearchPrompt('T', 'A', 'en').includes('lyrics meaning') && A.readingsSearchPrompt('T', 'A').includes('考察'));
check('日文不是中文歌', !A.isChineseSong(lines));
check('中文歌', A.isChineseSong(A.parseLyricLines('[00:01.00]故事的小黃花\n[00:02.00]從出生那年就飄著')));
check('英文不是中文歌', !A.isChineseSong(A.parseLyricLines('[00:01.00]Stand by you')));

const v = A.validateAnalysis({
  emotions: ['懷念', '開心', '懷念', '離別', '希望', '悲傷'],
  sections: [{ label: '副歌', start: 5, end: 9, note: 'x' }, { label: '主歌', start: 0, end: 3, note: 'a' },
             { label: '壞', start: 2, end: 4, note: 'overlap' }, { label: '重複', start: 4, end: 4, note: '', repeatOf: 7 }],
  lineNotes: { 0: '註', 99: '超出' },
  translations: { 1: '譯', '-1': 'x' },
}, 10);
check('整首情緒不收 AI 自己挑的', v.emotions.length === 0);
check('段落排序、丟重疊', v.sections.map(s => s.label).join() === '主歌,重複,副歌');
check('repeatOf 指向不存在 → null', v.sections[1].repeatOf === null);
check('沒有類型與引文的註解丟掉', JSON.stringify(v.lineNotes) === '{}');
check('translations 範圍', JSON.stringify(v.translations) === '{"1":"譯"}');
check('raw 壞掉不 throw', A.validateAnalysis(null, 5).emotions.length === 0);
check('hash 穩定', A.lyricsHash(lines) === A.lyricsHash(A.parseLyricLines(lrc)));

const v2 = A.validateAnalysis({
  themeRefs: [{ text: '春天', lines: [0, 0, '1', 99] }, { text: 'x'.repeat(13), lines: [0] }, 3, { text: '沒依據', lines: [99] }, ...['a', 'b', 'c', 'd', 'e'].map((text) => ({ text, lines: [1] }))],
  sections: [{ label: 'A', start: 0, end: 1, note: '' }, { label: 'B', start: 2, end: 3, note: '', repeatOf: 0 },
             { label: 'C', start: 4, end: 20, note: '' }, { label: 'D', start: 6, end: 5, note: '' }],
}, 8);
check('主題 ≤12 字、要有有效行號、最多 5', JSON.stringify(v2.themes) === '["春天","a","b","c","d"]' && JSON.stringify(v2.themeRefs[0].lines) === '[0,1]', JSON.stringify(v2));
check('repeatOf 指向較早段落保留', v2.sections[1].repeatOf === 0);
check('超出範圍/start>end 丟掉', v2.sections.length === 2);

const vs = A.validateAnalysis({ sections: [{ label: 'A', start: '0', end: '1', note: '' }, { label: 'B', start: '2', end: '3', note: '', repeatOf: '0' }] }, 8);
check('數字字串索引被接受', vs.sections.length === 2 && vs.sections[0].start === 0 && vs.sections[1].repeatOf === 0, JSON.stringify(vs.sections));

const v3 = A.validateAnalysis({ sections: [
  { label: '副歌A', start: 5, end: 6, note: 'n' }, { label: '主歌', start: 0, end: 3, note: '' },
  { label: '副歌B', start: 8, end: 9, note: '', repeatOf: 0 }] }, 10);
check('repeatOf 重排後重新對應', v3.sections.map(s => s.label).join() === '主歌,副歌A,副歌B' && v3.sections[2].repeatOf === 1);
const v4 = A.validateAnalysis({ sections: [{ label: 'x', start: 0, end: 20, note: '' }, { label: 'y', start: 1, end: 2, note: '', repeatOf: 0 }] }, 5);
check('repeatOf 指向被丟掉的段落 → null', v4.sections.length === 1 && v4.sections[0].repeatOf === null);
const v5 = A.validateAnalysis({ translations: [{ line: 0, text: '譯' }, { line: 2, text: '' }] }, 3);
check('陣列形式 translations', JSON.stringify(v5.translations) === '{"0":"譯"}');
check('鍵只收非負整數', JSON.stringify(A.validateAnalysis({ translations: { '': 'a', ' ': 'b', '1e0': 'c', '0x1': 'd', '1': 'ok' } }, 5).translations) === '{"1":"ok"}');

const base = { title: 't', artist: 'a', lines };
check('解析的 prompt 與 schema 都不含翻譯 (分開問)', !A.buildSongPrompt(base).includes('translations') && !('translations' in A.songSchema(68).properties));
const pTr = A.buildTranslationPrompt(base);
check('翻譯 prompt 要求先理解再翻、翻意思不翻字面', pTr.includes('先讀完整首') && pTr.includes('翻意思,不翻字面') && pTr.includes('泫然欲泣'));
check('prompt 不附平台譯文 (會被照抄)', !/\|[^|\n]*\|/.test(pTr.split('\n').filter((l) => /^\d+\|/.test(l)).join('\n')));
// 重複句只翻第一次
const rep = A.parseLyricLines('[00:01.00]春\n[00:02.00]夏\n[00:03.00]春');
check('firstOccurrences 跳過重複句', JSON.stringify(A.firstOccurrences(rep)) === '[0,1]');
check('prompt 只列要翻的行號', A.buildTranslationPrompt({ ...base, lines: rep }).includes('要翻的行號:0,1 (共 2 句'));
const sT = A.songSchema(68);
check('propertyOrdering:先分段舉證,再寫整首結論', sT.propertyOrdering.join() === 'perspective,sections,themeRefs,keywords,lineNotes,summary');
check('properties 順序同 propertyOrdering', Object.keys(sT.properties).join() === sT.propertyOrdering.join());
check('翻譯 schema:先寫 story、translations 不給 minItems (Gemini 會 400)', A.TRANSLATION_SCHEMA.propertyOrdering.join() === 'story,translations' && A.TRANSLATION_SCHEMA.properties.translations.minItems === undefined);
// 驗證:重複句抄第一次的譯文、轉台灣用語、太長的記下來
const vt = A.validateAnalysis({ translations: [{ line: 0, text: '看視頻的春天' }, { line: 1, text: '夏天到了,我們一起在這片無邊無際、閃閃發光的海邊奔跑' }] }, rep);
check('重複句抄第一次的譯文', vt.translations[2] === vt.translations[0], JSON.stringify(vt.translations));
check('轉台灣用語', vt.translations[0] === '看影片的春天', vt.translations[0]);
{ const t = (x) => A.validateAnalysis({ translations: [{ line: 0, text: x }] }, rep).translations[0];
  check('用語轉換不把歌詞當電腦術語', ['滿溢出來', '不斷循環', '對象是你', '我支持你', '沒有你的消息'].every((x) => t(x) === x), t('滿溢出來'));
  check('人稱統一用你', t('我想妳') === '我想你'); }
check('太長的記進 transLong', JSON.stringify(vt.transLong) === '[1]', JSON.stringify(vt.transLong));
// 註解掛錯行:引文在前後兩行就搬過去;跨兩行的引文、搬過去已經有註解的,丟掉
const nl = A.parseLyricLines('[00:01.00]今宵も鐘が鳴る方角は\n[00:02.00]お祭りの後みたいに\n[00:03.00]あんまりひどく\n[00:04.00]怯えないでダーリン');
const N = (line, type, quote, o = {}) => ({ line, type, quote, note: '說明', ...o });
const vn = A.validateAnalysis({ lineNotes: [N(0, '比喻', 'お祭りの後みたいに'), N(2, '用詞', 'ひどく怯えないで')] }, nl).lineNotes;
check('引文在下一行 → 搬過去;跨兩行 → 丟', Object.keys(vn).join() === '1' && vn[1].type === '比喻', JSON.stringify(vn));
const vn2 = A.validateAnalysis({ lineNotes: [N(1, '用詞', 'お祭り'), N(0, '比喻', 'お祭りの後みたいに')] }, nl).lineNotes;
check('一句最多一則', Object.keys(vn2).join() === '1' && vn2[1].type === '用詞', JSON.stringify(vn2));
// 切得差幾行的重複副歌:沒有依據時沿用第一次的;AI 把 repeatOf 指錯段也救得回來
{ const T = ['夢を見た', '君に会えない', '夜が明ける', '朝の街', '走れ', '夢を見た', '君に会えない', '空の下'].map((text) => ({ text }));
  const sec = (extra) => A.validateAnalysis({ sections: [
    { label: '副歌', start: 0, end: 2, note: '', emotion: '悲傷', intensity: 4, evidence: [{ line: 1, quote: '会えない', why: '見不到', emotion: '悲傷' }] },
    { label: '主歌', start: 3, end: 4, note: '', emotion: '昂揚', intensity: 3, evidence: [{ line: 4, quote: '走れ', why: '往前', emotion: '昂揚' }] },
    { label: '副歌二', start: 5, end: 7, note: '', evidence: [], ...extra }] }, T);
  let r = sec({}), s = r.sections[2];
  check('漏標的重複副歌沿用第一次的情緒', s.repeatOf === 0 && s.emotion === '悲傷' && s.intensity === 4 && s.evidence[0].line === 6, JSON.stringify(s));
  check('沿用後再驗一次結果相同', JSON.stringify(A.validateAnalysis(r, T).sections) === JSON.stringify(r.sections));
  s = sec({ repeatOf: 1, emotion: '悲傷', intensity: 5 }).sections[2];
  check('repeatOf 指錯段會改對', s.repeatOf === 0 && s.emotion === '悲傷' && s.intensity === 5, JSON.stringify(s)); }
// 重複段:AI 漏標、歌詞逐句一樣的段落由程式補上 repeatOf;只有部分一樣的不標
const rl = A.parseLyricLines('[00:01.00]A\n[00:02.00]B\n[00:03.00]C\n[00:04.00]A\n[00:05.00]B\n[00:06.00]A\n[00:07.00]X');
const vr = A.validateAnalysis({ sections: [{ label: '副歌', start: 0, end: 1, note: 'n' }, { label: 'C', start: 2, end: 2, note: 'n' }, { label: '副歌二', start: 3, end: 4, note: 'n' }, { label: '尾', start: 5, end: 6, note: 'n' }] }, rl);
check('逐句一樣的段落自動標重複', vr.sections[2].repeatOf === 0, JSON.stringify(vr.sections.map((s) => s.repeatOf)));
check('部分一樣的不標', vr.sections[3].repeatOf === null);
const pE = A.buildSongPrompt({ ...base });
check('prompt 有情緒定義與強度基準', pE.includes('無法挽回的失去') && pE.includes('整首最多兩段給 5') && pE.includes('相同的範圍'));
check('prompt 要求引文出自那一行、禁止換句話說', A.buildSongPrompt({ ...base }).includes('一字不改照抄') && A.buildSongPrompt({ ...base }).includes('換句話說'));
// 讀音給 AI:editable-ruby 寫成 漢字(かな),kata-ruby 不算讀音資訊;送り仮名拆成兩顆 ruby 也要接得起來
const ruby = (b, k) => `<ruby class='editable-ruby' data-orig='${b}' data-hira='${k}' data-hs='0' data-hlen='${k.length}'>${b}<rt>${k}</rt></ruby>`;
check('rubyReading 當て字', A.rubyReading(`${ruby('本気', 'まじ')}で`) === '本気(まじ)で');
check('rubyReading 送り仮名', A.rubyReading(`${ruby('噛', 'か')}み${ruby('締', 'し')}め`) === '噛(か)み締(し)め');
check('rubyReading 略過 kata-ruby', A.rubyReading("<ruby class='kata-ruby'>ドア<rt>どあ</rt></ruby>") === 'ドア');
check('rubyReading 空讀音', A.rubyReading("<ruby class='editable-ruby' data-orig='夢' data-hira=''>夢</ruby>") === '夢');
check('parseLyricLines 帶 reading', lines[0].reading === '花(はな)びら' && lines[0].text === '花びら');
const pRead = A.buildSongPrompt({ ...base });
check('有讀音時 prompt 講當て字', pRead.includes('0|花(はな)びら') && pRead.includes('當て字'));
check('沒讀音時不講', !A.buildSongPrompt({ ...base, lines: A.parseLyricLines('[00:01.00]春の泥棒') }).includes('當て字'));

// 事實宣稱的句子剪掉、其餘留著;沒踩到的整段原樣
check('剪掉事實句', A.dropFactClaims('描寫離別。這首歌是寫給已故的朋友。副歌轉為希望。') === '描寫離別。副歌轉為希望。');
check('剪掉年份句', A.dropFactClaims('2019年發行。花代表時間。') === '花代表時間。');
check('解讀原樣', A.dropFactClaims('「春」可能象徵逝去的時光。') === '「春」可能象徵逝去的時光。');
const vf = A.validateAnalysis({ summary: [{ kind: '處境', text: '作者在訪談表示這是遺作。全曲在講失去。', lines: [0] }], sections: [{ label: 'A', start: 0, end: 0, note: '收錄於第二張專輯。講花。' }], lineNotes: [{ line: 0, type: '用詞', quote: '花', note: '靈感來自某電影。' }] }, ['花', '海']);
check('validate 套用事實過濾', vf.summary[0].text === '全曲在講失去。' && vf.sections[0].note === '講花。' && !vf.lineNotes[0], JSON.stringify(vf));
check('譯文不過濾', A.validateAnalysis({ translations: [{ line: 0, text: '2019年的夏天' }] }, 1).translations[0] === '2019年的夏天');

// 跨曲母題:這位歌手常用、但整個庫不常用的詞才算
const song = (artist, title, body) => ({ artist, title, lyrics: body.map((t, i) => `[00:0${i}.00]${t}`).join('\n') });
const mineSongs = [song('Y', 'a', ['夏の花', '君と']), song('Y', 'b', ['夏が来る', '君が']), song('Y', 'c', ['花火と夏', '君の'])];
const others = Array.from({ length: 6 }, (_, i) => song('Z', `z${i}`, ['君の声', '雨']));
const mo = A.artistMotifs(A.parseLyricLines('[00:01.00]夏の終わり\n[00:02.00]君と花'), mineSongs, [...mineSongs, ...others]);
check('母題挑出夏', mo[0] && mo[0].term === '夏' && mo[0].titles.length === 3, JSON.stringify(mo));
check('母題排除到處都有的君', !mo.some((m) => m.term === '君'));
check('母題至少兩首', !mo.some((m) => m.term === '花') || mo.find((m) => m.term === '花').titles.length >= 2);
check('其他歌太少不給', A.artistMotifs(lines, mineSongs.slice(0, 1), mineSongs).length === 0);
check('prompt 帶母題', A.buildSongPrompt({ ...base, motifs: [{ term: '夏', count: 5, titles: ['a', 'b'] }] }).includes('夏 (5 首,如 a、b)'));

check('EMOTIONS 10 個,每個都有完整定義', A.EMOTIONS.join() === '喜悅,喜愛,安心,昂揚,希望,懷念,悲傷,不安,憤怒,厭惡' && A.EMOTIONS.every((e) => ['core', 'need', 'clue', 'versus'].every((k) => A.EMOTION_DEFS[e][k])));

const start = new Date(2026, 11, 1);
const rows = [
  { artist: 'ヨルシカ', title: '春泥棒', played_at: '2026-12-01 10:00:00', duration: 290, first_play_ever: '2025-03-02 00:00:00' },
  { artist: 'ヨルシカ', title: '春泥棒', played_at: '2026-12-09 10:00:00', duration: 290, first_play_ever: '2025-03-02 00:00:00' },
  { artist: 'Vaundy', title: '踊り子', played_at: '2026-12-09 11:00:00', duration: 200, first_play_ever: '2026-12-09 11:00:00' },
];
const map = new Map([['ヨルシカ|||春泥棒', { emotions: ['懷念', '離別'], themes: ['春天'] }]]);
const s = A.aggregateReview(rows, map, start);
check('plays', s.plays === 3);
check('情緒以播放加權', s.emotions['懷念'] === 2 && s.emotions['未分析'] === 1);
check('analyzedSongs / songs', s.analyzedSongs === 1 && s.songs === 2);
check('週從週一', s.weeks[0].weekStart === '2026-11-30' && s.weeks[1].weekStart === '2026-12-07');
check('新歌手', JSON.stringify(s.newArtists) === '["Vaundy"]');
check('minutes', s.minutes === Math.round(780 / 60));
check('topArtists', s.topArtists[0].artist === 'ヨルシカ' && s.topArtists[0].plays === 2);
check('themes', JSON.stringify(s.themes) === '[{"theme":"春天","plays":2}]');
check('periodRange quarter', A.periodRange('quarter', new Date(2026, 0, 15)).key === '2025-11-01');
check('periodRange month/year', A.periodRange('month', new Date(2026, 11, 20)).key === '2026-12-01' && A.periodRange('year', new Date(2026, 11, 20)).key === '2026-01-01');
const pr = A.buildReviewPrompt(s, '本月');
check('review prompt', pr.includes('本月') && pr.includes('whenNote') && pr.includes('春泥棒'));
check('分析過半 → 可以談情緒', pr.includes('開場可以提一句情緒') && !pr.includes('不要談情緒'));
check('未分析過半 → 不要談情緒', A.buildReviewPrompt({ plays: 4, emotions: { 未分析: 3, 懷念: 1 } }, '本月').includes('不要談情緒'));

{
// 本期的字:加權、跟全庫比、至少 3 首、中文歌不算
const lrc = (t) => `[00:01.00]${t}`;
const cacheRows = [
  { artist: 'a', title: 's1', lyrics: lrc('夜に走る君') }, { artist: 'a', title: 's2', lyrics: lrc('夜の海') },
  { artist: 'a', title: 's3', lyrics: lrc('夜が明ける君') }, { artist: 'b', title: 's4', lyrics: lrc('君と花') },
  { artist: 'b', title: 's5', lyrics: lrc('君と空') }, { artist: 'b', title: 's6', lyrics: lrc('君の歌') },
  { artist: 'c', title: 'cn', lyrics: lrc('夜里想你') },
];
const pw = (list) => list.map(([artist, title]) => ({ artist, title }));
const wrows = pw([['a', 's1'], ['a', 's1'], ['a', 's2'], ['a', 's3'], ['b', 's4'], ['c', 'cn'], ['c', 'cn']]);
const words = A.periodWords(wrows, cacheRows);
check('本期的字挑出夜', words[0] && words[0].term === '夜' && words[0].plays === 4 && words[0].songs === 3, JSON.stringify(words));
check('到處都有的君不算', !words.some((w) => w.term === '君'));
check('titles 依播放次數排', words[0].titles[0] === 's1');
check('不到 3 首不算', A.periodWords(pw([['a', 's1'], ['a', 's2']]), cacheRows).length === 0);
check('沒歌詞 → 空', A.periodWords(wrows, []).length === 0);

// 執念曲:同一天 ≥3 次,每首只留最多的那天
const orows = [
  ...Array(3).fill({ artist: 'a', title: 'x', played_at: '2026-12-01 10:00:00' }),
  ...Array(5).fill({ artist: 'a', title: 'x', played_at: '2026-12-03 23:00:00' }),
  ...Array(2).fill({ artist: 'a', title: 'y', played_at: '2026-12-02 10:00:00' }),
  ...Array(4).fill({ artist: 'b', title: 'z', played_at: '2026-12-04 10:00:00' }),
];
const ob = A.obsessions(orows);
check('執念曲', JSON.stringify(ob) === JSON.stringify([
  { date: '2026-12-03', artist: 'a', title: 'x', count: 5 }, { date: '2026-12-04', artist: 'b', title: 'z', count: 4 }]), JSON.stringify(ob));

// 拼貼詩:只認編號,原句由程式填回
const cands = A.poemCandidates([
  { title: 'T1', artist: 'a', lines: [{ text: '夜に走る君の声' }, { text: '夜に走る君の声' }, { text: '短' }, { text: '花が散る春の日', trans: '花落的春日' }] },
  { title: 'T2', artist: 'b', lines: [{ text: '空を見上げてた' }, { text: '明日また会える' }, { text: '遠い街の灯り' }] },
]);
check('候選句去重、去太短', cands.length === 5 && cands[1].trans === '花落的春日', JSON.stringify(cands));
const poem = A.validatePoem({ poemTitle: '夜與春', poemLines: [4, '1', 99, -1, 1, 'x', 0, 2] }, cands);
check('詩:越界/重複/非數字丟掉,順序照 AI', poem && poem.title === '夜與春' && poem.lines.map((l) => l.text).join('|') === '遠い街の灯り|花が散る春の日|夜に走る君の声|空を見上げてた', JSON.stringify(poem));
check('詩:不到 4 句 → null', A.validatePoem({ poemTitle: 'x', poemLines: [0, 1, 99] }, cands) === null);
check('詩:AI 沒回 → null', A.validatePoem(null, cands) === null);
check('prompt 帶候選句編號', A.buildReviewPrompt(s, '本月', cands).includes('[3] 《T2》 明日また会える'));
}

// 細化分析:段落情緒/強度、關鍵意象回查、版本號
const lyr = [{ text: '花びらが舞う' }, { text: '春を盗んだ' }, { text: '花びらの先' }];
const vk = A.validateAnalysis({ sections: [
  { label: 'A', start: 0, end: 1, note: '', emotion: '懷念', intensity: 9, evidence: [{ line: 0, quote: '花びら', why: '回想', emotion: '懷念' }] },
  { label: 'B', start: 2, end: 2, note: '', emotion: '自創', intensity: '2' }],
  keywords: [{ word: '花びら', line: 1, note: '時間', support: { line: 1, quote: '春を盗んだ' } }, { word: '春(はる)', line: 1, note: '季節', support: { line: 0, quote: '舞う' } },
    { word: '月', line: 0, note: '捏造', support: { line: 1, quote: '春' } }, { word: '先', line: 2, note: '沒有另一句', support: { line: 2, quote: '花びらの先' } }],
}, lyr);
check('強度夾在 1~5', vk.sections[0].intensity === 5 && vk.sections[0].emotion === '懷念', JSON.stringify(vk.sections));
check('情緒不在清單 → 依據不足', vk.sections[1].emotion === null && vk.sections[1].intensity === null);
check('關鍵詞:行號錯就找、剝讀音、捏造的丟、沒有另一句支持的丟',
  JSON.stringify(vk.keywords.map(k => [k.word, k.line])) === '[["花びら",0],["春",1]]', JSON.stringify(vk.keywords));
check('版本號', vk.v === A.ANALYSIS_VERSION && A.ANALYSIS_VERSION === 4);
check('只給行數時關鍵詞全丟、不 throw', A.validateAnalysis({ keywords: [{ word: 'x', line: 0, note: 'y' }] }, 3).keywords.length === 0);

// ---- 第 4 版:每個判斷都要有依據 ----
{
const L = ['もう二度と会えない', 'あの夏の匂いがする', '空っぽ同士の胸で', '走れ 走れ', '空っぽ同士の腕で', 'もう二度と会えない', 'あの夏の匂いがする', '終わりの歌'];
const ev = (line, quote, emotion, why = '符合') => ({ line, quote, why, emotion });
const S = (start, end, o) => ({ label: 'x', start, end, note: 'n', intensity: 3, ...o });
const one = (o, st = 0, en = 1) => A.validateAnalysis({ sections: [S(st, en, o)] }, L).sections[0];
let s = one({ emotion: '悲傷', emotion2: '懷念', evidence: [ev(1, '二度と会えない', '悲傷'), ev(1, 'あの夏', '懷念')] });
check('兩種心情各有依據;行號錯但在同段 → 改行號', s.emotion === '悲傷' && s.emotion2 === '懷念' && s.evidence[0].line === 0, JSON.stringify(s));
s = one({ emotion: '悲傷', emotion2: '懷念', evidence: [ev(0, '会えない', '悲傷')] });
check('次要心情沒依據 → 拿掉', s.emotion === '悲傷' && s.emotion2 === null);
s = one({ emotion: '悲傷', evidence: [ev(3, '走れ', '悲傷'), ev(0, '編出來的歌詞', '悲傷'), ev(0, '会えない', '悲傷', '')] });
check('別段的、捏造的、沒說原因的都不算 → 依據不足', s.emotion === null && s.intensity === null && s.evidence.length === 0, JSON.stringify(s));
check('不支持所選心情的證據拿掉', one({ emotion: '悲傷', evidence: [ev(0, '会えない', '悲傷'), ev(1, 'あの夏', '希望')] }).evidence.length === 1);
const rep = A.validateAnalysis({ sections: [S(0, 1, { emotion: '悲傷', evidence: [ev(0, '会えない', '悲傷')] }), S(2, 4, { emotion: '昂揚', evidence: [ev(3, '走れ', '昂揚')] }), S(5, 6, { emotion: '希望', evidence: [], intensity: 5, repeatOf: 0 })] }, L);
check('重複段沿用第一次的依據與心情,行號平移', rep.sections[2].evidence[0].line === 5 && rep.sections[2].emotion === '悲傷' && rep.sections[2].intensity === 5, JSON.stringify(rep.sections[2]));
check('整首心情由程式依行數加總', rep.emotions.join() === '悲傷,昂揚', rep.emotions.join());

const notes = (...a) => A.validateAnalysis({ lineNotes: a }, L).lineNotes;
const n = (line, type, quote, ref, note = '說明') => ({ line, type, quote, ref, note });
check('類型不在表內 → 丟', !notes(n(0, '主題', '会えない'))[0]);
check('前後呼應要兩句', !notes(n(2, '前後呼應', '胸で'))[2] && notes(n(2, '前後呼應', '空っぽ同士の胸で', { line: 4, quote: '空っぽ同士の腕で' }))[2].ref.line === 4);
check('前後呼應:歌詞一樣的兩句不算', !notes(n(0, '前後呼應', '二度と', { line: 5, quote: '二度と' }))[0]);
check('重複可以在同一句,但真的要出現兩次', !!notes(n(3, '重複與對比', '走れ', { line: 3, quote: '走れ' }))[3] && !notes(n(0, '重複與對比', '二度', { line: 0, quote: '二度' }))[0]);
check('說明引另一句時不可以被改成這一句', notes(n(4, '前後呼應', '腕で', { line: 2, quote: '胸で' }, '從「空っぽ同士の胸で」變成「空っぽ同士の腕で」'))[4].note.includes('胸で'));
check('只引一個假名不算引文', !notes(n(0, '用詞', 'と'))[0]);

const p = A.validateAnalysis({ perspective: { speaker: { text: '失去對方的人', line: 0, quote: '会えない' }, addressee: { text: '聽眾', line: 0, quote: '沒有這句' } } }, L).perspective;
check('視角:沒依據 → 不明', p.speaker.text === '失去對方的人' && p.addressee.text === '不明' && p.situation.text === '不明', JSON.stringify(p));
const sm = A.validateAnalysis({ sections: [S(0, 1), S(2, 7)], summary: [{ kind: '處境', text: 'a', lines: [0] }, { kind: '轉折', text: '從頭到尾沒有明顯轉折', lines: [] }, { kind: '結尾', text: 'c', lines: [0] }] }, L).summary;
check('整首說明:結尾要引最後一段;沒有轉折可以不附行號', sm.map((x) => x.kind).join() === '處境,轉折', JSON.stringify(sm));

// 2026-12-23 獨立驗證找到的反例
const V = (raw, l) => { const a = A.validateAnalysis(raw, l), b = A.validateAnalysis(JSON.parse(JSON.stringify(a)), l); check('再驗一次不變: ' + l[0], JSON.stringify(a) === JSON.stringify(b), JSON.stringify([a, b])); return a; };
const far = ['今夜だけのマジックで', 'あ', 'い', 'う', 'え', '今夜限りのマジックで'];
check('行號錯很多:搬到真的有的那行,不改成相似的另一句', V({ lineNotes: [n(5, '用詞', '今夜だけのマジックで')] }, far).lineNotes[0].quote === far[0]);
check('ref 行號錯也一樣', V({ lineNotes: [n(0, '前後呼應', '今夜だけ', { line: 0, quote: '今夜限りのマジックで' })] }, far).lineNotes[0].ref.line === 5);
check('引到段外的相似句 → 不改字充數', V({ sections: [S(0, 1, { emotion: '悲傷', evidence: [ev(0, '空っぽ同士の腕で', '悲傷')] })] }, ['空っぽ同士の胸で', 'b', 'c', '空っぽ同士の腕で']).sections[0].emotion === null);
const br = ['配分(はいぶん)違(ちが)う、辛味(つらみ)(つらみ)とれん'];
for (const q of [br[0], '配分違う', '違(ちが)う、辛味']) check('歌詞原文就有讀音括號:' + q, V({ sections: [S(0, 0, { emotion: '厭惡', evidence: [ev(0, q, '厭惡')] })] }, br).sections[0].emotion === '厭惡');
check('大小寫不同 → 收,存原文', V({ lineNotes: [n(0, '用詞', 'i LOVE you')] }, ['I love you, baby']).lineNotes[0].quote === 'I love you');
check('抄錯字修正不留頭尾空白', V({ lineNotes: [n(0, '用詞', 'I lave you')] }, ['oh I love you baby']).lineNotes[0].quote.trim() === V({ lineNotes: [n(0, '用詞', 'I lave you')] }, ['oh I love you baby']).lineNotes[0].quote);
check('片假名的当て字讀音剝掉', V({ lineNotes: [n(0, '特殊讀音・雙關', '氷菓(アイス)')] }, ['夏は氷菓を']).lineNotes[0].quote === '氷菓');
const R1 = ['会えない', '走れ', 'x', '前置き', '会えない', '走れ'];
check('重複段多切一行也沿用得到', V({ sections: [S(0, 1, { emotion: '悲傷', evidence: [ev(0, '会えない', '悲傷')] }), S(3, 5, { emotion: '悲傷', repeatOf: 0 })] }, R1).sections[1].evidence[0].line === 4);
s = V({ sections: [S(0, 1, { emotion: '悲傷', evidence: [ev(0, '会えない', '悲傷')] }), S(4, 5, { emotion: '悲傷', emotion2: '昂揚', evidence: [ev(5, '走れ', '昂揚')], repeatOf: 0 })] }, R1).sections[1];
check('重複段只為新的次要心情舉證 → 留著', s.emotion === '悲傷' && s.emotion2 === '昂揚' && s.evidence.length === 2, JSON.stringify(s));
s = one({ emotion: '悲傷', emotion2: '懷念', evidence: [ev(1, 'あの夏', '懷念'), ev(1, '夏の', '懷念'), ev(1, '匂い', '懷念'), ev(0, '会えない', '悲傷')] });
check('證據太多時主要心情的不被擠掉', s.emotion === '悲傷' && s.evidence.length === 3);
check('證據的原因也過濾歌詞以外的事實', one({ emotion: '悲傷', evidence: [ev(0, '会えない', '悲傷', '靈感來自某電影。說出失去。')] }).evidence[0].why === '說出失去。');
const mk = (st, en, e, e2) => S(st, en, { emotion: e, emotion2: e2, evidence: [e, e2].filter(Boolean).map((x) => ev(st, '歌詞', x)) });
const em = A.validateAnalysis({ sections: [mk(0, 0, '喜悅'), mk(1, 1, '喜悅'), mk(2, 5, '悲傷', '懷念'), mk(6, 8, '憤怒')] }, Array(9).fill('歌詞')).emotions;
check('整首情緒:依行數不是段數、算次要、只取三名', em.join() === '悲傷,懷念,憤怒', em.join());

const full = A.validateAnalysis({
  sections: [S(0, 1, { emotion: '悲傷', evidence: [ev(0, '会えない', '悲傷')] }), S(2, 4, { emotion: '昂揚', evidence: [ev(3, '走れ', '昂揚')] }), S(5, 6, { repeatOf: 0 }), S(7, 7)],
  summary: [{ kind: '處境', text: '甲', lines: [0] }, { kind: '結尾', text: '乙', lines: [7] }], themeRefs: [{ text: '離別', lines: [0] }],
  perspective: { speaker: { text: '我', line: 0, quote: '会えない' } }, keywords: [{ word: '夏', line: 1, note: '過去', support: { line: 0, quote: '会えない' } }],
  lineNotes: [n(2, '前後呼應', '胸で', { line: 4, quote: '腕で' })], translations: [{ line: 0, text: '再也見不到' }],
}, L);
check('存檔再驗一次結果不變', JSON.stringify(A.validateAnalysis(JSON.parse(JSON.stringify(full)), L)) === JSON.stringify(full) && full.summary.length === 2 && full.keywords.length === 1);
}
const sp = A.buildSongPrompt({ title: 't', artist: 'a', lines: lyr });
const sch = A.songSchema(68);
check('schema:段落有最低數量,註解與意象沒有', sch.properties.lineNotes.minItems === undefined && sch.properties.sections.minItems === 9 && sch.properties.keywords.minItems === undefined);
const secP = sch.properties.sections.items;
check('巢狀欄位順序:先舉證再選心情、先類型引文再說明', secP.propertyOrdering.indexOf('evidence') < secP.propertyOrdering.indexOf('emotion') && Object.keys(secP.properties).join() === secP.propertyOrdering.join()
  && sch.properties.lineNotes.items.propertyOrdering.join() === 'line,type,quote,ref,note');
check('prompt 寫出七種註解類型', Object.keys(A.NOTE_TYPES).length === 7 && Object.keys(A.NOTE_TYPES).every((t) => sp.includes(t)));
check('prompt 要求段落情緒與關鍵意象', sp.includes('intensity') && sp.includes('keywords') && sp.includes('perspective'));

// 引文錯字/讀音括號、中文說明裡的日文字形 (Chevon / Banquet 實測)
{ const ls = ['「生きたい」とか「死にたい」とか日々怠惰な言葉吐いては', 'ここに何故、私が居るのか教えてくれ', 'さァ、教祖を ×せ 共依存で行こうぜ', '我が命枯れるその時まで終わること無き晩餐会'];
  const Q = (line, quote, note) => ({ line, type: '用詞', quote, note });
  const v = A.validateAnalysis({ summary: [{ kind: '處境', text: '煩悩與教祖交織,気氛。芸芸眾生。引「煩悩」。', lines: [0] }],
    lineNotes: [Q(0, '死のたい', '「生きたい」「死のたい」並列'), Q(1, '私(わたし)が居(い)るのか', '「私(わたし)が居(い)るのか」急轉'), Q(2, '教そを ×せ', '反叛'), Q(3, '全然不一樣的句子', '轉述')],
    translations: [{ line: 3, text: '永無止境的晩餐會' }] }, ls);
  check('引文錯一兩字 → 換回原文 (引文與說明都是)', v.lineNotes[0].quote.includes('死にたい') && v.lineNotes[0].note === '「生きたい」「死にたい」並列' && v.lineNotes[2].quote === '教祖を ×せ', JSON.stringify(v.lineNotes));
  check('引文的讀音括號剝掉', v.lineNotes[1].quote === '私が居るのか' && v.lineNotes[1].note === '「私が居るのか」急轉', JSON.stringify(v.lineNotes[1]));
  check('差太多的引文 → 整則丟掉', !v.lineNotes[3]);
  check('說明文字的日文字形換成中文,「」內與兩邊通用的字不動', v.summary[0].text === '煩惱與教祖交織,氣氛。芸芸眾生。引「煩悩」。', v.summary[0].text);
  check('打錯又在括號自己更正 → 留更正', A.validateAnalysis({ summary: [{ kind: '處境', text: '將煩悩與教ソ（教祖）交織,ダーリン（Darling）。', lines: [0] }] }, ls).summary[0].text === '將煩惱與教祖交織,ダーリン（Darling）。');
  check('譯文混進的簡體字換成繁體', A.validateAnalysis({ translations: [{ line: 0, text: '不够強健的长處' }] }, ls).translations[0] === '不夠強健的長處');
  check('譯文的日文字形換成中文', v.translations[3] === '永無止境的晚餐會', v.translations[3]); }

process.exitCode = fails ? 1 : 0;

{
// 聆聽時鐘:週一 = 0,深夜 22~04
// 2026-12-14 是週一、12-20 是週日
const rows = [
  { artist: 'a', title: 'x', played_at: '2026-12-14 23:10:00' },
  { artist: 'a', title: 'x', played_at: '2026-12-14 23:50:00' },
  { artist: 'a', title: 'y', played_at: '2026-12-20 02:00:00' },
  { artist: 'b', title: 'z', played_at: '2026-12-16 12:00:00' },
];
const c = A.listeningClock(rows);
check('時鐘:週一 23 點 2 次', c.grid[0][23] === 2 && c.grid[6][2] === 1 && c.grid[2][12] === 1);
check('時鐘:peak', JSON.stringify(c.peak) === '{"day":0,"hour":23,"count":2,"label":"星期一 23 點"}', JSON.stringify(c.peak));
check('時鐘:深夜比例', c.nightShare === 0.75);
check('時鐘:空的', A.listeningClock([]).peak === null && A.listeningClock([]).nightShare === 0);

// 聆聽人格:規則判定,過門檻的取比值最大的
const base = { plays: 20, songs: 15, topArtists: [{ artist: 'a', plays: 4 }, { artist: 'b', plays: 3 }], newArtists: [] };
const r20 = Array.from({ length: 20 }, (_, i) => ({ artist: i < 2 ? 'n' : 'a' }));
const night = { nightShare: 0.6 };
check('人格:深夜 60% → 夜行型', A.listeningPersona(base, r20, night).type === 'night');
check('人格:都沒過門檻 → 雜食型', A.listeningPersona(base, r20, { nightShare: 0.1 }).type === 'omnivore');
const p = A.listeningPersona({ ...base, songs: 4 }, r20, night);
check('人格:5 次/首 (2 倍門檻) 勝過深夜 60% (1.5 倍)', p.type === 'obsessed' && p.label === '執念型', JSON.stringify(p));
check('人格:metrics 帶門檻與是否命中', p.metrics.length === 4 && p.metrics.find((m) => m.type === 'night').hit === true && p.metrics.find((m) => m.type === 'loyal').value === 35);
check('人格:新歌手比例', A.listeningPersona({ ...base, newArtists: ['n'] }, r20, null).metrics.find((m) => m.type === 'explorer').value === 10);
check('人格:播放太少 → null', A.listeningPersona({ ...base, plays: 5 }, r20, night) === null);
}
{
const base = { plays: 20, songs: 15, topArtists: [], newArtists: ['n'] };
const rows = Array.from({ length: 20 }, () => ({ artist: 'n' }));
const p = A.listeningPersona(base, rows, null, { hasEarlier: false });
check('人格:沒有更早的紀錄 → 探險型不判', p.type === 'omnivore' && p.metrics.find((m) => m.type === 'explorer').value === null, JSON.stringify(p));
}
{
const names = ['Chevon', 'Banquet', 'ヨルシカ', 'TUYU'];
check('名字修正:Chevorn/Cheveon → Chevon', A.fixNames('Chevorn 與 Cheveon 的《Banquet》', names) === 'Chevon 與 Chevon 的《Banquet》');
check('名字修正:不相干的字不動', A.fixNames('Cheese 與 Bouquet 與 Cherry', names) === 'Cheese 與 Bouquet 與 Cherry');
check('名字修正:reviewNames 收集歌手與歌名', A.reviewNames({ topArtists: [{ artist: 'X' }], obsessions: [{ artist: 'Y', title: 'Z' }] }).join() === 'X,Y,Z');
}
{
// 分析過的歌整首改用 AI 譯文 (歌詞區/靈動島/行動版)
const html = [
  '[00:01.00]#TITLE#作詞：n-buna',
  '[00:10.00]<ruby class=\'editable-ruby\' data-orig=\'花\'>花<rt>はな</rt></ruby>びら',
  '[00:15.00]春の泥棒',
  '[00:20.00]<ruby class=\'editable-ruby\' data-orig=\'花\'>花<rt>はな</rt></ruby>びら',
].join('\n');
const ls = A.parseLyricLines(html);
const hash = A.lyricsHash(ls);
const map = A.aiTranslationMap({ translations: { 0: '花瓣', 1: '春天的小偷', 2: '花瓣' } }, hash, html);
check('AI 譯文:鍵是正規化後的原文', map && map['花びら'] === '花瓣' && map['春の泥棒'] === '春天的小偷', JSON.stringify(map));
check('AI 譯文:歌詞換過 (hash 不同) → null', A.aiTranslationMap({ translations: { 0: 'x' } }, 'other', html) === null);
check('AI 譯文:舊分析沒有譯文 → null', A.aiTranslationMap({ sections: [] }, hash, html) === null);
const { mergeTranslations } = require('../web-app/lib/translations');
const merged = mergeTranslations(html, map).split('\n');
check('AI 譯文:併進去的行數', merged.filter((l) => l.includes('#TRANS#')).length === 3, merged.join(' | '));
}
{
  // 回顧:往前看、Live 版算同一首
  const r = A.periodRange('quarter', new Date(2026, 0, 15), 1);
  check('periodRange 往前一期', r.key === '2025-10-01' && r.endKey === '2026-01-01' && r.label === '2025 年 10 月～2025 年 12 月', JSON.stringify(r));
  check('periodRange 往前一年', A.periodRange('year', new Date(2026, 5, 1), 1).endKey === '2026-01-01');
  const at = (title, t) => ({ artist: 'X', title, duration: 60, played_at: `2026-05-01 ${t}`, first_play_ever: '2026-05-01 00:00:00' });
  const rows = [at('歌', '10:00:00'), at('歌 (Live)', '11:00:00'), at('歌 (Live)', '12:00:00')];
  const agg = A.aggregateReview(rows, new Map([['X|||歌 (Live)', { emotions: ['希望'], themes: [] }]]), new Date(2026, 4, 1));
  check('回顧:版本合併成一首,歌名留實際最常播的寫法', agg.songs === 1 && agg.topSongs[0].plays === 3 && agg.topSongs[0].title === '歌 (Live)' && agg.emotions['希望'] === 2, JSON.stringify(agg));
  check('執念曲:版本合併', A.obsessions(rows).length === 1 && A.obsessions(rows)[0].count === 3);
}
process.exitCode = fails ? 1 : 0;   // 上面那行之後還有加測試,這裡重設一次才算得到後面的失敗
