// BYOK 設定保管:DATA_DIR/secrets.json。key 絕不進 settings.json / 備份 / log。
// 檔案形狀 { provider, baseUrl(自訂網址), model, keys: { [網址]: { enc } | { plain } } }。
// key 綁網址:keys[url] 只會被送去 url,換服務商不會弄丟別家的 key,手改檔案也轉不走。
// safeStorage 由呼叫端注入 (打包版 Electron DPAPI);沒有就明文 + 警告 (dev 模式)。
const fs = require('fs');
const path = require('path');
const { PROVIDERS, normalizeBaseUrl, AiError } = require('./ai');

function createSecrets({ dataDir, safeStorage = null }) {
  const file = path.join(dataDir, 'secrets.json');
  const canEncrypt = () => { try { return !!(safeStorage && safeStorage.isEncryptionAvailable()); } catch (e) { return false; } };

  function read() {
    try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch (e) { return {}; }
  }
  const decrypt = (b64) => { try { return canEncrypt() ? safeStorage.decryptString(Buffer.from(b64, 'base64')) : ''; } catch (e) { return ''; } };

  // 讀:舊檔 (gemini_api_key[_enc] 或 Task 2 的 key/key_enc + keyUrl) 在這裡遷移成 keys map
  function load() {
    const s = read();
    const keys = {};   // url -> { key, enc }
    const broken = {};   // url -> 解不開的密文 (換電腦、safeStorage 暫時不可用)。留著原樣寫回,不然存一次別的設定就永久弄丟
    const put = (url, key, enc, raw) => { if (url && key) keys[url] = { key, enc }; else if (url && raw) broken[url] = raw; };
    if (!s.provider) {
      const G = PROVIDERS.gemini;
      const enc = s.gemini_api_key_enc && decrypt(s.gemini_api_key_enc);
      put(G.baseUrl, enc || s.gemini_api_key, !!enc, s.gemini_api_key_enc);
      return { provider: 'gemini', customUrl: '', model: G.model, keys, broken };
    }
    if (s.keys && typeof s.keys === 'object') {
      for (const [url, v] of Object.entries(s.keys)) {
        if (!v || typeof v !== 'object') continue;
        const enc = v.enc && decrypt(v.enc);
        put(url, enc || v.plain, !!enc, v.enc);
      }
    } else {
      const enc = s.key_enc && decrypt(s.key_enc);
      put(s.keyUrl, enc || s.key, !!enc, s.key_enc);
    }
    const p = PROVIDERS[s.provider] ? s.provider : 'gemini';
    return { provider: p, customUrl: s.baseUrl || '', model: s.model || '', keys, broken };
  }

  const urlOf = (c, p) => (p === 'custom' ? c.customUrl : PROVIDERS[p].baseUrl);

  function getAiConfig() {
    const c = load();
    const baseUrl = urlOf(c, c.provider);
    return { provider: c.provider, baseUrl, model: c.model, key: baseUrl && c.keys[baseUrl] ? c.keys[baseUrl].key : '' };
  }

  // 另一家服務商的一次性設定 (列模型用):網址 = 該家的有效網址,key = 綁在那個網址上的
  function getConfigFor(provider) {
    if (!PROVIDERS[provider]) throw new AiError('failed');
    const c = load();
    const baseUrl = urlOf(c, provider);
    if (!baseUrl) throw new AiError('bad_url');
    return { provider, baseUrl, model: '', key: c.keys[baseUrl] ? c.keys[baseUrl].key : '' };
  }
  const getKeyFor = (provider) => { try { return getConfigFor(provider).key; } catch (e) { return ''; } };

  // 先全部驗完再寫檔,bad_url / 未知服務商不會動到檔案
  function setAiConfig({ provider, baseUrl, model, key } = {}) {
    const cur = load();
    const p = provider === undefined ? cur.provider : provider;
    if (!PROVIDERS[p]) throw new AiError('failed');
    if (key !== undefined && typeof key !== 'string') throw new AiError('failed');
    if (key && !/^[\x21-\x7e]+$/.test(key = key.trim())) throw new AiError('bad_key');   // 非 ASCII 放進 header 會被誤報成連不上
    const customUrl = p === 'custom' ? normalizeBaseUrl(baseUrl !== undefined ? baseUrl : cur.customUrl) : cur.customUrl;
    const url = p === 'custom' ? customUrl : PROVIDERS[p].baseUrl;
    const m = model !== undefined ? model : (p !== cur.provider ? PROVIDERS[p].model : cur.model);
    const keys = { ...cur.keys };
    if (key !== undefined) { if (key) keys[url] = { key, enc: false }; else delete keys[url]; delete cur.broken[url]; }
    // 只留「各家預設網址 + 目前自訂網址」的 key,舊自訂網址的不再堆積
    const allowed = new Set(Object.values(PROVIDERS).map((x) => x.baseUrl).filter(Boolean));
    if (customUrl) allowed.add(customUrl);
    const outKeys = {};
    for (const [u, v] of Object.entries(keys)) {
      if (!allowed.has(u)) continue;
      if (canEncrypt()) outKeys[u] = { enc: safeStorage.encryptString(v.key).toString('base64') };
      else { console.warn('[secrets] safeStorage 不可用,API key 以明文寫入 secrets.json (dev 模式)'); outKeys[u] = { plain: v.key }; }
    }
    for (const [u, enc] of Object.entries(cur.broken)) if (allowed.has(u) && !outKeys[u]) outKeys[u] = { enc };
    const out = { provider: p, model: m, keys: outKeys };
    if (customUrl) out.baseUrl = customUrl;
    fs.writeFileSync(file, JSON.stringify(out), 'utf8');
  }

  const status = () => {
    const c = load();
    const baseUrl = urlOf(c, c.provider);
    const e = baseUrl && c.keys[baseUrl];
    return {
      provider: c.provider, baseUrl, model: c.model, keySet: !!e, encrypted: !!(e && e.enc),
      keyBroken: !e && !!(baseUrl && c.broken[baseUrl]),
      keysSet: Object.keys(PROVIDERS).filter((id) => getKeyFor(id)),
    };
  };

  return { getAiConfig, getConfigFor, getKeyFor, setAiConfig, status };
}

module.exports = { createSecrets };
