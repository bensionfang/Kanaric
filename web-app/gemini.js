// Gemini REST 客戶端。endpoint 寫死、不開放設定;key 只走 x-goog-api-key header,不進 URL / log。
// ponytail: 型號 2.5-flash 的免費額度/退役日不確定 (見 task-3 報告),要換只改這個常數。
const MODEL = 'gemini-2.5-flash';
const ENDPOINT = `https://generativelanguage.googleapis.com/v1beta/models/${MODEL}:generateContent`;
const TIMEOUT_MS = 60000;

const MESSAGES = {
  no_key: '請到設定填入 Gemini API Key',
  quota: 'Gemini 免費額度暫時用完,稍後再試',
  bad_key: 'Gemini API Key 無效,請到設定重新填入',
  failed: 'AI 分析失敗,請稍後再試',
};

class GeminiError extends Error {
  constructor(code) { super(MESSAGES[code] || MESSAGES.failed); this.code = code; }
}

function createGemini({ getKey, fetchImpl = (...a) => fetch(...a) }) {
  async function generateJson(prompt, schema) {
    const key = getKey();
    if (!key) throw new GeminiError('no_key');
    let res, text;
    try {
      res = await fetchImpl(ENDPOINT, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-goog-api-key': key },
        body: JSON.stringify({
          contents: [{ parts: [{ text: prompt }] }],
          generationConfig: { responseMimeType: 'application/json', responseSchema: schema },
        }),
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
      text = await res.text();
    } catch (e) { throw new GeminiError('failed'); }
    if (res.status === 429) throw new GeminiError('quota');
    if (res.status === 401 || res.status === 403 || (res.status === 400 && text.includes('API_KEY_INVALID'))) throw new GeminiError('bad_key');
    if (!res.ok) throw new GeminiError('failed');
    try {
      return JSON.parse(JSON.parse(text).candidates[0].content.parts[0].text);
    } catch (e) { throw new GeminiError('failed'); }
  }
  return { generateJson };
}

module.exports = { createGemini, GeminiError, MESSAGES, MODEL };
