// 中國三家 (QQ / 網易 / 酷狗) 的詢問順序。
// QQ 排在偏好來源前面,因為只有它的 QRC 帶逐字時間;但 QQ 那份沒有逐字時不佔位 (acceptCnResult)。
// 偏好來源不是三家之一 (Lrclib / auto) 時回空陣列,直接走 fallback。
function cnSourceOrder(preferredSource) {
  if (preferredSource === 'QQMusic') return ['QQMusic', 'NetEase', 'Kugou'];
  if (!['NetEase', 'Kugou'].includes(preferredSource)) return [];
  return ['QQMusic', preferredSource, ...['NetEase', 'Kugou'].filter((source) => source !== preferredSource)];
}

function acceptCnResult(requestedSource, result) {
  return requestedSource !== 'QQMusic' || (result?.source === 'QQMusic' && result.word === true);
}

module.exports = { cnSourceOrder, acceptCnResult };
