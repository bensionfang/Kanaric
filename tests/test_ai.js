// web-app/ai.js 的回歸測試 (假 fetch,不打網路)
// 執行: node tests/test_ai.js  (repo 根目錄)
const { createAi, AiError, MESSAGES, PROVIDERS, normalizeBaseUrl } = require('../web-app/ai');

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
  check('openai 網路錯誤 → failed', await codeOf(r.ai.generateJson('x', {})) === 'failed');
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
  check('MESSAGES 六種逐字', MESSAGES.no_key === '請到設定選擇 AI 服務並填入 API Key' && MESSAGES.no_model === '請到設定選擇 AI 模型' && MESSAGES.bad_url === 'API 網址格式不正確' && MESSAGES.quota === 'AI 服務額度暫時用完,稍後再試' && MESSAGES.bad_key === 'API Key 無效,請到設定重新填入' && MESSAGES.failed === 'AI 分析失敗,請稍後再試');
  check('PROVIDERS 五家', ['gemini', 'openai', 'openrouter', 'ollama', 'custom'].every((k) => PROVIDERS[k]) && PROVIDERS.ollama.needsKey === false && PROVIDERS.gemini.model === 'gemini-2.5-flash');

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
  ] });
  let ms = await r.ai.listModels();
  check('gemini listModels', JSON.stringify(ms) === '["gemini-a","gemini-b"]' && r.calls[0].url === GEM.baseUrl + '/models' && r.calls[0].opts.headers['x-goog-api-key'] === KEY && !r.calls[0].url.includes('SECRET'), JSON.stringify(ms));
  r = mk(oai(), 200, { data: [{ id: 'z' }, { id: 'a' }, { id: 'z' }] });
  ms = await r.ai.listModels();
  check('openai listModels 排序去重', JSON.stringify(ms) === '["a","z"]' && r.calls[0].url === 'https://openrouter.ai/api/v1/models' && r.calls[0].opts.headers.Authorization === 'Bearer ' + KEY, JSON.stringify(ms));
  r = mk(oai(), 401, {});
  check('listModels 401 → bad_key', await codeOf(r.ai.listModels()) === 'bad_key');
  r = mk(oai(), 'throw', {});
  check('listModels 網路錯誤 → failed', await codeOf(r.ai.listModels()) === 'failed');
  r = mk(oai({ key: '' }), 200, { data: [] });
  check('listModels 沒 key → no_key', await codeOf(r.ai.listModels()) === 'no_key' && r.calls.length === 0);

  console.log(fails ? `\n${fails} FAILED` : '\nall passed');
  process.exit(fails ? 1 : 0);
})();
