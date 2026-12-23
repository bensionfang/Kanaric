/**
 * 搜尋歌詞的主流程:來源順序、寫入保護、負快取、換歌取消、備選清單。不打網路。
 *
 *   node tests/test_lyrics_search.js
 *
 * child_process.spawn 換成假的 pytools (照 world 的設定回 JSON),fetch 換成假的 lrclib。
 */
const PORT = process.env.PORT || '5743';
process.env.PORT = PORT;
const fs = require('fs');
const os = require('os');
const path = require('path');
const { EventEmitter } = require('events');
const { PassThrough } = require('stream');
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'kanaric-search-'));
process.env.DB_PATH = path.join(TMP, 'test.db');
process.env.DATA_DIR = TMP;
process.env.LYRICS_SETTINGS_PATH = path.join(TMP, 'settings.json');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
// 每個測試自己改:cn = 單一來源那條路 (收 stdin 的 q)、all = 備選那條、fb = 備援、lrc = lrclib
let world;
const calls = [];
const reset = (w = {}) => { calls.length = 0; world = { cn: () => ({ success: false, failed: [] }), all: () => ({ success: true, results: [], failed: [] }), fb: () => ({ success: false }), lrc: () => null, delay: 20, ...w }; };
reset();

require('child_process').spawn = (cmd, args) => {
  const a = args[0].endsWith('pytools.py') ? args.slice(1) : args;
  const p = new EventEmitter();
  Object.assign(p, { stdin: new PassThrough(), stdout: new PassThrough(), stderr: new PassThrough(), kill() {} });
  if (a[0] === 'monitor') return p;
  let input = '';
  p.stdin.on('data', (d) => { input += d; });
  const reply = async () => {
    const q = input ? JSON.parse(input) : {};
    let out;
    if (a[0] === 'furigana') out = { success: true, lyrics: q.lyrics };
    else if (a[0] === 'cnlyrics') { if (q.source !== 'all') calls.push(`cn:${q.source}${q.titleOnly ? ':title' : ''}`); await sleep(world.delay); out = (q.source === 'all' ? world.all : world.cn)(q); }
    else if (a[0] === 'fallback') { calls.push('fb'); await sleep(world.delay); out = world.fb(a); }
    if (out === 'crash') {      // 啟動失敗 + stdin 寫不進去,這兩個事件沒人聽就會炸掉整個 server
      p.emit('error', new Error('ENOENT'));
      p.stdin.emit('error', new Error('write EOF'));
    } else {
      // 故意切在多位元組字中間:逐塊解碼會變亂碼
      const buf = Buffer.from(JSON.stringify(out || {}));
      for (let i = 0; i < buf.length; i += 7) p.stdout.write(buf.subarray(i, i + 7));
    }
    p.stdout.end(); p.stderr.end();
    p.stdout.on('end', () => p.emit('close', 0));
    if (out === 'crash') p.emit('close', 1);
  };
  if (['cnlyrics', 'furigana'].includes(a[0])) p.stdin.on('end', reply); else setImmediate(reply);
  return p;
};

const realFetch = global.fetch;
const json = (status, body) => new Response(JSON.stringify(body), { status });
global.fetch = async (url, opts) => {
  const u = String(url);
  if (/^http:\/\/(localhost|127\.0\.0\.1)/.test(u)) return realFetch(url, opts);
  if (!u.includes('lrclib.net')) throw new Error('offline');
  calls.push(u.includes('/api/get') ? 'lrc:get' : 'lrc:search');
  const r = world.lrc(u);
  if (r === 'down') throw new Error('offline');
  return r ? json(200, r) : u.includes('/api/get') ? json(404, {}) : json(200, []);
};

require('../web-app/server.js');

const BASE = `http://localhost:${PORT}`;
let failed = 0;
const check = (ok, label, detail) => {
  if (!ok) failed++;
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${ok || detail === undefined ? '' : `: ${JSON.stringify(detail)}`}`);
};
const qs = (o) => new URLSearchParams(o).toString();
const get = (p, q) => realFetch(`${BASE}${p}?${qs(q)}`).then(async (r) => ({ status: r.status, ...(await r.json()) }));
const post = (p, body) => realFetch(BASE + p, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }).then(async (r) => ({ status: r.status, ...(await r.json()) }));
const raw = async (title) => (await get('/api/lyrics/raw', { title, artist: '歌手', plain: 'true' })).lyrics;
const find = (title, extra = {}) => get('/api/lyrics/fetch', { title, artist: '歌手', ...extra });
const play = (title, duration = 200) => global.handleMediaUpdate({ title, artist: '歌手', duration, position: 1, is_playing: true, source: 'Spotify.exe' });
const cnHit = (lyrics, source = 'NetEase', extra = {}) => () => ({ success: true, lyrics, source, failed: [], ...extra });
const LRC = (t) => `[00:01.00]${t}\n[00:05.00]二行目のことば\n[00:09.00]三行目のことば`;

async function run() {
  for (let i = 0; i < 50; i++) { try { await realFetch(`${BASE}/api/songs`); break; } catch (e) { await sleep(100); } }
  const sent = [];
  const realBroadcast = global.broadcast;
  global.broadcast = (m) => { sent.push(m); return realBroadcast && realBroadcast(m); };

  // --- 來源串接 ---
  reset({ cn: cnHit(LRC('日本語のうた')) });
  const [x, y] = await Promise.all([find('同時のうた'), find('同時のうた')]);
  check(x.lyrics.includes('日本語のうた') && y.lyrics.includes('日本語のうた'), '切在多位元組字中間也不會變亂碼', x.lyrics);
  check(calls.join() === 'cn:QQMusic', '兩端同時問同一首只搜一次,掉到偏好來源就直接收', calls);

  reset();
  const none = await find('ないうた');
  check(none.source === 'not_found' && calls.join() === 'cn:QQMusic,lrc:get,lrc:search,fb', '都沒有:三家只問一輪,lrclib 在備援前面', calls);
  check(!sent.some((m) => m.type === 'lyrics_updated' && m.title === 'ないうた'), '沒找到不廣播空歌詞');
  calls.length = 0;
  await find('ないうた');
  check(calls.length === 0, '10 分鐘內不再搜一次', calls);
  await find('ないうた', { retry: '1' });
  check(calls.length > 0, '重新載入 (retry) 會再搜');

  reset({ lrc: () => 'down' });
  check((await find('だんせん')).source === 'error', 'lrclib 連不上又全空 = error');
  calls.length = 0;
  await find('だんせん');
  check(calls.length > 0, '斷網不算「找過了」');

  const placeholder = '[00:01.00]纯音乐，请欣赏';
  reset({ cn: (q) => cnHit(placeholder, q.source === 'QQMusic' ? 'Kugou' : q.source)(), lrc: () => ({ syncedLyrics: LRC('本物のうた') }) });
  check((await find('にじ')).lyrics.includes('本物のうた'), '佔位文字:換下一家');
  reset({ cn: cnHit(placeholder, 'Kugou') });
  check((await find('じゅんおんがく')).lyrics.includes('純音樂'), '全部都只有佔位文字才用它');
  check(!calls.includes('fb'), '純音樂:lrclib 也沒有就不跑備援', calls);
  reset({ cn: cnHit(placeholder, 'Kugou', { none: ['QQMusic', 'NetEase'] }) });
  await find('じゅんおんがく2');
  check(calls.filter((c) => c.startsWith('cn')).join() === 'cn:QQMusic', '已經確定沒有的來源不再問一輪', calls);
  reset({ cn: cnHit(placeholder, 'Kugou'), lrc: () => 'down' });
  await find('じゅんおんがく3');
  check(calls.includes('fb'), 'lrclib 沒問到:照跑備援', calls);

  reset({ cn: cnHit(LRC('長いばん'), 'QQMusic', { weak: true }), lrc: () => ({ syncedLyrics: LRC('合うばん') }) });
  check((await find('ながさ1')).lyrics.includes('合うばん'), '時長差太多的先問別家');
  reset({ cn: cnHit(LRC('長いばん'), 'QQMusic', { weak: true }) });
  check((await find('ながさ2')).lyrics.includes('長いばん'), '別家都沒有才用時長差太多的');

  fs.writeFileSync(process.env.LYRICS_SETTINGS_PATH, '{}');
  await post('/api/settings', { preferred_source: 'Lrclib' });
  reset({ cn: cnHit(LRC('三家のうた')) });
  check((await find('ゆうせん')).lyrics.includes('三家のうた') && calls[0] === 'lrc:get', '優先 Lrclib 沒中會補問中國三家', calls);
  await post('/api/settings', { preferred_source: 'NetEase' });

  reset({ lrc: (u) => u.includes('/api/get') ? { duration: 300, syncedLyrics: LRC('べつのうた') }
    : [{ trackName: 'さがす', artistName: 'x', duration: 201, syncedLyrics: LRC('さがしたうた') }] });
  play('さがす');
  check((await find('さがす')).lyrics.includes('さがしたうた'), 'lrclib 時長不合:改用搜尋,±3 秒才收');

  reset({ cn: (q) => (q.titleOnly ? cnHit(LRC('歌名だけ'))() : { success: false, failed: [] }) });
  play('なまえ');
  check((await find('なまえ')).lyrics.includes('歌名だけ'), '都沒有時只用歌名再試');

  reset({ cn: () => 'crash', fb: () => 'crash' });
  await find('こわれた');
  check((await realFetch(`${BASE}/api/songs`)).ok, 'python 啟動失敗 / stdin 寫不進去,server 還活著');

  // --- 換歌 ---
  reset();
  play('つぎつぎ');
  const skipped = find('つぎつぎ');
  await sleep(100);
  play('べつ');
  check((await skipped).source === 'cancelled' && calls.length === 0, '0.6 秒內換歌:一家都不問', calls);
  reset({ delay: 300 });
  play('とちゅう');
  const mid = find('とちゅう');
  await sleep(750);
  play('べつ');
  check((await mid).source === 'cancelled' && calls.join() === 'cn:QQMusic', '搜到一半換歌:剩下的來源不問', calls);

  // --- 不蓋掉使用者的歌詞 ---
  reset({ cn: cnHit(LRC('自動のうた')), delay: 300 });
  const racing = find('てうち');
  await sleep(100);
  await post('/api/lyrics/update', { title: 'てうち', artist: '歌手', lyrics: '[source:NetEase]\n[00:01.00]手で打った' });
  check((await racing).lyrics.includes('手で打った'), '搜尋途中存檔:回的是使用者那份');
  check((await raw('てうち')).startsWith('[source:ManualEdit]\n[source:NetEase]'), '編輯器存檔標成手動,原來源留著', await raw('てうち'));
  await post('/api/lyrics/update', { title: 'てうち', artist: '歌手', lyrics: await raw('てうち') });
  check((await raw('てうち')).match(/ManualEdit/g).length === 1, '再存一次不會疊出第二行標記');

  await post('/api/search-override', { title: 'てうち', artist: '歌手', searchTitle: '別名', searchArtist: '' });
  check((await raw('てうち')).includes('手で打った'), '記住關鍵字不刪手動歌詞');
  check((await get('/api/search-override', { title: 'てうち', artist: '歌手' })).searchTitle === '別名', '讀得回記住的關鍵字');
  const cleared = await post('/api/search-override', { title: 'てうち', artist: '歌手', searchTitle: 'てうち', searchArtist: '歌手' });
  check(cleared.cleared && (await get('/api/search-override', { title: 'てうち', artist: '歌手' })).searchTitle === '', '跟原名一樣 = 清除');
  await post('/api/search-override', { title: '同時のうた', artist: '歌手', searchTitle: '同時のうた', searchArtist: '歌手' });
  check((await raw('同時のうた')).includes('日本語のうた'), '本來就沒記過:不刪快取');

  await post('/api/lyrics/no-lyrics', { title: 'てうち', artist: '歌手', marked: true });
  await post('/api/lyrics/custom', { title: 'てうち', artist: '歌手', lyrics: LRC('えらんだ') });
  check((await find('てうち')).lyrics.includes('えらんだ'), '套用備選會解除無歌詞標記');

  // --- 快取裡是壞的:先回舊的,背景換 ---
  reset({ cn: cnHit(LRC('なおった')), delay: 200 });
  await post('/api/lyrics/save', { title: 'ふるい', artist: '歌手', lyrics: `[source:Kugou]\n${placeholder}` });
  play('ふるい');
  sent.length = 0;
  const t0 = Date.now();
  const old = await find('ふるい');
  check(old.source === 'cache' && old.lyrics.includes('純音樂') && Date.now() - t0 < 190, '先回快取,不等重抓', Date.now() - t0);
  await sleep(500);
  const upd = sent.find((m) => m.type === 'lyrics_updated' && m.refreshed);
  check(upd && upd.lyrics.includes('なおった'), '背景抓到比較好的才推播 (refreshed)');

  // --- 備選清單 ---
  const all = [
    { lyrics: LRC('いち'), source: 'NetEase', matched: { title: 'えら (Live)', artist: '歌手', duration: 260 } },
    { lyrics: LRC('に'), source: 'QQMusic', word: true, matched: { title: 'Alive', artist: '歌手B', duration: 201 } },
    { lyrics: LRC('に'), source: 'Kugou', matched: { title: 'えら', artist: '歌手', duration: 201 } },
  ];
  reset({ all: () => ({ success: true, results: all, failed: ['Kugou'] }), lrc: () => 'down' });
  play('えら');
  const { options } = await get('/api/lyrics/options', { title: 'えら', artist: '歌手' });
  check(options.length === 2, '同一份歌詞只列一次', options.map((o) => o.provider));
  check(options[0].title === 'Alive' && options[0].artist === '歌手B' && options[0].durDiff === 0, '顯示配到的歌名,Alive 不算 Live 版', options[0]);
  check(options[1].durDiff === 60, '長度差 3 秒以上標出來,往後排', options[1]);
  const st = await get('/api/lyrics/options/state', { title: 'えら', artist: '歌手', brief: '1' });
  check(st.failed === true && st.options[0].lineCount === 3 && st.options[0].lyrics === undefined, '有來源沒問到要說;brief 給行數不給內文', st);
  const pick = await get('/api/lyrics/pick', { title: 'えら', artist: '歌手', id: st.options[1].id });
  check(pick.lyrics.includes('いち'), '用內容指紋挑,不是位置');
  check((await get('/api/lyrics/pick', { title: 'えら', artist: '歌手', id: 'nope' })).status === 409, '那份不在了回 409');

  // 行動版:歌曲長度由手機帶 (雲端那台不知道在播什麼);來源連不上不能說成「找不到」
  const own = await get('/api/lyrics/options', { title: 'えら', artist: '歌手', duration_ms: '260000', force: '1' });
  check(own.options[0].durDiff === 0 && own.options[1].durDiff === -59, '帶了 duration_ms 就用它比長度', own.options);
  reset({ lrc: () => 'down' });
  const down = await get('/api/lyrics', { title: 'つながらない', artist: '歌手' });
  check(down.source === 'error' && !down.lyrics, '行動版分得出「沒問到」', down);
  reset({ lrc: () => null });
  const missing = await get('/api/lyrics', { title: 'どこにもない', artist: '歌手' });
  check(missing.source === 'not_found', '各站都沒有才是找不到', missing);

  console.log(failed ? `${failed} 項失敗` : '全部通過');
  process.exit(failed ? 1 : 0);
}
run().catch((e) => { console.error(e); process.exit(1); });
