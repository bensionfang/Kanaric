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
check('需要譯文時 prompt 有譯文段', A.buildSongPrompt({ ...base, needTranslation: true }).includes('【補譯文】'));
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

process.exitCode = fails ? 1 : 0;
