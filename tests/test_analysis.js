// web-app/analysis.js 的回歸測試:歌詞行解析 + AI 分析結果驗證。
// 執行: node tests/test_analysis.js  (repo 根目錄)
const A = require('../web-app/analysis');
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
check('日文不是中文歌', !A.isChineseSong(lines));
check('中文歌', A.isChineseSong(A.parseLyricLines('[00:01.00]故事的小黃花\n[00:02.00]從出生那年就飄著')));
check('英文不是中文歌', !A.isChineseSong(A.parseLyricLines('[00:01.00]Stand by you')));

const v = A.validateAnalysis({
  emotions: ['懷念', '開心', '懷念', '離別', '希望', '悲傷'],
  sections: [{ label: '副歌', start: 5, end: 9, note: 'x' }, { label: '主歌', start: 0, end: 3, note: 'a' },
             { label: '壞', start: 2, end: 4, note: 'overlap' }, { label: '重複', start: 4, end: 4, note: '', repeatOf: 7 }],
  lineNotes: { 0: '註', 99: '超出', 3: '' },
  translations: { 1: '譯', '-1': 'x' },
}, 10);
check('情緒只留清單內且最多 3', JSON.stringify(v.emotions) === '["懷念","離別","希望"]');
check('段落排序、丟重疊', v.sections.map(s => s.label).join() === '主歌,重複,副歌');
check('repeatOf 指向不存在 → null', v.sections[1].repeatOf === null);
check('lineNotes 範圍', JSON.stringify(v.lineNotes) === '{"0":"註"}');
check('translations 範圍', JSON.stringify(v.translations) === '{"1":"譯"}');
check('raw 壞掉不 throw', A.validateAnalysis(null, 5).emotions.length === 0);
check('hash 穩定', A.lyricsHash(lines) === A.lyricsHash(A.parseLyricLines(lrc)));

const v2 = A.validateAnalysis({
  themes: ['春天', 'x'.repeat(13), 3, 'a', 'b', 'c', 'd'],
  sections: [{ label: 'A', start: 0, end: 1, note: '' }, { label: 'B', start: 2, end: 3, note: '', repeatOf: 0 },
             { label: 'C', start: 4, end: 20, note: '' }, { label: 'D', start: 6, end: 5, note: '' }],
}, 8);
check('themes 字串、≤12 字、最多 5', JSON.stringify(v2.themes) === '["春天","a","b","c","d"]');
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
const v5 = A.validateAnalysis({ lineNotes: [{ line: 1, note: '註' }, { line: 9, note: 'x' }], translations: [{ line: 0, text: '譯' }, { line: 2, text: '' }] }, 3);
check('陣列形式 lineNotes/translations', JSON.stringify(v5.lineNotes) === '{"1":"註"}' && JSON.stringify(v5.translations) === '{"0":"譯"}');
check('鍵只收非負整數', JSON.stringify(A.validateAnalysis({ lineNotes: { '': 'a', ' ': 'b', '1e0': 'c', '0x1': 'd', '1': 'ok' } }, 5).lineNotes) === '{"1":"ok"}');

const base = { title: 't', artist: 'a', lines };
check('中文歌 prompt 無譯文段', !A.buildSongPrompt({ ...base, needTranslation: false }).includes('【補譯文】'));
const pTr = A.buildSongPrompt({ ...base, needTranslation: true });
check('需要譯文時 prompt 要求先理解再逐句翻、列出用字規則', pTr.includes('寫完上面的解析之後') && pTr.includes('泫然欲泣') && pTr.includes('人稱整首一致'));
check('prompt 不附平台譯文 (會被照抄)', !/\|[^|\n]*\|/.test(pTr.split('\n').filter((l) => /^\d+\|/.test(l)).join('\n')));
// 重複句只翻第一次
const rep = A.parseLyricLines('[00:01.00]春\n[00:02.00]夏\n[00:03.00]春');
check('firstOccurrences 跳過重複句', JSON.stringify(A.firstOccurrences(rep)) === '[0,1]');
check('prompt 只列要翻的行號', A.buildSongPrompt({ ...base, lines: rep, needTranslation: true }).includes('要翻的行號:0,1 (共 2 句'));
// schema:譯文排最後 (先理解再翻)、翻譯時必填且有最低數量
const sT = A.songSchema(68, 50);
check('propertyOrdering 譯文最後、摘要最前', sT.propertyOrdering[0] === 'summary' && sT.propertyOrdering.at(-1) === 'translations');
check('properties 順序同 propertyOrdering', Object.keys(sT.properties).join() === sT.propertyOrdering.join());
check('要翻時 translations 必填、不給 minItems (Gemini 會 400)', sT.required.includes('translations') && sT.properties.translations.minItems === undefined);
check('中文歌不要求譯文', !A.songSchema(68).required.includes('translations'));
// 驗證:重複句抄第一次的譯文、轉台灣用語、太長的記下來
const vt = A.validateAnalysis({ translations: [{ line: 0, text: '看視頻的春天' }, { line: 1, text: '夏天到了,我們一起在這片無邊無際、閃閃發光的海邊奔跑' }] }, rep);
check('重複句抄第一次的譯文', vt.translations[2] === vt.translations[0], JSON.stringify(vt.translations));
check('轉台灣用語', vt.translations[0] === '看影片的春天', vt.translations[0]);
check('太長的記進 transLong', JSON.stringify(vt.transLong) === '[1]', JSON.stringify(vt.transLong));
// 註解掛錯行:引文在下一行就搬過去;引文跨兩行、或目標行已有註解就不動
const nl = A.parseLyricLines('[00:01.00]今宵も鐘が鳴る方角は\n[00:02.00]お祭りの後みたいに\n[00:03.00]あんまりひどく\n[00:04.00]怯えないでダーリン');
const vn = A.validateAnalysis({ lineNotes: [{ line: 0, note: '「お祭りの後みたいに」用熱鬧過後比喻冷清。' }, { line: 2, note: '「ひどく怯えないで」是說給自己聽的。' }] }, nl);
check('引文在下一行 → 搬過去', vn.lineNotes[1] && !vn.lineNotes[0], JSON.stringify(vn.lineNotes));
check('引文跨兩行 → 不動', !!vn.lineNotes[2], JSON.stringify(vn.lineNotes));
const vn2 = A.validateAnalysis({ lineNotes: [{ line: 0, note: '「お祭りの後みたいに」A' }, { line: 1, note: '「お祭り」B' }] }, nl);
check('目標行已有註解 → 不動', vn2.lineNotes[0] === '「お祭りの後みたいに」A' && vn2.lineNotes[1] === '「お祭り」B', JSON.stringify(vn2.lineNotes));
// 重複段:AI 漏標、歌詞逐句一樣的段落由程式補上 repeatOf;只有部分一樣的不標
const rl = A.parseLyricLines('[00:01.00]A\n[00:02.00]B\n[00:03.00]C\n[00:04.00]A\n[00:05.00]B\n[00:06.00]A\n[00:07.00]X');
const vr = A.validateAnalysis({ sections: [{ label: '副歌', start: 0, end: 1, note: 'n' }, { label: 'C', start: 2, end: 2, note: 'n' }, { label: '副歌二', start: 3, end: 4, note: 'n' }, { label: '尾', start: 5, end: 6, note: 'n' }] }, rl);
check('逐句一樣的段落自動標重複', vr.sections[2].repeatOf === 0, JSON.stringify(vr.sections.map((s) => s.repeatOf)));
check('部分一樣的不標', vr.sections[3].repeatOf === null);
const pE = A.buildSongPrompt({ ...base, needTranslation: false });
check('prompt 有情緒定義與強度基準', pE.includes('孤獨:身邊沒有人') && pE.includes('整首最多兩段給 5') && pE.includes('相同的範圍'));
check('prompt 要求引文出自那一行、禁止換句話說', A.buildSongPrompt({ ...base, needTranslation: true }).includes('必須原樣出自那一行') && A.buildSongPrompt({ ...base, needTranslation: true }).includes('換句話說'));
// 讀音給 AI:editable-ruby 寫成 漢字(かな),kata-ruby 不算讀音資訊;送り仮名拆成兩顆 ruby 也要接得起來
const ruby = (b, k) => `<ruby class='editable-ruby' data-orig='${b}' data-hira='${k}' data-hs='0' data-hlen='${k.length}'>${b}<rt>${k}</rt></ruby>`;
check('rubyReading 當て字', A.rubyReading(`${ruby('本気', 'まじ')}で`) === '本気(まじ)で');
check('rubyReading 送り仮名', A.rubyReading(`${ruby('噛', 'か')}み${ruby('締', 'し')}め`) === '噛(か)み締(し)め');
check('rubyReading 略過 kata-ruby', A.rubyReading("<ruby class='kata-ruby'>ドア<rt>どあ</rt></ruby>") === 'ドア');
check('rubyReading 空讀音', A.rubyReading("<ruby class='editable-ruby' data-orig='夢' data-hira=''>夢</ruby>") === '夢');
check('parseLyricLines 帶 reading', lines[0].reading === '花(はな)びら' && lines[0].text === '花びら');
const pRead = A.buildSongPrompt({ ...base, needTranslation: false });
check('有讀音時 prompt 講當て字', pRead.includes('0|花(はな)びら') && pRead.includes('當て字'));
check('沒讀音時不講', !A.buildSongPrompt({ ...base, lines: A.parseLyricLines('[00:01.00]春の泥棒'), needTranslation: false }).includes('當て字'));

// 事實宣稱的句子剪掉、其餘留著;沒踩到的整段原樣
check('剪掉事實句', A.dropFactClaims('描寫離別。這首歌是寫給已故的朋友。副歌轉為希望。') === '描寫離別。副歌轉為希望。');
check('剪掉年份句', A.dropFactClaims('2019年發行。花代表時間。') === '花代表時間。');
check('解讀原樣', A.dropFactClaims('「春」可能象徵逝去的時光。') === '「春」可能象徵逝去的時光。');
const vf = A.validateAnalysis({ summary: '作者在訪談表示這是遺作。全曲在講失去。', sections: [{ label: 'A', start: 0, end: 0, note: '收錄於第二張專輯。講花。' }], lineNotes: [{ line: 0, note: '靈感來自某電影。' }] }, 2);
check('validate 套用事實過濾', vf.summary === '全曲在講失去。' && vf.sections[0].note === '講花。' && !vf.lineNotes[0], JSON.stringify(vf));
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
check('prompt 帶母題', A.buildSongPrompt({ ...base, needTranslation: false, motifs: [{ term: '夏', count: 5, titles: ['a', 'b'] }] }).includes('夏 (5 首,如 a、b)'));

check('EMOTIONS 10 個', A.EMOTIONS.length === 10 && A.EMOTIONS[0] === '懷念' && A.EMOTIONS[9] === '迷惘');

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
check('review prompt', pr.includes('本月') && pr.includes('150') && pr.includes('春泥棒'));

// 細化分析:段落情緒/強度、關鍵意象回查、版本號
const lyr = [{ text: '花びらが舞う' }, { text: '春を盗んだ' }, { text: '花びらの先' }];
const vk = A.validateAnalysis({
  perspective: '我對你說。', sections: [
    { label: 'A', start: 0, end: 1, note: '', emotion: '懷念', intensity: 9 },
    { label: 'B', start: 2, end: 2, note: '', emotion: '自創', intensity: '2' }],
  keywords: [{ word: '花びら', line: 1, note: '時間' }, { word: '春(はる)', line: 1, note: '季節' }, { word: '月', line: 0, note: '捏造' }, { word: '花びら', line: 0, note: '重複' }],
}, lyr);
check('強度夾在 1~5、字串數字接受', vk.sections[0].intensity === 5 && vk.sections[1].intensity === 2, JSON.stringify(vk.sections));
check('情緒不在清單 → null', vk.sections[0].emotion === '懷念' && vk.sections[1].emotion === null);
check('關鍵詞:行號錯就找第一次出現、剝讀音括號、捏造的丟、重複的丟',
  JSON.stringify(vk.keywords.map(k => [k.word, k.line])) === '[["花びら",0],["春",1]]', JSON.stringify(vk.keywords));
check('版本號與視角', vk.v === A.ANALYSIS_VERSION && vk.perspective === '我對你說。');
check('只給行數時關鍵詞全丟、不 throw', A.validateAnalysis({ keywords: [{ word: 'x', line: 0, note: 'y' }] }, 3).keywords.length === 0);
const sp = A.buildSongPrompt({ title: 't', artist: 'a', lines: lyr, needTranslation: false });
const sch = A.songSchema(68);
check('schema 依行數設最低數量', sch.properties.lineNotes.minItems === 23 && sch.properties.sections.minItems === 9 && sch.properties.keywords.minItems === 4 && !A.SONG_SCHEMA.properties.lineNotes.minItems);
check('prompt 寫出最低數量', A.buildSongPrompt({ title: 't', artist: 'a', lines: Array(68).fill({ text: 'x' }), needTranslation: false }).includes('至少 23 筆'));
check('prompt 要求段落情緒與關鍵意象', sp.includes('intensity') && sp.includes('keywords') && sp.includes('perspective'));

// 引文錯字/讀音括號、中文說明裡的日文字形 (Chevon / Banquet 實測)
{ const ls = ['「生きたい」とか「死にたい」とか日々怠惰な言葉吐いては', 'ここに何故、私が居るのか教えてくれ', 'さァ、教祖を ×せ 共依存で行こうぜ', '我が命枯れるその時まで終わること無き晩餐会'];
  const v = A.validateAnalysis({ summary: '煩悩與教祖交織,気氛。芸芸眾生。引「煩悩」。',
    lineNotes: [{ line: 0, note: '「生きたい」「死のたい」並列' }, { line: 1, note: '「私(わたし)が居(い)るのか」急轉' }, { line: 2, note: '「教そを ×せ」反叛' }, { line: 3, note: '「全然不一樣的句子」轉述' }],
    translations: [{ line: 3, text: '永無止境的晩餐會' }] }, ls);
  check('引文錯一兩字 → 換回原文', v.lineNotes[0] === '「生きたい」「死にたい」並列' && v.lineNotes[2] === '「教祖を ×せ」反叛', JSON.stringify(v.lineNotes));
  check('引文的讀音括號剝掉', v.lineNotes[1] === '「私が居るのか」急轉', v.lineNotes[1]);
  check('差太多的轉述不動', v.lineNotes[3] === '「全然不一樣的句子」轉述');
  check('說明文字的日文字形換成中文,「」內與兩邊通用的字不動', v.summary === '煩惱與教祖交織,氣氛。芸芸眾生。引「煩悩」。', v.summary);
  check('打錯又在括號自己更正 → 留更正', A.validateAnalysis({ summary: '將煩悩與教ソ（教祖）交織,ダーリン（Darling）。' }, ls).summary === '將煩惱與教祖交織,ダーリン（Darling）。');
  check('譯文混進的簡體字換成繁體', A.validateAnalysis({ translations: [{ line: 0, text: '不够強健的长處' }] }, ls).translations[0] === '不夠強健的長處');
  check('譯文的日文字形換成中文', v.translations[3] === '永無止境的晚餐會', v.translations[3]); }

process.exitCode = fails ? 1 : 0;
