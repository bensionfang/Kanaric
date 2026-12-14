// BYOK 設定保管:DATA_DIR/secrets.json。key 絕不進 settings.json / 備份 / log。
// 檔案形狀 { provider, baseUrl(僅 custom), model, keyUrl, key_enc | key }。
// key 綁網址:有效 baseUrl 與 keyUrl 不同就當沒有 key,避免網址被改掉後 key 送去別處。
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

  // 讀:舊檔 (只有 gemini_api_key[_enc]、沒有 provider) 在這裡遷移成 gemini 設定
  function load() {
    const s = read();
    if (!s.provider) {
      const G = PROVIDERS.gemini;
      const key = (s.gemini_api_key_enc && decrypt(s.gemini_api_key_enc)) || s.gemini_api_key || '';
      return { provider: 'gemini', baseUrl: G.baseUrl, model: G.model, key, keyUrl: key ? G.baseUrl : '', encrypted: !!s.gemini_api_key_enc };
    }
    const p = PROVIDERS[s.provider] ? s.provider : 'gemini';
    const baseUrl = p === 'custom' ? (s.baseUrl || '') : PROVIDERS[p].baseUrl;
    const key = (s.key_enc && decrypt(s.key_enc)) || s.key || '';
    return { provider: p, baseUrl, model: s.model || '', key, keyUrl: s.keyUrl || '', encrypted: !!s.key_enc };
  }

  function getAiConfig() {
    const c = load();
    return { provider: c.provider, baseUrl: c.baseUrl, model: c.model, key: c.baseUrl && c.keyUrl === c.baseUrl ? c.key : '' };
  }

  // 先全部驗完再寫檔,bad_url / 未知服務商不會動到檔案
  function setAiConfig({ provider, baseUrl, model, key } = {}) {
    const cur = load();
    const p = provider === undefined ? cur.provider : provider;
    if (!PROVIDERS[p]) throw new AiError('failed');
    if (key !== undefined && typeof key !== 'string') throw new AiError('failed');
    const url = p === 'custom' ? normalizeBaseUrl(baseUrl !== undefined ? baseUrl : cur.baseUrl) : PROVIDERS[p].baseUrl;
    const m = model !== undefined ? model : (p !== cur.provider ? PROVIDERS[p].model : cur.model);
    let k = key !== undefined ? key : (url === cur.keyUrl ? cur.key : '');
    const out = { provider: p, model: m };
    if (p === 'custom') out.baseUrl = url;
    if (k) {
      out.keyUrl = url;
      if (canEncrypt()) out.key_enc = safeStorage.encryptString(k).toString('base64');
      else { console.warn('[secrets] safeStorage 不可用,API key 以明文寫入 secrets.json (dev 模式)'); out.key = k; }
    }
    fs.writeFileSync(file, JSON.stringify(out), 'utf8');
  }

  const status = () => {
    const c = load();
    return { provider: c.provider, baseUrl: c.baseUrl, model: c.model, keySet: !!c.key && !!c.baseUrl && c.keyUrl === c.baseUrl, encrypted: c.encrypted };
  };

  return { getAiConfig, setAiConfig, status };
}

module.exports = { createSecrets };
