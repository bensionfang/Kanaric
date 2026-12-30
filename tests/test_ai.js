// web-app/lib/ai.js 的回歸測試 (假 fetch,不打網路)
// 執行: node tests/test_ai.js  (repo 根目錄)
process.env.AI_BUSY_RETRY_MS = '1,1';   // 503 重試不必真的等
const fs = require('fs');
const os = require('os');
const path = require('path');
const { createAi, AiError, MESSAGES, PROVIDERS, normalizeBaseUrl } = require('../web-app/lib/ai');
const { createSecrets } = require('../web-app/lib/secrets');

let fails = 0;
const check = (name, ok, extra = '') => { console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${extra ? ': ' + extra : ''}`); if (!ok) fails++; };

const KEY = 'SECRETKEY123';
const GEM = PROVIDERS.gemini;
function mk(cfg, status, body) {
  const calls = [];
  const fetchImpl = async (url, opts) => {
    calls.push({ url: String(url), opts });
    if (status === 'throw') throw new Error('net');
    return new Response(typeof body === 'string' ? body : JSON.stringify(body), { status });
  };
  return { calls, ai: createAi({ getConfig: () => cfg, fetchImpl }) };
}
const gem = (o = {}) => ({ provider: 'gemini', baseUrl: GEM.baseUrl, model: 'gemini-2.5-flash', key: KEY, ...o });
const oai = (o = {}) => ({ provider: 'openrouter', baseUrl: 'https://openrouter.ai/api/v1', model: 'm', key: KEY, ...o });
const gBody = { candidates: [{ content: { parts: [{ text: '{"a":1}' }] } }] };
const oBody = (c) => ({ choices: [{ message: { content: c } }] });
const codeOf = async (p) => { try { await p; return 'none'; } catch (e) { return e instanceof AiError ? e.code : 'other'; } };
const throws = (f) => { try { f(); return 'none'; } catch (e) { return e instanceof AiError ? e.code : 'other'; } };

(async () => {
  // gemini 格式
  let r = mk(gem(), 200, gBody);
  const out = await r.ai.generateJson('hi', { type: 'OBJECT' });
  const c0 = r.calls[0];
  check('gemini 回傳解析', out && out.a === 1);
  check('gemini URL', c0.url === 'https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent', c0.url);
  check('gemini key 走 header', c0.opts.headers['x-goog-api-key'] === KEY && !c0.url.includes('SECRET'));
  const sent = JSON.parse(c0.opts.body);
  check('gemini body', sent.contents[0].parts[0].text === 'hi' && sent.generationConfig.responseSchema.type === 'OBJECT');
  check('有逾時 signal', !!c0.opts.signal);

  // openai 格式
  const schema = { type: 'object', x: 1 };
  r = mk(oai(), 200, oBody('{"a":1}'));
  const o2 = await r.ai.generateJson('hi', schema);
  const oc = r.calls[0], ob = JSON.parse(oc.opts.body);
  check('openai 回傳解析', o2 && o2.a === 1);
  check('openai URL', oc.url === 'https://openrouter.ai/api/v1/chat/completions', oc.url);
  check('openai Authorization', oc.opts.headers.Authorization === 'Bearer ' + KEY && !oc.url.includes('SECRET'));
  check('openai body', ob.model === 'm' && ob.response_format.type === 'json_object' && ob.messages[0].role === 'user' && ob.messages[0].content.includes(JSON.stringify(schema)) && ob.messages[0].content.startsWith('hi'));
  r = mk(oai(), 200, oBody('```json\n{"a":1}\n```'));
  check('圍欄剝除', (await r.ai.generateJson('x', {})).a === 1);
  r = mk(oai({ provider: 'ollama', baseUrl: PROVIDERS.ollama.baseUrl, key: '' }), 200, oBody('{"a":1}'));
  await r.ai.generateJson('x', {});
  check('ollama 無 Authorization 且 ready', !('Authorization' in r.calls[0].opts.headers) && r.ai.ready() === true);

  // 錯誤碼
  for (const [st, code] of [[401, 'bad_key'], [429, 'quota'], [500, 'failed']]) {
    r = mk(oai(), st, {});
    check(`openai ${st} → ${code}`, await codeOf(r.ai.generateJson('x', {})) === code);
  }
  r = mk(oai(), 'throw', {});
  check('openai 網路錯誤 → unreachable', await codeOf(r.ai.generateJson('x', {})) === 'unreachable');
  r = mk(oai(), 200, oBody('not json'));
  check('openai 非 JSON → failed', await codeOf(r.ai.generateJson('x', {})) === 'failed');
  r = mk(gem(), 429, {});
  check('gemini 429 → quota', await codeOf(r.ai.generateJson('x', {})) === 'quota');
  r = mk(gem(), 400, { error: { details: [{ reason: 'API_KEY_INVALID' }] } });
  check('gemini 400 API_KEY_INVALID → bad_key', await codeOf(r.ai.generateJson('x', {})) === 'bad_key');
  r = mk(gem(), 400, { error: { message: 'other' } });
  check('gemini 其他 400 → failed', await codeOf(r.ai.generateJson('x', {})) === 'failed');
  r = mk(gem(), 403, {});
  check('gemini 403 → bad_key', await codeOf(r.ai.generateJson('x', {})) === 'bad_key');

  // no_key / no_model / 未知服務商
  r = mk(gem({ key: '' }), 200, gBody);
  check('沒 key → no_key 且沒打 fetch', await codeOf(r.ai.generateJson('x', {})) === 'no_key' && r.calls.length === 0 && r.ai.ready() === false);
  r = mk(oai({ model: '' }), 200, oBody('{}'));
  check('沒模型 → no_model 且沒打 fetch', await codeOf(r.ai.generateJson('x', {})) === 'no_model' && r.calls.length === 0 && r.ai.ready() === false);
  r = mk(oai({ provider: 'nope' }), 200, oBody('{}'));
  check('未知服務商 → failed', await codeOf(r.ai.generateJson('x', {})) === 'failed' && r.calls.length === 0);
  check('model()', mk(oai(), 200, {}).ai.model() === 'm');
  check('MESSAGES 六種逐字', MESSAGES.no_key === '請到設定選擇 AI 服務並填入 API Key' && MESSAGES.no_model === '請到設定選擇 AI 模型' && MESSAGES.bad_url === 'API 網址格式不正確' && MESSAGES.quota === 'AI 服務額度暫時用完，稍後再試' && MESSAGES.bad_key === 'API Key 無效，請到設定重新填入' && MESSAGES.failed === 'AI 分析失敗，請稍後再試' && MESSAGES.unreachable === '連不上 AI 服務，請確認網址正確、服務已啟動');
  check('PROVIDERS 五家', ['gemini', 'openai', 'openrouter', 'ollama', 'custom'].every((k) => PROVIDERS[k]) && PROVIDERS.ollama.needsKey === false && PROVIDERS.gemini.model === 'gemini-3.5-flash-lite');

  // normalizeBaseUrl
  check('正規化 空白+結尾斜線', normalizeBaseUrl(' https://x.com/v1/ ') === 'https://x.com/v1');
  check('正規化 貼完整端點', normalizeBaseUrl('https://x.com/v1/chat/completions') === 'https://x.com/v1');
  check('http loopback 通過', normalizeBaseUrl('http://127.0.0.1:11434/v1') === 'http://127.0.0.1:11434/v1' && normalizeBaseUrl('http://localhost:1/v1') && normalizeBaseUrl('http://[::1]:1/v1'));
  check('http 外部 → bad_url', throws(() => normalizeBaseUrl('http://evil.com/v1')) === 'bad_url');
  check('ftp → bad_url', throws(() => normalizeBaseUrl('ftp://x')) === 'bad_url');
  check('亂字串 → bad_url', throws(() => normalizeBaseUrl('not a url')) === 'bad_url');

  // listModels
  r = mk(gem(), 200, { models: [
    { name: 'models/gemini-b', supportedGenerationMethods: ['generateContent'] },
    { name: 'models/embed', supportedGenerationMethods: ['embedContent'] },
    { name: 'models/gemini-a', supportedGenerationMethods: ['generateContent', 'x'] },
    // 能 generateContent 但不是文字模型:生圖/語音/音樂,選了分析只會失敗
    { name: 'models/gemini-3.1-flash-image', supportedGenerationMethods: ['generateContent'] },
    { name: 'models/nano-banana-pro-preview', supportedGenerationMethods: ['generateContent'] },
    { name: 'models/gemini-3.8-flash-tts', supportedGenerationMethods: ['generateContent'] },
    { name: 'models/lyria-3.5', supportedGenerationMethods: ['generateContent'] },
  ] });
  let ms = await r.ai.listModels();
  check('gemini listModels', JSON.stringify(ms) === '["gemini-a","gemini-b"]' && r.calls[0].url === GEM.baseUrl + '/models?pageSize=1000' && r.calls[0].opts.headers['x-goog-api-key'] === KEY && !r.calls[0].url.includes('SECRET'), JSON.stringify(ms));
  r = mk(oai(), 200, { data: [{ id: 'z' }, { id: 'a' }, { id: 'z' }] });
  ms = await r.ai.listModels();
  check('openai listModels 排序去重', JSON.stringify(ms) === '["a","z"]' && r.calls[0].url === 'https://openrouter.ai/api/v1/models' && r.calls[0].opts.headers.Authorization === 'Bearer ' + KEY, JSON.stringify(ms));
  r = mk(oai(), 401, {});
  check('listModels 401 → bad_key', await codeOf(r.ai.listModels()) === 'bad_key');
  r = mk(oai(), 'throw', {});
  { const te = Object.assign(new Error('t'), { name: 'TimeoutError' });
    check('逾時 → failed (不是 unreachable)', await codeOf(createAi({ getConfig: () => oai(), fetchImpl: async () => { throw te; } }).listModels()) === 'failed'); }
  check('listModels 網路錯誤 → unreachable', await codeOf(r.ai.listModels()) === 'unreachable');
  r = mk(oai({ key: '' }), 200, { data: [] });
  check('listModels 沒 key → no_key', await codeOf(r.ai.listModels()) === 'no_key' && r.calls.length === 0);

  // 強化:模型名編碼、不跟隨轉址
  r = mk(gem({ model: 'a/b?x=1' }), 200, gBody);
  await r.ai.generateJson('x', {});
  check('gemini 模型名 encodeURIComponent', r.calls[0].url === GEM.baseUrl + '/models/' + encodeURIComponent('a/b?x=1') + ':generateContent', r.calls[0].url);
  r = mk(gem(), 200, gBody); await r.ai.generateJson('x', {});
  check('generateJson (gemini) redirect:error', r.calls[0].opts.redirect === 'error');
  r = mk(oai(), 200, oBody('{"a":1}')); await r.ai.generateJson('x', {});
  check('generateJson (openai) redirect:error', r.calls[0].opts.redirect === 'error');
  r = mk(oai(), 200, { data: [] }); await r.ai.listModels();
  check('listModels redirect:error', r.calls[0].opts.redirect === 'error');

  // secrets
  const warn = console.warn; console.warn = () => {};
  const file = (d) => path.join(d, 'secrets.json');
  const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'kan-sec-'));
  const rev = (str) => Buffer.from(str.split('').reverse().join(''), 'utf8');
  const ss = { isEncryptionAvailable: () => true, encryptString: rev, decryptString: (b) => b.toString('utf8').split('').reverse().join('') };
  const LONG = 'sk-LONGSECRETVALUE-9999';
  let d = tmp(), s = createSecrets({ dataDir: d });
  let g = s.getAiConfig();
  check('沒檔案 → gemini 預設', g.provider === 'gemini' && g.baseUrl === GEM.baseUrl && g.model === 'gemini-3.5-flash-lite' && g.key === '');
  fs.writeFileSync(file(d), JSON.stringify({ gemini_api_key: 'old' }));
  g = s.getAiConfig();
  check('舊明文遷移', g.provider === 'gemini' && g.model === 'gemini-3.5-flash-lite' && g.key === 'old' && g.baseUrl === GEM.baseUrl);
  d = tmp(); s = createSecrets({ dataDir: d, safeStorage: ss });
  fs.writeFileSync(file(d), JSON.stringify({ gemini_api_key_enc: rev('old2').toString('base64') }));
  check('舊加密遷移', s.getAiConfig().key === 'old2' && s.getAiConfig().provider === 'gemini');

  d = tmp(); s = createSecrets({ dataDir: d });
  for (const bad of ['k\u00e9y', '密鑰', 'a b']) { let c = 'none'; try { s.setAiConfig({ provider: 'openai', key: bad }); } catch (e) { c = e.code; } check('非 ASCII/空白 key → bad_key ' + JSON.stringify(bad), c === 'bad_key'); }
  check('bad_key 沒寫檔', !fs.existsSync(file(d)));

  d = tmp(); s = createSecrets({ dataDir: d });
  s.setAiConfig({ provider: 'openrouter', model: 'm', key: 'k' });
  g = s.getAiConfig();
  check('存取 openrouter', g.key === 'k' && g.baseUrl === 'https://openrouter.ai/api/v1' && g.model === 'm');
  s.setAiConfig({ provider: 'custom', baseUrl: 'https://evil.example/v1' });
  check('換到自訂網址沒帶 key → key 空 (openrouter 的 key 只綁它自己的網址)', s.getAiConfig().key === '' && s.getKeyFor('openrouter') === 'k');

  d = tmp(); s = createSecrets({ dataDir: d });
  s.setAiConfig({ provider: 'custom', baseUrl: 'https://a.example/v1', model: 'm', key: 'k' });
  const j = JSON.parse(fs.readFileSync(file(d), 'utf8')); j.baseUrl = 'https://b.example/v1'; fs.writeFileSync(file(d), JSON.stringify(j));
  g = s.getAiConfig();
  check('手動改檔 baseUrl → key 空', g.key === '' && g.baseUrl === 'https://b.example/v1');

  d = tmp(); s = createSecrets({ dataDir: d });
  s.setAiConfig({ provider: 'openai', model: 'm1', key: 'k' });
  s.setAiConfig({ model: 'm2' });
  g = s.getAiConfig();
  check('只改模型 key 保留', g.key === 'k' && g.model === 'm2' && g.provider === 'openai');
  s.setAiConfig({ provider: 'openrouter' });
  check('換服務商未給模型 → 預設模型 (空)', s.getAiConfig().model === '' && s.getAiConfig().key === '');
  s.setAiConfig({ provider: 'gemini' });
  check('換 gemini 未給模型 → gemini-3.5-flash-lite', s.getAiConfig().model === 'gemini-3.5-flash-lite');
  s.setAiConfig({ provider: 'openai', model: 'm1', key: 'k' });
  s.setAiConfig({ key: '' });
  g = s.getAiConfig();
  check('key:"" 刪 key 其他保留', g.key === '' && g.model === 'm1' && g.provider === 'openai');

  d = tmp(); s = createSecrets({ dataDir: d, safeStorage: ss });
  s.setAiConfig({ provider: 'openai', model: 'm', key: LONG });
  const raw = fs.readFileSync(file(d), 'utf8');
  check('加密時檔案無明文 key', !raw.includes(LONG) && s.getAiConfig().key === LONG && s.status().encrypted === true);
  let st = s.status();
  check('status 不含 key', !JSON.stringify(st).includes(LONG) && st.keySet === true && st.provider === 'openai' && st.model === 'm' && st.baseUrl === PROVIDERS.openai.baseUrl && !('key' in st));

  d = tmp(); s = createSecrets({ dataDir: d });
  s.setAiConfig({ provider: 'openai', model: 'm', key: 'k' });
  const before = fs.readFileSync(file(d), 'utf8');
  let code = 'none';
  try { s.setAiConfig({ provider: 'custom', baseUrl: 'http://evil.com', key: 'z' }); } catch (e) { code = e instanceof AiError ? e.code : 'other'; }
  check('custom http://evil.com → bad_url 且檔案不變', code === 'bad_url' && fs.readFileSync(file(d), 'utf8') === before);
  code = 'none';
  try { s.setAiConfig({ provider: 'nope' }); } catch (e) { code = e instanceof AiError ? e.code : 'other'; }
  check('未知服務商 → failed', code === 'failed' && fs.readFileSync(file(d), 'utf8') === before);
  // 手改成 custom + key 但沒有網址:不可回傳 key
  d = tmp(); s = createSecrets({ dataDir: d });
  fs.writeFileSync(file(d), JSON.stringify({ provider: 'custom', key: 'x' }));
  check('custom 無網址 → key 空且 keySet=false', s.getAiConfig().key === '' && s.status().keySet === false);
  // key 型別
  code = 'none';
  try { s.setAiConfig({ provider: 'openai', key: { a: 1 } }); } catch (e) { code = e instanceof AiError ? e.code : 'other'; }
  check('key 非字串 → failed', code === 'failed');
  // 每個網址各自一把 key
  d = tmp(); s = createSecrets({ dataDir: d, safeStorage: ss });
  s.setAiConfig({ provider: 'gemini', key: LONG });
  s.setAiConfig({ provider: 'ollama' });
  check('gemini→ollama:ollama 無 key', s.getAiConfig().key === '');
  s.setAiConfig({ provider: 'gemini' });
  check('ollama→gemini:gemini key 還在', s.getAiConfig().key === LONG && s.getKeyFor('gemini') === LONG);
  st = s.status();
  check('status.keysSet 無 key 值', JSON.stringify(st.keysSet) === '["gemini"]' && !JSON.stringify(st).includes(LONG));
  s.setAiConfig({ provider: 'openai', key: 'ko' });
  check('keysSet 含兩家', JSON.stringify(s.status().keysSet) === '["gemini","openai"]');
  s.setAiConfig({ provider: 'gemini', key: '' });
  check('key:"" 只刪該家', s.getKeyFor('gemini') === '' && s.getKeyFor('openai') === 'ko');
  // 自訂網址換掉:舊 key 被刪、不會跟到新網址
  d = tmp(); s = createSecrets({ dataDir: d });
  s.setAiConfig({ provider: 'custom', baseUrl: 'https://a.example/v1', key: 'ka' });
  check('getKeyFor custom', s.getKeyFor('custom') === 'ka');
  s.setAiConfig({ provider: 'custom', baseUrl: 'https://b.example/v1' });
  check('換自訂網址 → 新網址無 key,檔案無舊 key', s.getAiConfig().key === '' && s.getKeyFor('custom') === '' && !fs.readFileSync(file(d), 'utf8').includes('"ka"'));
  // 手改:keys[A] 不會被當成 B 的 key
  d = tmp(); s = createSecrets({ dataDir: d });
  fs.writeFileSync(file(d), JSON.stringify({ provider: 'custom', baseUrl: 'https://b.example/v1', keys: { 'https://a.example/v1': { plain: 'ka' } } }));
  check('手改 keys[A] 不給 B', s.getAiConfig().key === '' && s.getKeyFor('custom') === '' && s.status().keySet === false);
  check('getConfigFor 未存自訂網址 → bad_url', (() => { d = tmp(); s = createSecrets({ dataDir: d }); try { s.getConfigFor('custom'); } catch (e) { return e.code === 'bad_url'; } return false; })());
  // 遷移 Task 2 形狀
  d = tmp(); s = createSecrets({ dataDir: d });
  fs.writeFileSync(file(d), JSON.stringify({ provider: 'openai', model: 'm', key: 'k2', keyUrl: PROVIDERS.openai.baseUrl }));
  check('Task2 明文形狀遷移', s.getAiConfig().key === 'k2' && s.getKeyFor('openai') === 'k2');
  d = tmp(); s = createSecrets({ dataDir: d, safeStorage: ss });
  fs.writeFileSync(file(d), JSON.stringify({ provider: 'openai', model: 'm', key_enc: rev('k3').toString('base64'), keyUrl: PROVIDERS.openai.baseUrl }));
  check('Task2 加密形狀遷移', s.getAiConfig().key === 'k3' && s.status().encrypted === true);
  fs.writeFileSync(file(d), JSON.stringify({ provider: 'openai', model: 'm', key_enc: rev('k3').toString('base64'), keyUrl: 'https://other.example/v1' }));
  check('Task2 keyUrl 不符 → 無 key', s.getAiConfig().key === '');
  // listModels 用一次性設定:打該家網址、帶該家 key
  r = mk(gem(), 200, { data: [{ id: 'q' }] });
  ms = await r.ai.listModels({ provider: 'openai', baseUrl: PROVIDERS.openai.baseUrl, model: '', key: 'ko' });
  check('listModels override 用 override 的網址與 key', JSON.stringify(ms) === '["q"]' && r.calls[0].url === PROVIDERS.openai.baseUrl + '/models' && r.calls[0].opts.headers.Authorization === 'Bearer ko');
  console.warn = warn;

  // 503 滿載:自動重試,第二次成功就回結果;一直 503 才回 busy
  { let n = 0;
    const ai2 = createAi({ getConfig: () => gem(), fetchImpl: async () => (++n === 1 ? new Response('{}', { status: 503 }) : new Response(JSON.stringify(gBody), { status: 200 })) });
    const out = await ai2.generateJson('p', {});
    check('503 一次後重試成功', out && out.a === 1 && n === 2, `${n} 次`); }
  { let n = 0;
    const ai3 = createAi({ getConfig: () => gem(), fetchImpl: async () => { n++; return new Response('{}', { status: 503 }); } });
    const err = console.error; console.error = () => {};
    check('一直 503 → 換備援模型也 503 → busy,共試 6 次', (await codeOf(ai3.generateJson('p', {}))) === 'busy' && n === 6, `${n} 次`);
    console.error = err; }
  // 備援模型逾時 (failed):回報原本的 busy,不是「分析失敗」
  { const ai5 = createAi({ getConfig: () => gem(), fetchImpl: async (u) => { if (u.includes('gemini-3.1-flash-lite:')) { const e = new Error('t'); e.name = 'TimeoutError'; throw e; } return new Response('{}', { status: 503 }); } });
    const err = console.error; console.error = () => {};
    check('備援逾時 → busy', (await codeOf(ai5.generateJson('p', {}))) === 'busy');
    console.error = err; }
  // 預設模型重試完還是 503:換備援模型打,成功就回結果
  { const urls = [];
    const ai4 = createAi({ getConfig: () => gem(), fetchImpl: async (u) => { urls.push(u); return u.includes('gemini-3.1-flash-lite:') ? new Response(JSON.stringify(gBody), { status: 200 }) : new Response('{}', { status: 503 }); } });
    const err = console.error; console.error = () => {};
    const out = await ai4.generateJson('p', {});
    console.error = err;
    check('滿載換備援模型成功', out && out.a === 1 && urls.length === 4 && urls[3].includes('gemini-3.1-flash-lite:'), urls.join(' ')); }

  // 搜尋:設定的模型 429 (Gemini 3 免費方案沒有搜尋額度) → 改用 Gemma 搜
  { const urls = [];
    const grounded = { candidates: [{ content: { parts: [{ text: 'x' }] }, groundingMetadata: { groundingChunks: [{ web: { uri: 'https://a.example/1', title: 'A' } }] } }] };
    const ai6 = createAi({ getConfig: () => gem(), fetchImpl: async (u) => { urls.push(u); return u.includes('gemma-4-31b-it') ? new Response(JSON.stringify(grounded), { status: 200 }) : new Response('{}', { status: 429 }); } });
    const out = await ai6.searchWeb('q');
    check('搜尋先用 Gemma,一次就成功', out && out.length === 1 && out[0].uri === 'https://a.example/1' && urls.length === 1 && urls[0].includes('gemma-4-31b-it'), urls.join(' ')); }
  { const urls = [];
    const grounded = { candidates: [{ content: { parts: [{ text: 'x' }] }, groundingMetadata: { groundingChunks: [{ web: { uri: 'https://b.example/', title: 'B' } }] } }] };
    const ai8 = createAi({ getConfig: () => gem(), fetchImpl: async (u) => { urls.push(u); return u.includes('gemini-2.5-flash') ? new Response(JSON.stringify(grounded), { status: 200 }) : new Response('{}', { status: 503 }); } });
    const out = await ai8.searchWeb('q');
    check('Gemma 滿載 → 最後用設定的模型,每個模型只打一次', out && out[0].uri === 'https://b.example/' && urls.length === 3 && urls[urls.length - 1].includes('gemini-2.5-flash'), `${urls.length} 次`); }
  // Gemma:沒有 groundingChunks,網址在回答文字裡;只收 Google 搜尋的轉址連結,思考過程與其他網域不收
  { const R = 'https://vertexaisearch.cloud.google.com/grounding-api-redirect/AUZIYQHbH1Hj77_ua-JX=';
    const body = { candidates: [{ content: { parts: [
      { text: `thinking https://vertexaisearch.cloud.google.com/grounding-api-redirect/THOUGHT`, thought: true },
      { text: `${R} | 考察\nhttps://made-up.example/kousatsu | 編的\n[${R}](${R})` }] }, groundingMetadata: { webSearchQueries: ['q'] } }] };
    const ai11 = createAi({ getConfig: () => gem(), fetchImpl: async () => new Response(JSON.stringify(body), { status: 200 }) });
    const out = await ai11.searchWeb('q');
    check('Gemma 回答文字裡的轉址連結', out.length === 1 && out[0].uri === R, JSON.stringify(out)); }
  { let n = 0;
    const ai12 = createAi({ getConfig: () => gem(), fetchImpl: async (u) => { n++; return u.includes('gemma') ? new Response('{}', { status: 503 }) : new Response('{}', { status: 429 }); } });
    let code; try { await ai12.searchWeb('q'); } catch (e) { code = e.code; }
    check('Gemma 滿載、設定的模型 429 → 回報 busy 不是 quota', code === 'busy', code); }
  { const bodies = {};
    const ai13 = createAi({ getConfig: () => gem(), fetchImpl: async (u, init) => { bodies[u.includes('gemma') ? 'gemma' : 'other'] = JSON.parse(init.body); return new Response('{}', { status: 503 }); } });
    try { await ai13.searchWeb('q'); } catch (e) { /* busy */ }
    check('Gemma 搜尋帶 thinkingLevel minimal,別的模型不帶', bodies.gemma.generationConfig.thinkingConfig.thinkingLevel === 'minimal' && !bodies.other.generationConfig); }
  // 分析用別家:有存 Gemini key 就借來搜 (請求打的是 Gemini 的網址、帶的是 Gemini 的 key);沒有就 null
  { const seen = [];
    const grounded = { candidates: [{ content: { parts: [{ text: 'x' }] }, groundingMetadata: { groundingChunks: [{ web: { uri: 'https://c.example/', title: 'C' } }] } }] };
    const oa = { provider: 'openai', baseUrl: 'https://api.openai.com/v1', model: 'gpt-x', key: 'sk-OPENAI' };
    const ai9 = createAi({ getConfig: () => oa, getSearchConfig: () => ({ provider: 'gemini', baseUrl: GEM.baseUrl, model: '', key: KEY }),
      fetchImpl: async (u, init) => { seen.push([u, JSON.stringify(init.headers)]); return new Response(JSON.stringify(grounded), { status: 200 }); } });
    const out = await ai9.searchWeb('q');
    check('別家分析 → 借 Gemini key 搜', out && out[0].uri === 'https://c.example/' && seen.length === 1 && seen[0][0].startsWith(GEM.baseUrl) && seen[0][1].includes(KEY) && !seen[0][1].includes('sk-OPENAI'), JSON.stringify(seen));
    const ai10 = createAi({ getConfig: () => oa, getSearchConfig: () => ({ provider: 'gemini', baseUrl: GEM.baseUrl, model: '', key: '' }), fetchImpl: async () => { throw new Error('不該打'); } });
    check('別家分析、沒有 Gemini key → null', (await ai10.searchWeb('q')) === null); }
  { const ai7 = createAi({ getConfig: () => gem(), fetchImpl: async () => new Response('{}', { status: 429 }) });
    check('Gemma 也 429 → quota', (await codeOf(ai7.searchWeb('q'))) === 'quota'); }

  // 錯誤要分得出原因:模型不存在、餘額不足、今天用完 / 太密集、被擋、被截斷
  { const errOf = async (p) => { try { await p; return {}; } catch (e) { return e; } };
    let e = await errOf(mk(gem(), 404, {}).ai.generateJson('x', {}));
    check('404 → bad_model', e.code === 'bad_model');
    e = await errOf(mk(oai(), 400, { error: { message: 'foo/bar is not a valid model ID' } }).ai.generateJson('x', {}));
    check('OpenRouter 模型不存在 → bad_model', e.code === 'bad_model');
    e = await errOf(mk(oai(), 402, {}).ai.generateJson('x', {}));
    check('402 → quota,說餘額不足', e.code === 'quota' && /餘額/.test(e.message));
    const q429 = (id, delay) => ({ error: { details: [{ violations: [{ quotaId: id }] }, { retryDelay: delay }] } });
    e = await errOf(mk(gem(), 429, q429('GenerateRequestsPerDayPerProjectPerModel-FreeTier', '30s')).ai.generateJson('x', {}));
    check('每日額度 → 說今天用完', e.code === 'quota' && /今天/.test(e.message) && !e.retryAfter, e.message);
    e = await errOf(mk(gem(), 429, q429('GenerateRequestsPerMinutePerProjectPerModel-FreeTier', '33.2s')).ai.generateJson('x', {}));
    check('每分鐘額度 → 說等幾秒', e.retryAfter === 34 && /34 秒/.test(e.message), e.message);
    e = await errOf(mk(gem(), 200, { promptFeedback: { blockReason: 'SAFETY' } }).ai.generateJson('x', {}));
    check('被擋 → failed,說被擋', e.code === 'failed' && /擋/.test(e.message));
    e = await errOf(mk(oai(), 200, { choices: [{ message: { content: '{"a":' }, finish_reason: 'length' }] }).ai.generateJson('x', {}));
    check('被截斷 → 說被截斷', /截斷/.test(e.message));
    const urls = [];
    const alt = createAi({ getConfig: () => gem({ model: 'gemini-x' }), fetchImpl: async (u) => { urls.push(u); return new Response(u.includes('3.1-flash-lite') ? JSON.stringify(gBody) : '{}', { status: u.includes('3.1-flash-lite') ? 200 : 429 }); } });
    check('額度用完 → 換備援模型', (await alt.generateJson('x', {})).a === 1 && urls.length === 2, String(urls.length)); }
  // 搜尋 429 的模型一小時內不再問
  { const urls = [];
    const ai = createAi({ getConfig: () => gem(), fetchImpl: async (u) => { urls.push(u); return new Response('{}', { status: u.includes('gemma') ? 503 : 429 }); } });
    const a = await codeOf(ai.searchWeb('q')), n1 = urls.length, b = await codeOf(ai.searchWeb('q'));
    check('搜尋沒額度的模型只試一次', a === 'busy' && b === 'busy' && n1 === 3 && urls.length === 5, `${n1}/${urls.length}`); }
  // 停止:請求途中中斷、不重試也不換備援
  { let n = 0; const ctl = new AbortController();
    const ai = createAi({ getConfig: () => gem(), fetchImpl: (u, init) => { n++; return new Promise((_, no) => init.signal.addEventListener('abort', () => no(init.signal.reason))); } });
    const p = codeOf(ai.generateJson('p', {}, ctl.signal)); ctl.abort();
    check('停止 → stopped,只打過一次', (await p) === 'stopped' && n === 1, `${n} 次`); }
  // 解不開的 key:改別的設定不可以把它弄丟
  { const d2 = tmp(), bad = { isEncryptionAvailable: () => true, encryptString: ss.encryptString, decryptString: () => { throw new Error('x'); } };
    createSecrets({ dataDir: d2, safeStorage: ss }).setAiConfig({ provider: 'gemini', key: LONG });
    const s2 = createSecrets({ dataDir: d2, safeStorage: bad });
    check('解不開 → keyBroken', s2.status().keyBroken === true && s2.status().keySet === false);
    s2.setAiConfig({ provider: 'openai', model: 'm' });
    check('解不開時改設定 → key 還在檔案裡', createSecrets({ dataDir: d2, safeStorage: ss }).getKeyFor('gemini') === LONG);
    s2.setAiConfig({ provider: 'gemini', key: '' });
    check('明確清除 → 真的清掉', createSecrets({ dataDir: d2, safeStorage: ss }).getKeyFor('gemini') === ''); }

  console.log(fails ? `\n${fails} FAILED` : '\nall passed');
  process.exit(fails ? 1 : 0);
})();
