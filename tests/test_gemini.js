// web-app/gemini.js 與 secrets.js 的回歸測試 (假 fetch、假 safeStorage、暫存目錄,不打網路)
// 執行: node tests/test_gemini.js  (repo 根目錄)
const fs = require('fs');
const os = require('os');
const path = require('path');
const { createGemini, GeminiError, MESSAGES } = require('../web-app/gemini');
const { createSecrets } = require('../web-app/secrets');

let fails = 0;
const check = (name, ok, extra = '') => { console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${extra ? ': ' + extra : ''}`); if (!ok) fails++; };

const okBody = { candidates: [{ content: { parts: [{ text: '{"a":1}' }] } }] };
function mk(key, status, body) {
  const calls = [];
  const fetchImpl = async (url, opts) => {
    calls.push({ url: String(url), opts });
    if (status === 'throw') throw new Error('net');
    return new Response(typeof body === 'string' ? body : JSON.stringify(body), { status });
  };
  return { calls, g: createGemini({ getKey: () => key, fetchImpl }) };
}
const codeOf = async (p) => { try { await p; return 'none'; } catch (e) { return e instanceof GeminiError ? e.code : 'other'; } };

(async () => {
  let r = mk('k', 200, okBody);
  const out = await r.g.generateJson('hi', { type: 'OBJECT' });
  check('回傳解析', out && out.a === 1);
  check('key 走 header 不進 URL', !r.calls[0].url.includes('k=') && !r.calls[0].url.includes('key') && r.calls[0].opts.headers['x-goog-api-key'] === 'k');
  check('endpoint 寫死', r.calls[0].url.startsWith('https://generativelanguage.googleapis.com/v1beta/models/') && r.calls[0].url.endsWith(':generateContent'));
  const sent = JSON.parse(r.calls[0].opts.body);
  check('請求 body', sent.contents[0].parts[0].text === 'hi' && sent.generationConfig.responseMimeType === 'application/json' && sent.generationConfig.responseSchema.type === 'OBJECT');
  check('有逾時 signal', !!r.calls[0].opts.signal);

  r = mk('k', 429, {});
  check('429 → quota', await codeOf(r.g.generateJson('x', {})) === 'quota');
  r = mk('k', 400, { error: { details: [{ reason: 'API_KEY_INVALID' }] } });
  check('400 API_KEY_INVALID → bad_key', await codeOf(r.g.generateJson('x', {})) === 'bad_key');
  r = mk('k', 400, { error: { message: 'other' } });
  check('其他 400 → failed', await codeOf(r.g.generateJson('x', {})) === 'failed');
  r = mk('k', 403, {});
  check('403 → bad_key', await codeOf(r.g.generateJson('x', {})) === 'bad_key');
  r = mk('k', 500, {});
  check('500 → failed', await codeOf(r.g.generateJson('x', {})) === 'failed');
  r = mk('k', 'throw', {});
  check('網路錯誤 → failed', await codeOf(r.g.generateJson('x', {})) === 'failed');
  r = mk('k', 200, { candidates: [{ content: { parts: [{ text: 'not json' }] } }] });
  check('text 不是 JSON → failed', await codeOf(r.g.generateJson('x', {})) === 'failed');
  r = mk('k', 200, {});
  check('缺 candidates → failed', await codeOf(r.g.generateJson('x', {})) === 'failed');
  r = mk('', 200, okBody);
  check('沒 key → no_key 且沒打 fetch', await codeOf(r.g.generateJson('x', {})) === 'no_key' && r.calls.length === 0);
  check('MESSAGES 四種', ['no_key', 'quota', 'bad_key', 'failed'].every((k) => MESSAGES[k]));

  // secrets
  const warn = console.warn; let warned = 0; console.warn = () => { warned++; };
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kan-sec-'));
  let s = createSecrets({ dataDir: dir });
  check('初始未設定', s.status().set === false && s.getGeminiKey() === '');
  s.setGeminiKey('abc');
  check('明文 fallback 讀得回', createSecrets({ dataDir: dir }).getGeminiKey() === 'abc' && warned === 1);
  check('status 不含 key', !JSON.stringify(s.status()).includes('abc') && s.status().encrypted === false);
  s.setGeminiKey('');
  check('set("") 之後 set===false', s.status().set === false && !fs.existsSync(path.join(dir, 'secrets.json')));
  console.warn = warn;

  const dir2 = fs.mkdtempSync(path.join(os.tmpdir(), 'kan-sec-'));
  const rev = (str) => Buffer.from(str.split('').reverse().join(''), 'utf8');
  const ss = { isEncryptionAvailable: () => true, encryptString: rev, decryptString: (b) => b.toString('utf8').split('').reverse().join('') };
  s = createSecrets({ dataDir: dir2, safeStorage: ss });
  s.setGeminiKey('abc');
  const raw = fs.readFileSync(path.join(dir2, 'secrets.json'), 'utf8');
  check('加密時檔案無明文', !raw.includes('abc') && raw.includes('gemini_api_key_enc'));
  check('encrypted===true 且讀得回', s.status().encrypted === true && createSecrets({ dataDir: dir2, safeStorage: ss }).getGeminiKey() === 'abc');

  console.log(fails ? `\n${fails} FAILED` : '\nall passed');
  process.exit(fails ? 1 : 0);
})();
