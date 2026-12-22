/**
 * 備選歌詞清單的第一個 = 搜尋當下正在用的那份,換了版本之後換得回來。
 *
 *   node tests/test_lyrics_options_current.js
 *
 * 外部來源全部關掉 (fetch 擋外網、pytools 指到 node 自己 (立刻失敗)),只驗 server 自己的那段:
 *  1. 搜尋結果第一個是 cache 裡那份,標 origin + current,[source:] 行剝掉
 *  2. 套用別份後,origin 的 current 變 false、套用的那份才是 current
 *  3. 沒有快取歌詞時不多一個空的「目前的歌詞」
 */
const PORT = process.env.PORT || '5742';
process.env.PORT = PORT;
const fs = require('fs');
const os = require('os');
const path = require('path');
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'kanaric-opt-'));
process.env.DB_PATH = path.join(TMP, 'test.db');
process.env.DATA_DIR = TMP;
process.env.LYRICS_SETTINGS_PATH = path.join(TMP, 'settings.json');
// node 本身當 pytools:收到 cnlyrics 這種參數會找不到檔案、立刻以錯誤結束 (不打網路)
process.env.PYTOOLS_EXE = process.execPath;

const realFetch = global.fetch;
global.fetch = (url, opts) => /^http:\/\/(localhost|127\.0\.0\.1)/.test(String(url))
  ? realFetch(url, opts) : Promise.reject(new Error('offline'));

require('../web-app/server.js');

const BASE = `http://localhost:${PORT}`;
let failed = 0;
const check = (ok, label, detail) => {
  if (!ok) failed++;
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${detail ? `: ${detail}` : ''}`);
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const post = (p, body) => realFetch(BASE + p, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }).then((r) => r.json());
const options = (title, artist) => realFetch(`${BASE}/api/lyrics/options?force=1&title=${encodeURIComponent(title)}&artist=${encodeURIComponent(artist)}`).then((r) => r.json());
const state = (title, artist) => realFetch(`${BASE}/api/lyrics/options/state?title=${encodeURIComponent(title)}&artist=${encodeURIComponent(artist)}`).then((r) => r.json());

async function run() {
  for (let i = 0; i < 50; i++) { try { await realFetch(`${BASE}/api/songs`); break; } catch (e) { await sleep(100); } }

  await post('/api/lyrics/save', { title: '歌', artist: '歌手', lyrics: '[source:NetEase]\n[00:01.00]原本那一句' });
  const r = await options('歌', '歌手');
  const first = (r.options || [])[0];
  check(first && first.origin && first.current, '第一個是目前那份 (origin + current)', JSON.stringify(first && { o: first.origin, c: first.current }));
  check(first && first.provider === 'NetEase', '來源標成原本的來源', first && first.provider);
  check(first && !first.lyrics.includes('[source:'), '[source:] 行剝掉', first && first.lyrics);

  await post('/api/lyrics/custom', { title: '歌', artist: '歌手', lyrics: '[00:01.00]別的版本' });
  const s = await state('歌', '歌手');
  check(s.options[0] && s.options[0].origin && s.options[0].current === false, '套用別份後原本那份不再是使用中');

  // 同一段文字、只有時間軸不同 (QQ 與酷狗常這樣) 不算同一份 —— 不然會有兩個「使用中」
  await post('/api/lyrics/custom', { title: '歌', artist: '歌手', lyrics: '[00:09.00]原本那一句' });
  const s2 = await state('歌', '歌手');
  check(s2.options.filter((o) => o.current).length === 0, '只差時間軸:不算同一份');
  await post('/api/lyrics/custom', { title: '歌', artist: '歌手', lyrics: '[00:01.00]原本那一句' });
  const s3 = await state('歌', '歌手');
  check(s3.options.filter((o) => o.current).length === 1 && s3.options[0].current, '換回原本那份:它是唯一的使用中');

  const none = await options('沒快取', '歌手');
  check(!(none.options || []).some((o) => o.origin), '沒有快取歌詞:不多一個空的');

  console.log(failed ? `${failed} 項失敗` : '全部通過');
  process.exit(failed ? 1 : 0);
}
run().catch((e) => { console.error(e); process.exit(1); });
