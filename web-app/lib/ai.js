// 服務商無關的 AI 客戶端:Gemini 原生格式 + OpenAI 相容格式。
// Key 只走 header (x-goog-api-key / Authorization),不進 URL / log / 錯誤訊息。
const { setTimeout: sleep } = require('timers/promises');

const PROVIDERS = {
  gemini: { label: 'Google Gemini', format: 'gemini', baseUrl: 'https://generativelanguage.googleapis.com/v1beta', model: 'gemini-3.5-flash-lite', needsKey: true, keyLink: 'https://aistudio.google.com/apikey' },
  openai: { label: 'OpenAI', format: 'openai', baseUrl: 'https://api.openai.com/v1', model: '', needsKey: true, keyLink: 'https://platform.openai.com/api-keys' },
  openrouter: { label: 'OpenRouter', format: 'openai', baseUrl: 'https://openrouter.ai/api/v1', model: '', needsKey: true, keyLink: 'https://openrouter.ai/keys' },
  ollama: { label: 'Ollama（本機）', format: 'openai', baseUrl: 'http://127.0.0.1:11434/v1', model: '', needsKey: false, keyLink: '' },
  custom: { label: '自訂（OpenAI 相容）', format: 'openai', baseUrl: '', model: '', needsKey: false, keyLink: '' },
};

const MESSAGES = {
  no_key: '請到設定選擇 AI 服務並填入 API Key',
  no_model: '請到設定選擇 AI 模型',
  bad_url: 'API 網址格式不正確',
  quota: 'AI 服務額度暫時用完，稍後再試',
  bad_key: 'API Key 無效，請到設定重新填入',
  unreachable: '連不上 AI 服務，請確認網址正確、服務已啟動',
  busy: 'AI 服務目前太忙（服務商那邊滿載），請過幾分鐘再試',
  bad_model: '找不到設定的 AI 模型（可能已停用），請到設定換一個',
  failed: 'AI 分析失敗，請稍後再試',
  stopped: '已停止',
};

class AiError extends Error {
  // message 可以給更準的說法 (今天用完 / 太密集、被擋、太慢…),code 不變 —— 程式只認 code,人看 message
  constructor(code, message) { super(message || MESSAGES[code] || MESSAGES.failed); this.code = code; }
}

const LOOPBACK = new Set(['127.0.0.1', 'localhost', '[::1]']);

// 去空白、結尾 /、結尾 /chat/completions;只收 https,http 只准 loopback
function normalizeBaseUrl(url) {
  let u;
  try { u = new URL(String(url).trim()); } catch (e) { throw new AiError('bad_url'); }
  if (u.protocol !== 'https:' && !(u.protocol === 'http:' && LOOPBACK.has(u.hostname))) throw new AiError('bad_url');
  return (u.origin + u.pathname).replace(/\/+$/, '').replace(/\/chat\/completions$/, '');
}

const TIMEOUT_MS = 60000;
// 本機模型 (Ollama) 跑一整首歌要好幾分鐘。不要超過 300 秒:Node 的 fetch 自己等標頭的上限就是那麼久
const LOCAL_TIMEOUT_MS = 280000;
const timeoutFor = (c) => { try { return LOOPBACK.has(new URL(c.baseUrl).hostname) ? LOCAL_TIMEOUT_MS : TIMEOUT_MS; } catch (e) { return TIMEOUT_MS; } };
const LIST_TIMEOUT_MS = 15000;
// 網路搜尋:Gemma 4 搜一組關鍵字要 70~92 秒 (2026-12-16 實測三次);叫它搜四組時 120 秒連續 6 輪都逾時,
// 所以關鍵字減成兩組、上限 180 秒。不夠再加 (它跟分析並行,不擋畫面)
const SEARCH_TIMEOUT_MS = Number(process.env.AI_SEARCH_TIMEOUT_MS) || 180000;
// Gemini 的 /models 會列出所有能 generateContent 的模型,包含生圖/語音/音樂/代理人,選了分析也只會失敗。
// 它也不標示已淘汰的模型 (gemini-2.5-flash 仍寫「Stable version」,實際被轉去 gemini-3.5-flash-lite),那只能靠使用者自己看
const NOT_TEXT = /image|banana|tts|lyria|transcribe|robotics|computer-use|antigravity|deep-research|embed|aqa|veo|imagen|whisper|dall-e|moderation|realtime|audio|sora|babbage|davinci/i;
// 預設模型滿載時的備援 (只用在 Gemini 的分析):清單裡第一個「不是目前模型」的那個
// 網路搜尋 (grounding) 用的模型,依序試,最後才是設定的模型
const SEARCH_FALLBACK = ['gemma-4-31b-it', 'gemma-4-26b-a4b-it'];
// 3.1-flash-lite:免費每天 500 次,且是另一代模型、不太會跟 3.5 同時滿載。
// 不用 gemini-3.5-flash —— 它被轉去 3.6-flash,免費每天只有 20 次,滿載幾次就用完 (2026-12-16 額度頁)
const GEMINI_BUSY_FALLBACK = ['gemini-3.1-flash-lite', 'gemini-3.5-flash-lite'];
const NO_QUOTA_MS = 3600000;   // 搜尋 429 之後這麼久不再問那個模型 (付費方案的 429 只是太密集,過了會恢復)
const BUSY_RETRY_MS = (process.env.AI_BUSY_RETRY_MS || '5000,15000').split(',').map(Number);

// getSearchConfig:分析用的不是 Gemini 時,網路搜尋改借 Gemini 的設定 (key 綁在 Gemini 的網址上,只送去那裡)
function createAi({ getConfig, getSearchConfig = () => null, fetchImpl = (...a) => fetch(...a) }) {
  function cfg(override) {
    const c = override || getConfig();
    const p = PROVIDERS[c.provider];
    if (!p) throw new AiError('failed');
    return { ...c, format: p.format, needsKey: p.needsKey };
  }
  const headers = (c) => {
    const h = { 'Content-Type': 'application/json' };
    if (c.key) { if (c.format === 'gemini') h['x-goog-api-key'] = c.key; else h.Authorization = 'Bearer ' + c.key; }
    return h;
  };
  // 503 (服務商滿載) 是一陣一陣的:實測同一分鐘內小請求 200、大請求 503。自動等一下重試兩次再放棄
  // init.signal = 使用者按了停止:等待與請求都當場中斷,丟 stopped
  async function call(c, url, init, timeout) {
    for (const wait of BUSY_RETRY_MS) {
      try { return await call1(c, url, init, timeout); } catch (e) {
        if (!(e instanceof AiError) || e.code !== 'busy') throw e;
        console.log(`AI 滿載，${wait / 1000} 秒後重試`);
        await sleep(wait, undefined, { signal: init.signal }).catch(() => {});   // 被停止:下一次 call2 會丟 stopped
      }
    }
    return call1(c, url, init, timeout);
  }
  // 打請求並把 HTTP 狀態對應成錯誤碼;回傳 body 文字
  // 終端機每個請求一行:用途、模型、結果、耗時 (不印網址與 key)
  const RESULT = { bad_model: '找不到模型', quota: '額度不足 429', busy: '滿載 503', bad_key: 'key 無效', failed: '失敗', unreachable: '連不上', stopped: '已停止' };
  async function call1(c, url, init, timeout) {
    const m = /\/models\/([^:/?]+):/.exec(url);
    const what = `AI ${init.method === 'GET' ? '列模型' : /google_search/.test(init.body || '') ? '搜尋' : '生成'}${m ? ' ' + decodeURIComponent(m[1]) : c.model ? ' ' + c.model : ''}`;
    const t0 = Date.now();
    const sec = () => `${((Date.now() - t0) / 1000).toFixed(1)} 秒`;
    try {
      const text = await call2(c, url, init, timeout);
      console.log(`${what} → 成功（${sec()}）`);
      return text;
    } catch (e) {
      console.log(`${what} → ${e.timedOut ? '逾時' : RESULT[e.code] || e.code}（${sec()}）`);
      throw e;
    }
  }
  async function call2(c, url, init, timeout) {
    let res, text;
    const stop = init.signal, limit = AbortSignal.timeout(timeout);
    if (stop && stop.aborted) throw new AiError('stopped');
    try {
      res = await fetchImpl(url, { ...init, headers: headers(c), redirect: 'error', signal: stop ? AbortSignal.any([stop, limit]) : limit });
      text = await res.text();
    } catch (e) {
      if (stop && stop.aborted) throw new AiError('stopped');
      // 逾時 (服務有回應只是太慢) 仍算 failed;其餘 (拒絕連線、DNS、轉址) 才是連不上
      const timedOut = !!(e && (e.name === 'TimeoutError' || e.name === 'AbortError'));
      throw Object.assign(new AiError(timedOut ? 'failed' : 'unreachable', timedOut ? 'AI 服務太久沒有回應，請稍後再試' : ''), { timedOut });
    }
    if (res.status === 429) throw quotaError(res, text);
    if (res.status === 402) throw new AiError('quota', 'AI 服務的餘額不足，請到服務商網站儲值或換一個模型');
    if (res.status === 503) throw new AiError('busy');
    if (res.status === 401 || res.status === 403 || (res.status === 400 && text.includes('API_KEY_INVALID'))) throw new AiError('bad_key');
    if (init.method === 'POST' && (res.status === 404 || (res.status === 400 && /not a valid model|model[^"]{0,80}(not found|does not exist|not supported)/i.test(text)))) throw new AiError('bad_model');
    // 其他錯誤只記狀態碼與服務商的訊息 (不含 key),不然「分析失敗」查不出原因
    if (!res.ok) { console.error(`AI 服務回錯誤：HTTP ${res.status}`, text.slice(0, 300)); throw new AiError('failed'); }
    return text;
  }

  // 429 分兩種:今天的額度用完 (等也沒用) 與這一分鐘太密集 (等幾十秒就好)。Gemini 寫在 details 裡,其他家看 Retry-After
  function quotaError(res, text) {
    let details = [];
    try { details = JSON.parse(text).error.details || []; } catch (e) { /* 別家沒有這個形狀 */ }
    const ids = details.flatMap((d) => d.violations || []).map((v) => String(v.quotaId || '')).join(' ');
    const retry = Math.ceil(parseFloat((details.find((d) => d.retryDelay) || {}).retryDelay || (res.headers && res.headers.get('retry-after')))) || 0;
    if (/PerDay/i.test(ids)) return new AiError('quota', '這個 AI 模型今天的額度用完了，明天再試，或到設定換一個模型');
    if (retry && retry < 3600) return Object.assign(new AiError('quota', `AI 請求太密集，約 ${retry} 秒後再試`), { retryAfter: retry });
    return new AiError('quota');
  }

  // 有回應但沒有可用的內容:被擋、被截斷各說各的
  const emptyReply = (reason) => (/length|max_tokens/i.test(reason) ? new AiError('failed', 'AI 的回答太長被截斷了，請到設定換一個模型試試')
    : /safety|recitation|prohibited|blocklist|content_filter/i.test(reason) ? new AiError('failed', '這首歌的歌詞被 AI 服務擋下來了，換一個模型試試')
      : new AiError('failed'));

  async function generateJson(prompt, schema, signal) {
    const c = cfg();
    if (c.needsKey && !c.key) throw new AiError('no_key');
    if (!c.model) throw new AiError('no_model');
    if (c.format === 'gemini') {
      const req = (model) => call(c, `${c.baseUrl}/models/${encodeURIComponent(model)}:generateContent`, {
        method: 'POST', signal,
        body: JSON.stringify({ contents: [{ parts: [{ text: prompt }] }], generationConfig: { responseMimeType: 'application/json', responseSchema: schema } }),
      }, timeoutFor(c));
      let text;
      try { text = await req(c.model); } catch (e) {
        // 重試完還是 503,或額度用完 (429):都只是「那一個模型」的事,換另一個模型打一次 (各模型容量與免費額度分開算)
        const alt = GEMINI_BUSY_FALLBACK.find((m) => m !== c.model);
        if (!(e instanceof AiError) || !['busy', 'quota'].includes(e.code) || !alt) throw e;
        console.error(`AI 模型${e.code === 'busy' ? '滿載' : '額度用完'}，改用`, alt);
        // 備援模型多半也在滿載,而且滿載時常拖很久才回 503 (實測 51 秒),一逾時就變成 failed ——
        // 那時使用者該看到的是「太忙」,不是「分析失敗」(後者暗示是我們的錯、重試也沒用)
        try { text = await req(alt); } catch (e2) { throw e.code === 'quota' || ['failed', 'bad_model'].includes(e2.code) ? e : e2; }
      }
      try { return JSON.parse(JSON.parse(text).candidates[0].content.parts[0].text); } catch (e) {
        let j = {};
        try { j = JSON.parse(text) || {}; } catch (e2) { /* 不是 JSON */ }
        throw emptyReply(j.promptFeedback && j.promptFeedback.blockReason ? 'safety' : String(((j.candidates || [])[0] || {}).finishReason || ''));
      }
    }
    // ponytail: 只送 json_object 不送 json_schema (各家支援度不一),輸出靠 analysis.validateAnalysis 把關;
    // 服務商若拒收 response_format (400) 會回 failed,真遇到再加「去掉 response_format 重試一次」。
    const text = await call(c, `${c.baseUrl}/chat/completions`, {
      method: 'POST', signal,
      body: JSON.stringify({
        model: c.model,
        response_format: { type: 'json_object' },
        messages: [{ role: 'user', content: `${prompt}\n\n只回傳一個 JSON 物件,不要其他文字,格式如下 (JSON Schema):\n${JSON.stringify(schema)}` }],
      }),
    }, timeoutFor(c));
    try {
      let s = JSON.parse(text).choices[0].message.content.trim();
      const m = s.match(/^```(?:json)?\s*([\s\S]*?)\s*```$/);
      if (m) s = m[1];
      return JSON.parse(s);
    } catch (e) {
      let reason = '';
      try { reason = String(JSON.parse(text).choices[0].finish_reason || ''); } catch (e2) { /* 不是 JSON */ }
      throw emptyReply(reason);
    }
  }

  // 網路搜尋只拿「它參考了哪些網址」(groundingMetadata),回答本身不用 —— 內容由我們自己爬、自己把關。
  // 只有 Gemini 原生格式有 google_search 工具;其他服務商回 null (= 不支援,不是錯誤)。
  // grounding 不能跟 responseSchema 併用,所以是另一支請求。uri 是 Google 的轉址連結,爬蟲那端會跟著轉。
  const noSearchQuota = new Map();   // 金鑰+模型 -> 何時回過 429。免費方案 Gemini 3 以後的搜尋額度是 0,每次都打只是白等一個 429
  async function searchWeb(prompt, signal) {
    let c = cfg();
    if (c.format !== 'gemini') {
      // 分析改用別家時,存過 Gemini 的 key 就借它來搜 (只有 Gemini 有搜尋);沒存過就整塊不顯示
      let g = null;
      try { g = getSearchConfig(); } catch (e) { g = null; }
      if (!g || !g.key) return null;
      c = cfg(g);
    }
    if (c.needsKey && !c.key) throw new AiError('no_key');
    // 搜尋不走 call() 的 5/15 秒重試:Gemma 的 503 常常不到 1 秒就回 = 當下根本沒空位,連打只是浪費。
    // 滿載就換下一個模型,全部不行由 explore.js 幾分鐘後在背景重試 (READINGS_BACKOFF_MS)
    const req = (model) => call1(c, `${c.baseUrl}/models/${encodeURIComponent(model)}:generateContent`, {
      method: 'POST', signal,
      // Gemma 4 預設先想 400~600 token 才回答,一次 70~92 秒;minimal 實測 38 秒、照樣搜到網址 (2026-12-16)。
      // 只給 Gemma:thinkingBudget:0 與 thinkingLevel:'low' 它都回 400,別的模型是否接受 minimal 沒測過
      body: JSON.stringify({ contents: [{ parts: [{ text: prompt }] }], tools: [{ google_search: {} }],
        ...(/^gemma-/.test(model) ? { generationConfig: { thinkingConfig: { thinkingLevel: 'minimal' } } } : {}) }),
    }, SEARCH_TIMEOUT_MS);
    // 免費方案的搜尋額度依模型分組:Gemini 3 以後是 0 (一律 429),Gemma 4 那組每天 1.5K (2026-12-16 使用者的
    // AI Studio 額度頁)。所以先用 Gemma 搜,設定的模型排最後 (付費方案的人 Gemma 不行時還有它)。
    // 這一步只拿網址,不需要強模型。被拒 / 滿載 / 逾時就換下一個,其他錯誤 (key 無效) 直接丟
    let text, last;
    for (const m of [...SEARCH_FALLBACK.filter((x) => x !== c.model), c.model].filter(Boolean)) {
      const id = `${c.key}|${m}`;
      if (last && Date.now() - (noSearchQuota.get(id) || -Infinity) < NO_QUOTA_MS) continue;   // 有 last 才跳:至少要真的打過一個
      try { text = await req(m); break; } catch (e) {
        if (e.code === 'quota') noSearchQuota.set(id, Date.now());
        if (!(e instanceof AiError) || !['quota', 'busy', 'failed', 'bad_model'].includes(e.code)) throw e;
        if (!last || e.code !== 'quota') last = e;   // 回報真正的原因:Gemma 滿載/逾時,不要被最後那個模型的 429 蓋掉
      }
    }
    if (text === undefined) throw last;
    let cand;
    try { cand = JSON.parse(text).candidates[0]; } catch (e) { throw new AiError('failed'); }
    const chunks = ((cand.groundingMetadata || {}).groundingChunks || []).map((ch) => ch && ch.web).filter(Boolean);
    const seen = new Set();
    const keep = (w) => /^https:\/\//.test(w.uri || '') && !seen.has(w.uri) && seen.add(w.uri);
    if (chunks.length) return chunks.filter(keep).map((w) => ({ uri: w.uri, title: String(w.title || '') }));
    // Gemma 不給 groundingChunks,網址只寫在回答文字裡。只收 Google 搜尋發的轉址連結:那串 token 是搜尋當下
    // 產生的,模型編不出來 —— 編造的網址 (其他網域) 一律不收
    const answer = ((cand.content || {}).parts || []).filter((p) => !p.thought).map((p) => p.text || '').join('\n');
    return (answer.match(/https:\/\/vertexaisearch\.cloud\.google\.com\/grounding-api-redirect\/[A-Za-z0-9_\-=]+/g) || [])
      .map((uri) => ({ uri, title: '' })).filter(keep);
  }

  async function listModels(override) {
    const c = cfg(override);
    if (c.needsKey && !c.key) throw new AiError('no_key');
    const text = await call(c, `${c.baseUrl}/models${c.format === 'gemini' ? '?pageSize=1000' : ''}`, { method: 'GET' }, LIST_TIMEOUT_MS);
    let ids;
    try {
      const j = JSON.parse(text);
      ids = c.format === 'gemini'
        ? j.models.filter((m) => (m.supportedGenerationMethods || []).includes('generateContent')).map((m) => m.name.replace(/^models\//, '')).filter((id) => !NOT_TEXT.test(id))
        : j.data.map((m) => m.id).filter((id) => !NOT_TEXT.test(id));
    } catch (e) { throw new AiError('failed'); }
    return [...new Set(ids)].sort();
  }

  const ready = () => { try { const c = cfg(); return !!c.model && (!c.needsKey || !!c.key); } catch (e) { return false; } };
  // 有沒有網路搜尋可用:分析用 Gemini,或另外存過 Gemini 的 key
  const canSearch = () => { try { if (cfg().format === 'gemini') return true; const g = getSearchConfig(); return !!(g && g.key); } catch (e) { return false; } };
  const model = () => getConfig().model || '';
  return { generateJson, searchWeb, canSearch, listModels, model, ready };
}

module.exports = { createAi, AiError, MESSAGES, PROVIDERS, normalizeBaseUrl };
