// 一行多個時間戳 (副歌重複) 時,翻譯、羅馬拼音、逐字都要掛到每一次。node tests/test_lrc_parse.js
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const src = fs.readFileSync(require('node:path').join(__dirname, '..', 'web-app/public/js/lrc-parse.js'), 'utf8');
const name = src.match(/function (\w+)\(/)[1];
const ctx = vm.createContext({ window: {} });
const tags = '[00:10.00][00:50.50]';
const r = vm.runInContext(`${src}\n${name}(${JSON.stringify(
  `${tags}サビ\n${tags}#WORDS#0:0,2:900\n${tags}#ROMAJI#sabi\n${tags}#TRANS#副歌\n[00:20.00]次\n[00:20.00]#TRANS#下一句`)})`, ctx);
const lines = r.lines.map((l) => [l.time, l.text, l.translation, l.romaji, l.words && l.words.length]);
assert.deepEqual(JSON.parse(JSON.stringify(lines)), [
  [10, 'サビ', '副歌', 'sabi', 2], [20, '次', '下一句', null, null], [50.5, 'サビ', '副歌', 'sabi', 2],
]);
console.log('PASS');
