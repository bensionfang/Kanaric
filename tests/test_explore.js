// web-app/lib/explore.js 的回歸測試:分析/過期判定、Wikipedia 快取 (暫時失敗不寫)、摘要、樂團 pending、回顧。
// 假 ai / getLyrics / runWiki,不打網路也不起 python。
// 執行: node tests/test_explore.js  (repo 根目錄;找不到 express 時加 NODE_PATH=web-app/node_modules)
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const express = require('express');
const sqlite3 = require('sqlite3');
const { createExplore } = require('../web-app/lib/explore');
const { AiError } = require('../web-app/lib/ai');

let fails = 0;
const check = (name, ok, extra = '') => { console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${extra ? ': ' + extra : ''}`); if (!ok) fails++; };

(async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kanaric-explore-'));
  const db = new sqlite3.Database(path.join(dir, 't.db'));
  const run = (sql, p = []) => new Promise((r, j) => db.run(sql, p, (e) => (e ? j(e) : r())));
  const all = (sql, p = []) => new Promise((r, j) => db.all(sql, p, (e, rows) => (e ? j(e) : r(rows))));
  await run('CREATE TABLE cache (artist TEXT, title TEXT, lyrics TEXT, PRIMARY KEY (artist, title))');
  await run(`CREATE TABLE listening_history (id INTEGER PRIMARY KEY AUTOINCREMENT, artist TEXT, title TEXT,
             duration INTEGER DEFAULT 180, played_at DATETIME DEFAULT CURRENT_TIMESTAMP, album TEXT)`);
  await run("INSERT INTO cache VALUES ('A', '歌一', '[00:01.00]x'), ('A', '歌二', '[00:01.00]y'), ('A', '空的', ''), ('B', '別人', '[00:01.00]z')");
  for (let i = 0; i < 3; i++) await run("INSERT INTO listening_history (artist, title, duration) VALUES ('A', '歌一', 200)");
  await run("INSERT INTO listening_history (artist, title, duration) VALUES ('A', '歌二', 100)");

  // 假 getLyrics:lyricsBy[title] 決定回什麼
  const lyricsBy = {
    '歌一': '[00:01.00]夢を見た\n[00:02.00]君の声',
    '中文': '[00:01.00]我想你了\n[00:02.00]在這夜裡',
  };
  const getLyrics = async (title, artist) => ({ title, artist, lyrics: lyricsBy[title] || '', source: 'cache' });

  // 假 ai
  const prompts = [];
  let aiError = null, summaryError = null, transError = null;
  let songOverride = null;
  let emptyReview = false;
  const ai = {
    model: () => 'fake-model',
    ready: () => true,
    async generateJson(prompt, schema) {
      prompts.push(prompt);
      if (aiError) throw new AiError(aiError);
      if (schema.properties.story) { if (transError) throw new AiError(transError); return { story: '', translations: [{ line: 0, text: '夢見了' }] }; }
      if (summaryError && !schema.properties.sections) throw new AiError(summaryError);
      if (schema.properties.timeline) { if (summaryError) throw new AiError(summaryError); return { sections: [{ title: '創作方式', text: '一起寫' }, { title: '簡介', text: '三人樂團。ずっと一緒にいたいという気持ち。' }, { title: '亂寫的', text: 'x' }], timeline: [{ when: '2021年', text: '成立' }, { when: '1999年', text: '編的' }] }; }
      if (schema.properties.sections && songOverride) return songOverride;
      if (schema.properties.sections) return { sections: [{ label: '主歌', start: 0, end: 0, note: '', intensity: 3, emotion: '懷念', evidence: [{ line: 0, quote: '夢を見た', why: '符合', emotion: '懷念' }] }], themeRefs: [], summary: [{ kind: '處境', text: '大意', lines: [0] }], lineNotes: [] };
      if (schema.properties.text) return { text: emptyReview ? '' : '這個月你聽了很多歌' };
      return { summary: '摘要文字' };
    },
  };

  // 假 runWiki
  const wikiCalls = [];
  let wikiNext = null;
  const runWiki = async (kind, artist, title) => { wikiCalls.push({ kind, artist, title }); return typeof wikiNext === 'function' ? wikiNext(kind) : wikiNext; };

  const analyzed = [];
  const ex = createExplore({ db, ai, getLyrics, runWiki, onAnalyzed: (a, t) => analyzed.push(`${a}/${t}`) });
  ex.init();
  const app = express();
  app.use(express.json());
  ex.register(app);
  const server = http.createServer(app).listen(0, '127.0.0.1');
  await new Promise((r) => server.once('listening', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  const get = async (p) => { const r = await fetch(base + p); return { status: r.status, body: await r.json() }; };
  const post = async (p, body) => { const r = await fetch(base + p, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body || {}) }); return { status: r.status, body: await r.json() }; };
  const q = (a, t) => `artist=${encodeURIComponent(a)}&title=${encodeURIComponent(t)}`;

  // --- song / analyze / stale ---
  let r = await get('/api/explore/song?' + q('A', '歌一'));
  check('song 首次無分析', r.body.analysis === null && r.body.lines.length === 2, JSON.stringify(r.body).slice(0, 200));
  check('song stats', r.body.stats.plays === 3 && !!r.body.stats.firstPlayed, JSON.stringify(r.body.stats));
  // Live / feat. 版本算同一首 (同統計頁的 base_title);歌名本身以括號開頭的不被清空
  await run("INSERT INTO listening_history (artist, title, duration) VALUES ('A', '歌一 (Live)', 200), ('A', '歌一（feat. X）', 200)");
  r = await get(`/api/explore/song?${q('A', '歌一')}`);
  check('song stats 合併版本', r.body.stats.plays === 5, JSON.stringify(r.body.stats));
  await run("DELETE FROM listening_history WHERE title != '歌一' AND title != '歌二'");

  r = await get('/api/explore/song?' + q('A', '沒歌詞'));
  check('沒歌詞 → noLyrics', r.body.noLyrics === true && r.body.lines.length === 0);

  aiError = 'no_key';
  r = await post('/api/explore/analyze', { artist: 'A', title: '歌一' });
  check('no_key → 400', r.status === 400 && r.body.error === 'no_key' && !!r.body.message, JSON.stringify(r.body));
  check('no_key 不寫 song_analysis', (await all('SELECT * FROM song_analysis')).length === 0);
  aiError = null;

  songOverride = { result: 'ok', analysis: 'x' };
  r = await post('/api/explore/analyze', { artist: 'A', title: '歌一' });
  check('形狀全錯 → failed 且不寫 song_analysis', r.status >= 400 && r.body.error === 'failed' && (await all('SELECT * FROM song_analysis')).length === 0, JSON.stringify(r.body));
  songOverride = null;

  prompts.length = 0;
  r = await post('/api/explore/analyze', { artist: 'A', title: '歌一' });
  check('analyze 回分析', r.status === 200 && r.body.analysis && r.body.analysis.emotions.includes('懷念'), JSON.stringify(r.body));
  check('analyze 存檔後通知重推 (歌詞區/島改用 AI 譯文)', analyzed.includes('A/歌一'), JSON.stringify(analyzed));
  check('song_analysis.model === fake-model', (await all('SELECT model FROM song_analysis'))[0].model === 'fake-model');
  check('日文歌另外問一次翻譯,譯文存進分析', prompts.some((p) => p.includes('歌詞譯者')) && JSON.parse((await all("SELECT data FROM song_analysis WHERE title = '歌一'"))[0].data).translations[0] === '夢見了');
  r = await get('/api/explore/song?' + q('A', '歌一'));
  check('analyze 後 song 有分析且 stale=false', r.body.analysis && r.body.stale === false);

  lyricsBy['歌一'] = '[00:01.00]夢を見た\n[00:02.00]別の声';
  r = await get('/api/explore/song?' + q('A', '歌一'));
  check('歌詞換掉 → stale=true', r.body.stale === true);

  prompts.length = 0;
  await post('/api/explore/analyze', { artist: 'C', title: '中文' });
  check('中文歌不問翻譯', prompts.length > 0 && !prompts.some((p) => p.includes('歌詞譯者')));
  r = await get('/api/explore/song?' + q('C', '中文'));
  check('中文歌 chinese=true', r.body.chinese === true);

  // --- info ---
  wikiNext = null;
  wikiCalls.length = 0;
  r = await get('/api/explore/info?' + q('W', '曲'));
  check('runWiki null → song:null', r.body.song === null, JSON.stringify(r.body));
  check('runWiki null → DB 沒寫', (await all("SELECT * FROM song_info WHERE artist='W'")).length === 0);
  const before = wikiCalls.length;
  await get('/api/explore/info?' + q('W', '曲'));
  check('再 GET 會再呼叫 runWiki', wikiCalls.length > before);

  wikiNext = { ok: true, data: {} };
  await get('/api/explore/info?' + q('N', '曲'));
  wikiCalls.length = 0;
  r = await get('/api/explore/info?' + q('N', '曲'));
  check('負快取:再 GET 不呼叫 runWiki', wikiCalls.length === 0 && JSON.stringify(r.body.song) === '{}', JSON.stringify(r.body));
  // 改版前存的資料沒有 zh 鍵 → 補抓一次;有 zh 鍵 (含 null) 就不再抓;補抓失敗先用舊的
  await run("INSERT OR REPLACE INTO artist_info (artist, data, fetched_at) VALUES ('Z', '{\"bio\":\"舊\"}', 0)");
  wikiNext = null; wikiCalls.length = 0;
  r = await get('/api/explore/info?' + q('Z', ''));
  check('舊資料補抓失敗 → 先用舊的', wikiCalls.length === 1 && r.body.artist.bio === '舊', JSON.stringify(r.body));
  wikiNext = { ok: true, data: { bio: '新，2021年結成', zh: { text: '中文', url: 'u' }, v: 2 } };
  r = await get('/api/explore/info?' + q('Z', ''));
  check('舊資料補抓成功 → 帶 zh', r.body.artist.zh && r.body.artist.zh.text === '中文', JSON.stringify(r.body));
  wikiCalls.length = 0;
  await get('/api/explore/info?' + q('Z', ''));
  check('有 zh 鍵 → 不再抓', wikiCalls.length === 0);
  await run("UPDATE artist_info SET data = '{\"bio\":\"短\",\"zh\":null,\"summary\":\"舊摘要\"}' WHERE artist='Z'");
  r = await get('/api/explore/info?' + q('Z', ''));
  check('抓的範圍改過的舊歌手介紹 → 重抓', wikiCalls.length === 1 && r.body.artist.bio.startsWith('新') && !r.body.artist.summary);
  r = await post('/api/explore/artist-intro', { name: 'Z' });
  check('歌手介紹單獨整理,存起來', r.body.intro.sections.map((x) => x.title).join() === '簡介,創作方式' && JSON.stringify(JSON.parse((await all("SELECT data FROM artist_info WHERE artist='Z'"))[0].data).intro) === JSON.stringify(r.body.intro));
  check('介紹裡整句日文的丟掉', r.body.intro.sections[0].text === '三人樂團。', r.body.intro.sections[0].text);
  check('年表:原文沒有的年份丟掉', JSON.stringify(r.body.intro.timeline) === '[{"when":"2021年","text":"成立"}]', JSON.stringify(r.body.intro));
  { const n = prompts.length; await post('/api/explore/artist-intro', { name: 'Z' }); check('整理過就不再問 AI', prompts.length === n); }

  // --- 摘要 ---
  wikiNext = (kind) => ({ ok: true, data: kind === 'song' ? { background: '這首歌寫於…' } : { bio: '樂團成立於…' } });
  await get('/api/explore/info?' + q('A', '歌一'));
  r = await post('/api/explore/analyze', { artist: 'A', title: '歌一' });
  check('analyze 回摘要', r.body.songSummary === '摘要文字', JSON.stringify(r.body));
  const si = await all("SELECT data FROM song_info WHERE artist='A' AND title='歌一'");
  check('song_info.data.summary 寫入', si.length === 1 && JSON.parse(si[0].data).summary === '摘要文字');
  const aiRows = await all("SELECT data FROM artist_info WHERE artist='A'");
  check('artist_info.data.intro 寫入', aiRows.length === 1 && JSON.parse(aiRows[0].data).intro.sections.length === 2);

  // analyze 時 wiki 還沒進 DB (沒先 GET info):也要爬到並產出摘要
  lyricsBy['新歌'] = '[00:01.00]空を見た\n[00:02.00]風の声';
  r = await post('/api/explore/analyze', { artist: 'D', title: '新歌' });
  check('analyze 前 wiki 未入庫 → 仍有 songSummary', r.body.songSummary === '摘要文字', JSON.stringify(r.body));
  check('analyze 順便寫入 song_info', (await all("SELECT * FROM song_info WHERE artist='D' AND title='新歌'")).length === 1);
  r = await get('/api/explore/song?' + q('A', '歌一'));
  check('song 回 hasKey', r.body.hasKey === true, JSON.stringify(r.body.hasKey));

  // 摘要撞到額度:已經成功的歌詞解析要留下來
  lyricsBy['摘要壞'] = '[00:01.00]夜を見た\n[00:02.00]雨の声';
  summaryError = 'quota';
  r = await post('/api/explore/analyze', { artist: 'E', title: '摘要壞' });
  check('摘要失敗 → 分析照樣存', r.status === 200 && r.body.analysis && (await all("SELECT * FROM song_analysis WHERE title='摘要壞'")).length === 1, JSON.stringify(r.body));
  summaryError = null;
  prompts.length = 0;
  r = await post('/api/explore/analyze', { artist: 'A', title: '歌一', join: true });
  check('join 但沒有在跑 → 不花額度', r.body.done === true && prompts.length === 0);
  r = await post('/api/explore/analyze', { artist: 'E', title: '沒歌詞' });
  check('沒歌詞 → 說沒有歌詞', /沒有歌詞/.test(r.body.message), r.body.message);

  transError = 'busy';
  r = await post('/api/explore/analyze', { artist: 'A', title: '歌一' });
  check('翻譯失敗 → 解析照存、沿用上次的譯文', r.status === 200 && r.body.analysis.translations[0] === '夢見了', JSON.stringify(r.body).slice(0, 200));
  transError = null;

  // --- 手改譯文 ---
  { const n = analyzed.length;
    const edit = (line, text) => post('/api/explore/translation', { artist: 'A', title: '歌一', line, text });
    const line0 = async () => (await get('/api/explore/song?' + q('A', '歌一'))).body.lines[0];
    r = await edit('夢を見た', ' 我作了夢 ');
    check('手改譯文:存得進去、通知重推', r.status === 200 && analyzed.length === n + 1);
    let l = await line0();
    check('手改譯文:讀得回來', l.trans === '我作了夢' && l.edited === true, JSON.stringify(l));
    await post('/api/explore/analyze', { artist: 'A', title: '歌一' });
    l = await line0();
    check('重新分析不會蓋掉手改的譯文', l.trans === '我作了夢' && l.edited === true, JSON.stringify(l));
    check('給歌詞區/島用的對照表', (await ex.translationEdits('A', '歌一'))['夢を見た'] === '我作了夢');
    await edit('夢を見た', '');
    check('空的 = 還原自動翻譯', !(await line0()).edited);
    check('只有標點的行、缺參數 → 400', (await edit('♪', 'x')).status === 400 && (await edit(undefined, 'x')).status === 400); }

  // --- artists / artist ---
  r = await get('/api/explore/artists');
  check('artists 列表', Array.isArray(r.body) && r.body.some((x) => x.artist === 'A' && x.analyzed === 1), JSON.stringify(r.body));
  check('artists 也列沒分析過、有歌詞的歌手', r.body.some((x) => x.artist === 'B' && x.analyzed === 0 && x.songs === 1), JSON.stringify(r.body));
  check('artists 歌數不算沒歌詞的', r.body.find((x) => x.artist === 'A').songs === 2);
  r = await get('/api/explore/artist?name=A');
  const pend = r.body.pending.map((p) => p.title);
  check('artist pending 只列 cache 有歌詞且未分析的', JSON.stringify(pend) === '["歌二"]', JSON.stringify(r.body.pending));
  check('artist 統計', r.body.plays === 4 && r.body.topSong === '歌一' && r.body.emotions['懷念'] === 1 && r.body.analyzed[0].plays === 3, JSON.stringify(r.body));
  await run("INSERT INTO listening_history (artist, title, duration) VALUES ('A', '歌一 (Live)', 200)");
  check('artist 播放次數合併 Live', (await get('/api/explore/artist?name=A')).body.analyzed[0].plays === 4);
  await run("DELETE FROM listening_history WHERE title = '歌一 (Live)'");
  await run("UPDATE song_analysis SET data = json_set(data, '$.v', 3) WHERE title = '歌一'");
  r = await get('/api/explore/artist?name=A');
  check('舊版分析不進情緒統計', JSON.stringify(r.body.emotions) === '{}' && r.body.analyzed.length === 1 && r.body.analyzed[0].outdated === true, JSON.stringify(r.body.emotions));
  check('舊版分析標成可重新分析,附定義', await get('/api/explore/song?' + q('A', '歌一')).then((x) => x.body.outdated === true && x.body.guide.emotions.length === 10 && x.body.guide.noteTypes.every((t) => !/note|quote/.test(t.need))));
  await run("UPDATE song_analysis SET data = json_set(data, '$.v', 4) WHERE title = '歌一'");
  check('artist info', r.body.info.bio === '樂團成立於…');

  // --- 合作曲:歌詞與播放只存在主歌手底下,其他掛名的歌手也要列得到 ---
  await run("INSERT INTO cache VALUES ('M', '合作', '[00:01.00]q')");
  await run("INSERT INTO listening_history (artist, title, duration) VALUES ('M', '合作', 200)");
  ex.rememberArtists('合作', ['M', 'B', 'G']);
  ex.rememberArtists('沒歌詞的合作', ['M', 'Z']);
  await all('SELECT 1');
  r = await get('/api/explore/artists');
  const who = (n) => r.body.find((x) => x.artist === n) || {};
  check('歌庫:合作歌手也有這首', who('G').songs === 1 && who('G').plays === 1 && who('B').songs === 2 && who('M').songs === 1, JSON.stringify(r.body));
  check('歌庫:合作曲只在主歌手那邊算進總數', who('G').ownSongs === 0 && who('B').ownSongs === 1 && who('M').ownSongs === 1);
  check('歌庫:沒有歌詞的合作曲不列', !who('Z').artist);
  r = await get('/api/explore/artist?name=G');
  check('歌手頁:合作曲帶著主歌手的名字 (連結與分析要用)', JSON.stringify(r.body.pending) === '[{"title":"合作","artist":"M","plays":1}]' && r.body.plays === 1 && r.body.topSong === '合作' && !!r.body.firstPlayed, JSON.stringify(r.body));
  check('歌手頁:主歌手自己的不帶', !('artist' in (await get('/api/explore/artist?name=M')).body.pending[0]));
  lyricsBy['合作'] = '[00:01.00]夢を見た';
  check('歌曲頁:列出全部歌手', JSON.stringify((await get('/api/explore/song?' + q('M', '合作'))).body.artists) === '["M","B","G"]');
  check('歌曲頁:只有一位的照舊', JSON.stringify((await get('/api/explore/song?' + q('A', '歌一'))).body.artists) === '["A"]');
  await run("DELETE FROM listening_history WHERE artist = 'M'");

  // --- review ---
  const reviewPrompts = prompts.length;
  r = await get('/api/review?period=month');
  check('review 尚未產生 → null', r.body.review === null);
  check('沒產生過也看得到統計,不呼叫 AI、不寫表', r.body.stats.plays === 4 && !!r.body.stats.clock && prompts.length === reviewPrompts
    && (await all('SELECT * FROM listening_reviews')).length === 0, JSON.stringify(r.body).slice(0, 200));
  r = await post('/api/review/generate', { period: 'month' });
  check('review/generate 回 text', r.status === 200 && r.body.review && r.body.review.text === '這個月你聽了很多歌' && r.body.review.stats.plays === 4, JSON.stringify(r.body).slice(0, 300));
  r = await get('/api/review?period=month');
  check('回顧帶明細,而且不送給 AI', r.body.detail.totals.plays === r.body.stats.plays && r.body.detail.artists.length > 0 && r.body.detail.prev === null && !prompts.some((p) => JSON.stringify(p).includes('prevRank')), JSON.stringify(r.body.detail).slice(0, 200));
  check('GET /api/review 讀得到', r.body.review && r.body.review.text === '這個月你聽了很多歌');
  // 產生之後又聽的要算出來;AI 回空白不可以蓋掉原本那份
  await run("INSERT INTO listening_history (artist, title, duration, played_at) VALUES ('A', '歌一', 200, datetime('now', '+5 seconds'))");
  check('GET 回「之後又聽了幾次」', (await get('/api/review?period=year')).body.later === 0 && (await get('/api/review?period=month')).body.later === 1);
  emptyReview = true;
  r = await post('/api/review/generate', { period: 'month' });
  emptyReview = false;
  check('AI 回空白 → 錯誤,原本那份還在', r.status === 400 && (await get('/api/review?period=month')).body.review.text === '這個月你聽了很多歌', JSON.stringify(r.body));
  // 過去的期間:看得到、也產生得了,各存各的
  await run("INSERT INTO listening_history (artist, title, duration, played_at) VALUES ('B', '別人', 200, datetime('now', 'start of month', '-10 days'))");
  r = await get('/api/review?period=month&offset=1');
  check('上個月:只算上個月的', r.body.stats.plays === 1 && r.body.hasPrev === false && r.body.review === null, JSON.stringify(r.body).slice(0, 200));
  check('這個月:前面還有', (await get('/api/review?period=month')).body.hasPrev === true);
  await post('/api/review/generate', { period: 'month', offset: 1 });
  check('兩個月各存一份', (await all("SELECT * FROM listening_reviews WHERE period='month'")).length === 2);
  check('壞 offset → 400', (await get('/api/review?period=month&offset=-1')).status === 400);
  check('壞 period → 400', (await post('/api/review/generate', { period: 'x' })).status === 400);

  // 0 次播放:不打 AI、不寫 DB
  await run('DELETE FROM listening_history');
  prompts.length = 0;
  r = await post('/api/review/generate', { period: 'quarter' });
  check('0 播放 → text 空、plays 0', r.status === 200 && r.body.review.text === '' && r.body.review.stats.plays === 0, JSON.stringify(r.body).slice(0, 200));
  check('0 播放 → 不呼叫 AI', prompts.length === 0, String(prompts.length));
  check('0 播放 → 不寫 listening_reviews', (await all("SELECT * FROM listening_reviews WHERE period='quarter'")).length === 0);

  server.close();
  db.close();
  console.log(fails ? `\n${fails} FAILED` : '\nALL PASS');
  process.exit(fails ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
