// 「是不是同一首歌」的比對,只看歌名。
//
// **前後端共用**:server 用它挑干擾選項、清洗曲目 (web-app/lib/game.js),前端用它比對「這首考過了沒」。
// 兩邊算出來的鍵必須逐字相同,所以只能有這一份 —— 各寫各的就是靜默失效 (覆蓋率永遠差幾首,
// 而且不會有錯誤訊息)。放在 public/js 是為了瀏覽器 <script> 載得到,同時 server 與測試 require 得到,
// 同 scroll-zone.js 的先例。
//
// **不比歌手**:連動曲的歌手是聯名寫法 (`Chevon & ヨルシカ`),而曲目池裡的歌手已經收斂成正規名,
// 比歌手的話那首歌永遠算沒考過,而且會以兩個同名選項同時出現、只有一個算對。
// 曲目池只有一位歌手,光比歌名不會誤判。

/**
 * 剝掉版本尾綴:括號、破折號 (**兩邊要有空白**,不然會剝爛 `n-buna`)、feat.。
 * 開頭的括號不剝 (`【空想】`、`(I Can't Get No) Satisfaction`),全剝光就退回原字串 ——
 * 空字串當鍵的話,這類歌會全部互相當成同一首。
 */
function baseTitle(title) {
  const s = String(title || '').trim();
  const out = s
    .replace(/(?!^)\s*[(（\[【].*$/, '')
    .replace(/\s[-–—]\s.*$/, '')
    .replace(/\s*\b(?:feat(?:uring\s|[.\s])|ft\.).*$/i, '')   // 要有字界:`Defeat`、`feature song` 不能被切掉
    .trim();
  return out || s;
}

// NFKC:iTunes 與 Spotify 的全形/半形標點常常不同 (`！` / `!`)
function titleKey(row) {
  return baseTitle(row && row.title).normalize('NFKC')
    .replace(/\s+/g, '').replace(/〜/g, '~').replace(/[’‘]/g, "'").toLowerCase();
}

const normName = (s) => String(s || '').normalize('NFKC').replace(/\s+/g, '').toLowerCase();

/** 播放狀態對應到曲目池的哪一首;還原前後的歌名都比。沒有就 undefined */
function findInPool(media, pool) {
  const keys = [media.title, media.original_title].filter(Boolean).map((title) => titleKey({ title }));
  return pool.find((t) => keys.includes(titleKey(t)));
}

/**
 * 正在播的是不是這位歌手的歌。歌名在曲目池裡、或歌手欄含這位歌手的任一寫法就算 ——
 * **不能只比歌手**:連動曲是聯名寫法,還原失敗時歌手是羅馬字,只比歌手會誤殺這兩種。
 */
function isArtistSong(media, pool, names) {
  if (findInPool(media, pool)) return true;
  const who = [media.artist, media.original_artist].map(normName).filter(Boolean);
  return names.map(normName).filter(Boolean).some((n) => who.some((w) => w.includes(n)));
}

/**
 * 廣告 (Spotify 免費版)。廣告按不了下一首,只能等它過去。
 * 沒有歌手又很短的也當廣告;沒有歌手但長的是本機檔之類,交給「不是這位歌手」那條跳過。
 */
function isAd(media) {
  return /^(advertisement|spotify|廣告)$/i.test(String(media.title || '').trim())
    || /^spotify$/i.test(String(media.artist || '').trim())
    || (!media.artist && !(media.duration > 90));
}

/**
 * Spotify 搜尋結果裡挑出 track 這一首。歌名一樣,再加歌手或時長 (±1.5 秒) 其中一項對得上
 * (歌手名可能是羅馬字)。Spotify 只登記羅馬字名的歌,歌名對不上,退而看「歌手 + 時長」——
 * **只限搜到的是純 ASCII 歌名**:同一位歌手長度一樣的別首歌很常見。
 */
function pickSpotifyTrack(items, track, names) {
  const want = names.map(normName).filter(Boolean);
  const scored = (items || []).filter(Boolean).map((it) => {
    const who = (it.artists || []).map((a) => normName(a && a.name));
    const artist = want.some((n) => who.some((w) => w.includes(n)));
    const title = titleKey({ title: it.name }) === titleKey(track);
    const time = !!track.ms && Math.abs((it.duration_ms || 0) - track.ms) <= 1500;
    const romaji = artist && time && /^[\x20-\x7e]+$/.test(it.name || '');
    return { it, score: title && (artist || time) ? 1 + artist + time : (romaji ? 1 : 0) };
  }).filter((x) => x.score);
  scored.sort((a, b) => b.score - a.score);
  return scored.length ? scored[0].it : null;
}

if (typeof module !== 'undefined') {
  module.exports = { baseTitle, titleKey, findInPool, isArtistSong, isAd, pickSpotifyTrack };
}
