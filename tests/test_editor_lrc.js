/** 歌詞編輯器的純邏輯。node tests/test_editor_lrc.js */
const assert = require('assert');
const { execFileSync } = require('child_process');
const L = require('../web-app/public/js/editor-lrc.js');

const round = (s) => L.serializeDoc(L.parseLrcDoc(s));
const times = (rows) => rows.map((r) => r.time);

// 各種時間戳寫法都認得,存檔不會壞 (曾經變成 [[00:12]歌詞])
assert.equal(round('[00:12]あ\n[1:02.5]い\n[00:12:34]う\n[00:01.234]え'), '[00:12.00]あ\n[01:02.50]い\n[00:12.34]う\n[00:01.234]え');
// 純文字照純文字存 (曾經每行變 0 秒)
assert.equal(round('一行\n二行'), '一行\n二行');
// 標頭留著、ManualEdit 不重複、沒時間的 #TITLE# 不掉、間奏的空行留著、不是標頭的方括號是歌詞
assert.equal(round('[source:ManualEdit]\n[source:NetEase]\n[ar:甲]\n#TITLE#作詞：乙\n[00:05.00]\n[Chorus]\n'), '[source:NetEase]\n[ar:甲]\n#TITLE#作詞：乙\n[00:05.00]\n[Chorus]');
// 一行多個時間戳展開並照時間排
assert.equal(round('[00:10.00][00:50.00]副歌\n[00:20.00]主歌'), '[00:10.00]副歌\n[00:20.00]主歌\n[00:50.00]副歌');

assert.equal(L.parseTime(''), null);
assert.ok(Number.isNaN(L.parseTime('abc')) && Number.isNaN(L.parseTime('1:75')));
assert.equal(L.parseTime('１：０２．５'), 62.5);
assert.equal(L.formatTime(59.9999), '01:00.00');

// 存檔檢查
const doc = L.parseLrcDoc('[00:01.00]a\nb\n#TITLE#c');
assert.deepEqual(L.checkRows(doc.rows).untimed.map((r) => r.text), ['b']);
assert.equal(L.checkRows(L.parseLrcDoc('a\nb').rows).untimed.length, 0);
assert.equal(L.checkRows([L.makeRow('abc', 'x')]).bad.length, 1);
assert.equal(L.checkRows([L.makeRow('', '  ')]).empty, true);

// 新行的時間
const rows = L.parseLrcDoc('[00:10.00]a\n[00:20.00]b').rows;
assert.equal(L.timeForInsert(rows, 1), '00:15.00');
assert.equal(L.timeForInsert(rows, 2), '00:22.00');
assert.equal(L.timeForInsert(rows, 0), '00:05.00');
assert.equal(L.timeForInsert(L.parseLrcDoc('a\nb').rows, 1), '');

// 平移:不越過前一句、不小於 0,被夾住時整段一起夾 (相對間隔不變)
const s = L.parseLrcDoc('[00:10.00]a\n[00:10.30]b\n[00:20.00]c').rows;
assert.equal(L.shiftFrom(s, 1, 0.5), 0.5);
assert.deepEqual(times(s), ['00:10.00', '00:10.80', '00:20.50']);
L.shiftFrom(s, 1, -5);
assert.deepEqual(times(s), ['00:10.00', '00:10.00', '00:19.70']);
assert.equal(L.shiftFrom(s, 1, -0.1), 0);
L.shiftFrom(s, 0, -60);
assert.equal(s[0].time, '00:00.00');

assert.equal(L.rowAt(rows, 5), -1);
assert.equal(L.rowAt(rows, 15), 0);
assert.equal(L.rowAt(rows, 99), 1);

// 歌詞檔編碼
const enc = (text, to) => execFileSync('python3', ['-c', 'import sys;sys.stdout.buffer.write(sys.argv[1].encode(sys.argv[2]))', text, to]);
const ja = '[00:01.00]夢ならばどれほどよかったでしょう\n[00:05.00]未だにあなたのことを夢にみる';
const tw = '[00:01.00]塞納河畔左岸的咖啡\n[00:05.00]我手一杯品嚐你的美\n留下唇印的嘴';
const cn = '[00:01.00]塞纳河畔左岸的咖啡\n[00:05.00]我手一杯品尝你的美\n留下唇印的嘴';
try { enc('a', 'ascii'); } catch (e) { console.log('沒有 python3,跳過編碼測試'); console.log('OK'); process.exit(0); }
for (const [t, e] of [[ja, 'utf-8'], [ja, 'utf-8-sig'], [ja, 'shift_jis'], [ja, 'utf-16'], [ja, 'gbk'], [tw, 'big5'], [cn, 'gbk'], [tw, 'utf-8']]) {
  assert.equal(L.decodeLyrics(enc(t, e)), t, `${e}: ${L.decodeLyrics(enc(t, e))}`);
}
console.log('OK');
