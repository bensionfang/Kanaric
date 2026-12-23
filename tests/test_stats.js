/**
 * 聆聽紀錄的寫入規則 (重複、單曲循環、監控出錯) 與統計/排行榜 API 的回歸測試。
 *
 *   node tests/test_stats.js
 *
 * 寫入規則走真正的 handleMediaUpdate + 計時器,用 LISTEN_MS 把 30 秒縮成 2 秒。
 */
const PORT = process.env.PORT || '5747';
process.env.PORT = PORT;
process.env.LISTEN_MS = '2000';

const fs = require('fs');
const os = require('os');
const path = require('path');
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'kanaric-stats-'));
process.env.DB_PATH = path.join(TMP, 'test.db');
process.env.DATA_DIR = TMP;
process.env.LYRICS_SETTINGS_PATH = path.join(TMP, 'settings.json');

const sqlite3 = require('../web-app/node_modules/sqlite3');
require('../web-app/server.js');

const BASE = `http://localhost:${PORT}`;
let failed = 0;
const check = (ok, label, detail) => { if (!ok) failed++; console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${detail ? `: ${detail}` : ''}`); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let db;
const all = (sql, p = []) => new Promise((ok, no) => db.all(sql, p, (e, r) => (e ? no(e) : ok(r))));
const get = async (url) => { const r = await fetch(BASE + url); return { status: r.status, body: await r.json() }; };
const plays = async (title) => (await all('SELECT * FROM listening_history WHERE title = ?', [title]));

// 真的監控也開著 (server 自己帶起),它推的狀態會插進來 —— 測試期間換成空函式,只用自己手上這支
const push = global.handleMediaUpdate;
global.handleMediaUpdate = () => {};
const state = (over) => push({ title: 'ループ', artist: 'テスト', album: 'A', source: 'Spotify.exe', duration: 200, position: 0, is_playing: true, ...over });

async function writes() {
  // 換歌第一刻的專輯/長度還是上一首的,寫入時要用後來的
  state({ album: '前の曲', duration: 99 });
  await sleep(300);
  state({ position: 1 });
  await sleep(2200);
  let r = await plays('ループ');
  check(r.length === 1 && r[0].album === 'A' && r[0].duration === 200, '滿時間記一次,專輯與長度是寫入當下的', JSON.stringify(r));

  // 中段拖回開頭:不算
  state({ position: 100 }); state({ position: 1 });
  await sleep(2300);
  check((await plays('ループ')).length === 1, '從中段拖回開頭不算重播');

  // 播到底又從頭 = 單曲循環
  state({ position: 198 }); state({ position: 0.5 });
  await sleep(2300);
  check((await plays('ループ')).length === 2, '單曲循環會再記一次');

  // 監控丟一次例外,同一首歌不可以重新計時再記
  state({ position: 50 });
  push({ title: '', artist: '', position: 0, is_playing: false, error: 'x' });
  state({ position: 51 });
  await sleep(2300);
  check((await plays('ループ')).length === 2, '監控偶發錯誤不會讓同一次播放多記');

  // 好幾個進程同時寫同一次播放
  for (let i = 0; i < 4; i++) global.logListen({ artist: 'テスト', title: '同時', album: null, duration: 100, source: 'Spotify.exe' });
  await sleep(400);
  check((await plays('同時')).length === 1, '同一次播放重複寫入只留一筆');
  state({ is_playing: false });
}

async function api() {
  await all('DELETE FROM listening_history');
  const add = (artist, title, album, n, duration = 100, when = "datetime('now')") => all(
    `WITH RECURSIVE c(x) AS (SELECT 1 UNION ALL SELECT x + 1 FROM c WHERE x < ?)
     INSERT INTO listening_history (artist, title, album, duration, played_at) SELECT ?, ?, ?, ?, ${when} FROM c`, [n, artist, title, album, duration]);
  await add('甲', '單曲一', null, 2);
  await add('甲', '單曲二', '', 3);
  await add('乙', '長歌', '專輯', 2, 900);
  await add('乙', '合作 (feat. 丙)', '專輯', 1);
  await add('丁', '上月的', '舊', 5, 100, "datetime('now', 'localtime', 'start of month', '-3 days', 'utc')");
  await all("INSERT OR REPLACE INTO cache VALUES ('乙', '合作 (feat. 丙)', '[00:01.00]x')");

  let r = (await get('/api/leaderboard?type=albums&range=all')).body;
  check(r.filter((x) => x.artist === '甲').length === 2, '沒有專輯資訊的歌各自一列,不併在一起', JSON.stringify(r));
  r = (await get('/api/leaderboard?type=tracks&range=month&sort=time')).body;
  check(r[0].title === '長歌', '依時間排序', JSON.stringify(r[0]));
  check(r.find((x) => x.title === '合作').link_title === '合作 (feat. 丙)', '連結用有歌詞的完整歌名');
  check(!r.some((x) => x.artist === '丁'), '本月不含上個月');
  r = (await get('/api/leaderboard?type=artists&range=lastmonth')).body;
  check(r.length === 1 && r[0].artist === '丁' && r[0].count === 5, '上個月只有上個月', JSON.stringify(r));
  r = (await get('/api/leaderboard/album?range=all&artist=' + encodeURIComponent('乙') + '&album=' + encodeURIComponent('專輯'))).body;
  check(r.length === 2 && r[0].title === '長歌', '專輯展開的曲目', JSON.stringify(r));
  for (const bad of ['type=tracks&range=constructor', 'type=x&range=all', 'type=tracks&range=all&sort=1;--']) {
    check((await get('/api/leaderboard?' + bad)).status === 400, '壞參數 → 400 ' + bad);
  }
  r = (await get('/api/stats/advanced')).body;
  check(r.topSong.title === '上月的' && r.topSong.count === 5, '聽最多次的歌帶歌名', JSON.stringify(r.topSong));

  const recent = (await get('/api/history/recent?limit=3')).body;
  check(recent.length === 3, '最近聽的');
  const del = (id) => fetch(BASE + '/api/history/delete', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ id }) });
  const before = (await all('SELECT COUNT(*) n FROM listening_history'))[0].n;
  await del(recent[0].id);
  check((await all('SELECT COUNT(*) n FROM listening_history'))[0].n === before - 1, '刪單筆只刪一筆');
  check((await del('1 OR 1=1')).status === 400, '壞 id → 400');

  await all('DROP TABLE listening_history');
  check((await get('/api/stats/advanced')).status === 500, '查詢失敗回 500,不是假裝 0');
}

(async () => {
  try {
    db = new sqlite3.Database(process.env.DB_PATH);
    for (let i = 0; ; i++) {
      try { await all('SELECT base_title FROM listening_history'); await all('SELECT 1 FROM cache'); await fetch(BASE + '/api/settings'); break; } catch (e) { if (i > 100) throw e; await sleep(100); }
    }
    await writes();
    await api();
  } catch (e) { console.error('測試無法執行:', e); failed++; }
  console.log(failed ? `\n${failed} 項失敗` : '\n全部通過');
  await sleep(200);   // fetch 的連線還在關就 exit,Windows 上的 node 偶爾會自己崩潰 (UV_HANDLE_CLOSING)
  process.exit(failed ? 1 : 0);
})();
