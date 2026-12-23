// 探索頁「網路上的解讀」的回歸測試:Gemini 搜尋解析、引文回查、快取規則。假 fetch / 假 ai,不打網路也不起 python。
// 執行: node tests/test_web_readings.js  (repo 根目錄;找不到 sqlite3 時加 NODE_PATH=web-app/node_modules)
const fs = require('fs');
const os = require('os');
const path = require('path');
const sqlite3 = require('sqlite3');
const A = require('../web-app/lib/analysis');
process.env.READINGS_BACKOFF_MS = '30,30';   // 背景重試不必真的等幾分鐘
const { createAi, AiError, PROVIDERS } = require('../web-app/lib/ai');
const { createExplore } = require('../web-app/lib/explore');

let fails = 0;
const check = (name, ok, extra = '') => { console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${extra ? ': ' + extra : ''}`); if (!ok) fails++; };

(async () => {
  // ---- ai.searchWeb:只取 groundingChunks 的網址,回答本身不用 ----
  const calls = [];
  const mkAi = (cfg, body) => createAi({ getConfig: () => cfg, fetchImpl: async (url, opts) => { calls.push({ url, body: JSON.parse(opts.body) }); return new Response(JSON.stringify(body), { status: 200 }); } });
  const gem = { provider: 'gemini', baseUrl: PROVIDERS.gemini.baseUrl, model: 'gemini-2.5-flash', key: 'K' };
  const hits = await mkAi(gem, { candidates: [{ content: { parts: [{ text: '隨便講講' }] }, groundingMetadata: { groundingChunks: [
    { web: { uri: 'https://vertexaisearch.cloud.google.com/a', title: 'seeek.world' } },
    { web: { uri: 'https://vertexaisearch.cloud.google.com/a', title: 'dup' } },
    { web: { uri: 'http://insecure.example/x', title: 'x' } }, { retrievedContext: {} }] } }] }).searchWeb('q');
  check('searchWeb 取網址、去重、只收 https', JSON.stringify(hits) === '[{"uri":"https://vertexaisearch.cloud.google.com/a","title":"seeek.world"}]', JSON.stringify(hits));
  check('searchWeb 送 google_search 工具', calls[0].body.tools[0].google_search !== undefined && !(calls[0].body.generationConfig || {}).responseSchema);   // 不可以有 JSON schema (搜尋工具不能跟 responseSchema 並用);Gemma 的 thinkingConfig 可以
  check('沒有 grounding 回空陣列', (await mkAi(gem, { candidates: [{ content: { parts: [{ text: 'x' }] } }] }).searchWeb('q')).length === 0);
  check('非 Gemini 回 null', await mkAi({ provider: 'openrouter', baseUrl: 'https://openrouter.ai/api/v1', model: 'm', key: 'K' }, {}).searchWeb('q') === null);

  // ---- validateReadings:引文要真的在那篇文章裡 ----
  const arts = [
    { url: 'https://a.example/1', site: 'a.example', title: 'A', text: '桜を命に、風を時間に見立てた美しい一曲。' },
    { url: 'https://b.example/2', site: 'b.example', title: 'B', text: 'n-buna はインタビューで「春泥棒は桜の歌です」と語った。' },
    { url: 'https://c.example/3', site: 'c.example', title: 'C', text: '関係ない文章' },
  ];
  const v = A.validateReadings({ points: [
    { text: '櫻比喻生命', kind: 'fan', source: 0, quote: '桜を命に、風を 時間に' },             // 空白差異照樣對得上
    { text: '作者說是櫻花的歌', kind: 'creator', source: 1, quote: '春泥棒は桜の歌です' },
    { text: '捏造的', kind: 'fan', source: 0, quote: '文章裡沒有這句話喔' },                // 引文找不到
    { text: '錯的編號', kind: 'fan', source: 5, quote: '桜を命に' },
    { text: '太短', kind: 'fan', source: 0, quote: '桜' },
    { text: '櫻比喻生命', kind: 'fan', source: 0, quote: '桜を命に、風を時間' },             // 重複
    { text: '怪 kind', kind: 'official', source: 1, quote: 'インタビューで' },
  ] }, arts);
  check('回查:只留引文對得上的', v.points.map((p) => p.text).join('|') === '櫻比喻生命|作者說是櫻花的歌|怪 kind', JSON.stringify(v.points));
  check('kind 不在列舉 → fan', v.points[2].kind === 'fan' && v.points[1].kind === 'creator');
  check('來源只留被引用的', v.sources.length === 2 && v.sources[1].site === 'b.example');
  const v2 = A.validateReadings({ points: [{ text: 'x', kind: 'fan', source: 1, quote: 'インタビューで' }] }, arts);
  check('來源編號重排', v2.points[0].source === 0 && v2.sources[0].site === 'b.example');
  check('壞輸入', A.validateReadings(null, arts).points.length === 0 && A.validateReadings({ points: 'x' }, arts).sources.length === 0);
  const many = { points: Array.from({ length: 9 }, (_, i) => ({ text: `點${i}`, kind: 'fan', source: i % 2, quote: i % 2 ? 'インタビューで' : '桜を命に、風を' })) };
  check('最多 6 點', A.validateReadings(many, arts).points.length === 6);
  check('prompt 帶編號與全文', A.buildReadingsPrompt({ title: '春泥棒', artist: 'ヨルシカ', articles: arts }).includes('[1] B\n春泥棒') === false
    && A.buildReadingsPrompt({ title: '春泥棒', artist: 'ヨルシカ', articles: arts }).includes('[1] B\nn-buna'));

  // ---- explore:快取與失敗規則 ----
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kanaric-readings-'));
  const db = new sqlite3.Database(path.join(dir, 't.db'));
  const run = (sql, p = []) => new Promise((r, j) => db.run(sql, p, (e) => (e ? j(e) : r())));
  const all = (sql, p = []) => new Promise((r, j) => db.all(sql, p, (e, rows) => (e ? j(e) : r(rows))));
  await run('CREATE TABLE cache (artist TEXT, title TEXT, lyrics TEXT, PRIMARY KEY (artist, title))');
  await run('CREATE TABLE listening_history (id INTEGER PRIMARY KEY AUTOINCREMENT, artist TEXT, title TEXT, duration INTEGER, played_at DATETIME DEFAULT CURRENT_TIMESTAMP)');
  const getLyrics = async (title, artist) => ({ title, artist, lyrics: '[00:01.00]春の風', source: 'cache' });

  let search = async () => [{ uri: 'https://g/1', title: 'a' }];
  let articles = async () => ({ articles: arts });
  let searches = 0, crawls = 0;
  const ai = {
    model: () => 'm', ready: () => true,
    searchWeb: async (p) => { searches++; return search(p); },
    async generateJson(prompt, schema) {
      if (schema === A.READINGS_SCHEMA) return { points: [{ text: '櫻比喻生命', kind: 'fan', source: 0, quote: '桜を命に、風を' }] };
      if (schema.properties.sections) return { sections: [{ label: '主歌', start: 0, end: 0, note: '', intensity: 3, emotion: '希望', evidence: [{ line: 0, quote: '春の風', why: '符合', emotion: '希望' }] }], themeRefs: [], summary: [{ kind: '處境', text: '大意', lines: [0] }], lineNotes: [] };
      return { summary: '' };
    },
  };
  const ex = createExplore({ db, ai, getLyrics, runWiki: async () => ({ ok: true, data: {} }),
    runArticles: async (urls) => { crawls++; return articles(urls); } });
  ex.init();
  await new Promise((r) => db.run('SELECT 1', r));
  const express = require('express'), http = require('http');
  const app = express(); app.use(express.json()); ex.register(app);
  const server = http.createServer(app).listen(0, '127.0.0.1');
  await new Promise((r) => server.once('listening', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  const post = async (t) => (await fetch(base + '/api/explore/analyze', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ artist: 'Y', title: t }) })).json();
  const song = async (t) => (await fetch(`${base}/api/explore/song?artist=Y&title=${encodeURIComponent(t)}`)).json();
  // 分析不等網路解讀 (背景寫 DB):等 song 的 readingsPending 變 false 再看結果
  const settle = async (t) => {
    const a = await post(t);
    let d;
    for (let i = 0; i < 200; i++) { d = await song(t); if (!d.readingsPending) break; await new Promise((r) => setTimeout(r, 10)); }
    return { ...a, readings: d.readings };
  };

  let r = await settle('春泥棒');
  check('分析完 readings 會寫進來', r.readings && r.readings.points.length === 1 && r.readings.sources[0].site === 'a.example', JSON.stringify(r.readings));
  check('song 帶 readings', (await song('春泥棒')).readings.points[0].text === '櫻比喻生命');
  await settle('春泥棒');
  check('有結果就不再搜', searches === 1);

  articles = async () => ({ articles: [] });
  r = await settle('冷門');
  check('找不到 → 空結果也存', r.readings && r.readings.points.length === 0 && (await all("SELECT * FROM song_readings WHERE title='冷門'")).length === 1);
  await settle('冷門');
  check('空結果冷卻期內不重搜', searches === 2);
  await run("UPDATE song_readings SET fetched_at = 0 WHERE title='冷門'");
  await settle('冷門');
  check('冷卻過了重搜', searches === 3);

  search = async () => null;
  r = await settle('不支援');
  check('服務商不支援搜尋 → null 不寫', r.readings === null && (await all("SELECT * FROM song_readings WHERE title='不支援'")).length === 0);

  search = async () => { throw new AiError('quota'); };
  r = await settle('限流');
  check('搜尋失敗不擋分析', r.analysis && r.analysis.summary[0].text === '大意' && r.readings === null);
  check('搜尋失敗不寫', (await all("SELECT * FROM song_readings WHERE title='限流'")).length === 0);

  search = async () => [{ uri: 'https://g/1', title: 'a' }];
  articles = async () => null;
  r = await settle('爬蟲掛了');
  check('爬蟲失敗不寫', r.readings === null && (await all("SELECT * FROM song_readings WHERE title='爬蟲掛了'")).length === 0);
  search = async () => [];
  const before = crawls;
  r = await settle('零筆');
  check('搜到 0 筆不叫爬蟲、存空結果', crawls === before && r.readings && r.readings.points.length === 0);

  // 滿載 → 背景重試,期間 readingsPending;重試成功就寫進來
  { let n = 0;
    search = async () => { n++; if (n < 3) throw new AiError('busy'); return [{ uri: 'https://g/9', title: 'z' }]; };
    articles = async (urls) => ({ articles: urls.map((u) => ({ url: u, site: 'z.example', title: 'Z', text: '引文原文在這裡啦啦啦' })) });
    await post('滿載');
    check('滿載後 readingsPending (等重試)', (await song('滿載')).readingsPending === 'retry');
    let d; for (let i = 0; i < 100; i++) { d = await song('滿載'); if (!d.readingsPending) break; await new Promise((r) => setTimeout(r, 10)); }
    check('重試兩次後成功寫入', n === 3 && d.readings && !d.readingsPending, `n=${n}`);
    n = -99; search = async () => { n++; throw new AiError('busy'); };
    await post('一直滿載');
    for (let i = 0; i < 100; i++) { d = await song('一直滿載'); if (!d.readingsPending) break; await new Promise((r) => setTimeout(r, 10)); }
    check('重試次數用完就停', n === -96 && !d.readingsPending && d.readings === null, `n=${n}`); }
  // 搜尋卡住 (Gemma 一兩分鐘) 時分析照樣先回來,song 標 readingsPending
  let release;
  search = () => new Promise((r) => { release = () => r([]); });
  const t0 = Date.now();
  r = await post('卡住');
  check('分析不等搜尋', r.analysis && r.analysis.summary[0].text === '大意' && Date.now() - t0 < 2000);
  check('搜尋中 readingsPending', (await song('卡住')).readingsPending === true);
  release();
  await new Promise((r) => setTimeout(r, 50));
  check('搜完 readingsPending 變 false', (await song('卡住')).readingsPending === false);
  server.close();
  db.close();
  process.exitCode = fails ? 1 : 0;
})();
