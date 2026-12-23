// 探索頁歌詞渲染 (public/js/explore-render.js) 的回歸測試:node tests/test_explore_render.js
const assert = require('assert');
const R = require('../web-app/public/js/explore-render.js');
const { EMOTIONS } = require('../web-app/lib/analysis');

let fails = 0;
const t = (name, fn) => { try { fn(); console.log('PASS', name); } catch (e) { fails++; console.log('FAIL', name, '-', e.message); } };

const lines = [
  { ms: 0, html: "<ruby class='editable-ruby'>花<rt>はな</rt></ruby>びら", text: '花びら', trans: null },
  { ms: 1000, html: 'その先', text: 'その先', trans: '既有譯文' },
  { ms: 2000, html: '春の泥棒', text: '春の泥棒', trans: null },
  { ms: 3000, html: '春の泥棒', text: '春の泥棒', trans: null },
];
const analysis = (o = {}) => ({ emotions: [], themes: [], summary: '', sections: [], lineNotes: {}, translations: {}, ...o });

t('AI 文字被逃逸', () => {
  const out = R.renderLyrics(lines, analysis({
    lineNotes: { 0: '<img src=x onerror=alert(1)>' },
    sections: [{ label: '<b>主歌</b>', start: 0, end: 1, note: '<script>x</script>', repeatOf: null }],
    translations: { 2: '<i>x</i>' },
  }), { showTrans: true });
  assert.ok(!out.includes('<img'), '不得出現真的 <img');
  assert.ok(!out.includes('<script') && !out.includes('<b>主歌') && !out.includes('<i>x'), 'label/note/譯文都要逃逸');
});

t('歌詞 html 原樣', () => {
  const out = R.renderLyrics(lines, null, { showTrans: true });
  assert.ok(out.includes('<ruby'), '歌詞的 ruby 要原樣插入');
  assert.ok(out.includes('data-i="0"') && out.includes('data-i="3"'));
});

t('段落標題插在 start 前', () => {
  const out = R.renderLyrics(lines, analysis({ sections: [{ label: '副歌', start: 2, end: 3, note: '偷走時間', repeatOf: null }] }), { showTrans: false });
  const card = out.indexOf('ex-sec-label');
  assert.ok(card > out.indexOf('data-i="1"') && card < out.indexOf('data-i="2"'));
});

t('repeatOf → 副歌(重複)', () => {
  const out = R.renderLyrics(lines, analysis({
    sections: [{ label: '副歌', start: 2, end: 2, note: '第一次', repeatOf: null }, { label: '副歌', start: 3, end: 3, note: '不該出現', repeatOf: 0 }],
  }), { showTrans: false });
  assert.ok(out.includes('副歌(重複)') && !out.includes('同副歌'));
  assert.ok(!out.includes('不該出現'));
});

t('AI 譯文優先於平台譯文 (平台的常跨行錯位)', () => {
  const out = R.renderLyrics(lines, analysis({ translations: { 1: 'AI譯文', 2: 'AI第三句' } }), { showTrans: true });
  assert.ok(out.includes('AI譯文') && !out.includes('既有譯文'));
  assert.ok(out.includes('AI第三句'));
  assert.ok(R.renderLyrics(lines, analysis({}), { showTrans: true }).includes('既有譯文'), 'AI 沒翻到的句子退回平台譯文');
  const off = R.renderLyrics(lines, analysis({ translations: { 2: 'AI第三句' } }), { showTrans: false });
  assert.ok(!off.includes('AI第三句') && !off.includes('既有譯文'), 'showTrans false 不畫中文行');
});

t('註解只標虛線,不插進歌詞;整段塗上情緒色', () => {
  const out = R.renderLyrics(lines, analysis({ lineNotes: { 1: '意象' }, sections: [{ label: '主歌', start: 0, end: 2, emotion: '悲傷', repeatOf: null }] }), {});
  assert.ok(!out.includes('ex-note') && !out.includes('ex-sec-note'));
  assert.strictEqual((out.match(/has-note/g) || []).length, 1);
  assert.ok(out.includes('class="ex-mk ex-hl"'));
  const marks = out.match(/class="ex-mk[^"]*" style="--c:[^"]+"/g) || [];
  assert.ok(marks.length >= 1, '段落裡的句子要有螢光筆色');
});

t('analysis null 不 throw', () => {
  assert.doesNotThrow(() => R.renderLyrics(lines, null, { showTrans: true }));
  assert.doesNotThrow(() => R.renderLyrics([], null, {}));
});

t('顏色順序與 analysis.EMOTIONS 一致', () => {
  assert.ok(EMOTIONS.every((e) => R.emotionColor(e) !== '#555'));
  assert.deepStrictEqual(R.EMOTION_ORDER, EMOTIONS);
  assert.strictEqual(new Set(EMOTIONS.map(R.emotionColor)).size, EMOTIONS.length, '十色不重複');
  assert.strictEqual(R.emotionColor('未分析'), '#555');
});

t('escapeHtml', () => {
  assert.strictEqual(R.escapeHtml(`<a href="x">'&`), '&lt;a href=&quot;x&quot;&gt;&#39;&amp;');
  assert.strictEqual(R.escapeHtml(null), '');
});

t('段落標題用情緒色、逃逸', () => {
  const out = R.renderLyrics(lines, analysis({ sections: [{ label: '<b>', start: 0, end: 1, note: '', repeatOf: null, emotion: '昂揚', intensity: 3 }] }), {});
  assert.ok(out.includes(`--c:${R.emotionColor('昂揚')}`) && out.includes('&lt;b&gt;'));
});

t('情緒曲線:每段一點、x 依位置、y 依強度、兩段以上才畫', () => {
  const secs = [{ label: 'A', start: 0, end: 3, emotion: '懷念', intensity: 1 }, { label: 'B', start: 4, end: 7, emotion: '希望', intensity: 5, repeatOf: 0 }];
  const html = R.renderCurve(secs, 8);
  assert.ok(html.includes('<path d="M0,92 C') && html.includes('style="left:25%;top:92%') && html.includes('left:75%;top:12%'), html.slice(0, 600));
  assert.ok(html.includes(`stop-color="${R.emotionColor('希望')}"`) && html.includes('data-start="4"'));
  assert.strictEqual((html.match(/<span>A<\/span>/g) || []).length, 2, '重複段沿用原段名');
  assert.ok(!/NaN/.test(html));
  assert.strictEqual(R.renderCurve(secs.slice(0, 1), 8), '');
  assert.strictEqual(R.renderCurve([{ label: 'A', start: 0, end: 1 }, { label: 'B', start: 2, end: 3 }], 4), '', '舊版分析沒有強度');
});

t('第 4 版的說明文字:逃逸、跳轉、舊版純文字照畫', () => {
  const X = '<img src=x>';
  const s = { label: 'A', start: 0, end: 1, emotion: '悲傷', emotion2: '懷念', intensity: 3, repeatOf: null, evidence: [{ line: 1, quote: X, why: X, emotion: '悲傷' }] };
  const out = R.noteHtml({ type: '前後呼應', quote: X, ref: { line: 3, quote: X }, note: X }) + R.evidenceHtml(s) + R.noteHtml(X)
    + R.summaryHtml([{ kind: '處境', text: X, lines: [2] }]) + R.summaryHtml(X) + R.perspectiveHtml(X)
    + R.perspectiveHtml({ speaker: { text: X, line: 0, quote: X }, addressee: { text: '不明', line: null, quote: '' } });
  assert.ok(!out.includes('<img') && !/undefined|NaN|null/.test(out), out);
  assert.ok(out.includes('data-line="3"') && out.includes('data-line="1"') && out.includes('第 3 句'));
  assert.strictEqual(R.moodText(s), '悲傷＋懷念');
  assert.strictEqual(R.moodText({ emotion: null, evidence: [] }), '依據不足');
  assert.strictEqual(R.moodText({ emotion: null }), '');
});

t('舊分類還有顏色,圖例也列得出來', () => {
  assert.notStrictEqual(R.emotionColor('熱血'), '#555');
  assert.ok(R.renderCurve([{ label: 'A', start: 0, end: 1, emotion: '迷惘', intensity: 2 }, { label: 'B', start: 2, end: 3, emotion: '希望', intensity: 3 }], 4).includes('>迷惘</span>'));
});

console.log(fails ? `${fails} FAIL` : 'ALL PASS');
process.exit(fails ? 1 : 0);
