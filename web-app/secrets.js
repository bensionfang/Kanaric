// BYOK key 保管:DATA_DIR/secrets.json。key 絕不進 settings.json / 備份 / log。
// safeStorage 由呼叫端注入 (打包版 Electron DPAPI);沒有就明文 + 警告 (dev 模式)。
const fs = require('fs');
const path = require('path');

function createSecrets({ dataDir, safeStorage = null }) {
  const file = path.join(dataDir, 'secrets.json');
  const canEncrypt = () => { try { return !!(safeStorage && safeStorage.isEncryptionAvailable()); } catch (e) { return false; } };

  function read() {
    try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch (e) { return {}; }
  }

  function getGeminiKey() {
    const s = read();
    try {
      if (s.gemini_api_key_enc && canEncrypt()) return safeStorage.decryptString(Buffer.from(s.gemini_api_key_enc, 'base64'));
    } catch (e) {}
    return s.gemini_api_key || '';
  }

  function setGeminiKey(key) {
    key = key || '';
    if (!key) { try { fs.unlinkSync(file); } catch (e) {} return; }
    let payload;
    if (canEncrypt()) {
      payload = { gemini_api_key_enc: safeStorage.encryptString(key).toString('base64') };
    } else {
      console.warn('[secrets] safeStorage 不可用,Gemini API key 以明文寫入 secrets.json (dev 模式)');
      payload = { gemini_api_key: key };
    }
    fs.writeFileSync(file, JSON.stringify(payload), 'utf8');
  }

  const status = () => ({ set: !!getGeminiKey(), encrypted: !!read().gemini_api_key_enc });

  return { getGeminiKey, setGeminiKey, status };
}

module.exports = { createSecrets };
