// 問這首歌 / 用一句話找歌:引文回查、索引把關、背景整理的停止與續跑。假 AI,不打網路。
// 執行: node tests/test_explore_ask.js
process.env.EXPLORE_TAG_GAP_MS = '1';
const http = require('http');
const express = require('express');
const sqlite3 = require('sqlite3');
const Q = require('../web-app/lib/explore-ask');
const { createExplore } = require('../web-app/lib/explore');
const { AiError } = require('../web-app/lib/ai');

let fails = 0;
const check = (name, ok, extra = '') => { console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${ok ? '' : ': ' + extra}`); if (!ok) fails++; };
const L = [{ text: '夢を見た' }, { text: '君の声が聞こえる' }];
const src = [{ label: '歌曲背景', url: 'https://ja.wikipedia.org/x', text: 'この曲は2020年に公開された映画の主題歌である。' }];

// --- 回答把關 ---
let a = Q.validateAnswer({ points: [
  { text: '他夢見了', cites: [{ source: 0, line: 0, quote: '夢を見た' }] },
  { text: '編的', cites: [{ source: 0, line: 0, quote: '空を飛んだ' }] },
  { text: '沒根據', cites: [] },
  { text: '這是2020年電影的主題曲。', cites: [{ source: 1, line: 0, quote: '2020年に公開された映画の主題歌' }] },
  { text: '這是2020年發行的歌。他聽見了聲音。', cites: [{ source: 0, line: 1, quote: '君の声' }] },
  { text: '資料裡沒有的', cites: [{ source: 1, line: 0, quote: '作者が失恋したときに書いた' }] },
  { text: '沒有這份資料', cites: [{ source: 9, line: 0, quote: '2020年に公開された映画の主題歌' }] },
], unsure: '' }, L, src);
check('引文對得上才留', a.points.map((p) => p.text).join('|') === '他夢見了|這是2020年電影的主題曲。|他聽見了聲音。', JSON.stringify(a));
check('引文帶行號,資料帶網址', a.points[0].cites[0].line === 0 && a.points[1].sources[0].url === src[0].url);
check('一點都不剩 → 說看不出來', !!Q.validateAnswer({ points: [{ text: 'x', cites: [] }] }, L).unsure);
check('「看不出來」也不准夾帶沒出處的事實', Q.validateAnswer({ points: [], unsure: '這首是2019年動畫的主題曲，靈感來自失戀。' }, L).unsure === '歌詞和手上的資料都看不出答案');
check('壞輸出不會丟例外', Q.validateAnswer(null, L).points.length === 0 && Q.validatePicks(null, []).picks.length === 0 && Q.validateTags('x', [0]).size === 0);
const p = Q.buildAskPrompt({ title: 't', artist: 'a', lines: L, line: 1, question: 'Q', sources: src, history: [{ q: '前一題', a: '前一答' }] });
check('prompt 帶點選的句子、資料與前文', p.includes('第 1 行「君の声が聞こえる」') && p.includes('映画の主題歌') && p.includes('前一答'));

// --- 索引與挑歌把關 ---
const tags = Q.validateTags({ songs: [{ id: 0, story: '他離開了', moods: ['悲傷'], scene: '深夜' }, { id: 1, story: '私が好きだ', moods: [], scene: '' }, { id: 7, story: '沒有這首' }] }, [0, 1]);
check('索引寫成日文或編號不對的不收', tags.size === 1 && tags.has(0));
const got = Q.validatePicks({ picks: [{ id: 0, why: '因為' }, { id: 0, why: '重複' }, { id: 99, why: '編的' }], note: '' }, [{ id: 0, artist: 'A', title: 'T', moods: [], story: 's' }]);
check('挑歌只收清單裡的、不重複', got.picks.length === 1 && got.picks[0].title === 'T');

// --- 創作剖析把關 ---
const S2 = [{ title: '甲', lines: L }, { title: '乙', lines: [{ text: '夢の中で会う' }, { text: '声を殺した' }] }];
const c1 = { song: 0, line: 0, quote: '夢を見た' }, c2 = { song: 1, line: 0, quote: '夢の中' };
const es = Q.validateEssay({ points: [
  { kind: '反覆出現的意象', title: '夢是見面的地方。', text: '兩首都在夢裡。', cites: [c1, c2] },
  { kind: '常寫的事', title: '只引一首', text: 'x', cites: [c1, { song: 0, line: 1, quote: '君の声' }] },
  { kind: '說話的方式', title: '編的引文', text: 'x', cites: [c1, { song: 1, line: 0, quote: '空を飛ぶ鳥' }] },
  { kind: '例外的一首', title: '壓低聲音', text: 'y', cites: [{ song: 1, line: 1, quote: '声を殺した' }] },
  { kind: '亂寫的', title: 'z', text: 'z', cites: [c1, c2] },
] }, S2);
check('剖析每點要引得到兩首歌,例外只要一首', es.points.map((x) => x.title).join('|') === '夢是見面的地方|壓低聲音', JSON.stringify(es));
check('存起來的再驗一次結果不變', JSON.stringify(Q.validateEssay(es, S2)) === JSON.stringify(es));
check('歌詞換過 → 那點拿掉', Q.validateEssay(es, [S2[0], { title: '乙', lines: [{ text: '別の歌' }] }]).points.length === 0);

(async () => {
  const db = new sqlite3.Database(':memory:');
  const run = (s, x = []) => new Promise((r, j) => db.run(s, x, (e) => (e ? j(e) : r())));
  const all = (s, x = []) => new Promise((r, j) => db.all(s, x, (e, v) => (e ? j(e) : r(v))));
  await run('CREATE TABLE cache (artist TEXT, title TEXT, lyrics TEXT, PRIMARY KEY (artist, title))');
  await run('CREATE TABLE listening_history (artist TEXT, title TEXT)');
  for (let i = 0; i < 25; i++) await run('INSERT INTO cache VALUES (?, ?, ?)', ['A', `歌${i}`, `[00:01.00]歌詞${i}`]);
  await run("INSERT INTO cache VALUES ('A', '歌0 (Live)', '[00:01.00]歌詞0'), ('A', '空', '')");
  let mode = '', calls = 0;
  const ai = { model: () => 'm', ready: () => true, async generateJson(prompt, schema) {
    calls++;
    if (schema.properties.points && schema.properties.points.items.properties.kind) {
      return { points: mode === 'bad' ? [] : ['常寫的事', '寫法習慣'].map((kind) => ({ kind, title: kind, text: '說明', cites: [0, 1].map((song) => ({ song, line: 0, quote: /《(歌\d+)》/.exec(prompt.split(`### 歌 ${song}`)[1])[1].replace('歌', '歌詞') })) })) };
    }
    if (schema.properties.points) return { points: [{ cites: [{ source: 0, line: 0, quote: '歌詞1' }], text: '回答' }], unsure: '' };
    if (schema.properties.picks) return { picks: [{ id: 0, why: '很合' }], note: '' };
    if (mode === 'quota') throw new AiError('quota', '今天用完了');
    if (mode === 'dense') throw Object.assign(new AiError('quota', '太密集'), { retryAfter: 30 });
    if (mode === 'long') throw Object.assign(new AiError('quota', '太密集'), { retryAfter: 1800 });
    if (mode === 'blocked' && prompt.includes('《歌20》')) throw new AiError('failed');
    if (mode === 'slow') await new Promise((r) => setTimeout(r, 60));
    return { songs: [...prompt.matchAll(/### id (\d+)/g)].map((m) => ({ id: Number(m[1]), story: '故事', moods: ['平靜'], scene: '晚上' })) };
  } };
  const lyr = async (title, artist) => ({ title, artist, lyrics: (await all('SELECT lyrics FROM cache WHERE artist = ? AND title = ?', [artist, title]))[0]?.lyrics || '' });
  let key = true;
  const ex = createExplore({ db, ai, getLyrics: lyr, runWiki: async () => null, hasKey: () => key });
  ex.init();
  await all('SELECT 1');
  const app = express(); app.use(express.json()); ex.register(app);
  const server = http.createServer(app).listen(0, '127.0.0.1');
  await new Promise((r) => server.once('listening', r));
  const url = `http://127.0.0.1:${server.address().port}/api/explore/`;
  const get = async (u) => (await fetch(url + u)).json();
  const post = async (u, b) => { const r = await fetch(url + u, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(b) }); return { status: r.status, body: await r.json() }; };
  const settle = async () => { for (let i = 0; i < 300; i++) { const s = await get('tags'); if (!s.running) return s; await new Promise((r) => setTimeout(r, 10)); } throw new Error('沒有停下來'); };

  let s = await get('tags');
  check('同一首的 Live 版只算一首、沒歌詞的不算', s.songs === 25 && s.tagged === 0, JSON.stringify(s));
  check('還沒整理就找歌 → 說要先看過', (await post('find', { query: 'x' })).body.message.includes('先讓 AI'));
  check('沒有問題 → 400', (await post('ask', { artist: 'A', title: '歌1', question: ' ' })).status === 400);
  const r = await post('ask', { artist: 'A', title: '歌1', question: '講什麼' });
  check('問得到回答', r.body.points && r.body.points[0].cites[0].quote === '歌詞1', JSON.stringify(r.body));
  key = false;
  check('沒有 key 不開始整理', (await post('tags', {})).body.error === 'no_key');
  key = true;

  mode = 'quota'; await post('tags', {}); s = await settle();
  check('額度用完 → 停下來並說原因', s.error === '今天用完了' && s.tagged === 0, JSON.stringify(s));
  mode = 'long'; await post('tags', {}); s = await settle();
  check('要等很久的「太密集」→ 直接停下來說原因', s.error === '太密集', JSON.stringify(s));
  mode = 'dense'; await post('tags', {}); await new Promise((r) => setTimeout(r, 50)); await post('tags', { stop: true }); s = await settle();
  check('等待中按停止 → 停得下來', !s.running && s.tagged === 0, JSON.stringify(s));
  mode = ''; calls = 0; await post('tags', { auto: true }); s = await settle();
  check('沒看過的太多 → 不自動看', calls === 0 && s.tagged === 0, JSON.stringify(s));
  mode = 'slow'; await post('tags', {}); await post('tags', { stop: true }); s = await settle();
  check('按停止 → 做完手上那批就停,已完成的留著', s.tagged === 10 && !s.error, JSON.stringify(s));
  mode = 'blocked'; await post('tags', {}); s = await settle();
  check('有一首被擋 → 只少那半批,其他照做', s.tagged >= 20 && s.tagged < 25, JSON.stringify(s));
  mode = ''; await post('tags', {}); s = await settle();
  check('再開一次從沒做的接下去', s.tagged === 25 && !s.error, JSON.stringify(s));
  calls = 0;
  check('找歌只要一次請求', (await post('find', { query: '安靜的' })).body.picks[0].why === '很合' && calls === 1);
  await run("UPDATE cache SET lyrics = '[00:01.00]換了' WHERE title = '歌5'");
  check('歌詞換過 → 那首要重看', (await get('tags')).tagged === 24);

  check('換一批 → 推薦過的不再出現', (await post('find', { query: 'x', exclude: [{ artist: 'A', title: '歌0' }] })).body.picks[0].title !== '歌0');
  calls = 0; await post('tags', { auto: true }); s = await settle();
  check('只剩一首新的 → 自動看完,一次請求', s.tagged === 25 && calls === 1, JSON.stringify(s) + calls);
  await run("UPDATE cache SET lyrics = '[00:01.00]又換了' WHERE title = '歌20'");
  mode = 'blocked'; calls = 0; await post('tags', { auto: true }); await settle(); await post('tags', { auto: true }); await settle();
  check('自動看失敗的那首不會每次都重試', calls === 1, calls);
  mode = '';

  await run("INSERT INTO cache VALUES ('少', '一', '[00:01.00]夜')");
  const essay = (n) => get(`artist-essay?name=${encodeURIComponent(n)}`);
  check('歌太少 → 不給剖析', (await post('artist-essay', { name: '少' })).body.message.includes('5 首'));
  check('還沒剖析', (await essay('A')).essay === null && (await essay('A')).songs === 25);
  const w = await post('artist-essay', { name: 'A' });
  check('剖析寫得進去、讀得回來', w.body.essay.points.length === 2 && w.body.essay.used === 15 && w.body.essay.titles.length === 15 && (await essay('A')).essay.points[0].cites.length === 2, JSON.stringify(w.body));
  mode = 'bad';
  check('AI 沒寫出有根據的 → 說失敗、原本那份留著', (await post('artist-essay', { name: 'A' })).status !== 200 && (await essay('A')).essay.points.length === 2);
  await run("INSERT INTO cache VALUES ('A', '新歌', '[00:01.00]新')");
  check('之後多了幾首', (await essay('A')).essay.newer === 1);

  server.close(); db.close();
  console.log(fails ? `\n${fails} FAILED` : '\nALL PASS');
  process.exit(fails ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
