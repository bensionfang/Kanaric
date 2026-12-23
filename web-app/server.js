/**
 * Kanaric 網頁管理後台 (Node.js + Express)
 * 負責提供網頁版的介面，包含：
 * 1. 橋接與攔截 Python 媒體監聽腳本的輸出。
 * 2. 將即時媒體狀態透過 WebSocket 廣播給網頁前端與動態島。
 * 3. 處理 SQLite 資料庫的存取 (聽歌歷史、歌詞快取)。
 * 4. 提供 RESTful API 供前端介面使用。
 */
const express = require('express');
const http = require('http');
const net = require('net');
const { WebSocketServer } = require('ws');
const compression = require('compression');
const sqlite3 = require('sqlite3').verbose();
const path = require('path');
const fs = require('fs');
const os = require('os');
const { randomUUID } = require('crypto');
const { spawn } = require('child_process');
const { toTraditional, toSimplified } = require('./lib/s2t');   // 簡體歌詞轉繁 (日文歌會跳過,見該檔註解)
const { cnSourceOrder, acceptCnResult } = require('./lib/cn-source-order');   // 中國三家的詢問順序 (QQ 有逐字才佔位)
const { badLyric } = require('./lib/lyric-quality');            // 內嵌注音 / 羅馬字轉寫 / 佔位文字的爛歌詞,抓取階段就換下一家
const { cleanBrowserQuery, searchTitleOf, isMusicAppSource } = require('./lib/browser-query');   // 瀏覽器來源的影片標題去噪
const { romajiToHiragana } = require('./public/js/romaji-input');   // 羅馬字轉假名,與前端共用
const { autoMarkTitleLines, normalizeLrcTime } = require('./lib/title-lines');   // 製作人員/版權列標記 #TITLE#
const { mergeTranslations } = require('./lib/translations');   // 中文譯文合併 #TRANS# (注音之後才做)
const { aiTranslationMap } = require('./lib/analysis');        // 分析過的歌改用 AI 譯文
const { mergeRomaji } = require('./lib/romaji');               // 羅馬拼音合併 #ROMAJI# (讀音直接取自注音結果)
const { mergeWordTimes } = require('./lib/word-times');        // 逐字時間合併 #WORDS# (卡拉OK填色)
const { pickDistractors, filterArtistTracks, artistCandidates } = require('./lib/game');   // 猜歌遊戲:選項挑選與曲目清洗
const { titleKey, baseTitle } = require('./public/js/song-key');                // 曲目池去重 (前後端共用那份)
const SpotifyMap = require('./public/js/spotify-map');              // Spotify 回應整理 (歌名還原的 pickNames,前後端共用那份)
require('dotenv').config({ quiet: true });   // quiet:不印 dotenv 自己的廣告提示

// 終端機每行前面加時間 (HH:MM:SS),出事時才對得上是哪個時間點
for (const k of ['log', 'warn', 'error']) {
  const orig = console[k].bind(console);
  console[k] = (...a) => orig(new Date().toTimeString().slice(0, 8), ...a);
}

const app = express();
const PORT = process.env.PORT || 5720;
// 雲端唯讀模式 (Render)。這台沒有媒體監控 (startMediaMonitor 已經在非 Windows 上早退),
// 只服務行動版的兩件事:靜態頁與 GET /api/lyrics。差異集中在四處,都以這個旗標為閘門,
// **桌面模式的行為一個字都不變**:B1 允許清單、B2 綁 0.0.0.0、B3 PUBLIC_ORIGIN、B4 關掉 WebSocket。
const CLOUD = process.env.CLOUD_MODE === '1';
const DB_PATH = path.resolve(__dirname, process.env.DB_PATH || '../lyrics_data.db');
const PARENT_DIR = path.join(__dirname, '..');

// Global media state continuously updated by python script
let currentMediaState = {
  title: "",
  artist: "",
  position: 0.0,
  is_playing: false
};

// Middleware
// 這台伺服器綁 127.0.0.1、沒有任何 auth,所有正當客戶端都是同源的 (網頁後台) 或
// 根本不是瀏覽器 (C# 靈動島用 HttpClient)。所以不開 CORS,而且主動擋掉任何從別的
// 網站發過來的請求 —— 綁 localhost 擋不住這種攻擊:使用者只要在開著 Kanaric 時瀏覽
// 任一網頁,那個網頁就能打這裡的 API —— 跨站 POST /api/settings 改設定、
// /api/db-clear 砍掉聆聽紀錄,都不需要使用者做任何事。
//
// 兩層都要,少一層就有破口:
//   Origin        —— fetch/XHR 一定帶;但 <script src>/<img> 這類不帶。
//   Sec-Fetch-Site —— 瀏覽器對「所有」請求都帶,包含 <script src>,補上上面那個破口。
// 非瀏覽器客戶端兩個 header 都沒有,照常放行 (能在本機跑程式的攻擊者早就贏了)。
const ALLOWED_ORIGINS = new Set([
  `http://localhost:${PORT}`,
  `http://127.0.0.1:${PORT}`,
]);
// B3:雲端那台的頁面是它自己服務的,所以是同源 —— Safari 對同源 GET 多半不送 Origin,
// 但送了就會撞上面那道守門 (localhost 不是它的來源)。加進去才穩。
if (CLOUD && process.env.PUBLIC_ORIGIN) ALLOWED_ORIGINS.add(process.env.PUBLIC_ORIGIN);

// 外部來源 (不是 localhost 的頁面) 一律由設定 mobile_origin 明確指定,一次只能一個。
// 行動版現在是雲端那台自己服務的 (見 B3),桌面這台預設沒有任何外部來源 —— 空字串就是關著。
// **不可以改成「Origin 等於請求的 Host 就放行」** —— 攻擊者把自己
// 網域的 A record 指到 127.0.0.1 就能讓兩者相符 (DNS rebinding),整道守門形同虛設。
// 空字串 = 沒設定 = 一個外部來源都不放行。
let mobileOrigin = '';
// 使用者多半整條網址貼進來,URL.origin 正好只留 scheme://host[:port] (尾斜線、路徑都會消失)
const normOrigin = (v) => { try { return v ? new URL(v).origin : ''; } catch (e) { return ''; } };
// middleware 與 WebSocket 的 verifyClient 共用同一個判斷,不要各寫一份
const isAllowedOrigin = (o) => ALLOWED_ORIGINS.has(o) || (!!mobileOrigin && o === mobileOrigin);

// 行動版 shell 裡不在 /mobile/ 底下的那幾支。**與 public/mobile/sw.js 的 EXTRA_PATHS 是
// 同一份清單**,加檔案時兩邊一起改 (漏掉的症狀見下面 B1 那段註解)。
// 與 public/mobile/sw.js 的 EXTRA_PATHS、tests/test_cloud_guard.js 是同一份清單,三邊一起改
const MOBILE_SHELL_EXTRA = new Set(['/js/karaoke.js', '/js/scroll-zone.js', '/js/romaji-input.js', '/js/spotify-map.js',
  '/vendor/fonts/outfit-400-latin.woff2', '/vendor/fonts/poppins-400-latin.woff2', '/vendor/fonts/poppins-700-latin.woff2']);

// B1:雲端唯讀模式的允許清單。**這是整台機器的攻擊面** —— /api/settings、/api/restore、
// /api/db-clear、/api/restore 在這裡直接變成 404,連被試探的機會都沒有,不必為此做帳號系統。
// 放在同源守門之前:先判「這條路存不存在」再判「你是誰」。
if (CLOUD) {
  app.set('trust proxy', true);   // Render 在前面,req.ip 要從 X-Forwarded-For 取才不是同一個內網位址

  // 每次 cache miss 都會打三家平台 + spawn 一個 Python 程序做注音。被洗會吃光 512MB 那台的 CPU,
  // 還可能害這台的 IP 被三家封鎖 —— 所以限流是必要的,不是防禦性程式。
  // 前端 poll() 本來就看得懂 429 + Retry-After。
  // ponytail: 單一程序的記憶體計數,Render 免費方案只有一個 instance;要多台再換 Redis
  // 沒設定 MOBILE_TOKEN 時**一律 401**,不能因為兩邊都是 undefined 就相等而放行 ——
  // 那等於設定漏了就變成公開的免費歌詞 API,而且不會有任何徵兆
  const TOKEN = process.env.MOBILE_TOKEN || '';
  if (!TOKEN) console.error('[cloud] 未設定 MOBILE_TOKEN,/api/lyrics 會一律回 401');

  const makeLimiter = (windowMs, max) => {
    const hits = new Map();
    return (req, res, next) => {
      const now = Date.now();
      const recent = (hits.get(req.ip) || []).filter((t) => now - t < windowMs);
      if (recent.length >= max) {
        res.set('Retry-After', String(Math.ceil(windowMs / 1000)));
        return res.status(429).json({ error: 'Too many requests' });
      }
      recent.push(now);
      hits.set(req.ip, recent);
      if (hits.size > 1000) for (const [ip, ts] of hits) if (!ts.some((t) => now - t < windowMs)) hits.delete(ip);
      next();
    };
  };

  // 需要 token 的 GET 端點 → 它的限流桶 (null = 不計入)。**用 Map 不用物件**:
  // `'constructor' in obj` 是 true,拿物件當查表會讓幾個怪路徑意外通過 token 那關。
  const GATED = new Map([
    ['/api/lyrics', makeLimiter(60000, 30)],
    // 一次注音,跟 /api/lyrics 同級 —— 但要自己一個桶,不然查歌詞會吃掉套用的額度
    ['/api/lyrics/pick', makeLimiter(60000, 30)],
    // 整台機器最貴的請求:spawn Python + 打三家平台,單次實測 25.7 秒
    ['/api/lyrics/options', makeLimiter(300000, 5)],
    // **不計入**:O(1) 的 Map 查詢,而一次搜尋要輪詢十幾次,算進 30/分那個桶會自己把自己擋掉
    ['/api/lyrics/options/state', null],
  ]);

  app.use((req, res, next) => {
    if (req.method !== 'GET' && req.method !== 'HEAD') return res.status(404).end();
    // 雲端那台只有行動版一個頁面,根路徑轉過去 —— 使用者記一個網域就好,不必記 /mobile/。
    // **是轉址不是把頁面搬到根路徑**:搬過去的話 redirect_uri 會變成 origin + '/',而
    // <script src="pkce.js"> 那三支相對路徑會指到 /pkce.js (檔案在 /mobile/) 全部 404。
    // 302 不是 301:301 會被瀏覽器硬快取,以後想改就改不動了。
    // /mobile (少了結尾斜線) 一起收 —— 它不符合下面的 startsWith('/mobile/'),不轉就是 404。
    if (req.path === '/' || req.path === '/mobile') return res.redirect('/mobile/');
    if (GATED.has(req.path)) {
      if (!TOKEN || req.get('X-Kanaric-Token') !== TOKEN) return res.status(401).end();
      const limiter = GATED.get(req.path);
      return limiter ? limiter(req, res, next) : next();
    }
    // 行動版的 shell 有兩支不在 /mobile/ 底下的檔案:逐字填色 (public/js/karaoke.js) 與
    // 自動捲動判定 (public/js/scroll-zone.js)。兩支都是與歌詞區/靈動島共用的一份,刻意不
    // 複製進 /mobile/。這裡漏放行是**兩個靜默失敗**:
    // <script> 404 → karaokePaint / nextScrollState 未定義 → frame() 的 rAF 迴圈一碰到就
    // 丟例外,而 requestAnimationFrame 在函式最後一行,例外一丟就再也沒有下一幀 (整頁凍住);
    // 同時 sw.js 的 caches.addAll(SHELL) 遇 404 會整批 reject,SW 從此裝不起來。
    // 這條清單與 sw.js 的 SHELL_EXTRA 是同一份,加檔案時兩邊一起改。
    if (req.path.startsWith('/mobile/') || MOBILE_SHELL_EXTRA.has(req.path)) return next();
    return res.status(404).end();
  });
}

app.use((req, res, next) => {
  const origin = req.get('Origin');
  if (origin && !isAllowedOrigin(origin)) {
    return res.status(403).json({ error: 'Cross-origin requests are not allowed' });
  }
  const site = req.get('Sec-Fetch-Site');
  // 使用者從別的頁面 (README、聊天視窗、書籤以外的任何連結) 點進來是 cross-site 的
  // 「頂層導覽」—— 擋掉它只會讓人看到一行 JSON 錯誤,而放行不開任何洞:跨站 form POST
  // 的 dest 也是 document,但方法是 POST,照樣被下面擋住。GET/HEAD 沒有副作用。
  // 只認 dest 不認 mode:`<img>`/`<script src>` 的 dest 是 image/script,iframe 內嵌是
  // iframe,只有真正的頂層導覽才會是 document —— mode 再比一次沒有多擋到任何東西。
  const isTopLevelGet = (req.method === 'GET' || req.method === 'HEAD')
    && req.get('Sec-Fetch-Dest') === 'document';
  if (site && site !== 'same-origin' && site !== 'none' && !isTopLevelGet) {
    return res.status(403).json({ error: 'Cross-site requests are not allowed' });
  }
  next();
});
// gzip:本機看不出來,雲端那台的行動網路才是重點 —— 手機首載的 index.html 67KB、
// 每首歌帶 <ruby> 的歌詞幾十 KB,都是純文字,壓完剩約四分之一。
app.use(compression());
app.use(express.json({ limit: '1mb' }));
app.use(express.urlencoded({ extended: true }));
// vendor/ 底下是版本固定的第三方字型與圖示,檔名一變就是新網址,直接讓瀏覽器永久快取
app.use('/vendor', express.static(path.join(__dirname, 'public', 'vendor'), { maxAge: '1y', immutable: true }));
app.use(express.static(path.join(__dirname, 'public')));

// View Engine
app.set('view engine', 'ejs');
app.set('views', path.join(__dirname, 'views'));

// 使用者資料目錄 (打包後由 Electron 指向 %APPDATA%,開發模式維持專案根目錄)
const DATA_DIR = process.env.DATA_DIR || PARENT_DIR;

// Python Environment Detection
const venvPythonPath = path.join(PARENT_DIR, 'venv', 'Scripts', 'python.exe');
const pythonCmd = fs.existsSync(venvPythonPath) ? venvPythonPath : 'python';

// 打包模式下改用 PyInstaller 產出的 pytools.exe;開發模式用 python python/pytools.py
const PYTOOLS_EXE = process.env.PYTOOLS_EXE || '';
function spawnPy(args, opts = {}) {
  const env = { ...process.env, PYTHONIOENCODING: 'utf-8' };
  const base = { env, windowsHide: true, ...opts };
  const p = PYTOOLS_EXE
    ? spawn(PYTOOLS_EXE, args, { cwd: path.dirname(PYTOOLS_EXE), ...base })
    : spawn(pythonCmd, [path.join(PARENT_DIR, 'python', 'pytools.py'), ...args], { cwd: PARENT_DIR, ...base });
  // 沒人聽的 'error' 事件 = 未捕捉例外,整個 server 會掛掉。啟動失敗走 p,程式提早結束時
  // 還在寫 stdin 走 p.stdin (Windows 是 EOF、其他是 EPIPE)。呼叫端照舊靠 'close' 收尾
  p.on('error', (e) => console.error(`pytools ${args[0]} 啟動失敗:`, e.message));
  p.stdin?.on('error', () => {});
  // 逐塊 toString 會把剛好被切在兩塊之間的日文字解成亂碼,交給 stream 自己接起來
  p.stdout?.setEncoding('utf8');
  p.stderr?.setEncoding('utf8');
  return p;
}

// Database initialization
const db = new sqlite3.Database(DB_PATH, (err) => {
  if (err) {
    console.error('資料庫連線失敗：', err.message);
  } else {
    console.log(`資料庫已連線：${DB_PATH}`);
    db.run('PRAGMA journal_mode=WAL;');
    
    db.run(`
      CREATE TABLE IF NOT EXISTS listening_history (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        artist TEXT,
        title TEXT,
        duration INTEGER DEFAULT 180,
        played_at DATETIME DEFAULT CURRENT_TIMESTAMP
      )
    `, () => {
      // Alter table to add album column if it doesn't exist
      db.run('ALTER TABLE listening_history ADD COLUMN album TEXT', (err) => {
        if (!err) console.log('資料庫升級：listening_history 加上 album 欄');
      });
      // 統計用的版本無關歌名:剝掉第一個括號起的尾綴 ((Live) / (feat. …) / (Dome Tour …))。
      // virtual generated column,不佔空間也不用改任何寫入端;快取類的表刻意不加這欄,
      // 那些是歌詞資料,Live 版跟錄音室版必須分開。instr > 1 是為了歌名本身就以括號開頭時不被清空。
      db.run(`ALTER TABLE listening_history ADD COLUMN base_title TEXT
              GENERATED ALWAYS AS (
                TRIM(CASE WHEN instr(replace(title, '（', '('), '(') > 1
                     THEN substr(title, 1, instr(replace(title, '（', '('), '(') - 1)
                     ELSE title END)
              ) VIRTUAL`, (err) => {
        if (!err) console.log('資料庫升級：listening_history 加上 base_title 欄');
      });
    });

    // 全新安裝時建立其餘資料表 (schema 與 db.py 一致)
    db.run(`CREATE TABLE IF NOT EXISTS cache (artist TEXT, title TEXT, lyrics TEXT, PRIMARY KEY (artist, title))`);
    db.run(`CREATE TABLE IF NOT EXISTS word_corrections (artist TEXT, title TEXT, word TEXT, hira TEXT, PRIMARY KEY (artist, title, word))`);
    db.run(`CREATE TABLE IF NOT EXISTS sync_offsets (artist TEXT, title TEXT, offset REAL, PRIMARY KEY (artist, title))`);
    // 別名快取要等建表的 callback 才載入 —— node-sqlite3 不保證 db.run/db.all 依序執行,
    // 全新 DB 上先發 SELECT 會撞 "no such table"
    db.run(`CREATE TABLE IF NOT EXISTS artist_aliases (alias TEXT PRIMARY KEY, true_name TEXT)`, () => loadAliases());
    db.run(`CREATE TABLE IF NOT EXISTS search_overrides (raw_artist TEXT, raw_title TEXT, search_artist TEXT, search_title TEXT, PRIMARY KEY (raw_artist, raw_title))`);
    // 使用者親手標記「這首各大網站都沒有歌詞」的清單:擋掉 /api/lyrics/fetch 的自動搜尋與重新快取,
    // 否則刪掉錯的歌詞後,下次播放又會抓到同一首撞名的錯歌詞寫回 cache。屬使用者資料,清除/備份比照 word_corrections。
    // rejected_hash = 標記當下那份(錯的)歌詞指紋;last_check = 上次背景重查時間。
    // 之後播放時每隔一陣子重查,搜到「指紋不同」的結果(= 真的被收錄了)就自動解除標記並套用。
    db.run(`CREATE TABLE IF NOT EXISTS no_lyrics (artist TEXT, title TEXT, rejected_hash TEXT, last_check INTEGER, PRIMARY KEY (artist, title))`, () => {
      // 上一版沒這兩欄的舊表補欄位 (欄位已存在會報錯,callback 吞掉)
      db.run('ALTER TABLE no_lyrics ADD COLUMN rejected_hash TEXT', () => {});
      db.run('ALTER TABLE no_lyrics ADD COLUMN last_check INTEGER', () => {});
    });
    // 中文譯文快取 (data 為 JSON: {正規化後的日文行: 譯文};空 {} = 查過但沒有來源附翻譯)。
    // Python 端 db.py 也會建同一張,改一邊要改兩邊
    db.run(`CREATE TABLE IF NOT EXISTS lyrics_translations (artist TEXT, title TEXT, data TEXT, PRIMARY KEY (artist, title))`);
    // 逐字時間快取 (data 為 JSON: {flow, ms} = 整首歌的字元流與每字毫秒;空 {} = 三家都問過、沒有逐字)。
    // Python 端 db.py 也會建同一張,改一邊要改兩邊
    db.run(`CREATE TABLE IF NOT EXISTS word_times (artist TEXT, title TEXT, data TEXT, PRIMARY KEY (artist, title))`);
    // 猜歌遊戲的每題紀錄。Python 端不碰這張表,所以 db.py 不必跟著建。
    db.run(`CREATE TABLE IF NOT EXISTS game_history (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      played_at TEXT DEFAULT (datetime('now')),
      artist TEXT, title TEXT,
      correct INTEGER, answer_ms INTEGER, mode TEXT, skipped INTEGER
    )`, () => {
      // 提示功能移除後留下的永遠是 0 的欄位;新表本來就沒有,ALTER 失敗由 callback 吞掉
      db.run('ALTER TABLE game_history DROP COLUMN hints', () => {});
      // 跳過與答錯都是 correct=0,要分得開。舊資料是 NULL (當時沒記)
      db.run('ALTER TABLE game_history ADD COLUMN skipped INTEGER', () => {});
    });
    // 猜歌的整局成績 (最佳紀錄)。只記打完的 10 題與三條命,長度不同的玩法沒得比
    db.run(`CREATE TABLE IF NOT EXISTS game_scores (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      played_at TEXT DEFAULT (datetime('now')),
      artist TEXT, mode TEXT, start TEXT, score REAL
    )`, () => {});
    // 已移除功能的表:romaji_hints (羅馬字提示,2026-08-05)、mv_choices / karaoke_pitch_takes (卡拉OK模式,2026-11-30)
    for (const t of ['romaji_hints', 'mv_choices', 'karaoke_pitch_takes']) db.run(`DROP TABLE IF EXISTS ${t}`, () => {});
  }
});

// 歌手正規名對照。handleMediaUpdate 是同步的,不能在那裡等 db.get,所以整張表
// (數列而已) 開機載入進記憶體,/api/aliases 寫入後同步更新這份快取。
const artistAliases = new Map();
function loadAliases() {
  db.all('SELECT alias, true_name FROM artist_aliases', [], (err, rows) => {
    if (err) return console.error('載入歌手別名失敗:', err.message);
    artistAliases.clear();
    for (const r of rows || []) if (r.true_name) artistAliases.set(r.alias, r.true_name);
  });
}
const canonicalArtist = (a) => artistAliases.get(a) || a;

// 平假名/片假名 (日文獨有,中文沒有) —— 用來判斷字串是不是日文
const hasKana = (s) => /[぀-ヿ]/.test(s || '');
const hasCjk = (s) => /[぀-ヿ一-鿿]/.test(s || '');

// iTunes 給的歌名多了原名沒有的版本尾綴 (LIVE)/(Remix) 就剝掉:錄音室版常常搜不到,第一個 hit 是 Live,
// 時長又剛好在 ±3 秒內 (実測 犬かキャットかで死ぬまで喧嘩しよう! 220.7s vs LIVE 221.3s)
function dropAddedVersion(itTitle, orig) {
  if (/[(（\[]/.test(orig || '')) return itTitle;
  return itTitle.replace(/\s*[(（\[][^)）\]]*[)）\]]\s*$/, '').trim() || itTitle;
}

// Spotify 目錄裡歌名不是日文原名的日文歌,問 iTunes JP 的原名。兩種:
//  - 羅馬字 (Inuka catka de shinumade kenkashiyou!)
//  - **中文譯名** (Penthouse / 隔壁的青澀甜蜜戀愛 = 隣の恋は青,ISRC 是 JP)—— Web API 也回這個名字,
//    「Web API 的歌名從來不翻譯」不是每首都成立
// 只收時長吻合且歌名帶假名/漢字的:羅馬字歌名很容易搜到同名別曲或翻唱
async function itunesJpTitle(title, artist, duration) {
  if (!(duration > 0)) return null;
  try {
    const get = async (q) => (await (await fetch(`https://itunes.apple.com/${q}`, { signal: AbortSignal.timeout(3000) })).json()).results || [];
    const results = await get(`search?term=${encodeURIComponent(title + ' ' + artist)}&country=JP&entity=song&limit=5`);
    // 歌名本來就是原名的 (Pretender、一難):iTunes 也登記這個名字,不要拿同長度的別首歌去換。
    // 正規化要留漢字假名 —— 只留 a-z0-9 的話全漢字歌名都正規化成空字串,每一首都「同名」
    const norm = (t) => String(t || '').toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');
    // 中文譯名搜到的常是別人的中文歌 (太甲AI / 隔壁的座位),所以歌手要對得上
    const sameArtist = (h) => !!norm(h.artistName) && (norm(h.artistName).includes(norm(artist)) || norm(artist).includes(norm(h.artistName)));
    // 「同名」也要同一位歌手:Penthouse 的 Bouquet (= 花束のような人生を君に) 搜到 Courtney Berry 的 Bouquet,
    // 不比歌手就被判成「原名就是 Bouquet」而放棄還原 (2026-12-17)
    const sameName = (h) => sameArtist(h) && norm(dropAddedVersion(h.trackName || '', '')) === norm(title);
    if (results.some(sameName)) return null;
    const hit = results.find((h) => !/カラオケ|インストゥルメンタル/.test(h.primaryGenreName || '')
      && hasCjk(h.trackName) && sameArtist(h) && h.trackTimeMillis && Math.abs(h.trackTimeMillis / 1000 - duration) <= 3);
    if (hit) return dropAddedVersion(hit.trackName, title);
    // 搜尋只給得出 Live 版 (Yuugure Zoi → 夕暮れ沿い 的 Live 長 70 秒)、或譯名根本搜不到時,翻這位歌手的整份曲目:
    // 時長 ±1 秒 (同一個錄音兩邊差不到 1 秒;±1.5 會把 244.8s 的 フィラメント 也收進來)、沒有原名沒有的版本尾綴,而且**剛好一首**才收 (同長度的 ノーダウト (Live) 246.1s 就靠尾綴排掉)
    // artistId 只從「歌手對得上」的結果拿;都沒有就用歌手名再搜一次
    let artistId = (results.find((h) => h.artistId && sameArtist(h)) || {}).artistId;
    if (!artistId) artistId = ((await get(`search?term=${encodeURIComponent(artist)}&country=JP&entity=song&limit=10`)).find((h) => h.artistId && sameArtist(h)) || {}).artistId;
    if (!artistId) return null;
    const lk = { results: await get(`lookup?id=${artistId}&entity=song&country=JP&limit=200`) };
    if (lk.results.some(sameName)) return null;
    // ponytail: lookup 上限 200 首,曲目更多的歌手可能漏掉那首;真遇到再分頁
    const names = new Set((lk.results || []).filter((h) => h.wrapperType === 'track' && hasCjk(h.trackName) && h.trackTimeMillis
      && Math.abs(h.trackTimeMillis / 1000 - duration) <= 1 && dropAddedVersion(h.trackName, title) === h.trackName).map((h) => h.trackName));
    return names.size === 1 ? [...names][0] : null;
  } catch (e) { return null; }
}

// --- iTunes 的歌手名可不可信 ---
// iTunes JP 會把西洋歌手音譯成片假名 (Coldplay → コールドプレイ、Juice WRLD → ジュース・ワールド),
// 而舊版的採用條件是「結果含假名就收」—— 片假名也算假名,所以那批全部會被改名寫進快取鍵與排行榜。
// 分辨音譯與真的日文原名,靠的不是歌詞也不是時長 (Coldplay / Yellow 是對的歌,時長完全吻合,
// 只是那份名字是音譯),而是字形:**音譯永遠是純片假名**,帶平假名或漢字就不可能是音譯。
const KATAKANA_ONLY = /^[ァ-ヴー・\s]+$/;
const hasHiraganaOrKanji = (s) => /[ぁ-ゟ一-龯々]/.test(s || '');
const isAscii = (s) => /^[\x00-\x7F]+$/.test(s || '');
// J-Pop/アニメ 只能當「命中就採用」的正面訊號,反過來不成立 ——
// 實測 サカナクション 是「ロック」、ずっと真夜中でいいのに。也是「ロック」、LiSA 是「アニメ」。
const JP_GENRE = /^(J-Pop|J-Rock|アニメ|演歌|歌謡曲|ボーカロイド)/i;

/**
 * iTunes 回來的歌手名要不要採用。三條依序,猜錯的代價都只是「維持原名」:
 *  1. 原歌手名帶 CJK (魚韻、綠黃色社會) —— 被翻譯過的特徵,結果一定是還原
 *  2. 結果帶平假名或漢字 (なとり、藤井 風) —— 音譯不可能長這樣
 *  3. 結果是純片假名 + 原名純 ASCII —— 只有這裡分不出 レトロリロン 與 コールドプレイ,用曲風賭一把
 */
function acceptsItunesArtist(incoming, resolved, genre) {
  if (!resolved || resolved === incoming) return false;
  if (!isAscii(incoming)) return true;
  if (hasHiraganaOrKanji(resolved)) return true;
  return KATAKANA_ONLY.test(resolved) && JP_GENRE.test(genre || '');
}

// --- iTunes JP Resolution Cache ---
const itunesCache = new Map();

// 查詢失敗後多久可以再試。**失敗與「查過了,確定不用還原」必須分開** —— 混為一談的話,
// 一次 3 秒逾時就會讓那首歌在整個 process 生命週期都不再嘗試還原,而期間抓的歌詞會用
// 未還原的名字寫進 cache 與 listening_history,永久分裂成兩筆 (TUYU / ツユ 各存四首)。
const ITUNES_RETRY_MS = Number(process.env.ITUNES_RETRY_MS) || 60000;

/** 取快取,但把「過了冷卻時間的失敗」當成沒查過,好讓呼叫端重試 */
function cachedResolution(key) {
  const hit = itunesCache.get(key);
  if (hit && hit.failedAt && Date.now() - hit.failedAt >= ITUNES_RETRY_MS) return undefined;
  return hit;
}

/**
 * 登入 Spotify 且來源是 Spotify 時,直接問 Web API 正在播的那首叫什麼 (歌手用日文,
 * 判斷在 SpotifyMap.pickNames)。比 iTunes 準:拿的是 track ID,不是拿字串去搜。
 * 拿不到 (沒登入、逾時、currently-playing 還停在上一首) 回 null,呼叫端照舊走 iTunes。
 * 時長對不上時等一下再問一次:媒體 API 換歌比 Web API 快一拍是常態。
 */
// 上一次還原拿到的 Spotify track id。光比時長擋不住「currently-playing 還停在上一首」:
// 451 (210s) 接 恋の前ならえ (209.4s) 時長差不到 2 秒,新歌就被改名成上一首 (2026-12-17 實測)。
// 會走到還原就代表媒體 API 換成了另一首 (同一首有 itunesCache 擋著),所以拿到同一個 id = 還沒換過來。
let lastSpotifyId = '';
async function spotifyResolve(artist, duration) {
  for (let attempt = 0; attempt < 3; attempt++) {
    if (attempt) await new Promise((r) => setTimeout(r, 1500));
    try {
      const item = await spotify.nowPlaying();
      if (item && item.id && item.id === lastSpotifyId) continue;
      if (SpotifyMap.sameTrack(item, duration)) {
        if (item && item.id) lastSpotifyId = item.id;
        const names = SpotifyMap.pickNames(item, artist);
        // 日本發行的合作曲 pickNames 會接成「A, B」:資料鍵只用第一位,其餘照樣只拿來顯示 —— 不然歌庫會多出一位叫「A, B」的歌手
        if (names && !names.others.length && names.artist !== artist && item.artists.length > 1) {
          names.artist = item.artists[0].name;
          names.others = item.artists.slice(1).map((a) => a.name);
        }
        // 用 ja 問會把西洋歌手音譯成片假名,這幾位再問一次原文 (問不到就先用片假名)
        const kataOnly = (n) => /^[ァ-ヿ・\s]+$/.test(n);
        if (names && !names.jp && names.others.some(kataOnly)) {
          const raw = await spotify.nowPlaying(null).catch(() => null);
          if (raw && raw.id === item.id) names.others = names.others.map((n, i) => (kataOnly(n) && raw.artists[i + 1] ? raw.artists[i + 1].name : n));
        }
        return names;
      }
    } catch (e) {
      console.error('Spotify 歌名還原失敗:', e.message);
      return null;
    }
  }
  return null;
}

// 歌名/歌手被還原時印一行:歌詞抓錯歌時,第一個要查的就是名字被改成什麼
function logRename(via, artist, title, r) {
  if (r.title !== title || r.artist !== artist) console.log(`歌名還原（${via}）：${artist} - ${title} → ${r.artist} - ${r.title}`);
}
// 正在查的那次要等它:直接回佔位的話,手機同時問的第二個請求會拿還沒還原的名字去搜、去存
function getResolvedMetadata(title, artist, duration, opts) {
  const key = `${title}-${artist}`;
  const cached = cachedResolution(key);
  if (cached) return Promise.resolve(cached.promise || cached);
  const promise = resolveMetadata(key, title, artist, duration, opts);
  const placeholder = itunesCache.get(key);
  if (placeholder.pending) placeholder.promise = promise;
  return promise;
}

async function resolveMetadata(key, title, artist, duration, { viaSpotify = false } = {}) {
  // 先寫入原始資料避免重複發送請求。pending 代表「查詢還沒回來,名字可能還會變」——
  // handleMediaUpdate 靠它告訴前端先別抓歌詞,否則會用舊名抓一次、還原後再抓一次
  itunesCache.set(key, { title, artist, pending: true });

  // Spotify 那條排在假名早退**之前**:`アイデンティティ / 魚韻` 這種歌名有假名、歌手被翻譯的,
  // 早退的話只能靠手動的 artist_aliases,這裡一次修掉
  // 沒登入就連 await 都不要:iTunes 那條要在同一個 tick 裡送出,行為跟改版前一模一樣
  if (viaSpotify && spotify.loggedIn()) {
    const sp = await spotifyResolve(artist, duration);
    if (sp && sp.title && sp.artist) {
      // Web API 的歌名不翻譯,但有些日文歌在 Spotify 目錄裡本來就只有羅馬字名。
      // 歌手名是英文的日本團 (ONE OK ROCK / Kimishidai Ressha → キミシダイ列車) 靠 ISRC 的 JP 認
      // 中文譯名 (隔壁的青澀甜蜜戀愛) 也要查,所以條件是「沒有假名」不是「沒有漢字」;全漢字的原名 (一難) 會被 sameName 擋回來
      const jp = !hasKana(sp.title) && (hasCjk(sp.artist) || sp.jp) ? await itunesJpTitle(sp.title, sp.artist, duration) : null;
      const result = { title: jp || sp.title, artist: sp.artist, others: sp.others };
      itunesCache.set(key, result);
      logRename('Spotify', artist, title, result);
      return result;
    }
  }

  // 標題**或歌手**已含假名 = 這筆本來就是日文原文、Spotify 沒翻譯,不用還原 ——
  // 硬查日區只會被別的版本 (Live/Remix 常是第一個 hit) 或同名別曲蓋掉。
  // Spotify 翻譯時標題與歌手會「一起」變成中文漢字 (魚韻/サカナクション 兩者都被譯),
  // 所以歌手還帶假名 (秘めごと) 就代表沒被翻譯過 —— 標題 AIAIAI 是原文,不該被 iTunes
  // 亂配成 愛愛愛 / Kizuna AI。還原只該處理標題與歌手「雙雙無假名」的中譯情況。
  // 每條 return 前都要覆寫掉 pending 佔位,不然這首歌的 resolving 會永遠是 true。
  if (hasKana(title) || hasKana(artist)) {
    itunesCache.set(key, { title, artist });
    return { title, artist };
  }

  try {
    const url = `https://itunes.apple.com/search?term=${encodeURIComponent(title + ' ' + artist)}&country=JP&entity=song&limit=1`;
    // 原生 fetch 不認 { timeout },要用 AbortSignal,否則這裡可能卡很久
    const resp = await fetch(url, { signal: AbortSignal.timeout(3000) });
    const data = await resp.json();
    if (data.results && data.results.length > 0) {
      const hit = data.results[0];
      // カラオケ 音源整筆丟掉:羅馬字歌名很容易搜到翻唱版 (Yorushika / Haru Dorobou
      // 的第一個 hit 是「歌っちゃ王」),而那種結果歌名歌手都有假名,下面的閘門攔不住
      if (!/カラオケ/.test(hit.primaryGenreName || '')) {
        const result = {
          title: hit.trackName ? dropAddedVersion(hit.trackName, title) : title,
          artist: hit.artistName || artist
        };
        // 歌手不可信 (西洋歌手的片假名音譯) 就只留歌名的還原,不動歌手
        const artistOk = acceptsItunesArtist(artist, result.artist, hit.primaryGenreName);
        if (!artistOk) result.artist = artist;
        // 採用還原的條件三選一:
        //  (1) 結果歌名含假名 → 確定是日文 (中文歌沒假名,擋掉污染)
        //  (2) 歌手名通過上面那三條 → 歌名沒假名也值得收 (魚韻 / Aoi → サカナクション)
        //  (3) 時長吻合 ±3s → 確定是同一首,不管字是全漢字還是什麼都信任 (補回全漢字日文歌)
        const hitDur = hit.trackTimeMillis ? hit.trackTimeMillis / 1000 : null;
        const durOk = !!(duration && hitDur && Math.abs(hitDur - duration) <= 3);
        // 英文歌手名換成一個**歌名歌手都沒有假名**的結果、時長又對不上 = 搜到別人的中文歌,不是還原:
        // 中文譯名「隔壁的青澀甜蜜戀愛 Penthouse」的第一個 hit 是 太甲AI / 隔壁的座位,條件 (2) 會因為
        // 歌手名帶漢字就收下。帶假名的 (なとり、レトロリロン) 不受影響 —— 那些照規則不看時長
        const stranger = isAscii(artist) && result.artist !== artist && !hasKana(result.title)
          && !hasKana(result.artist) && hitDur && duration && !durOk;
        if (!stranger && (hasKana(result.title) || artistOk || durOk)) {
          itunesCache.set(key, result);
          logRename('iTunes', artist, title, result);
          return result;
        }
      }
    }
  } catch (e) {
    // 逾時/連不出去是暫時性的,標記時間讓冷卻後能重試 (仍然不是 pending —— 這一次就先用
    // 原名放歌詞,不能讓使用者為了一次網路抖動一直等)
    console.error('iTunes 查詢失敗：', e.message);
    const failed = { title, artist, failedAt: Date.now() };
    itunesCache.set(key, failed);
    return failed;
  }

  // 查得到但沒有更好的名字 (無結果 / 條件不符) 是確定的結論,永久快取,重試也不會變
  itunesCache.set(key, { title, artist });
  return { title, artist };
}

// Start Media Monitor Bridge
let lastPlayedSongId = '';
let playTimer = null;
let songLogged = false;
let accumulatedMs = 0;
let lastResumeTime = 0;
let lastGoodStateAt = 0;
// 播滿多久才算一次聆聽 (環境變數只給測試縮短用)
const LISTEN_MS = Number(process.env.LISTEN_MS) || 30000;

// listening_history 的唯一寫入點 (換新歌、暫停後續播兩條計時器路徑都走這裡)。
// track_history 的閘門只寫在這裡 —— 不要在呼叫端各判斷一次。
// 判斷放在計時器「觸發時」而不是排程時,使用者播到一半關掉開關就真的不會被記錄。
global.logListen = function(state) {
  songLogged = true;
  // 自動分析在 track_history 閘門之前:關掉聆聽紀錄不影響自動分析
  if (readSettings().auto_analyze && !isGameActive()) explore.autoAnalyze(state.artist, state.title);
  if (readSettings().track_history === false) return;
  // 猜歌遊戲中的播放不算聆聽:題目是隨機切出來的歌,記進去會污染統計與排行榜
  if (isGameActive()) return;
  // 瀏覽器來源:抓不到歌詞的就不記錄。YouTube 上聽歌與看雜談影片是同一個 session,
  // 不擋的話「第1回ぶいすぽスポーツテストを見て…」這種影片會混進統計與排行榜。
  // 談話性影片幾乎都抓不到歌詞;副作用是在 YouTube 聽的冷門歌 (真的沒有歌詞) 也不會被記錄。
  if (!isMusicAppSource(state.source)) {
    return db.get('SELECT 1 FROM cache WHERE artist = ? AND title = ?', [state.artist, state.title],
      (err, row) => { if (!err && row) writeListen(state); });
  }
  writeListen(state);
};

// 同一首歌要播滿 LISTEN_MS 才會走到這裡,所以比那更短的時間內不可能有第二次。
// 真的踩過:同時開著好幾個 server (dev 殘留的進程),同一次播放在同一秒寫了 8 筆,排行榜第一名是假的。
function writeListen(state) {
  db.run(
    `INSERT INTO listening_history (artist, title, album, duration)
     SELECT ?, ?, ?, ? WHERE NOT EXISTS (
       SELECT 1 FROM listening_history WHERE artist = ? AND title = ? AND played_at > datetime('now', ?))`,
    [state.artist, state.title, state.album || null, Math.round(state.duration) || 180,
      state.artist, state.title, `-${LISTEN_MS * 0.8 / 1000} seconds`],
    // 沒有 callback 的話,node-sqlite3 會把錯誤丟成未捕捉例外整個 server 掛掉
    // (開機頭幾秒建表還沒跑完就撞上這裡的話就是 "no such table")
    function (err) {
      if (err) return console.error('聆聽紀錄寫入失敗：', err.message);
      if (!this.changes) return;
      console.log(`記入聆聽紀錄：${state.artist} - ${state.title}`);
      if (global.broadcast) global.broadcast({ type: 'history_updated' });   // 統計頁收到才重抓,不輪詢
    }
  );
}

// media_state 廣播的節流。media_monitor 每 0.1 秒就推一次,而 currentMediaState 是淺層
// 合併的 —— 一旦收到封面就一直留在裡面,不處理的話等於每秒把幾十 KB 的 base64 PNG 廣播
// 十次。本機看不出來,**遠端客戶端走行動網路就是每小時幾十 MB**。
//   - 只有 position 在動時降到 1 秒一次:島、猜歌、行動版都自己內插,不靠廣播密度。
//   - position 以外的欄位一變 (換歌、暫停、封面補到) 立刻送,暫停圖示不能延遲一秒。
// 新連上的客戶端拿的是 'init',那份仍然是完整狀態,不受這裡影響。
let lastBroadcastRest = null, lastBroadcastThumb = null, lastBroadcastAt = 0;
function broadcastMediaState() {
  if (!global.broadcast) return;
  const { position, thumbnail, ...rest } = currentMediaState;
  const restJson = JSON.stringify(rest);
  if (restJson === lastBroadcastRest && thumbnail === lastBroadcastThumb
      && Date.now() - lastBroadcastAt < 1000) return;
  const payload = { ...currentMediaState };
  // 沒變就整個不送。島與行動版都判斷 `thumbnail !== undefined` 才動封面,漏送不會清掉畫面
  if (thumbnail === lastBroadcastThumb) delete payload.thumbnail;
  lastBroadcastRest = restJson;
  lastBroadcastThumb = thumbnail;
  lastBroadcastAt = Date.now();
  global.broadcast({ type: 'media_state', state: payload });
}

global.handleMediaUpdate = function(rawState) {
  try {
    // 監控偶爾丟例外時會送一則空狀態。照單全收的話 0.1 秒後同一首會被當成新歌、再記一次聆聽;
    // 連續壞超過 3 秒才當真 (不然畫面會一直停在已經沒在播的歌)
    if (!rawState.error) lastGoodStateAt = Date.now();
    else if (Date.now() - lastGoodStateAt < 3000) return;

    // currentMediaState 是淺層合併；本次未帶原名時須清掉上一首的值。
    rawState.original_title ||= '';
    rawState.original_artist ||= '';
    // iTunes 跨區還原攔截器。查詢是非同步的 (handleMediaUpdate 不能等),所以換歌後的
    // 頭幾百毫秒名字還是原始的、之後才會被換成日文原名。前端看到 title 變就當作換歌重抓
    // 歌詞,會用兩個不同的鍵各抓一次 (第二次多半撞到來源限流而變成「找不到歌詞」)。
    // resolving=true 就是叫前端等名字定案再抓,整首歌只抓一次。
    // 瀏覽器來源:影片標題與頻道名進場就洗乾淨,而不是只洗搜尋字串。鍵是 (artist, title),
    // 不洗的話「Chevon-シェボン / ダンス・デカダンス／Chevon 【Lyric Video】」跟 Spotify 聽的
    // 同一首會在 cache 與排行榜分裂成兩筆。順序是 去噪 → iTunes 還原 → 別名收斂:
    // artist_aliases 的鍵是乾淨名,iTunes 查詢也該拿乾淨名去查。
    if (rawState.title && !isMusicAppSource(rawState.source)) {
      const c = cleanBrowserQuery(rawState.title, rawState.artist);
      if (c.title !== rawState.title || c.artist !== rawState.artist) {
        rawState.original_title = rawState.title;
        rawState.original_artist = rawState.artist;
        rawState.title = c.title;
        rawState.artist = c.artist;
      }
    }

    rawState.resolving = false;
    let others = [];
    if (rawState.title && rawState.artist) {
      const key = `${rawState.title}-${rawState.artist}`;
      // 走 cachedResolution 而不是直接 get:上次查詢失敗且已過冷卻時,要當成沒查過再試一次
      const resolved = cachedResolution(key);
      if (!resolved) {
         // 瀏覽器來源的時長是影片長度 (含前奏/對白),拿去跟 iTunes 的曲目長度比只會誤判,傳 null
         getResolvedMetadata(rawState.title, rawState.artist,
           isMusicAppSource(rawState.source) ? rawState.duration : null,
           { viaSpotify: /spotify/i.test(rawState.source || '') });
         rawState.resolving = true;
      } else if (resolved.pending) {
         rawState.resolving = true;
      } else {
         rawState.original_title = rawState.title;
         rawState.original_artist = rawState.artist;
         rawState.title = resolved.title;
         rawState.artist = resolved.artist;
         others = resolved.others || [];
      }
    }
    
    // 歌手別名收斂。這裡是所有下游資料的唯一入口,在這改一次,cache 的鍵、
    // listening_history 的寫入、Python 端的讀音提示就全部只認正規名 —— 同一首歌
    // 不會因為 Spotify 給「魚韻」、YouTube 給「サカナクション」而分裂成兩筆。
    if (rawState.artist) {
      const canon = canonicalArtist(rawState.artist);
      if (canon !== rawState.artist) {
        if (!rawState.original_artist) rawState.original_artist = rawState.artist;
        rawState.artist = canon;
      }
    }

    // 多位歌手的完整寫法,**只給畫面用**:媒體 API 只給第一位,而 artist 是每張表的鍵,改了舊資料全對不上。
    // 只有一位時是空字串 (合併是淺層的,不送會留著上一首的)
    const allArtists = others.length ? [rawState.artist, ...others.map(canonicalArtist)] : [];
    rawState.artist_names = allArtists.join(', ');
    if (allArtists.length) explore.rememberArtists(rawState.title, allArtists);   // 探索頁與歌庫:每位歌手底下都列得到這首

    // 沒有播放來源時,上一首的 iTunes 原名也要跟著清掉 (合併是淺層的,不清就會留著)
    if (!rawState.title) {
      rawState.original_title = '';
      rawState.original_artist = '';
    }

    const state = rawState;
    const prev = currentMediaState;
    currentMediaState = { ...currentMediaState, ...state };
    
    broadcastMediaState();

    if (state.is_playing && state.title && state.artist) {
      const songId = `${state.title}-${state.artist}`;
      
      // 單曲循環:同一首從最後 5 秒跳回開頭 5 秒內,算重新播一次。從中段拖回開頭不算
      const looped = songId === lastPlayedSongId && prev.duration > 35
        && prev.position > prev.duration - 5 && state.position < 5;
      // 觸發時才讀目前狀態:換歌第一刻的專輯與長度常常還是上一首的
      const log = () => global.logListen(
        `${currentMediaState.title}-${currentMediaState.artist}` === songId ? currentMediaState : state);

      // 換新歌
      if (songId !== lastPlayedSongId || looped) {
        lastPlayedSongId = songId;
        if (!state.resolving) console.log(`♪ 播放：${state.artist} - ${state.title}`);
        songLogged = false;
        accumulatedMs = 0;
        lastResumeTime = Date.now();
        if (playTimer) clearTimeout(playTimer);
        
        playTimer = setTimeout(log, LISTEN_MS);
      }
      // 同一首歌暫停後又繼續播放
      else if (!songLogged && !playTimer) {
        lastResumeTime = Date.now();
        const remainingMs = Math.max(0, LISTEN_MS - accumulatedMs);
        playTimer = setTimeout(log, remainingMs);
      }
    } else if (!state.is_playing) {
      // 暫停時取消計時，並累加已播放時間
      if (playTimer) {
        clearTimeout(playTimer);
        playTimer = null;
        if (!songLogged && lastResumeTime > 0) {
          accumulatedMs += (Date.now() - lastResumeTime);
        }
      }
      if (!state.title) {
        lastPlayedSongId = '';
        songLogged = false;
        accumulatedMs = 0;
      }
    }
  } catch (e) {
    console.error('處理播放狀態失敗：', e);
  }
};

/**
 * 啟動 Python 媒體監聽橋接器
 * 將 media_monitor.py 作為子進程啟動，並攔截其 stdout 輸出。
 */
function startMediaMonitor() {
  if (os.platform() !== 'win32') {
    console.log('雲端模式（非 Windows）：不啟動播放監控');
    return;
  }

  console.log('啟動播放監控');
  const monitorProcess = spawnPy(['monitor']);
  global.monitorProcess = monitorProcess; // Electron 殼結束時需要收掉這個子進程
  
  let stdoutBuffer = '';

  monitorProcess.stdout.on('data', (data) => {
    stdoutBuffer += data.toString('utf-8');
    const lines = stdoutBuffer.split('\n');
    stdoutBuffer = lines.pop(); // Keep the last incomplete part in the buffer
    
    for (const line of lines) {
      if (line.trim()) {
        try {
          const rawState = JSON.parse(line.trim());
          global.handleMediaUpdate(rawState);
        } catch (e) {
          // ignore JSON parsing errors
        }
      }
    }
  });
  
  monitorProcess.stderr.on('data', (data) => {
    console.error('播放監控錯誤：', data.toString('utf-8'));
  });
  
  monitorProcess.on('close', (code) => {
    if (global.isShuttingDown) return; // App 正在結束,不要重生
    console.log(`播放監控結束（代碼 ${code}），3 秒後重啟`);
    setTimeout(startMediaMonitor, 3000);
  });
}

startMediaMonitor();

const spotify = require('./lib/spotify').createSpotify({
  dataDir: DATA_DIR,
  broadcast: (msg) => global.broadcast && global.broadcast(msg),
});

// 每次換頁都是整頁重載,播放列若等前端輪詢才填值就會閃一下 (--、0:00、預設封面)。
// 直接把目前播放狀態渲染進 HTML,畫面一出來就是對的。
app.use((req, res, next) => {
  const m = currentMediaState || {};
  res.locals.media = {
    title: m.title || '',
    artist: m.artist || '',
    position: m.position || 0,
    duration: m.duration || 0,
    is_playing: !!m.is_playing,
    // 封面**不內嵌**,只渲染成一個網址 —— base64 封面實測 175 KB,佔整份 currentMediaState 的
    // 99.8%,內嵌等於每換一次頁就重傳一次 (而且 base64 的 PNG 幾乎壓不掉,gzip 也救不了)。
    // 換成 /api/current-media/cover 之後瀏覽器會拿 ETag revalidate,同一首歌重載只回 304。
    hasCover: !!m.thumbnail,
    shuffle: !!m.shuffle,
    repeat: m.repeat || 0,
    // 播放列點歌名/歌手跳 Spotify 搜尋用 (common.js):要知道來源是不是 Spotify,以及 Spotify 自己給的原名
    album: m.album || '',
    source: m.source || '',
    original_title: m.original_title || '',
    original_artist: m.original_artist || ''
  };
  // 側欄要靠 track_history 決定顯不顯示統計/排行榜,等前端問完 API 才隱藏會閃一下
  res.locals.settings = readSettings();
  // 備選歌詞按鈕的狀態也一起渲染,否則會先畫成未搜尋、等前端問完 server 才變綠 (閃一下)
  const job = optionJobs.get(jobKey(m.artist, m.title));
  res.locals.optState = {
    status: job ? job.status : 'idle',
    count: job && job.status === 'done' ? job.options.length : 0
  };
  next();
});

// Pages
app.get('/', (req, res) => {
  res.render('index', { activePage: 'home' });
});

app.get('/stats', (req, res) => {
  res.render('stats', { activePage: 'stats' });
});

app.get('/leaderboard', (req, res) => {
  res.redirect('/stats#leaderboard');   // 排行榜併進統計頁的第二個分頁
});

app.get('/editor', (req, res) => {
  res.render('editor', { activePage: 'editor' });
});

app.get('/game', (req, res) => {
  res.render('game', { activePage: 'game' });
});

app.get('/library', (req, res) => {
  res.render('library', { activePage: 'library' });
});

app.get('/explore', (req, res) => {
  res.render('explore', { activePage: 'explore' });
});

// 靈動島視窗的內容 (由 Electron 主進程的 island.js 載入,見該檔說明)
app.get('/island', (req, res) => {
  res.render('island');
});

// REST APIs
// 1. 取得目前音樂的狀態 (供前端初次載入時同步)
app.get('/api/current-media', (req, res) => {
  res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
  res.setHeader('Pragma', 'no-cache');
  res.setHeader('Expires', '0');
  res.json(currentMediaState);
});

// 目前這首歌的封面 (SSR 用,見 res.locals.media 的說明)。express 會自己依內容算 ETag,
// no-cache = 「可以快取但每次要 revalidate」,所以換頁重載同一首歌只會拿到 304。
app.get('/api/current-media/cover', (req, res) => {
  const b64 = currentMediaState && currentMediaState.thumbnail;
  if (!b64) return res.redirect('/img/cover-placeholder.svg');
  res.setHeader('Cache-Control', 'no-cache');
  res.type('jpeg').send(Buffer.from(b64, 'base64'));
});

const SETTINGS_FILE = path.join(DATA_DIR, 'settings.json');

// 讀不到 / 壞掉一律當空物件,呼叫端自己給預設值
// 靈動島視窗 (Electron 主進程,見 island.js) 也要讀設定,掛上 global 共用同一份實作
global.readSettings = readSettings;
function readSettings() {
  try {
    if (fs.existsSync(SETTINGS_FILE)) return JSON.parse(fs.readFileSync(SETTINGS_FILE, 'utf8'));
  } catch (e) {}
  return {};
}

// 同源守門要用的行動版來源。**初始化只能寫在這裡** —— SETTINGS_FILE 是上面那個 const,
// 在檔案上半部 (守門那段) 呼叫 readSettings() 會撞到 TDZ。
mobileOrigin = normOrigin(readSettings().mobile_origin);

// 登入 Spotify 之後的功能 (搜尋/佇列/音樂庫)。token 存 DATA_DIR/spotify.json,理由見 spotify.js 開頭。
// 物件在上面 SSR 那段 middleware 之前就建好了 (側欄要知道登入了沒)
spotify.register(app);

// 探索頁 (AI 歌詞解析 + Wikipedia 資料 + 聆聽回顧)。AI 設定 (含 key) 存 DATA_DIR/secrets.json,不進備份、GET 永不回傳 key
let safeStorage = null;
try { safeStorage = require('electron').safeStorage || null; } catch (e) {}
const secrets = require('./lib/secrets').createSecrets({ dataDir: DATA_DIR, safeStorage });
const AI = require('./lib/ai');
const ai = AI.createAi({ getConfig: secrets.getAiConfig, getSearchConfig: () => secrets.getConfigFor('gemini') });
const explore = require('./lib/explore').createExplore({
  db,
  ai,
  // 探索頁是桌面自己看的,片假名注音跟設定走 (行動版 /api/lyrics 另吃自己的 kata 參數)
  // 只讀快取:快取沒有就當沒歌詞,不在這裡跑外部搜尋 —— 那要 30 幾秒,而且「找不到」不會被記住,
  // 每次打開沒歌詞的歌都要重等一次。正在播的歌由前端另外走 /api/lyrics/fetch (歌詞頁同一條) 去抓
  getLyrics: (title, artist) => getLyricsStateless(title, artist, { kata: readSettings().katakana_ruby === true, cacheOnly: true }),
  runWiki: (kind, artist, title) => spawnPyJson(['wiki'], {
    stdin: JSON.stringify({ kind, artist, title }),
    timeoutMs: 90000,   // 爬蟲最壞 ~60 秒 (多次請求 × 10 秒逾時);逾時回 null = 暫時失敗,不寫快取
    onJson: (j) => (j && typeof j === 'object' ? j : null),
  }),
  runArticles: (urls, artist, title) => spawnPyJson(['articles'], {
    stdin: JSON.stringify({ urls, artist, title }),
    timeoutMs: 120000,  // 最多 12 個網址 × 12 秒逾時;逾時回 null = 這次沒結果,不寫快取
    onJson: (j) => (j && typeof j === 'object' ? j : null),
  }),
  hasKey: () => ai.ready(),
  isLocal: () => /^https?:\/\/(localhost|127\.|\[::1\])/i.test(secrets.getAiConfig().baseUrl || ''),   // Ollama 這類本機模型讀不完整份歌庫,頁面要提醒
  // 分析過的歌改用 AI 譯文 (applyTranslations),不是正在播的歌 rebroadcastLyrics 自己會早退
  onAnalyzed: (artist, title) => rebroadcastLyrics(artist, title),
});
explore.init();
explore.register(app);

// AI 服務商設定。key 綁 Base URL (secrets.js),GET 永不回傳 key;錯誤一律不帶 e.message
const aiFail = (res, e) => (e instanceof AI.AiError
  ? res.status(400).json({ error: e.code, message: e.message })
  : res.status(500).json({ error: 'failed', message: AI.MESSAGES.failed }));
app.get('/api/ai-config', (req, res) => res.json({
  ...secrets.status(),
  providers: Object.entries(AI.PROVIDERS).map(([id, p]) => ({ id, label: p.label, baseUrl: p.baseUrl, model: p.model, needsKey: p.needsKey, keyLink: p.keyLink })),
}));
app.post('/api/ai-config', (req, res) => {
  try {
    const b = req.body || {}, cfg = {};
    for (const k of ['provider', 'baseUrl', 'model', 'key']) if (typeof b[k] === 'string') cfg[k] = k === 'key' ? b[k].trim() : b[k];
    secrets.setAiConfig(cfg);
    res.json(secrets.status());
  } catch (e) { aiFail(res, e); }
});
app.get('/api/ai-models', async (req, res) => {
  try {
    const p = typeof req.query.provider === 'string' ? req.query.provider : '';
    res.json({ models: await ai.listModels(p && p !== secrets.getAiConfig().provider ? secrets.getConfigFor(p) : undefined) });
  } catch (e) { aiFail(res, e); }
});
app.post('/api/ai-test', async (req, res) => {
  try {
    await ai.generateJson('回傳 {"ok": true}', { type: 'OBJECT', properties: { ok: { type: 'BOOLEAN' } }, required: ['ok'] });
    res.json({ ok: true, model: ai.model() });
  } catch (e) { aiFail(res, e); }
});

app.get('/api/settings', (req, res) => {
  res.json({ island_lines: 2, ...readSettings() });
});

// 先寫暫存檔再改名:直接覆寫的話,寫到一半當機就留下半份 JSON,media_monitor 也可能讀到半份。
// Windows 上別的程式 (python、防毒) 正開著目標檔時改名會失敗,等一下再試,還是不行才直接寫
function writeSettings(obj) {
  const text = JSON.stringify(obj, null, 4);
  const tmp = SETTINGS_FILE + '.tmp';
  fs.writeFileSync(tmp, text, 'utf8');
  for (let i = 0; i < 5; i++) {
    try { return fs.renameSync(tmp, SETTINGS_FILE); } catch (e) {
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 20);
    }
  }
  fs.writeFileSync(SETTINGS_FILE, text, 'utf8');
  try { fs.unlinkSync(tmp); } catch (e) {}
}

// 設定的唯一寫入點:網頁走 POST /api/settings,靈動島視窗 (Electron 主進程) 直接呼叫
// global.updateSettings。兩邊共用才會一起發 settings_updated,島跟網頁不會各存各的。
global.updateSettings = function (patch) {
  let currentSettings = {};
  if (fs.existsSync(SETTINGS_FILE)) {
    const text = fs.readFileSync(SETTINGS_FILE, 'utf8');   // 讀不到就讓它丟例外,不要當成空的蓋掉
    try { currentSettings = JSON.parse(text); } catch (e) {
      // 壞檔留著 (裡面可能還救得回東西),從空的開始 —— 不這樣做的話之後每一次存檔都會失敗
      console.error('settings.json 壞了,改名成 settings.json.bad 重新開始:', e.message);
      fs.copyFileSync(SETTINGS_FILE, SETTINGS_FILE + '.bad');
    }
  }
  const newSettings = { ...currentSettings, ...patch };
  writeSettings(newSettings);
  // 改了立刻生效,不必重開 server (守門是每個請求現查這個變數)
  if ('mobile_origin' in patch) mobileOrigin = normOrigin(newSettings.mobile_origin);
  if (global.broadcast) {
    global.broadcast({ type: 'settings_updated', settings: newSettings });
  }
  // 這幾個都是「產出內容」而非純樣式,改了要重新推播,不然要等換歌才看得到。
  // 片假名 ruby 在注音時就決定;譯文在注音之後才併進去;島的第二行來源決定要不要帶譯文。
  const REBROADCAST_KEYS = ['katakana_ruby', 'show_translation', 'show_romaji', 'island_line2'];
  if (REBROADCAST_KEYS.some((k) => k in patch) && currentMediaState.title) {
    rebroadcastLyrics(currentMediaState.artist, currentMediaState.title);
  }
  return newSettings;
};

app.post('/api/settings', (req, res) => {
  try {
    res.json({ success: true, settings: global.updateSettings(req.body) });
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});


// 檢查 GitHub Releases 是否有新版:GitHub API 對匿名請求限 60 次/小時/IP,
// 每頁載入都打會很容易超,所以結果快取 1 小時。
// ponytail: 版本比較是單純字串不等於 (不是 semver),假設版號只會手動往上調;
// 開發環境本機版號領先 tag 時會誤報有更新,無傷大雅。
const APP_VERSION = require('./package.json').version;
const GITHUB_REPO = 'bensionfang/Kanaric';
let updateCheckCache = null;

// 側欄頁尾的版號/署名要用,掛 locals 讓每個 res.render 都拿得到,不用逐條 route 傳
app.locals.appVersion = APP_VERSION;
app.locals.githubRepo = GITHUB_REPO;

app.get('/api/update-check', async (req, res) => {
  try {
    if (!updateCheckCache || Date.now() - updateCheckCache.checkedAt > 3600_000) {
      const r = await fetch(`https://api.github.com/repos/${GITHUB_REPO}/releases/latest`, {
        headers: { Accept: 'application/vnd.github+json' },
        signal: AbortSignal.timeout(6000)
      });
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      const data = await r.json();
      updateCheckCache = {
        checkedAt: Date.now(),
        latest: (data.tag_name || '').replace(/^v/, ''),
        url: data.html_url
      };
    }
    res.json({
      current: APP_VERSION,
      latest: updateCheckCache.latest,
      url: updateCheckCache.url,
      hasUpdate: !!updateCheckCache.latest && updateCheckCache.latest !== APP_VERSION,
      // 打包版由 electron-updater 自己下載安裝,前端就不該再叫使用者去下載;
      // ready 是「已經下載完、等著裝」的版號 (不能進上面那份 1 小時快取,它隨時會變)
      autoUpdate: global.autoUpdateEnabled === true,
      ready: global.updateReadyVersion || null
    });
  } catch (e) {
    res.json({
      current: APP_VERSION, latest: null, url: null, hasUpdate: false,
      autoUpdate: global.autoUpdateEnabled === true,
      ready: global.updateReadyVersion || null
    });
  }
});

// 立刻套用已下載好的更新 (結束 app → 裝新版 → 自己重開)。純 node 模式沒有主進程,回 available:false
app.post('/api/update-install', (req, res) => {
  if (typeof global.quitAndInstallUpdate !== 'function') {
    return res.json({ success: false, available: false });
  }
  res.json({ success: true });
  setTimeout(() => global.quitAndInstallUpdate(), 300);
});

// 目前系統上有哪些媒體來源 (設定選單的「音訊來源」用)。每次打開子選單才掃一次。
app.get('/api/media-sources', async (req, res) => {
  if (os.platform() !== 'win32') return res.json({ current: 'auto', sources: [] });
  const result = await spawnPyJson(['sessions'], { timeoutMs: 5000, onJson: (j) => j });
  // 掃描失敗不能回 current:'auto' —— 指定過 app 的人會看到「自動」被選著
  if (!result) return res.status(502).json({ error: '掃描失敗' });
  res.json(result);
});

// autoMarkTitleLines 已移到 web-app/lib/title-lines.js (見檔頭 require),
// 獨立成檔是為了讓 test_title_lines.js 測得到而不必啟動 server。

// 注音一次要開一個 python 進程 (fugashi + unidic 每次重載,打包版還要解壓 exe),
// 換頁回歌詞頁就得再等一次。同一份歌詞的結果存起來,只有歌詞本身變了才重跑。
// 使用者改假名 (word_corrections) 時由 /api/furigana/correct、reset 清掉。
const furiganaCache = new Map();   // key = artist|||title -> { src, kata, out: Promise, staleAt }
const RETRY_AFTER_MS = Number(process.env.RETRY_AFTER_MS) || 10 * 60 * 1000;   // 沒連上的東西 (utaten、補翻譯) 隔多久再試
const FURIGANA_CACHE_MAX = 50;

function furiganaKey(artist, title) { return `${artist}|||${title}`; }

function invalidateFurigana(artist, title) {
  furiganaCache.delete(furiganaKey(artist, title));
}

// 這一次執行期間已經補抓過譯文的歌。**成功失敗都留著**,不只是 in-flight 去重:
// 抓失敗時 (沒網路) pytools 不會寫入負快取,鍵一刪就會變成
// 補抓 -> rebroadcast -> 還是查無資料 -> 再補抓 的無窮迴圈。
// 沒問齊的 (斷線、有來源連不上) 記 failedAt,滿 RETRY_AFTER_MS 才准再試,冷卻內照樣不重抓。
const translationJobs = new Map();

/**
 * 譯文只在抓歌詞時搭便車存下來,所以改版前就存在快取裡的歌一首都沒有。開了「顯示翻譯」
 * 卻查無資料時,背景補抓一次再推播。**不可阻塞歌詞顯示** —— 歌詞先出來,譯文晚幾秒補上。
 *
 * 負快取 (空 {}) 由 pytools 那邊寫入,所以「查過但沒翻譯」的歌不會每次播都重抓。
 */
// quiet:抓完不要 rebroadcast。行動版的 /api/lyrics 走這條 —— 那支端點刻意不廣播,
// 手機查一首歌不該去動桌面與靈動島上顯示的內容。
function ensureTranslations(artist, title, quiet) {
  const key = furiganaKey(artist, title);
  const existing = translationJobs.get(key);
  if (existing && !(existing.failedAt && Date.now() - existing.failedAt >= RETRY_AFTER_MS)) {
    if (!quiet) existing.loud = true;   // 探索頁先觸發的,桌面也在等:補到了一樣要推播
    return existing;
  }

  // 查詢字串一定要過 buildSearchQuery,不能直接拿 cache 的 key 去搜 —— 那些 key 是播放
  // app 給的寫法,歌手可能是別名 (「神不擲骰子」查無結果,「神はサイコロを振らない」有 29 筆譯文)。
  // 走 fetchCnLyricsS2 而不是自己 spawn:簡體重試那層邏輯只該有一份。歌詞本身用不到
  // (cache 裡已經有了),要的是 pytools 順手寫進 lyrics_translations 的那筆。
  const job = buildSearchQuery(title, artist)
    .then(({ trueArtist, cleanTitle }) => fetchCnLyricsS2({
      title, artist, searchTitle: cleanTitle, searchArtist: trueArtist, source: 'all'
    }))
    .then((r) => {
      if (!r || (r.failed && r.failed.length)) job.failedAt = Date.now();
      if (r && job.loud) rebroadcastLyrics(artist, title);
    })
    .catch(() => { job.failedAt = Date.now(); });
  job.loud = !quiet;
  job.finally(() => { job.done = true; });   // 行動版要分得出「還在補」與「補過了」(見 getLyricsStateless 的 pending)
  translationJobs.set(key, job);
  return job;
}

/**
 * 譯文/羅馬字要不要併進廣播。**島的第二行選了它也算要** —— 那兩行是同一份廣播內容,
 * 只看歌詞區的開關的話,島設成「本句翻譯」卻關著「顯示中文翻譯」時島上永遠是空的。
 */
function wantsExtraLine(kind) {
  const s = readSettings();
  return s[kind === 'romaji' ? 'show_romaji' : 'show_translation'] === true || s.island_line2 === kind;
}

/**
 * 注音完的 HTML 併上譯文。關閉設定時逐字原樣回傳,開啟但查無資料時觸發背景補抓。
 *
 * force:不看桌面的 `show_translation` 設定,一律併。行動版走這條 —— 雲端那台的
 * settings.json 是預設值 (全關),而且手機有自己的顯示開關,譯文要不要畫由前端決定。
 */
function applyTranslations(artist, title, html, force) {
  if (!force && !wantsExtraLine('translation')) return Promise.resolve(html);
  // 探索頁分析過的歌整首改用 AI 譯文 (只讀 song_analysis,不寫進 cache / lyrics_translations)
  return new Promise((resolve) => {
    db.get('SELECT data, lyrics_hash FROM song_analysis WHERE artist = ? AND title = ?', [artist, title], (err, row) => {
      let map = null;
      try { map = !err && row ? aiTranslationMap(JSON.parse(row.data), row.lyrics_hash, html) : null; } catch (e) {}
      resolve(map);
    });
  }).then(async (aiMap) => {
    const edits = await explore.translationEdits(artist, title);   // 使用者手改的那幾句,兩種譯文都蓋過去
    return aiMap ? mergeTranslations(html, aiMap, edits) : applyPlatformTranslations(artist, title, html, force, edits);
  });
}

function applyPlatformTranslations(artist, title, html, force, edits) {
  return new Promise((resolve) => {
    db.get('SELECT data FROM lyrics_translations WHERE artist = ? AND title = ?', [artist, title], (err, row) => {
      // 建表是非同步的,全新 DB 上這支 SELECT 可能先到 —— 有 callback 就不會炸成未捕捉例外
      if (err || !row) {
        if (!err) ensureTranslations(artist, title, force);
        return resolve(mergeTranslations(html, {}, edits));
      }
      try {
        resolve(mergeTranslations(html, JSON.parse(row.data), edits));
      } catch (e) {
        resolve(html);
      }
    });
  });
}

/**
 * 「有逐字資料,但快取裡的歌詞本體與它對不上」—— 對不上就回傳那份逐字資料 (呼叫端要拿它
 * 去驗重抓回來的新本體),對得上、沒資料、或資料是負快取就回 null。
 *
 * 比對直接餵原始 LRC 而不是注音後的 HTML:`mergeWordTimes` 本來就會 `stripRuby`,
 * 兩者算出來的字元流相同,而這裡在注音之前就要判斷 (判完可能整份本體都要換掉)。
 */
function wordTimesMismatch(artist, title, lrc) {
  return new Promise((resolve) => {
    db.get('SELECT data FROM word_times WHERE artist = ? AND title = ?', [artist, title], (err, row) => {
      if (err || !row) return resolve(null);
      try {
        const wt = JSON.parse(row.data);
        if (!wt || !wt.flow || !wt.flow.length) return resolve(null);   // 空 {} 是負快取
        lrc = normalizeLrcTime(lrc);   // 舊快取的 [mm:ss:xx] 不先統一的話,每一首都會被判成對不上
        resolve(mergeWordTimes(lrc, wt) === lrc ? wt : null);
      } catch (e) {
        resolve(null);
      }
    });
  });
}

/**
 * 注音完的 HTML 併上逐字時間 (#WORDS#)。形狀與 applyTranslations 完全一致。
 *
 * **沒有開關,有逐字就套。** 卡拉OK填色不是「多顯示一行資訊」(那才需要 show_romaji /
 * show_translation 那種開關),而是同一行歌詞的高亮方式。沒有逐字資料就整行一起亮。
 *
 * 逐字時間只有 QQ 的 QRC 有,而 `fetch()` 拿到網易的歌詞就不會再問 QQ —— 所以查無資料時
 * 走的是同一支 ensureTranslations (它是 source:'all',三家都跑、pytools 一次把讀音提示/
 * 譯文/逐字時間全寫進去)。**不要另外開一條抓取路徑。**
 */
function applyWordTimes(artist, title, html, { waitForData = false } = {}) {
  return new Promise((resolve) => {
    db.get('SELECT data FROM word_times WHERE artist = ? AND title = ?', [artist, title], (err, row) => {
      // 建表是非同步的,全新 DB 上這支 SELECT 可能先到 —— 有 callback 就不會炸成未捕捉例外
      if (err) return resolve(html);
      if (!row) {
        const job = ensureTranslations(artist, title, waitForData);
        if (waitForData) {
          return Promise.resolve(job)
            .then(() => applyWordTimes(artist, title, html, { waitForData: false }))
            .then(resolve);
        }
        // 沒有資料時維持原本的背景補抓行為,桌面播放器不必被網路延遲卡住。
        return resolve(html);
      }
      try {
        resolve(mergeWordTimes(html, JSON.parse(row.data)));
      } catch (e) {
        resolve(html);
      }
    });
  });
}

/**
 * @param {object} opts  行動版專用的兩個覆寫 (桌面一律不傳):
 *   force — 不看桌面的 show_translation / show_romaji,譯文與羅馬字一律併進來。
 *           雲端那台的 settings.json 是預設值 (全關),而手機有自己的顯示開關。
 *   kata  — 蓋掉設定裡的 katakana_ruby。這一項改到的是注音本體,沒辦法像另外兩行那樣
 *           用 CSS 藏,所以要重跑 python (手機那邊的快取鍵也跟著分開)。
 */
function injectFurigana(artist, title, lyrics, opts = {}) {
  // 時間戳統一成 `[mm:ss.xx]`。這是所有客戶端 (歌詞區/靈動島/行動版) 唯一的匯流點,
  // 改版前就寫進快取的冒號式歌詞也在這裡被救回來 —— 不必 migration。
  lyrics = normalizeLrcTime(lyrics);
  return injectFuriganaRaw(artist, title, lyrics, opts.kata)
    .then((html) => applyTranslations(artist, title, html, opts.force))
    // 羅馬字要在譯文之後 —— 兩者都插在歌詞行後面,後插的會排在前面,順序才是 歌詞/羅馬字/譯文
    .then((html) => ((opts.force || wantsExtraLine('romaji')) ? mergeRomaji(html) : html))
    // 逐字時間排最後:它不是要顯示的行,插在最貼著歌詞的位置最省事,
    // 而且 mergeTranslations / mergeRomaji 的跳過清單就不必多認一種標記
    .then((html) => applyWordTimes(artist, title, html, { waitForData: opts.waitForWordTimes === true }));
}

// 注音程式失敗時拿原始歌詞頂上 —— 那份是外部字串、沒經過 python 的 html.escape,
// 而三個客戶端都是 innerHTML 畫的,原樣送出去就是 XSS (打包版 exe 一崩就踩到)。
// 時間戳與 #TITLE# 這類標記都是 ASCII 沒有特殊字元,整份逃逸不影響解析。
function escapeLyrics(s) {
  return String(s || '').replace(/[&<>"']/g, (c) => (
    { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#x27;' }[c]));
}

// 譯文刻意不進 furiganaCache:切換「顯示翻譯」就不必重跑 python,快取也不用多一個比對維度
//
// 存的是 Promise,所以正在跑的也共用:換歌時首頁與靈動島各打一次,只開一支 python。
// 使用者改了假名就把那格刪掉,下一次一定是新的一支 —— 舊的那支晚回來也寫不回快取。
function injectFuriganaRaw(artist, title, lyrics, kataOverride) {
  const key = furiganaKey(artist, title);
  // 產出會隨「片假名標平假名」設定不同,所以旗標要一起比對,否則切換設定後會拿到舊 HTML
  const kata = kataOverride === undefined ? readSettings().katakana_ruby === true : !!kataOverride;
  const hit = furiganaCache.get(key);
  if (hit && hit.src === lyrics && hit.kata === kata && !(hit.staleAt < Date.now())) return hit.out;

  const entry = { src: lyrics, kata };
  // 逾時 30 秒:utaten 沒回應時最壞要等一分多鐘,寧可先給沒有注音的歌詞
  entry.out = spawnPyJson(['furigana'], {
    stdin: JSON.stringify({ artist, title, lyrics, katakana_ruby: kata }),
    onJson: (j) => (j.success && j.lyrics ? j : console.error('注音失敗：', j.error)),
  }).then((j) => {
    if (!j) {   // 逾時、程式掛掉:不留在快取,下次再試
      console.error(`注音沒有結果,先顯示沒有注音的歌詞：${artist} - ${title}`);
      if (furiganaCache.get(key) === entry) furiganaCache.delete(key);
      return escapeLyrics(lyrics);
    }
    // 沒連上 utaten 的那份只有字典讀音,先用著、過 10 分鐘再重做 (每次都重做的話,網站掛掉時每次換頁都要等逾時)
    if (j.hintsFailed) entry.staleAt = Date.now() + RETRY_AFTER_MS;
    return j.lyrics;
  });
  furiganaCache.delete(key);   // 重排到最後,丟最舊的才丟得對
  if (furiganaCache.size >= FURIGANA_CACHE_MAX) furiganaCache.delete(furiganaCache.keys().next().value);
  furiganaCache.set(key, entry);
  return entry.out;
}

// 正在播的這首歌的長度 (秒)。搜尋結果撞名/翻唱時拿來當佐證,只有查詢的就是當前曲目才算數。
// **瀏覽器來源不給時長**:YouTube 的 MV 含前奏/對白/outro,普遍比音源長,而 cn_music._pick_song
// 在歌手對不上時要求 ±3 秒才收 —— 拿影片長度當證據只會把正確的歌退貨。代價是失去擋 QQ 147 秒
// preview 的防護,但那道防護對 YouTube 本來就常誤判。
function currentDuration(title, artist) {
  const s = currentMediaState;
  if (!isCurrentSong(title, artist) || !s.duration) return null;
  if (!isMusicAppSource(s.source)) return null;
  return s.duration;
}

// 正在播這首歌的來源 app id;只有查詢的就是當前曲目才算數 (比照 currentDuration)
function currentSource(title, artist) {
  const s = currentMediaState;
  if (!s || !s.source) return null;
  if (s.title !== title || s.artist !== artist) return null;
  return s.source;
}

// 統一算出查詢用字串。優先序:明確 searchTitle/searchArtist 參數 > 存的 per-song 覆蓋 >
// 非音樂 app 去噪 > (最後一律) feat/Live/Remastered 剝除 + 歌手別名。
async function buildSearchQuery(title, artist, searchTitle, searchArtist) {
  const explicit = !!(searchTitle || searchArtist);
  let qTitle = searchTitle || title;
  let qArtist = searchArtist || artist;

  if (!explicit) {
    const ov = await new Promise((resolve) => {
      db.get('SELECT search_title, search_artist FROM search_overrides WHERE raw_title=? AND raw_artist=?',
        [title, artist], (e, row) => resolve(row));
    });
    if (ov) {
      if (ov.search_title) qTitle = ov.search_title;
      if (ov.search_artist) qArtist = ov.search_artist;
    } else if (!isMusicAppSource(currentSource(title, artist))) {
      const c = cleanBrowserQuery(qTitle, qArtist);
      qTitle = c.title; qArtist = c.artist;
    }
  }

  // handleMediaUpdate 已經收斂過播放中那首的歌手名,這裡是為了手動指定的
  // searchArtist 與非播放路徑 (歌詞選單) 再套一次
  const trueArtist = canonicalArtist(qArtist);

  const cleanTitle = searchTitleOf(qTitle);
  // explicit 一路傳出去是為了擋「搭便車的快取寫入」—— 見 searchOptions 的 stash 註解
  return { qTitle, qArtist, trueArtist, cleanTitle, explicit };
}

// 網易雲 / 酷狗:歌詞與日文讀音提示在同一次請求裡拿到,提示由 Python 端直接寫進 DB
// python 端被外部網路卡住時 (syncedlyrics 的來源很常這樣),'close' 永遠不會來,
// 這個 Promise 就永遠不 resolve。給每個子進程一個上限,超時就砍掉當作沒找到。
const PY_TIMEOUT_MS = 30000;

function spawnPyJson(args, { stdin = null, timeoutMs = PY_TIMEOUT_MS, onJson }) {
  return new Promise((resolve) => {
    const pyProcess = spawnPy(args);
    let done = false;
    const finish = (value) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      resolve(value);
    };
    const timer = setTimeout(() => {
      try { pyProcess.kill(); } catch (e) {}
      console.warn(`pytools ${args[0]} 逾時 (${timeoutMs}ms),已中止`);
      finish(null);
    }, timeoutMs);

    if (stdin !== null) {
      pyProcess.stdin.write(stdin);
      pyProcess.stdin.end();
    }

    let output = '';
    let errOutput = '';
    pyProcess.stdout.on('data', (data) => { output += data; });
    pyProcess.stderr.on('data', (data) => { errOutput += data; });
    pyProcess.on('error', () => finish(null));
    pyProcess.on('close', () => {
      // 某一家連不上只會寫在 stderr,不印的話「為什麼找不到」無從查起
      if (errOutput.trim()) console.warn(`pytools ${args[0]}:`, errOutput.trim().slice(0, 300));
      try {
        finish(onJson(JSON.parse(output)));
      } catch (e) {
        finish(null);
      }
    });
  });
}

// 回 null = 沒問到 (逾時、程式掛掉)。問到了:'all' 回陣列,單一來源回物件 (都沒有時沒有 lyrics)。
// 兩者都帶 failed (連不上的來源)。
function fetchCnLyrics({ title, artist, searchTitle, searchArtist, source = 'auto', stash = true, titleOnly = false, duration = currentDuration(title, artist) }) {
  return spawnPyJson(['cnlyrics'], {
    stdin: JSON.stringify({ title, artist, searchTitle, searchArtist, source, duration, stash, titleOnly }),
    onJson: (parsed) => {
      if (source === 'all') return parsed.success ? Object.assign(parsed.results || [], { failed: parsed.failed }) : null;
      if (!parsed.success && !parsed.failed) return null;   // 程式內部出錯,不是「都沒有」
      return { lyrics: parsed.lyrics || '', source: parsed.source, word: !!parsed.word, weak: !!parsed.weak, failed: parsed.failed, none: parsed.none || [] };
    }
  });
}

// 中國三家的搜尋結果標題是簡體,繁體歌名 (告白氣球) 過不了 cn_music._title_matches 的比對,
// 整首歌就 MISS。但**不能一律轉簡體**:純漢字的日文歌名 (新宝島 -> 新宝岛) 轉了反而查不到。
// 所以原名先查,全 MISS 且轉換後真的不一樣時才用簡體重試一次 —— 只在既有的失敗路徑上多一次請求。
async function fetchCnLyricsS2(q) {
  const first = await fetchCnLyrics(q);
  if (first && (Array.isArray(first) ? first.length : first.lyrics)) return first;

  const sTitle = toSimplified(q.searchTitle);
  const sArtist = toSimplified(q.searchArtist);
  if (sTitle === q.searchTitle && sArtist === q.searchArtist) return first;
  return fetchCnLyrics({ ...q, searchTitle: sTitle, searchArtist: sArtist });
}

function fetchFallback(title, artist, fetchAll = false, { duration = null } = {}) {
  const args = ['fallback', title, artist];
  if (fetchAll) args.push('--all');
  if (duration) args.push(`--duration=${duration}`);
  return spawnPyJson(args, {
    onJson: (parsed) => {
      if (fetchAll) return parsed.success ? Object.assign(parsed.results || [], { failed: parsed.failed }) : null;
      return parsed.success && parsed.lyrics ? { lyrics: parsed.lyrics, source: parsed.source || 'Fallback' } : null;
    }
  });
}

// 正在播這首歌的話,重新產出歌詞並推播。改過假名的呼叫端要先 invalidateFurigana;
// 其餘 (切翻譯、補到譯文) 注音沒變,直接用快取,不必重跑 python。
// extra 併進廣播:refreshed = 背景換了一份歌詞 (不是使用者自己改的),首頁在循環或改假名時會略過它
let rebroadcastSeq = 0;   // 連改兩次時,先跑的那次晚回來就不推播,不然畫面會跳回舊讀音
function rebroadcastLyrics(artist, title, extra = {}) {
  if (!isCurrentSong(title, artist)) return;
  const seq = ++rebroadcastSeq;
  db.get('SELECT lyrics FROM cache WHERE title = ? AND artist = ?', [title, artist], async (err, row) => {
    if (!err && row && row.lyrics) {
      row.lyrics = toTraditional(row.lyrics);
      const injected = await injectFurigana(artist, title, row.lyrics);
      if (global.broadcast && seq === rebroadcastSeq) {
        global.broadcast({ type: 'lyrics_updated', title, artist, lyrics: injected, ...extra });
      }
    }
  });
}

// 1.4 Update Furigana Correction
app.post('/api/furigana/correct', (req, res) => {
  const { artist, title, orig, hira } = req.body;
  if (!artist || !title || !orig) return res.status(400).json({ error: 'Missing parameters' });

  // 前端多半已經轉好了,這裡再轉一次是給直接打 API 的 (純函式,重複轉不會變)
  const finalHira = hira ? romajiToHiragana(String(hira), true) : '';
  db.run(
    'INSERT OR REPLACE INTO word_corrections (artist, title, word, hira) VALUES (?, ?, ?, ?)',
    [artist, title, orig, finalHira],
    (err) => {
      if (err) return res.status(500).json({ error: err.message });
      res.json({ success: true, hira: finalHira });
      invalidateFurigana(artist, title);
      rebroadcastLyrics(artist, title);
    }
  );
});

// 1.5 Reset Furigana Correction — 刪掉自訂讀音,回到自動判讀的結果
app.post('/api/furigana/reset', (req, res) => {
  const { artist, title, orig } = req.body;
  if (!artist || !title || !orig) return res.status(400).json({ error: 'Missing parameters' });

  db.run(
    'DELETE FROM word_corrections WHERE artist = ? AND title = ? AND word = ?',
    [artist, title, orig],
    function (err) {
      if (err) return res.status(500).json({ error: err.message });
      res.json({ success: true, removed: this.changes });
      invalidateFurigana(artist, title);
      rebroadcastLyrics(artist, title);
    }
  );
});

// 2. Fetch lyrics (checks DB, if missing fetches from lrclib)

app.get('/api/lyrics/offset', (req, res) => {
  const { title, artist } = req.query;
  if (!title || !artist) return res.status(400).json({ error: 'Missing parameters' });
  db.get('SELECT offset FROM sync_offsets WHERE title = ? AND artist = ?', [title, artist], (err, row) => {
    if (err) return res.status(500).json({ error: err.message });
    res.json({ offset: row ? row.offset : 0.0 });
  });
});

app.post('/api/lyrics/offset', (req, res) => {
  const { title, artist, offset } = req.body;
  if (!title || !artist || typeof offset !== 'number') {
    return res.status(400).json({ error: 'Missing parameters' });
  }
  db.run('INSERT OR REPLACE INTO sync_offsets (artist, title, offset) VALUES (?, ?, ?)', [artist, title, offset], (err) => {
    if (err) return res.status(500).json({ error: err.message });

    if (global.broadcast) {
      global.broadcast({ type: 'sync_offset_updated', title, artist, offset });
    }
    
    res.json({ success: true, offset });
  });
});

// wait 是要知道成敗、或要排隊 (猜歌:前一個做完才送下一個) 的才帶;靈動島照舊送出就回,不多等 python 啟動的時間
function mediaCommand(args, wait, res) {
  const py = spawnPy(args);
  if (!wait) return res.json({ success: true });
  let done = false;
  const reply = (ok) => {
    if (done) return;
    done = true;
    res.status(ok ? 200 : 502).json({ success: ok });
  };
  py.on('error', () => reply(false));
  py.on('close', (code) => reply(code === 0));
}

app.post('/api/seek', (req, res) => {
  const { position, wait } = req.body;
  if (typeof position !== 'number' || !Number.isFinite(position)) return res.status(400).json({ error: 'Invalid position' });
  mediaCommand(['seek', String(Math.max(0, position))], wait, res);
});

app.post('/api/media-control', (req, res) => {
  const { action, wait } = req.body;
  if (!['play', 'pause', 'playpause', 'next', 'prev', 'shuffle', 'repeat'].includes(action)) {
    return res.status(400).json({ error: 'Invalid action' });
  }
  mediaCommand(['media-action', action], wait, res);
});

// 使用者標記「此歌無歌詞」的整列查詢 (含 rejected_hash / last_check),沒有回 null
function getNoLyrics(artist, title) {
  return new Promise((resolve) => {
    db.get('SELECT rejected_hash, last_check FROM no_lyrics WHERE artist=? AND title=?', [artist, title],
      (e, row) => resolve(row || null));
  });
}

// 歌詞內容指紋:比對「這次搜到的跟標記時那份錯的是不是同一份」。djb2,夠分辨即可,不必密碼學強度
function hashLyric(s) {
  let h = 5381;
  for (let i = 0; i < (s || '').length; i++) h = ((h << 5) + h + s.charCodeAt(i)) | 0;
  return String(h >>> 0);
}

// 「無歌詞」認同一份歌詞用的:只看歌詞本身,來源標記與製作人員標記變了仍算同一份
const lyricHash = (l) => hashLyric(lyricsBody(l));

// 自動抓到的歌詞的唯一寫入點。**絕不蓋掉 [source:ManualEdit]** (使用者編輯過或親手選的):
// 搜尋要跑好幾秒,這段期間他可能剛存檔,查完再寫回去就把他的歌詞洗掉了 —— 所以條件寫在 SQL 裡,
// 不是寫之前先讀一次。回傳「現在 cache 裡的那份」,呼叫端拿它去顯示。
function saveAutoLyric(artist, title, lyric) {
  return new Promise((resolve, reject) => {
    db.run(`INSERT INTO cache (artist, title, lyrics) VALUES (?, ?, ?)
            ON CONFLICT(artist, title) DO UPDATE SET lyrics = excluded.lyrics
            WHERE cache.lyrics NOT LIKE '[source:ManualEdit]%'`, [artist, title, lyric], function (err) {
      if (err) return reject(err);
      notFoundAt.delete(jobKey(artist, title));
      invalidateFurigana(artist, title);
      if (this.changes) return resolve(lyric);
      db.get('SELECT lyrics FROM cache WHERE artist = ? AND title = ?', [artist, title],
        (e, row) => (e ? reject(e) : resolve(row && row.lyrics ? toTraditional(row.lyrics) : lyric)));
    });
  });
}

// 使用者親手存的歌詞:第一行標 [source:ManualEdit] (自動重抓靠它認出來不准動),原本的來源行留在後面
const markManual = (lyrics) => `[source:ManualEdit]\n${String(lyrics).replace(/^\[source:ManualEdit\]\r?\n?/gm, '')}`;

const isCurrentSong = (title, artist) => !!currentMediaState
  && currentMediaState.title === title && currentMediaState.artist === artist;

const LYRIC_HEADERS = { 'User-Agent': 'Kanaric/1.0 (https://github.com/bensionfang/Kanaric)' };

/**
 * lrclib:精確比對 (/api/get) 沒中再搜尋 (/api/search)。回 lrclib 的那筆或 null;連不上就丟例外。
 * 時長守門:lrclib 只用歌名+歌手字串比對,撞名會回別首歌,所以跟播放中時長差超過 3 秒就當撞名丟掉。
 * 瀏覽器來源沒有時長,那時搜尋結果改成要求歌名歌手完全相同。
 */
async function fetchLrclib(title, artist, ourDur) {
  const get = (path) => fetch(`https://lrclib.net/api/${path}?artist_name=${encodeURIComponent(artist)}&track_name=${encodeURIComponent(title)}`,
    { headers: LYRIC_HEADERS, signal: AbortSignal.timeout(8000) });
  const exact = await get('get');
  if (exact.ok) {
    const data = await exact.json();
    const durOff = !!(ourDur && data.duration && Math.abs(data.duration - ourDur) > 3);
    if (!durOff) return data;
    console.log('Lrclib 時長不符,判為撞名略過:', data.duration, 'vs', ourDur);
  } else if (exact.status !== 404) throw new Error(`HTTP ${exact.status}`);

  const resp = await get('search');
  if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
  const norm = (s) => String(s || '').normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');
  const t = norm(title), a = norm(artist);
  const hits = (await resp.json()).filter((d) => {
    const dt = norm(d.trackName);
    if (ourDur && d.duration) return !!dt && (dt.includes(t) || t.includes(dt)) && Math.abs(d.duration - ourDur) <= 3;
    return dt === t && norm(d.artistName) === a;
  });
  return hits.find((d) => d.syncedLyrics) || hits.find((d) => d.plainLyrics) || null;
}

// 首頁與靈動島換歌時各自打一次 /api/lyrics/fetch,同一首正在搜就共用那一次的結果
const searchInFlight = new Map();
function searchBestLyric(title, artist, searchTitle, searchArtist, opts) {
  const key = JSON.stringify([artist, title, searchTitle || '', searchArtist || '']);
  if (!searchInFlight.has(key)) {
    searchInFlight.set(key, runLyricSearch(title, artist, searchTitle, searchArtist, opts)
      .finally(() => searchInFlight.delete(key)));
  }
  return searchInFlight.get(key);
}

// 跑完整來源串接,回傳「會寫進 cache 的那份歌詞字串」(轉繁 + 標記製作人員列 + source 標籤)。
// 找不到時 lyric 是空字串,source 說明原因:'' 各站都沒有 / 'error' 沒問到 (斷網) / 'cancelled' 換歌了。
// **不寫 cache、不廣播** —— 純搜尋,給 performFetch 與無歌詞背景重查共用。
async function runLyricSearch(title, artist, searchTitle, searchArtist, { durationSec = null } = {}) {
  // 時長在開頭記一次:搜到一半換歌的話 currentDuration 就變 null,後面的來源等於沒有時長可以核對
  const duration = durationSec || currentDuration(title, artist);
  // 查的是正在播的歌,中途卻換掉了 = 沒有人要這份結果,剩下的來源不必問
  const wasCurrent = !durationSec && isCurrentSong(title, artist);
  const { qArtist, trueArtist, cleanTitle } = await buildSearchQuery(title, artist, searchTitle, searchArtist);
  const preferred = readSettings().preferred_source || 'NetEase';
  const cnQuery = { title, artist, searchTitle: cleanTitle, searchArtist: trueArtist, duration };

  // 依品質分四格,最後取第一個有東西的:帶時間軸 > 純文字 > 時長差太多的版本 > 被守門擋下來的。
  // 最後那格:每一家的候選都先過 badLyric (內嵌注音、羅馬字轉寫、佔位文字),當作沒抓到、讓後面的
  // 來源接手;但全部來源都只有這種版本時,「找不到歌詞」比一份難讀的歌詞更糟,所以留著墊底。
  let best = null, plain = null, weak = null, rejected = null;
  let lrclibDown = false, lrclibNone = false, instrumental = false;
  const take = (lyrics, source, isWeak = false) => {
    if (!lyrics) return false;
    const found = { lyrics, source };
    const reason = badLyric(lyrics, title);
    if (reason) {
      console.log(`歌詞${reason},判為不可用略過:${source} / ${title}`);
      rejected = rejected || { ...found, reason };
      if (reason === '佔位文字' && /純音樂|纯音乐/.test(lyrics)) instrumental = true;
      return false;
    }
    if (isWeak) weak = weak || found;
    else if (/\[\d{2}:\d{2}/.test(lyrics)) best = found;
    else plain = plain || found;
    return true;
  };

  // 網易/QQ/酷狗。cn_music.fetch() 自己會在「這家沒歌詞」時往下一家問,但**它不知道 badLyric 這回事**
  // (那個判斷只有 JS 這一份,不複製到 Python),所以被擋下來時要由這裡指定另一家再問一次 —— 實測
  // モザイクロール 網易是內嵌注音版、酷狗那份乾淨。成功路徑仍然只問一次。
  //
  // **QQ 排在偏好來源前面,但只有「它自己那份帶逐字」時才佔位。** 逐字時間只有 QQ 的 QRC 有,
  // 而歌詞本體多半來自網易 —— 兩份不同源就有幾行對不上,`mergeWordTimes` 是全有或全無,
  // 那首歌就整個沒有卡拉OK。本體也用 QQ 那份的話,行覆蓋率天生 100%。沒有 QRC 時它那份不佔位:
  // QQ 會把兩三個短句併成一長行,讀起來比網易差。
  const askCn = async () => {
    const pref = cnSourceOrder(preferred).length ? preferred : 'NetEase';   // 偏好不是三家之一:照預設順序補問
    const tried = new Set();
    for (const src of cnSourceOrder(pref)) {
      if (tried.has(src)) continue;
      tried.add(src);
      const r = await fetchCnLyricsS2({ ...cnQuery, source: src });
      if (!r) {                     // 逾時或程式掛掉 = 沒問到,換一家試一次就好
        if (src === 'QQMusic') continue;
        return;
      }
      if (!r.lyrics) return;        // 三家都回答了、都沒有 (cn_music 內部已經問過)
      if (r.weak) { take(r.lyrics, r.source, true); return; }   // 也是三家問完才會回來的
      r.none.forEach((s) => tried.add(s));   // 這次順路問過、確定沒有的,不必再各問一輪
      if (!acceptCnResult(src, r, pref)) continue;
      if (take(r.lyrics, r.source)) return;
      tried.add(r.source);          // 這家的版本不能用,不必再問它
    }
  };

  // 歌手寫法各平台差太多時的最後一試:只用歌名,要完全同名而且時長差 1 秒內 (cn_music._pick_song)
  const askTitleOnly = async () => {
    if (!duration || plain || weak || rejected) return;
    const r = await fetchCnLyricsS2({ ...cnQuery, source: 'NetEase', titleOnly: true });
    if (r) take(r.lyrics, r.source);
  };

  // lrclib 連不上 (被牆/離線) 會丟例外。要接住:前面已經拿到的純文字版還在,不能一起賠掉
  const askLrclib = async () => {
    try {
      const data = await fetchLrclib(cleanTitle, trueArtist, duration);
      if (data && !take(data.syncedLyrics, 'Lrclib')) take(data.plainLyrics, 'Lrclib');
      lrclibNone = !data || !(data.syncedLyrics || data.plainLyrics);
    } catch (e) {
      lrclibDown = true;
      console.warn('Lrclib 查詢失敗,略過:', e.message);
    }
  };

  // Musixmatch + iTunes 日文原名,全空時要 10 秒左右,所以排最後
  const askFallback = async () => {
    // 來源說是純音樂、lrclib 也確定沒有:本來就沒有歌詞,不必再等備援
    if (instrumental && lrclibNone && !plain && !weak) return;
    const r = await fetchFallback(cleanTitle, qArtist, false, { duration });
    if (r) take(r.lyrics, r.source);
  };

  const steps = cnSourceOrder(preferred).length ? [askCn, askLrclib, askTitleOnly, askFallback]
    : preferred === 'Musixmatch' ? [askFallback, askLrclib, askCn, askTitleOnly]
      : [askLrclib, askCn, askTitleOnly, askFallback];
  for (const step of steps) {
    if (best) break;
    if (wasCurrent && !isCurrentSong(title, artist)) return { lyric: '', source: 'cancelled' };
    await step();
  }

  const found = best || plain || weak || rejected;
  if (!found) return { lyric: '', source: lrclibDown ? 'error' : '' };
  if (found === rejected) console.log(`只找得到${rejected.reason}的版本,照用:${rejected.source} / ${title}`);
  return {
    lyric: autoMarkTitleLines(toTraditional(`[source:${found.source}]\n${found.lyrics}`), title),
    source: found.source,
  };
}

// 各站都沒有的歌,10 分鐘內不再搜一次 (換頁、重整、島都會再問同一首)。只記「真的沒有」:
// 斷網與換歌取消的不算。使用者按重新載入 (retry=1) 會跳過;改了關鍵字或歌手別名就作廢。
// 不寫 DB —— 冷門歌之後可能被收錄。
const NOT_FOUND_MS = 10 * 60 * 1000;
const notFoundAt = new Map();
function rememberNotFound(artist, title) {
  notFoundAt.set(jobKey(artist, title), Date.now());
  while (notFoundAt.size > 200) notFoundAt.delete(notFoundAt.keys().next().value);
}

/**
 * 快取裡那份有問題 (見 /api/lyrics/fetch):背景重抓,真的比較好才換上並推播。
 * 換本體是有代價的 (斷句會變),所以新的那份要真的解決問題:壞歌詞那條看它不壞,逐字那條看它
 * 真的併得進去 —— 不驗的話會為了一份同樣對不上的本體白換一次。
 */
async function refreshCachedLyric(artist, title, { reason, wt }) {
  const key = jobKey(artist, title);
  inlineRetried.add(key);
  console.log(`快取裡的歌詞${reason ? `是${reason}` : '與逐字時間對不上'},背景重抓一次看有沒有更好的:`, artist, title);
  try {
    const { lyric, source } = await searchBestLyric(title, artist);
    if (source === 'cancelled' || source === 'error') return inlineRetried.delete(key);   // 換歌或斷線,沒查完,下次播再查
    if (!lyric || badLyric(lyric, title) || (!reason && mergeWordTimes(lyric, wt) === lyric)) return;
    if (await saveAutoLyric(artist, title, lyric) === lyric) rebroadcastLyrics(artist, title, { refreshed: true });
  } catch (e) {
    console.warn('背景重抓歌詞失敗:', e.message);
  }
}

// 快取裡是內嵌注音、已經重抓過一次的歌 (見 /api/lyrics/fetch);重開 app 會再試一次,那是刻意的:
// 來源網站之後補上乾淨版本的話,重開就換得到。
const inlineRetried = new Set();
// 無歌詞背景重查:搜到「跟標記時那份不同」的非空結果 = 真的被收錄了 → 解除標記、寫快取、廣播套用。
const NOLYRICS_RECHECK_MS = Number(process.env.NOLYRICS_RECHECK_MS) || 7 * 24 * 3600 * 1000;
const recheckInFlight = new Set();   // 避免同一首同時被多次播放觸發重複搜尋
async function recheckNoLyrics(artist, title, rejectedHash) {
  const key = `${artist}|||${title}`;
  if (recheckInFlight.has(key)) return;
  recheckInFlight.add(key);
  try {
    const { lyric, source } = await searchBestLyric(title, artist);
    // 查完才記時間:先記的話,換歌取消或斷線也會用掉這一次,要再等 7 天
    if (source !== 'cancelled' && source !== 'error') {
      db.run('UPDATE no_lyrics SET last_check=? WHERE artist=? AND title=?', [Date.now(), artist, title], () => {});
    }
    // 後半是舊紀錄:以前指紋連來源與 #TITLE# 標記都算進去
    if (lyric && lyricHash(lyric) !== rejectedHash && hashLyric(lyric) !== rejectedHash) {
      // 出現不同結果:自動解除標記 + 寫快取 + 廣播(前端會即時換上)
      await new Promise((r) => db.run('DELETE FROM no_lyrics WHERE artist=? AND title=?', [artist, title], r));
      const injected = await injectFurigana(artist, title, await saveAutoLyric(artist, title, lyric));
      // 寫回 cache + 廣播:靈動島 (有 WebSocket) 即時換上;網頁下次播放/重載時自然帶出。
      if (global.broadcast) global.broadcast({ type: 'lyrics_updated', title, artist, lyrics: injected });
      console.log('無歌詞重查:找到新歌詞,已自動套用', artist, '-', title, `(${source})`);
    }
  } catch (e) {
    console.warn('無歌詞重查失敗:', e.message);
  } finally {
    recheckInFlight.delete(key);
  }
}

app.get('/api/lyrics/fetch', async (req, res) => {
  const { title, artist, force, retry, searchTitle, searchArtist } = req.query;
  if (!title || !artist) return res.status(400).json({ error: 'Title and artist are required' });

  // 標記為無歌詞的:直接回空,不搜尋也不寫快取 (force 重載也照擋)。
  // 但每隔 NOLYRICS_RECHECK_MS 背景重查一次:真的被收錄了 (搜到不同結果) 就自動解除並套用。
  // 手動的備選歌詞搜尋 (/api/lyrics/options) 不受此擋,使用者仍可主動去找。
  const nl = await getNoLyrics(artist, title);
  if (nl) {
    if (Date.now() - (nl.last_check || 0) > NOLYRICS_RECHECK_MS) {
      recheckNoLyrics(artist, title, nl.rejected_hash);   // 背景跑,不 await;有結果會自己廣播
    }
    if (global.broadcast) global.broadcast({ type: 'lyrics_updated', title, artist, lyrics: "" });
    return res.json({ lyrics: "", source: 'no_lyrics' });
  }

  const performFetch = async () => {
    try {
      // 連按下一首時每首都會問到這裡。等一下再動手:還是這首才搜
      if (force !== 'true' && isCurrentSong(title, artist)) {
        await new Promise((r) => setTimeout(r, 600));
        if (!isCurrentSong(title, artist)) return res.json({ lyrics: '', source: 'cancelled' });
      }
      const { lyric: bestLyric, source: sourceName } = await searchBestLyric(title, artist, searchTitle, searchArtist);

      if (bestLyric) {
        const saved = await saveAutoLyric(artist, title, bestLyric);
        const injected = await injectFurigana(artist, title, saved);
        if (global.broadcast) {
            global.broadcast({ type: 'lyrics_updated', title, artist, lyrics: injected });
        }
        console.log(`歌詞：新抓到（${sourceName}）| ${artist} - ${title}`);
        return res.json({ lyrics: injected, source: sourceName });
      }

      // **沒找到時不廣播空歌詞**:別的客戶端可能已經顯示著一份,一則空廣播會把它清掉。
      // 問的那一端從這個回應就知道結果了
      if (!sourceName) {
        rememberNotFound(artist, title);
        console.log(`歌詞：各來源都找不到 | ${artist} - ${title}`);
      }
      return res.json({ lyrics: "", source: sourceName || 'not_found' });
    } catch (e) {
      console.error('抓歌詞失敗：', e);
      return res.json({ lyrics: "", source: 'error' });
    }
  };

  if (force === 'true') {
    return performFetch();
  }
  
  // 1. Check DB first
  db.get('SELECT lyrics FROM cache WHERE title = ? AND artist = ?', [title, artist], async (err, row) => {
    if (err) return res.status(500).json({ error: err.message });
    
    if (row && row.lyrics) {
      // 改版前抓的爛歌詞 (內嵌注音、羅馬字轉寫):重抓一次,別家有乾淨版本就換掉。
      // `cache` 沒有時間戳也不會自己重驗,所以一份壞歌詞寫進去之後就永遠是它 ——
      // 這條是它唯一的出口 (羅馬字那種尤其:來源網站現在多半已經給得出正常日文版了)。
      // **一個 process 只試一首一次** (`inlineRetried`):只有這種版本的歌重抓也還是同一份,
      // 沒有這道記號就會變成「每次播都重抓」。也**不先刪快取** —— 重抓沒有更好的話還要靠它顯示。
      // **`[source:ManualEdit]` 不碰**:那是使用者自己編輯或親手套用的備選歌詞,即使是爛版本
      // 也是他選的 (整個網路只有這種版本時就得這樣用),自動換掉等於推翻他的決定。
      // 第二個重抓的理由:**逐字時間抓到了,但本體與它對不上**。逐字只有 QQ 的 QRC 有,
      // 而改版前存下來的本體多半是網易的 —— 兩份不同源就有幾行對不上,`mergeWordTimes`
      // 是全有或全無,那首歌就整個不逐字。`runLyricSearch` 早就會在「QQ 那份帶逐字」時改用
      // QQ 的本體,但那只發生在**快取 miss** 時,所以舊歌再聽一百次也不會換
      // (全庫實測 352 首有逐字資料,177 首卡在這裡)。這條是它們唯一的出口。
      // **先回快取、背景重抓**:搜尋要好幾秒,使用者不該為了一份可能更好的歌詞乾等。
      if (!row.lyrics.startsWith('[source:ManualEdit]') && !inlineRetried.has(jobKey(artist, title))) {
        const reason = badLyric(row.lyrics, title);
        // 對得上就不要白重抓 —— 只有真的對不上才拿它當理由 (回傳的就是要拿去驗新本體的那份)
        const wt = reason ? null : await wordTimesMismatch(artist, title, row.lyrics);
        if (reason || wt) refreshCachedLyric(artist, title, { reason, wt });
      }
      row.lyrics = toTraditional(row.lyrics);
      const injected = await injectFurigana(artist, title, row.lyrics);
      console.log(`歌詞：快取 | ${artist} - ${title}`);
      return res.json({ lyrics: injected, source: 'cache' });
    }
    
    // 剛剛才查過、各站都沒有:不再搜一輪
    if (!retry && Date.now() - (notFoundAt.get(jobKey(artist, title)) || -Infinity) < NOT_FOUND_MS) {
      return res.json({ lyrics: '', source: 'not_found' });
    }
    return performFetch();
  });
});

// 行動版 (PWA) 專用的無狀態查詢。刻意不共用 /api/lyrics/fetch,差別有兩個:
//  1. **不廣播** —— 手機在播的歌不該把桌面/靈動島上正在顯示的歌詞換掉。
//  2. 自己做歌名還原 (canonicalArtist + iTunes),手機這條路沒有 handleMediaUpdate ——
//     Spotify 給的是 Haru Dorobou / 魚韻,不還原就跟桌面的 cache 鍵分裂、日文歌也查不到。
// 回的 lyrics 是桌面版同一份「帶 <ruby> 的 LRC 字串」,不是規格 §4.1 寫的 tokens 陣列:
// 注音 HTML 已經產好了,前端 innerHTML 畫得出來,不必為此給 furigana_inject.py 加輸出模式。
app.get('/api/lyrics', async (req, res) => {
  const { title, artist, duration_ms } = req.query;
  if (!title || !artist) return res.status(400).json({ error: 'title and artist are required' });

  try {
    const durationSec = Number(duration_ms) > 0 ? Number(duration_ms) / 1000 : null;
    res.json(await getLyricsStateless(title, artist, { durationSec, kata: req.query.kata === '1' }));
  } catch (e) {
    console.error('行動版查歌詞失敗:', e.message);
    res.status(500).json({ error: e.message });
  }
});

// /api/lyrics 的主體,探索頁 (explore.js) 共用同一條無廣播路徑
async function getLyricsStateless(title, artist, { durationSec = null, kata = false, cacheOnly = false } = {}) {
  const cachedRow = (artistKey, titleKey) => new Promise((resolve) =>
    db.get('SELECT lyrics FROM cache WHERE title = ? AND artist = ?', [titleKey, artistKey], (e, r) => resolve(r)));
  let a = canonicalArtist(artist);
  let t = title;
  // 只讀快取時先用原本的名字查:歌庫列的就是 cache 的鍵,先還原的話羅馬字鍵的舊歌會換了名字而查不到
  let row = cacheOnly ? await cachedRow(a, t) : null;
  if (!row || !row.lyrics) {
    const resolved = await getResolvedMetadata(title, a, durationSec);
    // 還原出來的日文原名本身也可能是別名的來源,再收斂一次才跟桌面同一個鍵
    a = canonicalArtist(resolved.artist);
    t = resolved.title;
    row = null;
  }
  const meta = { title: t, artist: a };

  if (await getNoLyrics(a, t)) return { ...meta, lyrics: '', source: 'no_lyrics' };

  if (!row) row = await cachedRow(a, t);

  let lyric = row && row.lyrics ? toTraditional(row.lyrics) : '';
  let source = 'cache';
  if (!lyric && cacheOnly) return { ...meta, lyrics: '', source: 'not_found' };
  if (!lyric) {
    const found = await searchBestLyric(t, a, undefined, undefined, { durationSec });
    // 'error' = 沒問到 (不是各站都沒有),手機靠它決定要不要自動重試
    if (!found.lyric) return { ...meta, lyrics: '', source: found.source || 'not_found' };
    lyric = await saveAutoLyric(a, t, found.lyric).catch(() => found.lyric);   // 存不進去照樣給得出歌詞
    source = found.source;
  }
  // 譯文與羅馬拼音一律併進來 (force),要不要畫由手機自己的開關決定 —— 這樣切換開關不必
  // 重打一次端點,前端快取裡的那份也永遠是完整的。查無譯文時 ensureTranslations 會背景
  // 補抓,但**不 rebroadcast** (quiet),手機查歌不該動到桌面顯示的內容。
  const html = await injectFurigana(a, t, lyric, { force: true, kata });
  // 第一次抓到的歌,譯文與逐字時間還在背景補 (上面那行只是觸發)。告訴手機這份還不完整,
  // 它會先顯示、過幾秒再問一次 —— 不在這裡等,不然第一次顯示要多等十幾秒
  const job = translationJobs.get(furiganaKey(a, t));
  return { ...meta, lyrics: html, source, pending: !!job && !job.done };
}

// 備選歌詞的搜尋放在 server 端當背景工作,網頁換頁 (JS 被殺掉) 也不會中斷。
// key = artist|||title;客戶端用 /api/lyrics/options/state 查進度,任何頁面都能接回結果。
const optionJobs = new Map();
const jobKey = (artist, title) => `${artist}|||${title}`;

// 比對兩份歌詞是不是同一份:#TITLE#、[source:] 與空白不算 (套用過會多一行 ManualEdit、標上 #TITLE#)。
// **時間戳要算**:QQ 與酷狗常給一字不差的歌詞、只有時間軸不同,不比時間戳的話兩份都會被標成「使用中」
const lyricsBody = (l) => String(l || '').replace(/\[source:[^\]]*\]|#TITLE#|\s/g, '');

// 備選歌詞清單裡要有搜尋當下 cache 裡那份 (`origin`)。沒有它的話換了版本就換不回來:
// 原本那份常常不在候選裡 (ManualEdit、fallback、或候選只取前 5 筆被擠掉)。
// 候選裡有同一份就標那一份 (它的來源與「逐字」旗標比較準),沒有才把 origin 放第一個。**整份清單最多一個 current。**
function withCurrent(job, candidates) {
  if (!job.origin) return candidates;
  const body = lyricsBody(job.origin.lyrics);
  const list = candidates.map((o) => ({ ...o, current: false }));
  const same = list.find((o) => lyricsBody(o.lyrics) === body);
  // 使用中那列的「逐字」跟著畫面走 (見 startOptionsJob 的 hasWords),不是只看那份檔案本身
  if (same) { same.current = true; same.hasWords = same.hasWords || job.origin.hasWords; return list; }
  return [job.origin, ...list];
}

function startOptionsJob(q) {
  const key = jobKey(q.artist, q.title);
  const existing = optionJobs.get(key);
  if (existing && existing.status === 'searching') return existing;   // 同一首正在搜就別重複打

  const job = { status: 'searching', options: [], failed: [], startedAt: Date.now() };
  // 被 force 換掉的舊工作還在跑,它的進度與結果不能再廣播 —— 前端會以為新的那次搜完了
  const tell = (type) => {
    if (global.broadcast && optionJobs.get(key) === job) {
      global.broadcast({ type, title: q.title, artist: q.artist, count: otherVersions(job.options) });
    }
  };
  db.get('SELECT lyrics FROM cache WHERE artist = ? AND title = ?', [q.artist, q.title], (err, row) => {
    if (err || !row || !lyricsBody(row.lyrics)) return;
    const src = (row.lyrics.match(/\[source:(?!ManualEdit)([^\]]+)\]/) || [])[1];
    const lyrics = row.lyrics.replace(/^\[source:[^\]]*\]\n?/gm, '');
    // 「逐字」要看的是**現在畫面上有沒有逐字填色**:逐字時間是跨來源比對進來的 (word-times.js),
    // 本體是網易/酷狗那份時照樣會逐字亮。寫死 false 的話使用中那列會標「逐行」(2026-12-17 回報)
    db.get('SELECT data FROM word_times WHERE artist = ? AND title = ?', [q.artist, q.title], (e2, wrow) => {
      let hasWords = false;
      try {
        const wt = wrow && JSON.parse(wrow.data);
        hasWords = !!(wt && wt.flow && wt.flow.length) && mergeWordTimes(lyrics, wt) !== lyrics;
      } catch (e) { /* 壞掉的資料當作沒有 */ }
      job.origin = {
        title: q.title, artist: q.artist, album: '', lyrics, provider: src || '目前的歌詞',
        isSynced: /\[\d+:\d+/.test(lyrics), hasWords, origin: true, current: true,
      };
      job.options = withCurrent(job, job.options.filter((o) => !o.origin));
    });
  });
  optionJobs.set(key, job);
  // 這個 Map 本來只增不減,而每個 job 帶著五份完整歌詞。桌面開幾天沒事,雲端那台是
  // 512MB 的公開端點,放著就是慢性漏。Map 的鍵有插入順序,丟最舊的就好。
  while (optionJobs.size > 20) optionJobs.delete(optionJobs.keys().next().value);
  tell('lyrics_options_searching');

  // 外部來源 (lrclib / 網易 / 酷狗 / Python fallback) 偶爾會沒有回應,
  // 沒有逾時的話這個工作會永遠卡在 searching,按鈕就一直轉圈
  const OPTIONS_TIMEOUT_MS = 60000;
  // 逐來源回報:每問完一家就把目前累積的結果寫回 job,不必等五個來源全問完才有東西可看
  // (單次完整搜尋實測 25.7 秒)。/api/lyrics/options/state 輪詢就能拿到「已完成的來源」。
  const onProgress = (partial) => {
    job.options = withCurrent(job, partial);
    tell('lyrics_options_progress');
  };
  const withTimeout = Promise.race([
    searchOptions(q, onProgress, job.failed),
    new Promise((_, reject) => setTimeout(() => reject(new Error('搜尋逾時')), OPTIONS_TIMEOUT_MS))
  ]);

  job.promise = withTimeout.then((found) => {
    job.status = 'done';
    job.options = withCurrent(job, found);
    tell('lyrics_options_ready');
    return job.options;
  }).catch((e) => {
    job.status = 'done';         // 逾時:onProgress 已經寫進 job.options 的照樣給
    job.error = e.message;
    job.failed.push('逾時');
    tell('lyrics_options_ready');
    return job.options;
  });
  return job;
}

// 同名的候選只看得出來源不同:列出行數,選之前看得出內容差多少。
// 跳過 #TITLE#、[ar:] 這類 meta、以及「作詞 : …」這種還沒被標記的製作人員列。
// (列第一句試過又拿掉:各家第一句幾乎都一樣,看不出差別)
const lyricLineCount = (lyrics) => String(lyrics || '').split(/\r?\n/)
  .filter((l) => !l.includes('#TITLE#'))
  .map((l) => l.replace(/\[[^\]]*\]/g, '').trim())
  .filter((l) => l && !/^(作|編|编)?(詞|词|曲)\s*[:：]|^(作詞|作词|作曲|編曲|编曲|lyrics|music|composer)\b/i.test(l))
  .length;

// 除了目前這份以外還有幾個版本 (「找到 N 筆」說的是這個)
const otherVersions = (options) => options.filter((o) => !o.current).length;

// 使用者存了一份歌詞 (編輯器或套用備選):清單裡「使用中」的標記跟著換
function markJobCurrent(artist, title, lyrics) {
  const job = optionJobs.get(jobKey(artist, title));
  if (!job) return;
  const hit = job.options.find((o) => lyricsBody(o.lyrics) === lyricsBody(lyrics));
  for (const o of job.options) o.current = o === hit;
}

// 查目前這首歌的搜尋狀態 (換頁後靠這支把按鈕狀態接回來)
app.get('/api/lyrics/options/state', (req, res) => {
  const { title, artist, brief } = req.query;
  const job = optionJobs.get(jobKey(artist, title));
  if (!job) return res.json({ status: 'idle', options: [] });
  // searching 中也給目前已完成來源的結果。brief=1 (行動版) 把歌詞本體拔掉:一次搜尋要輪詢
  // 十幾次,每次都夾帶五份完整歌詞就是幾百 KB 的行動網路流量,而手機在按下去之前不需要內文。
  // id = 內容指紋:搜尋途中清單會重排,用位置挑會挑到別份
  const options = job.options.map(({ lyrics, ...o }) => ({
    ...o, id: hashLyric(lyrics), lineCount: lyricLineCount(lyrics), ...(brief ? {} : { lyrics }),
  }));
  // failed:有來源沒問到
  res.json({ status: job.status, options, failed: job.failed.length > 0 });
});

app.get('/api/lyrics/options', async (req, res) => {
  const { title, artist, searchTitle, searchArtist, force } = req.query;
  if (!title || !artist) return res.status(400).json({ error: 'Title and artist are required' });
  // 行動版自己帶歌曲長度:雲端那台沒有媒體監控,currentDuration 永遠是 null
  const duration = Number(req.query.duration_ms) > 0 ? Number(req.query.duration_ms) / 1000 : null;

  if (force) optionJobs.delete(jobKey(artist, title));
  const job = startOptionsJob({ title, artist, searchTitle, searchArtist, duration });
  try {
    const options = await job.promise;
    res.json({ options });
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

// 行動版套用備選歌詞的入口。桌面走 POST /api/lyrics/custom (寫 cache + 廣播),手機不行:
// 雲端那台是 GET-only,而且它的 DB 是暫時的、也不該被手機寫。所以這支只把記憶體裡那份選項
// 算成「可以直接畫的 HTML」回去,**不寫 DB 也不廣播** —— 跟 /api/lyrics 同一條規矩,
// 手機換歌詞不能動到桌面與靈動島上顯示的內容。持久化由手機寫進自己的 localStorage 快取。
app.get('/api/lyrics/pick', async (req, res) => {
  const { title, artist, index, id } = req.query;
  if (!title || !artist) return res.status(400).json({ error: 'Title and artist are required' });

  const job = optionJobs.get(jobKey(artist, title));
  // index 是舊版行動版 shell 還在用的 (service worker 快取著)
  const opt = job && (id ? job.options.find((o) => hashLyric(o.lyrics) === id) : job.options[Number(index) || 0]);
  // 409 = 工作不見了 (server 重啟、或被上面那個 20 筆上限淘汰) 或那份已經不在清單裡,手機看到就重跑一次搜尋
  if (!opt) return res.status(409).json({ error: 'options expired' });

  try {
    // autoMarkTitleLines 重跑是安全的:已標過 #TITLE# 的行有 `already` 旗標擋著,不會標兩次。
    // 刻意不加 [source:ManualEdit] 前綴 —— 那個標記是保護 cache 裡的歌詞不被自動重抓蓋掉,
    // 這條路根本不寫 cache。
    const lyric = autoMarkTitleLines(toTraditional(opt.lyrics), title);
    const html = await injectFurigana(artist, title, lyric, { force: true, kata: req.query.kata === '1' });
    res.json({ title, artist, lyrics: html, source: opt.provider });
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

// failed:連不上的來源名稱往裡面推,前端靠它分「各站都沒有」與「沒問到」
async function searchOptions({ title, artist, searchTitle, searchArtist, duration: given }, onProgress, failed = []) {
  const duration = given || currentDuration(title, artist);
  const { qTitle, qArtist, trueArtist, cleanTitle, explicit } = await buildSearchQuery(title, artist, searchTitle, searchArtist);
  const target = { title: cleanTitle, artist: trueArtist, originalTitle: title, duration };

  // 三家**並行**問,不要改回依序 await。這支跟 searchBestLyric 不一樣:那邊抓到好歌詞就早退,
  // 依序是省請求;這邊要收集全部候選、沒有早退,依序就只是把延遲加起來 —— 實測 25.7 秒,
  // 並行後 ≈ 最慢那家。代價是 cn 與 fallback 兩個 spawnPy 會同時存在 (桌面無感;雲端那台
  // 這支端點本來就限流 5 次/5 分鐘)。
  //
  // 各家收在自己的桶子裡、最後**依固定順序**串起來:finalizeOptions 的排序遇到同分是穩定的,
  // 照完成先後 push 的話前 5 筆會每次跑都不一樣。
  const cnBucket = [], fbBucket = [], lrcBucket = [];
  const collected = () => finalizeOptions([...cnBucket, ...fbBucket, ...lrcBucket], target);
  // 每問完一家就回報目前累積的結果 (已排序/去重過),不必等三家都問完
  const report = () => { if (onProgress) onProgress(collected()); };
  // 一筆候選的共同欄位。qTitle/qArtist (= 搜尋字串) 只拿來計分;畫面上顯示的是來源說它是哪一首
  const candidate = (lyrics, provider, shown, rest) => ({
    title: qTitle, artist: qArtist, album: '', duration: 0, provider,
    lyrics: autoMarkTitleLines(`[source:${provider}]\n${lyrics}`, title),
    isSynced: /\[\d{2}:\d{2}/.test(lyrics), shown, ...rest,
  });

  // 網易 / QQ / 酷狗 (自家 client,不經過 syncedlyrics)
  const cnTask = (async () => {
    // **手動輸入關鍵字時不准搭便車寫快取** (`stash: false`)。pytools 的 `_stash` 是用
    // 「DB 鍵 (title, artist)」存譯文與逐字時間,而查的是 searchTitle/searchArtist ——
    // 平常兩者是同一首歌的不同寫法所以正確,但備選歌詞視窗讓使用者**打任何歌名**,
    // 那時等於把別首歌的譯文/逐字時間蓋到正在播的這首上 (實測踩過:muque 那首的
    // word_times 變成 ヨルシカ/春泥棒 的字元流,而且因為「全有或全無」只表現成
    // 「這首突然不逐字了」,完全沒有錯誤訊息)。
    // 存起來的 per-song 覆蓋 (`search_overrides`) 不受影響 —— 那是「同一首歌換個名字查」,
    // 走的是 explicit=false 那條路,照舊要 stash。
    const found = await fetchCnLyricsS2({
      title, artist, searchTitle: cleanTitle, searchArtist: trueArtist,
      source: 'all', stash: !explicit, duration
    });
    if (!found || (found.failed && found.failed.length)) failed.push('中國平台');
    for (const cn of found || []) {
      cnBucket.push(candidate(cn.lyrics, cn.source, cn.matched, {
        duration: (cn.matched && cn.matched.duration) || 0,
        // 這一份原始檔帶不帶逐字時間 (只有 QQ 的 QRC 有)。標的是**這份候選的格式**,
        // 不是「選了它就有卡拉OK」—— 逐字時間是整首歌一份、跨來源比對回來的
        hasWords: !!cn.word,
      }));
    }
    report();
  })();

  const fbTask = (async () => {
    const found = await fetchFallback(qTitle, qArtist, true);
    if (!found || (found.failed && found.failed.length)) failed.push('備援來源');
    for (const fb of found || []) fbBucket.push(candidate(fb.lyrics, fb.source));
    report();
  })();

  const lrcTask = (async () => {
    try {
      const resp = await fetch(`https://lrclib.net/api/search?q=${encodeURIComponent(cleanTitle + ' ' + trueArtist)}`,
        { headers: LYRIC_HEADERS, signal: AbortSignal.timeout(15000) });
      if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
      for (const t of await resp.json()) {
        const lyrics = t.syncedLyrics || t.plainLyrics;
        if (lyrics) {
          lrcBucket.push(candidate(lyrics, 'Lrclib', null, {
            title: t.trackName || '', artist: t.artistName || '', album: t.albumName || '',
            duration: t.duration || 0, isSynced: !!t.syncedLyrics,
          }));
        }
      }
    } catch (e) {
      console.warn('備選歌詞:Lrclib 查詢失敗:', e.message);
      failed.push('Lrclib');
    }
    report();
  })();

  // allSettled 比 all 保險 —— 某個 task 丟例外時,用 all 會讓已經找到的結果一起賠掉
  await Promise.allSettled([cnTask, fbTask, lrcTask]);
  return collected();
}

// 現場版標記:歌名或專輯名出現這些字就當作 Live 版。live 要是獨立的字 (Alive、Olive 不算)
const isLiveText = (text) => /(?<![a-z])live(?![a-z])|ライブ|ライヴ|演唱会|演唱會|現場|现场|concert|unplugged/i.test(text || '');

// 排序 + 去重 + 取前 5 筆。originalTitle = 播放中那首歌的原始歌名 ——
// title 已經把 "- Live..." 洗掉了,判斷不出現場版
function finalizeOptions(candidates, { title, artist, originalTitle = '', duration = null }) {
  const penalty_keywords = ['translated', 'translation', 'romanized', '翻譯', '中文版', 'english version'];
  // 播的是錄音室版,現場版就往後排 (Live 歌詞常多出喊話/安可,時間軸也對不上)
  const wantLive = isLiveText(originalTitle);
  const tTitle = title.toLowerCase();
  const tArtist = artist.toLowerCase();
  const durDiff = (item) => (duration && item.duration ? Math.round(item.duration - duration) : 0);

  const score = (item) => {
    let score = 0;
    const iTitle = item.title.toLowerCase();
    const iArtist = item.artist.toLowerCase();

    if (tTitle === iTitle) score += 1000;
    else if (iTitle.includes(tTitle) || tTitle.includes(iTitle)) score += 500;

    if (tArtist === iArtist) score += 500;
    else if (iArtist.includes(tArtist) || tArtist.includes(iArtist)) score += 200;

    if (/[぀-ヿ]/.test(item.lyrics)) score += 100;

    if (penalty_keywords.some(kw => iTitle.includes(kw))) score -= 800;
    if (penalty_keywords.some(kw => item.album.toLowerCase().includes(kw))) score -= 500;

    // 原曲不是 Live 版,候選卻是 → 降權
    if (!wantLive && [item.title, item.album, item.shown && item.shown.title].some(isLiveText)) score -= 600;
    // 長度差超過 3 秒 = 多半是別的版本,時間軸對不上。只往後排,不剔除 (有時只有這種版本)
    if (Math.abs(durDiff(item)) > 3) score -= 700;

    const lowerLyrics = item.lyrics.toLowerCase();
    if (lowerLyrics.includes('english translation') || lowerLyrics.includes('romanized') || lowerLyrics.includes('translation by')) score -= 800;
    return score;
  };

  const seen = new Set();
  return candidates
    .map((item) => ({ ...item, score: score(item) }))
    .sort((a, b) => (b.isSynced - a.isSynced) || (b.score - a.score))
    // 同一份歌詞 (時間軸也一樣) 只留排最前面的,不然重複的會占掉 5 個名額
    .filter((item) => {
      const body = lyricsBody(item.lyrics);
      return !seen.has(body) && seen.add(body);
    })
    .slice(0, 5)
    .map((x) => ({
      title: (x.shown && x.shown.title) || x.title,
      artist: (x.shown && x.shown.artist) || x.artist,
      album: x.album,
      duration: x.duration,
      durDiff: Math.abs(durDiff(x)) > 3 ? durDiff(x) : 0,   // 比正在播的長/短幾秒;3 秒內不提
      lyrics: x.lyrics,
      score: x.score,
      provider: x.provider,
      isSynced: x.isSynced,
      hasWords: !!x.hasWords
    }));
}

// --- Alias Management APIs ---
app.get('/api/aliases', (req, res) => {
  db.all('SELECT alias, true_name FROM artist_aliases ORDER BY alias ASC', [], (err, rows) => {
    if (err) return res.status(500).json({ error: err.message });
    res.json(rows || []);
  });
});

// canonicalArtist 只查一層,所以存進去的一定要是最終名:A→B 之後再加 B→C 時,A 也要改成 C,
// 不然一般播放停在 B、行動版 (查兩次) 走到 C,同一位歌手兩個鍵。
app.post('/api/aliases', (req, res) => {
  const alias = String(req.body.alias || '').trim();
  const wanted = String(req.body.true_name || '').trim();
  if (!alias || !wanted) return res.status(400).json({ error: '兩個名字都要填' });
  const true_name = canonicalArtist(wanted);
  if (alias === true_name) {
    return res.status(400).json({ error: alias === wanted ? '兩個名字一樣，不用設定' : `「${wanted}」已經對應到「${alias}」，反過來會繞圈` });
  }
  db.run('INSERT OR REPLACE INTO artist_aliases (alias, true_name) VALUES (?, ?)', [alias, true_name], function(err) {
    if (err) return res.status(500).json({ error: err.message });
    db.run('UPDATE artist_aliases SET true_name = ? WHERE true_name = ?', [true_name, alias], (err2) => {
      if (err2) return res.status(500).json({ error: err2.message });
      artistAliases.set(alias, true_name);
      for (const [k, v] of artistAliases) if (v === alias) artistAliases.set(k, true_name);
      notFoundAt.clear();   // 換了歌手名就值得再找一次
      res.json({ success: true, true_name });
    });
  });
});

app.delete('/api/aliases/:alias', (req, res) => {
  const alias = req.params.alias;
  db.run('DELETE FROM artist_aliases WHERE alias = ?', [alias], function(err) {
    if (err) return res.status(500).json({ error: err.message });
    artistAliases.delete(alias);
    notFoundAt.clear();
    res.json({ success: true });
  });
});

// per-song 搜尋覆蓋:髒標題 (瀏覽器影片名等) 手動填正確歌名/歌手,下次自動套用。
// 空字串、或跟這首歌本來的名字一樣 = 清除該首覆蓋。存完清歌詞快取,前端隨後重抓即會用新關鍵字。
// **手動存的歌詞不清** —— 那是使用者打的,記關鍵字不該把它刪掉。
app.get('/api/search-override', (req, res) => {
  const { title, artist } = req.query;
  if (!title || !artist) return res.status(400).json({ error: 'title and artist are required' });
  db.get('SELECT search_title, search_artist FROM search_overrides WHERE raw_title=? AND raw_artist=?', [title, artist], (err, row) => {
    if (err) return res.status(500).json({ error: err.message });
    res.json({ searchTitle: (row && row.search_title) || '', searchArtist: (row && row.search_artist) || '' });
  });
});

app.post('/api/search-override', (req, res) => {
  const { title, artist, searchTitle, searchArtist } = req.body;
  if (!title || !artist) return res.status(400).json({ error: 'title and artist are required' });
  const st = (searchTitle || '').trim();
  const sa = (searchArtist || '').trim();
  const done = (err, cleared, changed = true) => {
    if (err) return res.status(500).json({ error: err.message });
    if (!changed) return res.json({ success: true, cleared });   // 本來就沒記過:歌詞不必重抓
    notFoundAt.delete(jobKey(artist, title));
    db.run("DELETE FROM cache WHERE artist=? AND title=? AND lyrics NOT LIKE '[source:ManualEdit]%'", [artist, title],
      () => res.json({ success: true, cleared }));
  };
  if ((!st || st === title) && (!sa || sa === artist)) {
    db.run('DELETE FROM search_overrides WHERE raw_title=? AND raw_artist=?', [title, artist], function (err) { done(err, true, this.changes > 0); });
  } else {
    db.run('INSERT OR REPLACE INTO search_overrides (raw_artist, raw_title, search_artist, search_title) VALUES (?, ?, ?, ?)',
      [artist, title, sa, st], (err) => done(err, false));
  }
});

// 使用者親手給了歌詞 = 這首不再是「無歌詞」。不解除的話下次播放還是回空的
const clearNoLyrics = (artist, title) => new Promise((resolve) => {
  db.run('DELETE FROM no_lyrics WHERE artist=? AND title=?', [artist, title], () => resolve());
});

async function saveManualLyrics(title, artist, lyrics) {
  const finalLyrics = autoMarkTitleLines(toTraditional(markManual(lyrics)), title);
  await new Promise((resolve, reject) => {
    db.run('INSERT OR REPLACE INTO cache (artist, title, lyrics) VALUES (?, ?, ?)', [artist, title, finalLyrics], (err) => {
      if (err) reject(err);
      else resolve();
    });
  });
  await clearNoLyrics(artist, title);
  const injected = await injectFurigana(artist, title, finalLyrics);
  if (global.broadcast) global.broadcast({ type: 'lyrics_updated', title, artist, lyrics: injected });
  return { finalLyrics, injected };
}

app.post('/api/lyrics/custom', async (req, res) => {
  const { title, artist, lyrics } = req.body;
  if (!title || !artist || !lyrics) return res.status(400).json({ error: 'Missing parameters' });
  
  try {
    const { injected } = await saveManualLyrics(title, artist, lyrics);
    markJobCurrent(artist, title, lyrics);
    res.json({ success: true, lyrics: injected });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});


app.post('/api/lyrics/save', async (req, res) => {
  const { title, artist, lyrics } = req.body;
  if (!title || !artist || !lyrics) return res.status(400).json({ error: 'Missing parameters' });
  
  try {
    await new Promise((resolve, reject) => {
      db.run('INSERT OR REPLACE INTO cache (artist, title, lyrics) VALUES (?, ?, ?)', [artist, title, lyrics], function(err) {
        if (err) reject(err);
        else resolve();
      });
    });
    const injected = await injectFurigana(artist, title, lyrics);
    if (global.broadcast) {
      global.broadcast({ type: 'lyrics_updated', title, artist, lyrics: injected });
    }
    res.json({ success: true, lyrics: injected });
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

// 刪除某首歌的快取歌詞。只碰可重抓的 cache —— word_corrections/sync_offsets 那些
// 使用者親手打的不動。一併清記憶體的 furiganaCache/itunesCache,否則已刪的歌詞會被
// 再吐回來 (與 /api/db-clear 清 lyrics 時同款處理)。回歸測試 node test_lyrics_delete.js。
app.post('/api/lyrics/delete', (req, res) => {
  const { title, artist } = req.body;
  if (!title || !artist) return res.status(400).json({ error: 'title and artist are required' });
  db.run('DELETE FROM cache WHERE artist=? AND title=?', [artist, title], function(err) {
    if (err) return res.status(500).json({ error: err.message });
    invalidateFurigana(artist, title);
    itunesCache.delete(`${title}-${artist}`);
    if (global.broadcast) {
      global.broadcast({ type: 'lyrics_updated', title, artist, lyrics: "" });
    }
    res.json({ success: true, deleted: this.changes });
  });
});

// 標記/取消標記「此歌無歌詞」。marked=true 同時把現有(錯的)快取清掉,下次播放也不再自動搜尋。
// marked=false 只是解除標記,之後就恢復自動搜尋。屬使用者資料,清除白名單碰不到。
app.post('/api/lyrics/no-lyrics', (req, res) => {
  const { title, artist, marked } = req.body;
  if (!title || !artist) return res.status(400).json({ error: 'title and artist are required' });
  if (marked) {
    // 先把現有(錯的)快取指紋記下來,之後背景重查靠它分辨「還是同一份錯的」還是「真的收錄了」
    db.get('SELECT lyrics FROM cache WHERE artist=? AND title=?', [artist, title], (e, row) => {
      const rejected = row && row.lyrics ? lyricHash(toTraditional(row.lyrics)) : '';
      db.run('INSERT OR REPLACE INTO no_lyrics (artist, title, rejected_hash, last_check) VALUES (?, ?, ?, ?)',
        [artist, title, rejected, Date.now()], (err) => {
        if (err) return res.status(500).json({ error: err.message });
        // 一併清掉錯的快取與記憶體,畫面立刻退回「找不到歌詞」
        db.run('DELETE FROM cache WHERE artist=? AND title=?', [artist, title], () => {
          invalidateFurigana(artist, title);
          itunesCache.delete(`${title}-${artist}`);
          if (global.broadcast) global.broadcast({ type: 'lyrics_updated', title, artist, lyrics: "" });
          res.json({ success: true, marked: true });
        });
      });
    });
  } else {
    db.run('DELETE FROM no_lyrics WHERE artist=? AND title=?', [artist, title], (err) => {
      if (err) return res.status(500).json({ error: err.message });
      res.json({ success: true, marked: false });
    });
  }
});

// 查某首是否被標記為無歌詞 (編輯器載入時決定按鈕狀態)
app.get('/api/lyrics/no-lyrics', async (req, res) => {
  const { title, artist } = req.query;
  if (!title || !artist) return res.status(400).json({ error: 'title and artist are required' });
  res.json({ marked: !!(await getNoLyrics(artist, title)) });
});

// 3. Get all cached songs
app.get('/api/songs', (req, res) => {
  // 最近存的在前 (INSERT OR REPLACE 會拿到新的 rowid)。標記「無歌詞」的歌 cache 已經刪了,
  // 要另外接上,不然只有剛好播到那首才取消得掉
  db.all(`SELECT artist, title, lyrics LIKE '[source:ManualEdit]%' AS manual, 0 AS noLyrics, rowid AS ord, 0 AS grp FROM cache
          UNION ALL
          SELECT n.artist, n.title, 0, 1, n.last_check, 1 FROM no_lyrics n
          WHERE NOT EXISTS (SELECT 1 FROM cache c WHERE c.artist = n.artist AND c.title = n.title)
          ORDER BY grp, ord DESC`, [], (err, rows) => {
    if (err) return res.status(500).json({ error: err.message });
    res.json(rows.map((r) => ({ artist: r.artist, title: r.title, manual: !!r.manual, noLyrics: !!r.noLyrics })));
  });
});

// 5. Stats APIs
const dbAll = (sql, params = []) => new Promise((resolve, reject) => db.all(sql, params, (err, rows) => (err ? reject(err) : resolve(rows))));
const statsRoute = (fn) => async (req, res) => {
  try { res.json(await fn(req, res)); } catch (err) { if (!res.headersSent) res.status(500).json({ error: err.message }); }
};
// 統計一律 GROUP BY base_title,但歌詞快取的鍵是完整歌名 —— 直接拿 base_title 組探索頁連結,
// `(feat. …)` 這種歌會找不到歌詞。有歌詞的那個寫法優先 (MIN = 有原版就用原版)。
const LINK_TITLE = 'COALESCE(MIN(c.title), h.base_title) AS link_title';
const LINK_JOIN = 'LEFT JOIN cache c ON c.artist = h.artist AND c.title = h.title';

app.get('/api/stats/summary', statsRoute(async () => {
  const [row] = await dbAll(`
    SELECT COUNT(*) AS totalPlays,
           COALESCE(SUM(duration), 0) AS totalTime,
           COUNT(DISTINCT artist) AS totalArtists,
           COUNT(DISTINCT(base_title || ' - ' || artist)) AS totalSongs,
           COUNT(DISTINCT strftime('%Y-%m-%d', played_at, 'localtime')) AS activeDays
    FROM listening_history`);
  return { ...row, dailyAvgMinutes: Math.round(row.totalTime / 60 / (row.activeDays || 1)) };
}));

app.get('/api/stats/top-artists', statsRoute(() => dbAll(`
  SELECT artist, COUNT(*) AS play_count FROM listening_history
  GROUP BY artist ORDER BY play_count DESC, SUM(duration) DESC, artist LIMIT 5`)));

// 聽歌熱力圖:近一年每天一格。**只回有資料的那幾天** —— 前端本來就要照日曆長出整個網格,
// 補零那 300 多天由它自己 lookup 時當 0 即可,不必送過來。近 7/30 天的趨勢圖也是從這份算的。
// `'localtime'` 兩處都要:played_at 存的是 UTC,不轉的話跨日的那幾筆會落在錯的格子。
// 370 = 前端網格最多往前畫的天數 (53 週 × 7 - 1)。
app.get('/api/stats/heatmap', statsRoute(async () => (await dbAll(`
  SELECT strftime('%Y-%m-%d', played_at, 'localtime') AS date,
         COUNT(*) AS count, SUM(duration) AS seconds
  FROM listening_history
  WHERE date(played_at, 'localtime') >= date('now', 'localtime', '-370 days')
  GROUP BY 1 ORDER BY 1`)).map((r) => ({ date: r.date, count: r.count, mins: Math.round((r.seconds || 0) / 60) }))));

app.get('/api/stats/advanced', statsRoute(async () => {
  const [topSong, hourlyData, dowData] = await Promise.all([
    dbAll(`SELECT h.artist, h.base_title AS title, ${LINK_TITLE}, COUNT(*) AS count
           FROM listening_history h ${LINK_JOIN}
           GROUP BY h.artist, h.base_title ORDER BY count DESC, SUM(h.duration) DESC, h.artist LIMIT 1`),
    dbAll("SELECT strftime('%H', played_at, 'localtime') AS hour, COUNT(*) AS count FROM listening_history GROUP BY hour"),
    dbAll("SELECT strftime('%w', played_at, 'localtime') AS dow, COUNT(*) AS count FROM listening_history GROUP BY dow"),
  ]);
  return { topSong: topSong[0] || null, hourlyData, dowData };
}));

// 最近聽的。played_at 轉成本地時間再送,前端不必管時區
app.get('/api/history/recent', statsRoute((req) => {
  const n = (v, max) => Math.min(max, Math.max(0, parseInt(v, 10) || 0));
  return dbAll(`SELECT h.id, h.artist, h.title, datetime(h.played_at, 'localtime') AS played_at
                FROM listening_history h ORDER BY h.played_at DESC, h.id DESC LIMIT ?`, [n(req.query.limit, 500) || 20]);
}));
app.post('/api/history/delete', (req, res) => {
  const id = Number(req.body && req.body.id);
  if (!Number.isInteger(id)) return res.status(400).json({ error: 'bad id' });
  db.run('DELETE FROM listening_history WHERE id = ?', [id], function (err) {
    if (err) return res.status(500).json({ error: err.message });
    if (this.changes) global.broadcast({ type: 'history_updated' });
    res.json({ success: true, deleted: this.changes });
  });
});

const LOCAL_PLAYED = "datetime(h.played_at, 'localtime')";
const LEADERBOARD_RANGES = {
  all: '1',
  year: `${LOCAL_PLAYED} >= datetime('now', 'localtime', 'start of year')`,
  month: `${LOCAL_PLAYED} >= datetime('now', 'localtime', 'start of month')`,
  lastmonth: `${LOCAL_PLAYED} >= datetime('now', 'localtime', 'start of month', '-1 month')
              AND ${LOCAL_PLAYED} < datetime('now', 'localtime', 'start of month')`,
  '6m': `${LOCAL_PLAYED} >= datetime('now', 'localtime', '-180 days')`,
  '3m': `${LOCAL_PLAYED} >= datetime('now', 'localtime', '-90 days')`,
  '1m': `${LOCAL_PLAYED} >= datetime('now', 'localtime', '-30 days')`,
  '7d': `${LOCAL_PLAYED} >= datetime('now', 'localtime', '-7 days')`,
};
// 沒有專輯資訊的歌各自成一列。**GROUP BY 要寫整段運算式**:SQLite 的 GROUP BY 遇到同名時認的是原欄位
// 不是別名,寫 `GROUP BY album` 會把同一位歌手所有 NULL 的歌併成一列。
// 只用專輯名合併 (不看歌手) 也不行:真的有同名的不同專輯
const ALBUM_NAME = "COALESCE(NULLIF(h.album, ''), h.title || ' - Single')";
const LEADERBOARD_TYPES = {
  tracks: { cols: `h.artist, h.base_title AS title, ${LINK_TITLE}`, join: LINK_JOIN, group: 'h.artist, h.base_title' },
  artists: { cols: 'h.artist', join: '', group: 'h.artist' },
  albums: { cols: `h.artist, ${ALBUM_NAME} AS album`, join: '', group: `h.artist, ${ALBUM_NAME}` },
};
const own = (o, k) => Object.prototype.hasOwnProperty.call(o, k);

app.get('/api/leaderboard', statsRoute((req, res) => {
  const { type, range, sort = 'count' } = req.query;
  if (!own(LEADERBOARD_TYPES, type) || !own(LEADERBOARD_RANGES, range) || !['count', 'time'].includes(sort)) {
    res.status(400);
    return { error: 'Invalid parameter' };
  }
  const t = LEADERBOARD_TYPES[type];
  return dbAll(`SELECT ${t.cols}, COUNT(*) AS count, SUM(h.duration) AS duration
    FROM listening_history h ${t.join} WHERE ${LEADERBOARD_RANGES[range]}
    GROUP BY ${t.group}
    ORDER BY ${sort === 'time' ? 'duration DESC, count DESC' : 'count DESC, duration DESC'}, ${t.group} LIMIT 50`);
}));

// 專輯榜展開一列:那張專輯聽過的歌
app.get('/api/leaderboard/album', statsRoute((req, res) => {
  const { artist, album, range } = req.query;
  if (!artist || !album || !own(LEADERBOARD_RANGES, range)) { res.status(400); return { error: 'Invalid parameter' }; }
  return dbAll(`SELECT h.artist, h.base_title AS title, ${LINK_TITLE}, COUNT(*) AS count
    FROM listening_history h ${LINK_JOIN}
    WHERE h.artist = ? AND ${ALBUM_NAME} = ? AND ${LEADERBOARD_RANGES[range]}
    GROUP BY h.artist, h.base_title ORDER BY count DESC, h.base_title`, [String(artist), String(album)]);
}));

// 5a-2. 猜歌遊戲。
// 遊戲狀態 (分數、題號、模式) 全在前端,server 只做三件事:給干擾選項、抓歌手曲目、記結果。
// 播放控制沿用現成的 /api/media-control 與 /api/spotify/play,不另外開端點。
const gameQuery = (sql, params = []) => new Promise(
  (resolve) => db.all(sql, params, (err, rows) => resolve(err ? [] : rows))
);
const shuffle = (a) => a.map(v => [Math.random(), v]).sort((x, y) => x[0] - y[0]).map(p => p[1]);

app.post('/api/game/options', async (req, res) => {
  const b = req.body || {};
  const { title, artist } = b;
  if (!title || !artist) return res.status(400).json({ error: 'title and artist are required' });

  // 指定歌手的曲目 (POST /api/game/artist 抓回來的那份),`asked` = 這局考過了。
  // 前端傳來的東西照樣要洗:只留字串、設上限 (本人最多 200 + 連動曲)
  const pool = (Array.isArray(b.pool) ? b.pool : [])
    .filter((s) => s && typeof s.artist === 'string' && typeof s.title === 'string')
    .slice(0, 500);
  // 不拿別的歌手湊數:四個選項全同一位歌手,才不能靠「歌手不對」刷掉
  const same = await gameQuery('SELECT artist, title FROM cache WHERE artist = ? ORDER BY RANDOM() LIMIT 20', [artist]);

  // 「就是答案本身」的每一種寫法都要排除:還原前的原名 (Haru Dorobou)、曲目池裡的寫法 (label)。
  // 漏一種答案就會混進干擾項,四選一變成兩個都對
  const label = String(b.label || title);
  const exclude = [title, b.original_title, label].filter(Boolean).map((t) => ({ title: String(t) }));

  // **沒考過的優先**:考過的歌揭曉過,看到就能刷掉 —— 全曲目後段隨機抽的話,
  // 唯一沒出現過的那個就是答案
  const picked = pickDistractors(exclude,
    shuffle(pool.filter((s) => !s.asked)), shuffle(pool.filter((s) => s.asked)), same);
  if (!picked) return res.json({ error: 'not_enough' });
  // 四個都用同一種寫法 (剝掉版本尾綴),不然帶著「(Live)」的那個就是答案
  res.json({ options: shuffle([
    ...picked.map((p) => ({ label: baseTitle(p.title), answer: false })),
    { label: baseTitle(label), answer: true },
  ]) });
});

// 歌手模式:給一個歌手名 → iTunes 抓他的曲目當干擾選項的來源。
// **country=JP 不能改成別的 storefront** —— tw/us 會把日文歌手與歌名換成羅馬字/英譯
// (`ヨルシカ / 晴る` → `Yorushika / Sunny`),整份干擾項就變成使用者不認得的名字。
// 這也是 getResolvedMetadata 用 JP 的同一個理由。
//
// **一次載入 = 2 次 iTunes 請求 (search + lookup)**,而 iTunes Search API 沒有 key、
// 也沒有配額,只有「約 20 次/分鐘/IP」的節流 (超過回 403)。同一個 process 裡歌名還原
// (getResolvedMetadata) 也在打同一支 API,所以這裡放一層記憶體快取 —— 前端的「最近三位」
// chip 點下去就是重跑這支,不快取的話反覆點就是反覆打。曲目清單幾天不變,TTL 給 6 小時。
const gameArtistCache = new Map();
const GAME_ARTIST_TTL = 6 * 60 * 60 * 1000;
let itunesHoldUntil = 0;   // 猜歌剛用掉額度,探索頁的頭像佇列往後讓 (見 queuedItunes)

app.post('/api/game/artist', async (req, res) => {
  const name = String((req.body && req.body.name) || '').trim();
  if (!name) return res.status(400).json({ error: 'bad_name' });
  const wantId = Number(req.body.id) || 0;   // 從「不是這位?」的候選挑的

  const cacheKey = name.toLowerCase() + (wantId ? '|' + wantId : '');
  const hit0 = gameArtistCache.get(cacheKey);
  if (hit0 && Date.now() - hit0.at < GAME_ARTIST_TTL) return res.json(hit0.body);

  itunesHoldUntil = Date.now() + 2 * ITUNES_GAP_MS;
  const itunes = async (path) => {
    const r = await fetch(`https://itunes.apple.com/${path}`, { signal: AbortSignal.timeout(8000) });
    if (!r.ok) throw Object.assign(new Error(`itunes ${r.status}`), { quota: r.status === 403 || r.status === 429 });
    return r.json();
  };

  try {
    // **入口用 entity=song 而不是 entity=musicArtist**:artist entity 的 artistName 是羅馬字
    // (`Yorushika`),曲目列才帶日文原名 (`ヨルシカ`) —— 這正是別的猜歌網站歌名不對的成因。
    // 一次要滿 200 筆:第一筆決定歌手,其餘用來補連動曲與列候選,不必再搜一次。
    const found = (await itunes(`search?term=${encodeURIComponent(name)}&entity=song&limit=200&country=JP`)).results || [];
    const hit = (wantId && found.find((r) => r.artistId === wantId)) || (wantId ? { artistId: wantId } : found[0]);
    if (!hit || !hit.artistId) return res.json({ error: 'no_artist' });
    const candidates = artistCandidates(found, hit.artistId);

    const songs = await itunes(`lookup?id=${hit.artistId}&entity=song&limit=200&country=JP`);
    // lookup 的第一筆是歌手本身而不是歌曲,filterArtistTracks 會因為沒有 trackName 自己跳過
    const tracks = filterArtistTracks(songs.results);
    if (!tracks.length) return res.json({ error: 'no_tracks', candidates });

    // 歌手名取「曲目列裡出現最多次的那個寫法」,再收斂成正規名 (魚韻 → サカナクション),
    // 才跟 cache 與播放狀態同一個寫法
    const tally = new Map();
    for (const t of tracks) tally.set(t.artist, (tally.get(t.artist) || 0) + 1);
    const common = [...tally.entries()].sort((a, b) => b[1] - a[1])[0][0];
    const artist = canonicalArtist(common);

    // **lookup 抓不到連動曲** —— artistId 的曲目列只有「這位歌手掛主名」的歌,別人主掛的
    // 聯名曲 (`Chevon & ヨルシカ`) 不在裡面,從 search 那份補回來。
    // **只收 artistName 含這位歌手的**,刻意不比對 trackName —— 翻唱版的歌名常常寫著原唱
    // (`春泥棒 (ヨルシカ)`),比歌名會把整批翻唱收進來。代價是「完全掛在別人名下、聯名寫法也
    // 沒出現」的客串曲仍然抓不到,那條沒有安全的判準。
    const norm = (x) => String(x || '').replace(/[\s　]+/g, '').toLowerCase();
    // 從候選挑的時候 name 是打錯/同名的那個字串,拿來比會把原本那位的歌收進來
    const want = [norm(common), norm(artist), wantId ? '' : norm(name)].filter(Boolean);
    const collabs = filterArtistTracks(found.filter((r) => {
      const a = norm(r && r.artistName);
      return a && want.some((w) => a.includes(w)) && !want.includes(a);   // 純本人的已經在 lookup 裡
    }));
    // 補進來的標 `extra: true`:**只當干擾選項,不算進「全曲目」的分母** —— search 撈到的
    // 東西沒有 lookup 那麼乾淨 (客串、合輯、別人的翻唱漏網),拿它當必須考完的清單只會讓
    // 覆蓋率永遠差幾首。
    const seen = new Set(tracks.map(titleKey));
    const own = tracks.length;
    for (const c of collabs) {
      const k = titleKey(c);
      if (seen.has(k)) continue;
      seen.add(k);
      tracks.push({ ...c, extra: true });
    }
    // 湊不出四個選項;放行的話會退回「題庫不足」,開局後才知道
    if (tracks.length < 4) return res.json({ error: 'too_few', candidates });
    // 照片:iTunes 沒有歌手像,拿搜尋首選那首歌的專輯封面當代表 (100x100 換成 400x400)
    const image = String(hit.artworkUrl100 || '').replace('100x100', '400x400');
    // count 只算本人的曲目 (連動曲是干擾項,不是「要考完的清單」)。
    // capped = 撞到 iTunes 的 200 筆上限 (看清洗前的列數,清洗後永遠小於 200),這份清單可能不全
    const body = {
      artist, image, count: own, candidates, capped: (songs.results || []).length > 200,
      tracks: tracks.map((t) => ({ ...t, artist })),
    };
    gameArtistCache.set(cacheKey, { at: Date.now(), body });   // 失敗不進快取,下次照樣重試
    res.json(body);
  } catch (e) {
    res.status(502).json({ error: e.quota ? 'quota' : 'unreachable', message: e.message });
  }
});


// 探索頁的頭像/封面。iTunes 沒有歌手像,同猜歌拿「這位歌手搜尋首選那首歌」的專輯封面。
// 結果存 artist_images 表 (查不到也存空字串),所以每位歌手一輩子只查一次;失敗 (逾時/403) 不存,下次重試。
// 歌庫的格子會一次要上百位,而 iTunes 約 20 次/分鐘就 403 —— 所以「真的要打 iTunes」的請求一律排隊、
// 間隔 ITUNES_GAP_MS,命中 DB 的不排。猜歌載入過的歌手直接用那份。
const artistImageCache = new Map();
db.run('CREATE TABLE IF NOT EXISTS artist_images (key TEXT PRIMARY KEY, image TEXT)', (err) => {
  if (err) return console.error('artist_images:', err.message);
  db.all('SELECT key, image FROM artist_images', (e, rows) => { if (!e) for (const r of rows) artistImageCache.set(r.key, r.image); });
});
const ITUNES_GAP_MS = 3500;
let itunesQueue = Promise.resolve();
// ponytail: 只排這支端點的請求;猜歌載入歌手時這裡往後讓,歌名還原則各打各的,同時大量使用才會一起撞限流
function queuedItunes(fn) {
  const run = itunesQueue
    .then(() => new Promise((r) => setTimeout(r, Math.max(0, itunesHoldUntil - Date.now()))))
    .then(fn);
  itunesQueue = run.catch(() => {}).then(() => new Promise((r) => setTimeout(r, ITUNES_GAP_MS)));
  return run;
}
app.get('/api/explore/artist-image', async (req, res) => {
  const name = String(req.query.name || '').trim();
  const title = String(req.query.title || '').trim();
  if (!name) return res.status(400).json({ error: 'bad_name' });
  const key = (name + '|||' + title).toLowerCase();
  const g = !title && gameArtistCache.get(name.toLowerCase());
  if (g && g.body.image) return res.json({ image: g.body.image });
  if (artistImageCache.has(key)) return res.json({ image: artistImageCache.get(key) });
  try {
    const image = await queuedItunes(async () => {
      if (artistImageCache.has(key)) return artistImageCache.get(key);   // 排隊期間別人查好了
      const term = title ? `${name} ${title}` : name;
      const r = await fetch(`https://itunes.apple.com/search?term=${encodeURIComponent(term)}&entity=song&limit=10&country=JP`, { signal: AbortSignal.timeout(10000) });
      if (!r.ok) throw new Error(`itunes ${r.status}`);
      const norm = (x) => String(x || '').replace(/[\s　]+/g, '').toLowerCase();
      // 歌手名要對得上才收,不然冷門歌手會拿到同名歌曲的別人的封面;有歌名時歌名也要對得上 (翻唱/卡拉OK 版另外擋)
      const results = ((await r.json()).results || []).filter((x) => norm(x.artistName).includes(norm(name)) && x.primaryGenreName !== 'カラオケ');
      const hit = title ? results.find((x) => norm(x.trackName).includes(norm(title)) || norm(title).includes(norm(x.trackName))) : results[0];
      const img = hit ? String(hit.artworkUrl100 || '').replace('100x100', '400x400') : '';
      artistImageCache.set(key, img);
      db.run('INSERT OR REPLACE INTO artist_images (key, image) VALUES (?, ?)', [key, img], () => {});
      return img;
    });
    res.json({ image });
  } catch (e) {
    res.json({ image: '' });
  }
});

app.post('/api/game/result', (req, res) => {
  const { title, artist, correct, answer_ms, mode, skipped } = req.body || {};
  if (!title || !artist) return res.status(400).json({ error: 'title and artist are required' });
  db.run(
    `INSERT INTO game_history (artist, title, correct, answer_ms, mode, skipped) VALUES (?, ?, ?, ?, ?, ?)`,
    [artist, title, correct ? 1 : 0, answer_ms || 0, mode || '', skipped ? 1 : 0],
    (err) => {
      if (err) return res.status(500).json({ error: err.message });
      res.json({ success: true });
    }
  );
});

// 存一局的成績,回「這局之前」的最佳 (沒有就 null)。同歌手 + 同玩法 + 同起點才比
app.post('/api/game/score', (req, res) => {
  const { artist, mode, start, score } = req.body || {};
  if (!artist || !['10', 'lives'].includes(mode) || !['intro', 'random'].includes(start) || !Number.isFinite(score)) {
    return res.status(400).json({ error: 'bad_score' });
  }
  const row = [String(artist), mode, start];
  db.get('SELECT MAX(score) AS best FROM game_scores WHERE artist = ? AND mode = ? AND start = ?', row, (err, r) => {
    if (err) return res.status(500).json({ error: err.message });
    db.run('INSERT INTO game_scores (artist, mode, start, score) VALUES (?, ?, ?, ?)', [...row, score], (e) => {
      if (e) return res.status(500).json({ error: e.message });
      res.json({ best: r.best });
    });
  });
});

// 5b. 資料用量與清除。
// 資料分兩類,清除只碰得到第一類:
//   可重建 —— cache / utaten_hints / lyrics_translations / word_times,清掉只是下次重抓
//              (要時間、要網路,不會永久失去)
//   不可重建 —— word_corrections (使用者手改的假名)、translation_edits (手改的譯文)、sync_offsets、artist_aliases、
//              search_overrides。這些是使用者親手打的,任何清除功能都不准碰,只顯示筆數。
// listening_history 自成一類:可清但清了回不來,前端要二次確認。
// game_history 與 listening_history 同一類 (可清但清了回不來),但刻意是獨立的 target ——
// 猜歌成績與聆聽紀錄是兩件事,清一個不該順手把另一個清掉
const CLEAR_TARGETS = {
  history: ['listening_history'],
  lyrics: ['cache', 'utaten_hints', 'lyrics_translations', 'word_times'],
  game: ['game_history', 'game_scores'],
  analysis: ['song_analysis', 'song_info', 'artist_info', 'listening_reviews', 'song_readings', 'artist_images', 'song_tags', 'artist_essays'],
};

// 手動編輯或套用過的歌詞 (markManual 標的) 是使用者的東西,清快取時留著。
const NOT_MANUAL = `COALESCE(lyrics, '') NOT LIKE '[source:ManualEdit]%'`;

// 這個 sqlite3 build 沒編 dbstat,所以用 length() 加總估算。全表掃描在幾萬筆下仍是毫秒級,不必快取
app.get('/api/db-usage', (req, res) => {
  const one = (sql) => new Promise((resolve) => {
    db.get(sql, [], (err, row) => resolve(err ? { rows: 0, bytes: 0 } : {
      rows: row.rows || 0, bytes: row.bytes || 0
    }));
  });

  // 提示/譯文那幾張表 Python 端 (db.py) 也會建,順序不保證 —— 所以分開查,
  // 少一張表只會少算那一份,不會把歌詞的數字一起吃掉
  Promise.all([
    one(`SELECT SUM(${NOT_MANUAL}) AS rows, COALESCE(SUM(LENGTH(artist) + LENGTH(title) + LENGTH(lyrics)), 0) AS bytes FROM cache`),
    one(`SELECT COUNT(*) AS rows, COALESCE(SUM(LENGTH(data)), 0) AS bytes FROM utaten_hints`),
    one(`SELECT COUNT(*) AS rows, COALESCE(SUM(LENGTH(data)), 0) AS bytes FROM lyrics_translations`),
    one(`SELECT COUNT(*) AS rows, COALESCE(SUM(LENGTH(data)), 0) AS bytes FROM word_times`),
    one(`SELECT COUNT(*) AS rows,
                COALESCE(SUM(LENGTH(artist) + LENGTH(title) + LENGTH(COALESCE(album, '')) + 12), 0) AS bytes
         FROM listening_history`),
    one(`SELECT (SELECT COUNT(*) FROM word_corrections)
              + (SELECT COUNT(*) FROM translation_edits)
              + (SELECT COUNT(*) FROM sync_offsets)
              + (SELECT COUNT(*) FROM artist_aliases)
              + (SELECT COUNT(*) FROM search_overrides)
              + (SELECT COUNT(*) FROM cache WHERE NOT (${NOT_MANUAL})) AS rows, 0 AS bytes`),
    one(`SELECT COUNT(*) AS rows, 0 AS bytes FROM game_history`),
    one(`SELECT COUNT(*) AS rows, COALESCE(SUM(LENGTH(data)), 0) AS bytes FROM song_analysis`),
    ...['song_info', 'artist_info', 'song_readings', 'listening_reviews', 'song_tags', 'artist_essays'].map((t) =>
      one(`SELECT 0 AS rows, COALESCE(SUM(LENGTH(data)), 0) AS bytes FROM ${t}`)),
  ]).then(([cache, uta, trans, words, history, manual, game, songs, ...background]) => {
    const analysis = { rows: songs.rows, bytes: background.reduce((n, b) => n + b.bytes, songs.bytes) };
    // 對使用者而言「歌詞快取」就是一首歌的全部衍生資料,提示/譯文/逐字時間不另外列一項
    const lyrics = { rows: cache.rows, bytes: cache.bytes + uta.bytes + trans.bytes + words.bytes };
    // 實際佔用要含 WAL —— 剛寫入的資料還在 -wal 裡,只看主檔會少算
    let file = 0;
    for (const p of [DB_PATH, DB_PATH + '-wal']) {
      try { file += fs.statSync(p).size; } catch (e) {}
    }
    res.json({ file, lyrics, history, manual, game, analysis });
  });
});

app.post('/api/db-clear', (req, res) => {
  const tables = CLEAR_TARGETS[req.body && req.body.target];
  if (!tables) return res.status(400).json({ error: 'Invalid target' });

  db.serialize(() => {
    // callback 不能省:utaten_hints 這類是 Python 端建的,Python 還沒跑過的
    // 全新安裝上不存在。沒 callback 的話 node-sqlite3 會把 "no such table" 丟成
    // 未捕捉例外,整個 server 就掛了 —— 少一張表當作已經清乾淨即可
    // 記憶體快取沒清的話,已刪的歌詞還是會被吐出來
    if (req.body.target === 'lyrics') {
      db.run(`DELETE FROM cache WHERE ${NOT_MANUAL}`, [], () => {});
      // 這時 cache 裡只剩手動的,它們的注音/譯文/逐字也一起留
      for (const t of tables.filter((x) => x !== 'cache')) {
        db.run(`DELETE FROM ${t} WHERE NOT EXISTS
                (SELECT 1 FROM cache c WHERE c.artist = ${t}.artist AND c.title = ${t}.title)`, [], () => {});
      }
      furiganaCache.clear();
      itunesCache.clear();
      // 「這次開啟期間已經試過」的記號也要清,不然清完之後譯文/逐字到重開前都不會再補抓
      translationJobs.clear();
      notFoundAt.clear();
      inlineRetried.clear();
    } else {
      for (const t of tables) db.run(`DELETE FROM ${t}`, [], () => {});
    }
    if (req.body.target === 'analysis') artistImageCache.clear();
    // 不 VACUUM 的話 SQLite 只把頁面標成可重用,檔案不會變小 —— 使用者按清除就是要看到變小
    db.run('VACUUM', (err) => {
      if (err) return res.status(500).json({ error: err.message });
      res.json({ success: true, cleared: tables });
    });
  });
});

// 5c. 備份與還原。
// 資料只存在這台電腦上,沒有雲端同步 —— 換電腦或重灌時,不可重建的那一類 (手改的假名、
// 時間軸校正、歌手別名、搜尋覆寫) 全部會消失。備份就是為了那些東西存在的。
//
// 做法刻意不引入 zip 函式庫:`VACUUM INTO` 產生一份壓實過、且與 WAL 一致的單檔快照,
// 再把 settings.json 的內容塞進那個檔案自己的一張 meta 表 —— 備份因此仍然是「一個 .db 檔」。
const BACKUP_META = '_backup_meta';
// 還原後這支 server 的 db 連線已經關掉,任何後續查詢都會炸;擋在最前面比讓它半死不活好
let restoring = false;

// 聆聽紀錄匯出成 CSV。**跟 `/api/backup` 是兩件事**:那個是給程式還原的整庫快照 (二進位、
// 含使用者手打的資料),這個是給人讀的一張表 —— 丟進 Excel 或自己寫腳本分析都行。
// 直接串流成字串不落地:一筆 31 bytes,幾千筆也才幾百 KB。
app.get('/api/history.csv', (req, res) => {
  db.all(`SELECT played_at, artist, title, base_title, album, duration
          FROM listening_history ORDER BY played_at ASC`, [], (err, rows) => {
    if (err) return res.status(500).json({ error: err.message });
    // 逗號、引號、換行三種都要處理 —— 日文歌名裡的全形逗號無所謂,但譯名/備註可能有半形的
    const q = (v) => {
      const s = v === null || v === undefined ? '' : String(v);
      return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
    };
    // base_title 是剝掉 `(Live)`/`(feat. …)` 尾綴的 generated column,統計都 GROUP BY 它 ——
    // 一起匯出,自己算的時候才跟站上的排行榜對得起來
    const head = ['played_at', 'artist', 'title', 'base_title', 'album', 'duration_sec'];
    const body = rows.map(r => [r.played_at, r.artist, r.title, r.base_title, r.album, r.duration].map(q).join(','));
    const d = new Date();
    const pad = (n) => String(n).padStart(2, '0');
    const name = `Kanaric-history-${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}.csv`;
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="${name}"`);
    // **BOM 不能省**:Excel 開沒有 BOM 的 UTF-8 CSV 會用系統 codepage 解,日文歌名整片亂碼
    res.send('﻿' + [head.join(','), ...body].join('\r\n'));
  });
});

app.get('/api/backup', (req, res) => {
  if (restoring) return res.status(503).json({ error: '正在還原,請重新啟動 Kanaric' });
  // 暫存檔放在 DB 旁邊而不是系統 temp:同一個磁碟區才能用 rename,也不會被防毒中途攔走
  const tmp = `${DB_PATH}.backup-${Date.now()}`;
  const cleanup = () => { try { fs.unlinkSync(tmp); } catch (e) {} };

  db.run('VACUUM INTO ?', [tmp], (err) => {
    if (err) return res.status(500).json({ error: err.message });

    const meta = new sqlite3.Database(tmp, (e) => {
      if (e) { cleanup(); return res.status(500).json({ error: e.message }); }
      meta.serialize(() => {
        meta.run(`CREATE TABLE IF NOT EXISTS ${BACKUP_META} (key TEXT PRIMARY KEY, value TEXT)`);
        const put = meta.prepare(`INSERT OR REPLACE INTO ${BACKUP_META} (key, value) VALUES (?, ?)`);
        put.run('app', 'Kanaric');
        put.run('version', APP_VERSION);
        put.run('created_at', new Date().toISOString());
        put.run('settings', JSON.stringify(readSettings()));
        put.finalize(() => meta.close(() => {
          // 用本地日期而不是 toISOString():台灣凌晨備份會被標成前一天,看起來像拿錯檔案
          const d = new Date();
          const pad = (n) => String(n).padStart(2, '0');
          const name = `Kanaric-backup-${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}.db`;
          res.download(tmp, name, () => cleanup());
        }));
      });
    });
  });
});

// 上傳走 raw body 而不是 multipart:前端直接把 File 當 body 送,就不必為了一支路由裝 multer
app.post('/api/restore', express.raw({ type: 'application/octet-stream', limit: '1gb' }), (req, res) => {
  if (restoring) return res.status(503).json({ error: '正在還原,請重新啟動 Kanaric' });
  if (!req.body || !req.body.length) return res.status(400).json({ error: '沒有收到檔案' });

  const incoming = `${DB_PATH}.incoming-${Date.now()}`;
  try { fs.writeFileSync(incoming, req.body); }
  catch (e) { return res.status(500).json({ error: e.message }); }
  const drop = () => { try { fs.unlinkSync(incoming); } catch (e) {} };

  // 先驗證再動現有資料:隨便一個 .db 檔 (或根本不是 db 的檔案) 都不該蓋掉使用者的東西
  const probe = new sqlite3.Database(incoming, sqlite3.OPEN_READONLY, (e) => {
    if (e) { drop(); return res.status(400).json({ error: '這不是有效的資料庫檔案' }); }
    probe.get(`SELECT value FROM ${BACKUP_META} WHERE key = 'app'`, [], (e2, row) => {
      probe.close();
      if (e2 || !row || row.value !== 'Kanaric') {
        drop();
        return res.status(400).json({ error: '這不是 Kanaric 的備份檔' });
      }
      probe2();
    });
  });

  function probe2() {
    const p = new sqlite3.Database(incoming, sqlite3.OPEN_READONLY);
    p.get(`SELECT value FROM ${BACKUP_META} WHERE key = 'settings'`, [], (e, row) => {
      p.close(() => swap(row && row.value));
    });
  }

  function swap(settingsJson) {
    restoring = true;
    // 現有資料先留一份再蓋 —— 還原是不可逆動作,使用者選錯檔案時要有東西可以救。
    // .bak-* 已在 .gitignore 裡
    const rescue = `${DB_PATH}.bak-restore-${Date.now()}`;
    const canRelaunch = typeof global.relaunchApp === 'function';
    // 用 VACUUM INTO 而不是複製主檔:最近寫的資料可能還在 -wal 裡 (python 也連著同一個檔,關連線不保證併回去)。
    // 資料庫本身壞掉時 VACUUM 會失敗,那正是最需要還原的時候,退回直接複製
    db.run('VACUUM INTO ?', [rescue], (vacErr) => db.close((closeErr) => {
      if (closeErr) { restoring = false; drop(); return res.status(500).json({ error: closeErr.message }); }
      try {
        if (vacErr) fs.copyFileSync(DB_PATH, rescue);
      } catch (e) {
        drop();
        return failed(e, false);
      }
      try {
        fs.copyFileSync(incoming, DB_PATH);
        // WAL/SHM 是舊資料庫的日誌,留著會讓 SQLite 拿舊內容覆蓋剛還原的檔案
        for (const suffix of ['-wal', '-shm']) {
          try { fs.unlinkSync(DB_PATH + suffix); } catch (e) {}
        }
        if (settingsJson) {
          try { writeSettings(JSON.parse(settingsJson)); } catch (e) {}
        }
      } catch (e) {
        drop();
        return failed(e, true);
      }
      drop();
      pruneRescues();
      // 連線已關,這支 server 不能再服務了。桌面版自己重開,純 node 只能請使用者動手
      res.json({ success: true, rescue: path.basename(rescue), relaunching: canRelaunch });
      if (canRelaunch) setTimeout(() => global.relaunchApp(), 800);
    }));

    // 換檔途中失敗 (磁碟滿、檔案被鎖):把原本的資料放回去。連線已經關了,成不成功都得重開
    function failed(e, putBack) {
      console.error('還原失敗:', e.message);
      let kept = true;
      if (putBack) {
        try {
          fs.copyFileSync(rescue, DB_PATH);
          for (const suffix of ['-wal', '-shm']) { try { fs.unlinkSync(DB_PATH + suffix); } catch (e2) {} }
        } catch (e2) { kept = false; }
      }
      const state = kept ? '原本的資料還在' : `原本的資料在 ${path.basename(rescue)}`;
      res.status(500).json({
        error: `${e.message}。${state}，${canRelaunch ? 'Kanaric 會重新啟動' : '請重新啟動 Kanaric'}`,
      });
      if (canRelaunch) setTimeout(() => global.relaunchApp(), 5000);   // 留時間看訊息
    }
  }

  // 救援檔只留最近 3 份。只碰 .bak-restore- 開頭的,別的 .bak-* 是批次腳本留的
  function pruneRescues() {
    try {
      const dir = path.dirname(DB_PATH), prefix = path.basename(DB_PATH) + '.bak-restore-';
      fs.readdirSync(dir).filter((f) => f.startsWith(prefix) && /^\d+$/.test(f.slice(prefix.length)))
        .sort((a, b) => b.slice(prefix.length) - a.slice(prefix.length)).slice(3)
        .forEach((f) => fs.unlinkSync(path.join(dir, f)));
    } catch (e) {}
  }
});

// 6. 靈動島開關
// 島是 Electron 主進程的一個視窗 (web-app/island.js),不是獨立進程,所以這裡只轉呼叫
// 主進程掛上來的 global。純 node (npm start) 沒有主進程,回 available:false 讓 UI 自己說明。
app.get('/api/island/status', (req, res) => {
  res.json({
    available: typeof global.isIslandOpen === 'function',
    isRunning: typeof global.isIslandOpen === 'function' ? global.isIslandOpen() : false
  });
});

app.post('/api/island/reset-position', (req, res) => {
  if (typeof global.resetIslandPosition !== 'function') {
    return res.json({ success: false, available: false });
  }
  global.resetIslandPosition();
  res.json({ success: true });
});

app.post('/api/island/toggle', (req, res) => {
  if (typeof global.isIslandOpen !== 'function') {
    return res.json({ success: false, available: false, error: '靈動島需要桌面版 Kanaric' });
  }
  try {
    // 設定選單的開關帶 open (要開還是要關);播放列按鈕與快捷鍵不帶 = 切換
    const now = global.isIslandOpen();
    const want = req.body && typeof req.body.open === 'boolean' ? req.body.open : !now;
    if (want !== now) { if (want) global.openIsland(); else global.closeIsland(); }
    res.json({ success: true, available: true, action: want ? 'started' : 'stopped' });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// 7. Editor APIs
app.get('/api/lyrics/raw', (req, res) => {
  const { title, artist, plain } = req.query;
  db.get('SELECT lyrics FROM cache WHERE title = ? AND artist = ?', [title, artist], async (err, row) => {
    if (err) return res.status(500).json({ error: err.message });
    // 編輯器要的旗標:這份是不是手動存的 (刪了救不回來)、這首有沒有標記無歌詞
    const flags = {
      manual: !!(row && row.lyrics && row.lyrics.startsWith('[source:ManualEdit]')),
      noLyrics: !!(await getNoLyrics(artist, title)),
    };
    if (row && row.lyrics) {
      row.lyrics = toTraditional(row.lyrics);
      let showFurigana = true;
      if (fs.existsSync(SETTINGS_FILE)) {
        try {
          const setts = JSON.parse(fs.readFileSync(SETTINGS_FILE, 'utf8'));
          if (setts.show_furigana === false || setts.show_furigana === "false") {
            showFurigana = false;
          }
        } catch(e) {}
      }
      if (plain === 'true' || !showFurigana) {
        res.json({ lyrics: row.lyrics, ...flags });
      } else {
        const injected = await injectFurigana(artist, title, row.lyrics);
        res.json({ lyrics: injected, ...flags });
      }
    } else {
      res.json({ lyrics: "", ...flags });
    }
  });
});

app.post('/api/lyrics/update', (req, res) => {
  const { title, artist, lyrics } = req.body;
  if (!title || !artist || !lyrics) return res.status(400).json({ error: 'Missing fields' });
  // 使用者自己打的字:原樣存 (不轉繁),但要標成手動,否則之後的自動重抓會把它換掉
  const manual = markManual(lyrics);
  db.run('INSERT OR REPLACE INTO cache (artist, title, lyrics) VALUES (?, ?, ?)', [artist, title, manual], async (err) => {
    if (err) return res.status(500).json({ error: err.message });
    await clearNoLyrics(artist, title);
    markJobCurrent(artist, title, lyrics);
    notFoundAt.delete(jobKey(artist, title));
    res.json({ success: true });   // 不等注音:python 要一兩秒,而編輯器用不到結果
    rebroadcastLyrics(artist, title);
  });
});

// 外來的歌詞 (貼上、備選) 放進編輯區之前先整理:轉繁體、標出製作人員列。**不寫資料庫** ——
// 存檔那支 (/update) 刻意不標,不然使用者取消的勾會在存檔時被打回去。
app.post('/api/lyrics/prepare', (req, res) => {
  const { title, lyrics } = req.body;
  if (!lyrics) return res.status(400).json({ error: 'Missing lyrics' });
  res.json({ lyrics: autoMarkTitleLines(toTraditional(String(lyrics)), title) });
});

// current / reference 是歌詞行的陣列 (純文字,不含時間戳);回來的 curr / ref 是行索引
app.post('/api/lyrics/diff', (req, res) => {
  const { current, reference } = req.body;
  if (!Array.isArray(current) || !Array.isArray(reference) || !current.length || !reference.length) {
    return res.status(400).json({ error: 'Missing lyrics' });
  }

  const pyProcess = spawnPy(['diff']);
  let outData = '';
  let errData = '';

  pyProcess.stdout.on('data', (data) => outData += data.toString());
  pyProcess.stderr.on('data', (data) => errData += data.toString());

  pyProcess.on('close', (code) => {
    if (code !== 0) {
      console.error('歌詞比對失敗：', errData);
      return res.status(500).json({ error: 'Diff processing failed' });
    }
    try {
      const diffs = JSON.parse(outData);
      res.json({ diffs });
    } catch (e) {
      res.status(500).json({ error: 'Invalid diff output' });
    }
  });

  pyProcess.stdin.write(JSON.stringify({ current, reference }));
  pyProcess.stdin.end();
});


const server = http.createServer(app);
const wss = new WebSocketServer({
  server,
  // B4:雲端那台沒有媒體監控,也沒有任何正當的 WebSocket 客戶端 (行動版只打 /api/lyrics),
  // 一律拒絕。upgrade 不經過 express middleware,所以上面那道允許清單擋不到這裡。
  verifyClient: (info) => !CLOUD && (
    !info.origin && !info.req?.headers?.origin
      ? true
      : isAllowedOrigin(info.origin || info.req?.headers?.origin || '')
  ),
});

wss.on('connection', (ws) => {

  let currentSettings = {};
  if (fs.existsSync(SETTINGS_FILE)) {
    try { currentSettings = JSON.parse(fs.readFileSync(SETTINGS_FILE, 'utf8')); } catch (e) {}
  }
  if (currentSettings.island_lines === undefined) currentSettings.island_lines = 2;

  ws.send(JSON.stringify({ type: 'init', state: currentMediaState, settings: currentSettings }));
  ws.send(JSON.stringify({ type: 'game_state', active: isGameActive() }));

  // 「猜歌遊戲進行中」綁在遊戲頁自己的連線上,不用旗標檔也不用逾時 ——
  // 關頁/重整/當掉都會斷線,旗標自動歸零,不會卡成「聆聽紀錄永久停寫」。
  ws.on('message', (raw) => {
    let msg;
    try { msg = JSON.parse(raw); } catch (e) { return; }
    if (!msg) return;
    if (msg.type === 'game_active') {
      const active = !!msg.active;
      if (ws.isGame === active) return;
      ws.isGame = active;
      global.broadcast({ type: 'game_state', active: isGameActive() });
      syncIslandHidden();
    }
  });

  ws.on('close', () => {
    // 遊戲頁直接關掉時,島要自己開回來並解除遮蔽
    if (ws.isGame) {
      global.broadcast({ type: 'game_state', active: isGameActive() });
      syncIslandHidden();
    }
  });
});

// 任何一個連線掛著旗標就算進行中 (同時開兩個遊戲頁不會互相取消)
function isGameActive() {
  for (const c of wss.clients) if (c.isGame && c.readyState === 1) return true;
  return false;
}

// 猜歌開始就把靈動島整個收起來:島上的字雖然已經換成「猜歌中」,但它是置頂視窗,
// 遊戲期間擋在畫面上沒有任何用處。
// **只有「是我們收起來的」才自動開回來** —— 使用者本來就沒開島的話,離開時不該自作主張
// 生一個出來。
let islandHiddenByPage = false;
function syncIslandHidden() {
  if (typeof global.isIslandOpen !== 'function') return;   // 純 node (npm start) 沒有主進程
  const hide = isGameActive();
  try {
    if (hide && global.isIslandOpen()) {
      islandHiddenByPage = true;
      global.closeIsland();
    } else if (!hide && islandHiddenByPage) {
      islandHiddenByPage = false;
      global.openIsland();
    }
  } catch (e) { console.error('切換靈動島失敗:', e.message); }
}

global.broadcast = function(message) {
  const msgStr = JSON.stringify(message);
  wss.clients.forEach(client => {
    if (client.readyState === 1 /* WebSocket.OPEN */) client.send(msgStr);
  });
};

// 只綁 127.0.0.1,不綁 0.0.0.0:API 全無認證,同網段的人若能打進來就能改設定、
// 清資料庫、把備份還原成別的東西。靈動島與網頁前端都走 localhost,不受影響。
// 純 node (npm start) 沒有 electron 的 findFreePort,5720 被占會直接 EADDRINUSE 崩
// (而且是 WebSocketServer 那邊先炸)。先探一次:preferred 空就用它,被占就讓 OS 指派。
// 先探再 listen 一次,避開 bind 後才拋 error 的處理。electron 已先設好空閒 PORT,所以
// 打包版第一探就中、行為不變。ALLOWED_ORIGINS 要跟著加實際 port,否則同源守門會把
// dashboard 自己的 /api 當跨站擋掉。
function findFreePort(preferred) {
  return new Promise((resolve) => {
    const t = net.createServer();
    t.once('error', () => {
      const t2 = net.createServer();
      t2.listen(0, '127.0.0.1', () => { const p = t2.address().port; t2.close(() => resolve(p)); });
    });
    // ponytail: close→listen 之間有極小 TOCTOU 窗口,單機桌面 app 可忽略 (同 electron.js)
    t.listen(preferred, '127.0.0.1', () => {
      const p = t.address().port;
      t.close(() => resolve(p));
    });
  });
}
// B2:雲端模式綁 0.0.0.0 且用 Render 指定的那個 PORT (換一個 port 它就探測不到、判定部署失敗),
// 所以**不能**走 findFreePort。上面那段「不綁 0.0.0.0」的理由在雲端不成立:允許清單已經把
// 所有寫入路由與 /api/settings 變成 404,那台除了可重建的歌詞快取什麼都沒有。
if (CLOUD) {
  server.listen(PORT, '0.0.0.0', () => {
    console.log(`[cloud] 唯讀歌詞服務 listening on 0.0.0.0:${PORT}`);
  });
} else {
  findFreePort(PORT).then((p) => {
    ALLOWED_ORIGINS.add(`http://localhost:${p}`);
    ALLOWED_ORIGINS.add(`http://127.0.0.1:${p}`);
    server.listen(p, '127.0.0.1', () => {
      console.log(`Kanaric 已啟動：http://localhost:${p}`);
    });
  });
}

module.exports = { app, db, server, wss };
