/**
 * 注音快取、補翻譯重試、假名存檔、跳轉回報。python 全部換成假的,不打網路。
 *   node tests/test_furigana_cache.js   (repo 根目錄)
 */
const PORT = process.env.PORT || '5786';
process.env.PORT = PORT;
process.env.RETRY_AFTER_MS = '400';
process.env.NOLYRICS_RECHECK_MS = '1';
const fs = require('fs'), os = require('os'), path = require('path');
const { EventEmitter } = require('events');
const { PassThrough } = require('stream');
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'kanaric-furi-'));
process.env.DB_PATH = path.join(TMP, 'test.db');
process.env.DATA_DIR = TMP;
process.env.LYRICS_SETTINGS_PATH = path.join(TMP, 'settings.json');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let monitor, calls = [], furigana = () => ({}), cn = () => null, seekCode = 0;
require('child_process').spawn = (cmd, args) => {
  const p = Object.assign(new EventEmitter(), { stdout: new PassThrough(), stderr: new PassThrough(), stdin: new PassThrough(), kill() {} });
  const sub = args.find((a) => ['monitor', 'furigana', 'cnlyrics', 'fallback', 'seek', 'media-action'].includes(a));
  if (sub === 'monitor') { monitor = p; return p; }
  let input = '';
  p.stdin.on('data', (d) => { input += d; });
  const run = async () => {
    const q = input ? JSON.parse(input) : null;
    calls.push([sub, q]);
    const out = sub === 'furigana' ? await furigana(q) : sub === 'cnlyrics' ? await cn(q) : null;
    if (out) p.stdout.write(JSON.stringify(out));
    p.stdout.end();
    p.emit('close', sub === 'seek' ? seekCode : out ? 0 : 1);
  };
  if (sub === 'furigana' || sub === 'cnlyrics') p.stdin.on('finish', run); else setImmediate(run);
  return p;
};
const realFetch = global.fetch;
let itunes = async () => ({ results: [] });
global.fetch = async (url, o) => {
  if (String(url).startsWith('http://localhost')) return realFetch(url, o);
  if (String(url).includes('itunes')) return { ok: true, json: () => itunes(url) };
  throw new Error('offline');
};
require('../web-app/server.js');
const WebSocket = require('../web-app/node_modules/ws');

let failed = 0;
const check = (ok, label, detail) => { if (!ok) failed++; console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${ok || detail === undefined ? '' : ': ' + JSON.stringify(detail)}`); };
const B = `http://localhost:${PORT}`;
const post = (p, b) => realFetch(B + p, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(b) });
const T = 'ひとつの歌', A = '歌手';
const song = (t = T, a = A) => new URLSearchParams({ title: t, artist: a });
const get = async (p, t, a) => (await realFetch(`${B}${p}?${song(t, a)}`)).json();
const count = (sub) => calls.filter((c) => c[0] === sub).length;
const play = async (t, a = A) => {
  monitor.stdout.write(JSON.stringify({ title: t, artist: a, position: 1, duration: 200, is_playing: true, source: 'Spotify.exe' }) + '\n');
  await sleep(120);
};

(async () => {
  for (let i = 0; i < 50; i++) { try { await realFetch(B + '/api/settings'); break; } catch (e) { await sleep(100); } }
  const pushed = [];
  const ws = new WebSocket(`ws://localhost:${PORT}`, { origin: B });
  ws.on('message', (d) => { const m = JSON.parse(d); if (m.type === 'lyrics_updated') pushed.push(m.lyrics); });
  await new Promise((r) => ws.on('open', r));

  let reading = '舊', delay = 60;
  furigana = async (q) => { const r = reading; await sleep(delay); return { success: true, lyrics: `${q.lyrics}(${r})` }; };
  cn = () => null;
  // 用 update 存:save 自己會先注音一次,就數不準了
  await post('/api/lyrics/update', { title: T, artist: A, lyrics: '[00:01.00]君の歌' });
  await play(T); await play(T);

  // 首頁與島同時抓
  calls = [];
  const [x, y] = await Promise.all([get('/api/lyrics/fetch'), get('/api/lyrics/fetch')]);
  check(count('furigana') === 1 && x.lyrics === y.lyrics && x.lyrics.includes('(舊)'), '同時抓兩次只開一支注音', calls.map((c) => c[0]));

  // 切顯示翻譯:不重跑注音,但要推播
  await sleep(100); calls = []; pushed.length = 0;
  await post('/api/settings', { show_translation: true }); await sleep(150);
  check(count('furigana') === 0 && pushed.length >= 1, '切翻譯不重跑注音,有推播', [calls.map((c) => c[0]), pushed.length]);

  // 連改兩次:第一次比較慢,舊結果不可以蓋掉新的
  pushed.length = 0; calls = [];
  delay = 300; reading = '一'; await post('/api/furigana/correct', { title: T, artist: A, orig: '君', hira: 'kimi' }); await sleep(80);
  delay = 20; reading = '二'; await post('/api/furigana/correct', { title: T, artist: A, orig: '君', hira: 'きみ' }); await sleep(450);
  check(pushed.length === 1 && pushed[0].includes('(二)'), '連改兩次只推播最後那次', pushed);
  check((await get('/api/lyrics/fetch')).lyrics.includes('(二)'), '快取留的是新讀音');
  const fixed = await (await post('/api/furigana/correct', { title: '別首', artist: A, orig: '君', hira: 'kimi' })).json();
  check(fixed.hira === 'きみ', '存假名不靠 python', fixed);

  // utaten 沒連上:先用著,過一陣子重做
  furigana = async (q) => ({ success: true, lyrics: q.lyrics, hintsFailed: true });
  await post('/api/lyrics/update', { title: 'に', artist: A, lyrics: '[00:01.00]夜の歌' });
  calls = []; await get('/api/lyrics/fetch', 'に'); await get('/api/lyrics/fetch', 'に');
  check(count('furigana') === 1, '沒連上的注音先共用');
  await sleep(450); await get('/api/lyrics/fetch', 'に');
  check(count('furigana') === 2, '冷卻後重做');
  // 注音掛掉:給逃逸過的原文、不快取
  furigana = async () => null;
  await post('/api/lyrics/update', { title: 'さん', artist: A, lyrics: '[00:01.00]<b>の' });
  calls = []; const bad = await get('/api/lyrics/fetch', 'さん'); await get('/api/lyrics/fetch', 'さん');
  check(bad.lyrics.includes('&lt;b&gt;') && count('furigana') === 2, '注音失敗有逃逸、下次再試', bad);

  // 補翻譯:斷線冷卻後重試,而且不會自己無窮重抓
  furigana = async (q) => ({ success: true, lyrics: q.lyrics });
  await post('/api/lyrics/update', { title: 'よん', artist: A, lyrics: '[00:01.00]海の歌' });
  await play('よん'); await play('よん');
  calls = []; await get('/api/lyrics/fetch', 'よん'); await sleep(150); await get('/api/lyrics/fetch', 'よん'); await sleep(100);
  const first = count('cnlyrics');
  check(first === 1, '斷線時冷卻內只試一次', first);
  await sleep(400);
  check(count('cnlyrics') === first, '沒人問就不會自己重試');
  await get('/api/lyrics/fetch', 'よん'); await sleep(50);
  check(count('cnlyrics') === 2, '冷卻後再試一次', count('cnlyrics'));

  // 跳轉
  seekCode = 3; check((await post('/api/seek', { position: 5, wait: true })).status === 502, '跳轉失敗回 502');
  seekCode = 0; check((await post('/api/seek', { position: 5, wait: true })).status === 200, '跳轉成功回 200');
  check((await post('/api/seek', { position: 'abc' })).status === 400, '不是數字回 400');

  // 無歌詞重查:換了來源與標記的同一份歌詞不算新的
  const wrong = '[00:01.00]作词 : 誰\n[00:05.00]まちがい', NL = 'むかし';
  await post('/api/lyrics/update', { title: NL, artist: A, lyrics: wrong });
  await post('/api/lyrics/no-lyrics', { title: NL, artist: A, marked: true });
  cn = () => ({ success: true, lyrics: wrong, source: 'NetEase' });
  calls = []; await sleep(5); await get('/api/lyrics/fetch', NL); await sleep(400);
  check(count('cnlyrics') >= 1 && (await get('/api/lyrics/no-lyrics', NL)).marked === true, '同一份錯歌詞不會自己回來', count('cnlyrics'));
  cn = () => ({ success: true, lyrics: '[00:01.00]ほんもの', source: 'NetEase' });
  await get('/api/lyrics/fetch', NL); await sleep(400);
  check((await get('/api/lyrics/no-lyrics', NL)).marked === false, '真的不同就解除');

  // 手機同時問兩次同一首:第二次要等還原完的名字
  itunes = async () => { await sleep(150); return { results: [{ trackName: 'はるどろぼう', artistName: 'ヨルシカ', primaryGenreName: 'J-Pop' }] }; };
  const pair = await Promise.all([get('/api/lyrics', 'Haru Dorobou', 'Yorushika'), get('/api/lyrics', 'Haru Dorobou', 'Yorushika')]);
  check(pair.every((p) => p.title === 'はるどろぼう'), '並行查詢都拿到還原後的名字', pair.map((p) => p.title));

  console.log(failed ? `\n${failed} FAILED` : '\nall pass');
  process.exit(failed ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
