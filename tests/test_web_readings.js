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
  arts.slice(0, 2).forEach((a) => { a.title += ' 春泥棒'; });
  const SONG = { title: '春泥棒', artist: 'ヨルシカ', others: ['花に亡霊', 'ただ君に晴れ'] };
  const v = A.validateReadings({ points: [
    { text: '櫻比喻生命', song: '春泥棒', topic: '歌詞的意思', kind: 'fan', source: 0, quote: '桜を命に、風を 時間に' },             // 空白差異照樣對得上
    { text: '作者說是櫻花的歌', song: '春泥棒', topic: '歌詞的意思', kind: 'creator', source: 1, quote: '春泥棒は桜の歌です' },
    { text: '捏造的', song: '春泥棒', topic: '歌詞的意思', kind: 'fan', source: 0, quote: '文章裡沒有這句話喔' },                // 引文找不到
    { text: '錯的編號', song: '春泥棒', topic: '歌詞的意思', kind: 'fan', source: 5, quote: '桜を命に' },
    { text: '太短', song: '春泥棒', topic: '歌詞的意思', kind: 'fan', source: 0, quote: '桜' },
    { text: '櫻比喻生命', song: '春泥棒', topic: '歌詞的意思', kind: 'fan', source: 0, quote: '桜を命に、風を時間' },             // 重複
    { text: '怪 kind', song: '春泥棒', topic: '歌詞的意思', kind: 'official', source: 1, quote: 'インタビューで' },
  ] }, arts, SONG);
  check('回查:只留引文對得上的', v.points.map((p) => p.text).join('|') === '櫻比喻生命|作者說是櫻花的歌|怪 kind', JSON.stringify(v.points));
  check('kind 不在列舉 → fan', v.points[2].kind === 'fan' && v.points[1].kind === 'creator');
  check('來源只留被引用的', v.sources.length === 2 && v.sources[1].site === 'b.example');
  const v2 = A.validateReadings({ points: [{ text: 'x', song: '春泥棒', topic: '歌詞的意思', kind: 'fan', source: 1, quote: 'インタビューで' }] }, arts, SONG);
  check('來源編號重排', v2.points[0].source === 0 && v2.sources[0].site === 'b.example');
  // 歌單文:順口提到這首、實際在講別首 (真實案例:薄明光線 拿到的全是 ノックブーツ 的話)
  { const list = [{ url: 'https://n/1', site: 'n', title: '去年聴いて良かった曲', text: '花に亡霊。春泥棒もいいけどただ君に晴れを推したい。サビの表現がオシャレで好き。次は春泥棒。桜を時間に例えているのが良い。' }];
    const pt = (o) => ({ text: '說明', song: '春泥棒', topic: '歌詞的意思', kind: 'fan', source: 0, ...o });
    const one = (o, a = list) => A.validateReadings({ points: [pt(o)] }, a, SONG).points.length;
    check('最近提到的是別首歌 → 丟', one({ quote: 'サビの表現がオシャレ' }) === 0);
    check('最近提到的是這首 → 留', one({ quote: '桜を時間に例えている' }) === 1);
    check('引文只差標點 → 留', one({ quote: '春泥棒，桜を時間に、例えて' }) === 1);
    check('AI 說在講別首 → 丟', one({ quote: '桜を時間に例えている', song: 'ただ君に晴れ' }) === 0);
    check('說明寫成日文 → 丟,引文裡的日文不算', one({ quote: '桜を時間に例えている', text: '桜を時間に例えて表現されている。' }) === 0 && one({ quote: '桜を時間に例えている', text: '用「桜を時間に」把櫻花比喻成時間' }) === 1);
    check('發行消息、樂團介紹 → 丟', one({ quote: '桜を時間に例えている', topic: '發行與宣傳' }) === 0 && one({ quote: '桜を時間に例えている', topic: '歌手或樂團' }) === 0); }
  check('壞輸入', A.validateReadings(null, arts, SONG).points.length === 0 && A.validateReadings({ points: 'x' }, arts, SONG).sources.length === 0);
  const many = { points: Array.from({ length: 9 }, (_, i) => ({ text: `點${i}`, song: '春泥棒', topic: '歌詞的意思', kind: 'fan', source: i % 2, quote: i % 2 ? 'インタビューで' : '桜を命に、風を' })) };
  check('最多 6 點', A.validateReadings(many, arts, SONG).points.length === 6);
  check('prompt 帶編號與全文', A.buildReadingsPrompt({ title: '春泥棒', artist: 'ヨルシカ', articles: arts }).includes('[1] B\n春泥棒') === false
    && A.buildReadingsPrompt({ title: '春泥棒', artist: 'ヨルシカ', articles: arts }).includes('[1] B 春泥棒\nn-buna'));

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
  let searches = 0, crawls = 0, hang = null, badFirst = true;   // 第一次引文抄錯 → 重問一次
  const ai = {
    model: () => 'm', ready: () => true,
    searchWeb: async (p, signal) => { searches++; return search(p, signal); },
    async generateJson(prompt, schema, signal) {
      if (hang && signal) return hang(signal);
      if (schema === A.READINGS_SCHEMA && badFirst) { badFirst = false; return { points: [{ text: '抄錯', song: '春泥棒', topic: '歌詞的意思', kind: 'fan', source: 0, quote: '文章裡沒有這句話喔' }] }; }
      if (schema === A.READINGS_SCHEMA) return { points: [{ text: '櫻比喻生命', song: '春泥棒', topic: '歌詞的意思', kind: 'fan', source: 0, quote: '桜を命に、風を' }] };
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

  { let urls, stage; const keep = articles;
    await run("UPDATE song_readings SET data = ? WHERE title='春泥棒'", [JSON.stringify({ points: [{ text: '舊的', kind: 'fan', source: 0 }], sources: [{ url: 'https://old/1', site: 'old' }] })]);
    articles = async (u) => { urls = u; stage = (await song('春泥棒')).readingsPending; return keep(u); };
    const first = await song('春泥棒');
    check('舊版整理的先不顯示', first.readings === null && first.readingsDue === 'redo');
    r = await settle('春泥棒');
    check('重讀舊文章時不說在搜尋', stage === 'read', String(stage));
    check('重整用原本的網址,不重新搜尋', searches === 1 && urls[0] === 'https://old/1' && r.readings.points[0].text === '櫻比喻生命', JSON.stringify(r.readings)); }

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
  check('搜尋中 → search', (await song('卡住')).readingsPending === 'search');
  release();
  await new Promise((r) => setTimeout(r, 50));
  check('搜完 readingsPending 變 false', (await song('卡住')).readingsPending === false);

  // ---- 全部分析:搜尋一次一首、滿載整隊一起等,停止要真的停 ----
  { const batch = (t) => fetch(base + '/api/explore/analyze', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ artist: 'Y', title: t, batch: true }) }).then((x) => x.json());
    const stop = () => fetch(base + '/api/explore/analyze/stop', { method: 'POST' });
    const wait = (ms) => new Promise((x) => setTimeout(x, ms));
    const untilAbort = (signal) => new Promise((_, no) => signal.addEventListener('abort', () => no(new AiError('stopped'))));
    let now = 0, most = 0, n = 0;
    search = async (p, signal) => { n++; most = Math.max(most, ++now); try { await untilAbort(signal); } finally { now--; } };
    for (const t of ['批一', '批二', '批三']) await batch(t);
    check('批次:一次只搜一首', most === 1 && n === 1, `同時 ${most}、共 ${n}`);
    check('排隊中 → queue', (await song('批三')).readingsPending === 'queue');
    await stop(); await wait(100);
    check('停止:搜到一半的中斷、排隊的取消', now === 0 && n === 1, `${now}/${n}`);
    search = async () => [];
    await song('批三'); await wait(50);
    check('停止後打開那首歌還會補搜', (await song('批三')).readings !== null);

    n = 0; search = async () => { n++; throw new AiError('busy'); };
    await Promise.all(['忙一', '忙二', '忙三'].map(batch));
    check('滿載:整隊一起等,不是每首各試一次', n < 3, `${n} 次`);
    await stop();
    const n0 = n; await wait(100);
    check('停止:等重試的也取消', n === n0, `${n0} → ${n}`);

    hang = untilAbort;
    const p = batch('跑到一半'); await wait(50); await stop();
    const out = await Promise.race([p, wait(1000)]);
    check('停止:跑到一半的分析馬上回 stopped、不存', out && out.error === 'stopped' && (await all("SELECT * FROM song_analysis WHERE title='跑到一半'")).length === 0, JSON.stringify(out));
    hang = null; }
  server.close();
  db.close();
  process.exitCode = fails ? 1 : 0;
})();
