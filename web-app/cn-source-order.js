// 中國三家 (QQ / 網易 / 酷狗) 的詢問順序。
// QQ 排在偏好來源前面,因為只有它的 QRC 帶逐字時間;但 QQ 那份沒有逐字時不佔位 (acceptCnResult)。
// 偏好來源不是三家之一 (Lrclib / auto) 時回空陣列,直接走 fallback。
function cnSourceOrder(preferredSource) {
  if (preferredSource === 'QQMusic') return ['QQMusic', 'NetEase', 'Kugou'];
  if (!['NetEase', 'Kugou'].includes(preferredSource)) return [];
  return ['QQMusic', preferredSource, ...['NetEase', 'Kugou'].filter((source) => source !== preferredSource)];
}

// 問 QQ 卻拿到別家的 = QQ 沒有,cn_music 自己往下問了 (順序 網易 → 酷狗)。拿到的就是偏好來源、
// 或是最後一家酷狗 (= 前面都沒有) 時直接收,不必再問一次一樣的。
function acceptCnResult(requestedSource, result, preferredSource) {
  if (requestedSource !== 'QQMusic') return true;
  if (result?.source === 'QQMusic') return result.word === true || preferredSource === 'QQMusic';
  return result?.source === preferredSource || result?.source === 'Kugou';
}

module.exports = { cnSourceOrder, acceptCnResult };
