/**
 * 設定與還原的「壞掉時怎麼辦」。
 *
 *   node tests/test_settings_safety.js
 *
 *  1. settings.json 壞掉:存檔要能繼續,壞檔要留一份。
 *  2. 歌名帶 script 標籤:渲染出來的頁面裡不能出現沒跳脫的標籤。
 *  3. 還原換檔途中失敗:原本的資料要放回去 (放最後,之後這支 server 不能再用)。
 */
const PORT = process.env.PORT || '5757';
process.env.PORT = PORT;
const fs = require('fs');
const os = require('os');
const path = require('path');
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'kanaric-safety-'));
const SETTINGS = path.join(TMP, 'settings.json');
const DB = path.join(TMP, 'test.db');
process.env.DB_PATH = DB;
process.env.LYRICS_DB_PATH = DB;
process.env.DATA_DIR = TMP;
process.env.LYRICS_SETTINGS_PATH = SETTINGS;
fs.writeFileSync(SETTINGS, '{"font_size": 40, "hk-', 'utf8');

const ejs = require('../web-app/node_modules/ejs');
const sqlite3 = require('../web-app/node_modules/sqlite3');
require('../web-app/server.js');
const BASE = `http://localhost:${PORT}`;
let failed = 0;
const check = (ok, label, detail) => { if (!ok) failed++; console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${detail ? `: ${detail}` : ''}`); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const post = (u, body) => fetch(BASE + u, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });

(async () => {
  for (let i = 0; i < 100; i++) { try { await fetch(BASE + '/api/settings'); break; } catch { await sleep(200); } }

  check((await fetch(BASE + '/api/settings')).ok, '壞檔:讀設定不會 500');
  const r = await post('/api/settings', { font_size: 33 });
  check(r.ok && JSON.parse(fs.readFileSync(SETTINGS, 'utf8')).font_size === 33, '壞檔:存檔照樣成功');
  check(fs.readFileSync(SETTINGS + '.bad', 'utf8').startsWith('{"font_size": 40'), '壞檔:原內容留在 settings.json.bad');
  check(!fs.existsSync(SETTINGS + '.tmp'), '沒有留下暫存檔');

  const evil = '</script><script>alert(1)</script>';
  const html = await ejs.renderFile(path.join(__dirname, '../web-app/views/footer.ejs'), {
    media: { title: evil, artist: evil, position: 0, duration: 0, repeat: 0 },
    optState: { status: 'idle', count: 0 }, settings: {},
  });
  check(!html.includes('<script>alert(1)'), '歌名帶 script 標籤不會變成真的標籤');

  await sleep(500);
  const wj = new sqlite3.Database(DB);
  await new Promise((ok) => wj.run("INSERT INTO word_corrections VALUES ('a', 't', '私', 'わたし')", ok));
  await new Promise((ok) => wj.close(ok));
  const backup = Buffer.from(await (await fetch(BASE + '/api/backup')).arrayBuffer());
  for (let i = 1; i <= 4; i++) fs.writeFileSync(`${DB}.bak-restore-${i}`, 'x');

  // 換檔那一次複製丟例外 (= 磁碟滿)
  const realCopy = fs.copyFileSync;
  fs.copyFileSync = (a, b) => {
    if (String(a).includes('.incoming-')) { fs.writeFileSync(b, 'half'); throw new Error('ENOSPC'); }
    return realCopy(a, b);
  };
  const rr = await fetch(BASE + '/api/restore', { method: 'POST', headers: { 'Content-Type': 'application/octet-stream' }, body: backup });
  const body = await rr.json();
  check(rr.status === 500 && body.error.includes('原本的資料還在'), '還原失敗:有說明原本資料還在', body.error);
  const ro = new sqlite3.Database(DB, sqlite3.OPEN_READONLY);
  const row = await new Promise((ok) => ro.get('SELECT * FROM word_corrections', (e, x) => ok(e ? { reading: e.message } : x)));
  check(row && Object.values(row).includes("わたし"), '還原失敗:資料庫放回去了', JSON.stringify(row));

  console.log(failed ? `\n${failed} 項失敗` : '\n全部通過');
  global.isShuttingDown = true;
  if (global.monitorProcess) try { global.monitorProcess.kill(); } catch (e) {}
  process.exit(failed ? 1 : 0);
})();
