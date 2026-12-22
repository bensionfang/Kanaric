/**
 * 歌詞編輯器用的 API:raw 的旗標、存檔不重標、prepare 不寫入、歌曲清單、別名檢查。
 *   node tests/test_editor_api.js   (假的資料夾,不碰真的資料庫)
 */
const PORT = process.env.PORT || '5748';
process.env.PORT = PORT;
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'kanaric-editor-'));
process.env.DB_PATH = path.join(TMP, 'test.db');
process.env.DATA_DIR = TMP;
process.env.LYRICS_SETTINGS_PATH = path.join(TMP, 'settings.json');
require('../web-app/server.js');

const BASE = `http://localhost:${PORT}`;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const get = (p) => fetch(BASE + p).then((r) => r.json());
const post = async (p, body) => {
  const r = await fetch(BASE + p, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  return { status: r.status, ...(await r.json()) };
};
const raw = (title, artist = '甲') => get(`/api/lyrics/raw?${new URLSearchParams({ title, artist, plain: 'true' })}`);

(async () => {
  for (let i = 0; i < 50; i++) { try { await get('/api/songs'); break; } catch (e) { await sleep(100); } }

  // 存檔:標成手動、原來源留著、不替使用者重新打勾
  const lrc = '[source:NetEase]\n[00:01.00]作詞：乙\n[00:05.00]歌詞';
  assert.equal((await post('/api/lyrics/update', { title: 'A', artist: '甲', lyrics: lrc })).success, true);
  let r = await raw('A');
  assert.equal(r.manual, true);
  assert.equal(r.noLyrics, false);
  assert.equal(r.lyrics, `[source:ManualEdit]\n${lrc}`);

  // prepare:標製作人員、轉繁體,但不寫入
  r = await post('/api/lyrics/prepare', { title: 'B', lyrics: '[00:01.00]作词：乙\n[00:05.00][00:09.00]爱' });
  assert.equal(r.lyrics, '[00:01.00]#TITLE#作詞：乙\n[00:05.00][00:09.00]愛');
  assert.equal((await raw('B')).lyrics, '');

  // 清單:最近存的在前、無歌詞的歌也在
  await post('/api/lyrics/update', { title: 'C', artist: '甲', lyrics: '[00:01.00]c' });
  await post('/api/lyrics/no-lyrics', { title: 'D', artist: '甲', marked: true });
  assert.deepEqual(await get('/api/songs'), [
    { artist: '甲', title: 'C', manual: true, noLyrics: false },
    { artist: '甲', title: 'A', manual: true, noLyrics: false },
    { artist: '甲', title: 'D', manual: false, noLyrics: true },
  ]);
  assert.equal((await raw('D')).noLyrics, true);
  // 存了歌詞就解除標記
  await post('/api/lyrics/update', { title: 'D', artist: '甲', lyrics: '[00:01.00]d' });
  assert.equal((await raw('D')).noLyrics, false);

  // 別名:一樣的、繞圈的擋下;串起來的一律指到最終名
  const alias = (a, b) => post('/api/aliases', { alias: a, true_name: b });
  const table = async () => Object.fromEntries((await get('/api/aliases')).map((x) => [x.alias, x.true_name]));
  assert.equal((await alias('X', 'X')).status, 400);
  assert.equal((await alias('A', 'B')).true_name, 'B');
  assert.equal((await alias('B', 'A')).status, 400);
  assert.equal((await alias('Z', 'A')).true_name, 'B');
  await alias('B', 'C');
  assert.deepEqual(await table(), { A: 'C', B: 'C', Z: 'C' });

  // 比對:空的擋下
  assert.equal((await post('/api/lyrics/diff', { current: [], reference: ['a'] })).status, 400);
  console.log('OK');
  process.exit(0);
})().catch((e) => { console.error(e); process.exit(1); });
