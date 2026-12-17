// 靈動島短句合併的回歸測試:node tests/test_short_lines.js
const assert = require('assert');
const { mergeShortLines, karaokeLen } = require('../web-app/public/js/short-lines.js');

const yes = () => true;
// Eve / 逃避行 的實際間隔
const lines = [
  { t: 10.00, html: '風邪は治んねえ' },     // 1.07
  { t: 11.07, html: '金は貯まんねえ' },     // 0.96
  { t: 12.03, html: '死んだようなもん' },   // 1.13
  { t: 13.16, html: 'だから' },             // 0.84
  { t: 14.00, html: 'その目はなんだ' },     // 1.01
  { t: 15.01, html: 'まだ終わっちゃいない未来' },  // 2.88
  { t: 17.89, html: '' },                   // 間奏
  { t: 18.00, html: '息急いで' },
];

let out = mergeShortLines(lines, {}, yes);
assert.deepStrictEqual(out.map((l) => l.html), [
  '風邪は治んねえ　金は貯まんねえ',
  '死んだようなもん　だから',
  'その目はなんだ　まだ終わっちゃいない未来',
  '',
  '息急いで',
], '湊到 1.2 秒就停');
assert.deepStrictEqual(out.map((l) => l.t), [10, 12.03, 14, 17.89, 18], '時間戳是組頭的,不動');

// 長句不併
assert.strictEqual(mergeShortLines([{ t: 0, html: 'a' }, { t: 3, html: 'b' }], {}, yes).length, 2, '長句不併');
// 間奏 (空行) 不跨
assert.strictEqual(mergeShortLines([{ t: 0, html: 'a' }, { t: 0.5, html: '' }, { t: 1, html: 'b' }], {}, yes).length, 3, '不跨間奏');
// 最多三句
const tiny = Array.from({ length: 5 }, (_, i) => ({ t: i * 0.2, html: 'x' + i }));
assert.strictEqual(mergeShortLines(tiny, {}, yes, { minShow: 10 })[0].html.split('　').length, 3, '一組最多三句');
// 放不下就不併
assert.strictEqual(mergeShortLines(lines.slice(0, 2), {}, () => false).length, 2, '放不下不併');

// 譯文/羅馬字串起來,寬度判斷也要看它們
const tr = { 10: '感冒好不了', 11.07: '錢存不下來' };
const seen = [];
out = mergeShortLines(lines.slice(0, 2), { translations: tr }, (h, subs) => { seen.push(subs); return true; });
assert.strictEqual(tr[10], '感冒好不了 錢存不下來', '譯文合併');
assert.deepStrictEqual(seen[0], ['感冒好不了 錢存不下來'], 'fits 收到合併後的譯文');

// 逐字折線平移:第二句的字元索引 + (第一句字數 + 分隔字)、毫秒 + 時間差
const words = { 10: [[0, 0], [7, 900]], 11.07: [[0, 0], [7, 800]] };
mergeShortLines(lines.slice(0, 2), { words }, yes);
assert.deepStrictEqual(words[10], [[0, 0], [7, 900], [8, 1070], [15, 1870]], '逐字平移');
// 有一句沒有逐字 → 整組不填色
const w2 = { 10: [[0, 0], [7, 900]] };
mergeShortLines(lines.slice(0, 2), { words: w2 }, yes);
assert.strictEqual(w2[10], undefined, '半組逐字 → 整組不填');

// 字數跟 karaokeSplit 一樣:rt 不算、標籤不算、實體算一個
assert.strictEqual(karaokeLen("<ruby class='editable-ruby'>風邪<rt>かぜ</rt></ruby>は&amp;"), 4);

console.log('全部通過');
