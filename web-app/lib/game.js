// 猜歌小遊戲的純邏輯:挑干擾選項、清洗 iTunes 曲目。
// 獨立成一個檔案的理由跟 s2t.js / title-lines.js 一樣 —— 測試 (test_game.js) require 得到,
// 不必為了驗兩個純函式而啟動一份 server。

const { titleKey } = require('../public/js/song-key');

// 依序從各個池子取,取滿 3 個就停 (呼叫端決定順序:沒考過的 → 考過的 → 庫裡的同歌手)。
// `answer` 可以是一首歌,也可以是一組要排除的寫法 —— iTunes 還原前後的歌名都要排掉,
// 否則同一首歌會以兩種寫法同時出現在四個選項裡。
// 湊不滿 3 個 (題庫太小) 回 null,呼叫端要顯示「題庫不足」而不是硬出一題。
function pickDistractors(answer, ...pools) {
  const seen = new Set([].concat(answer).map(titleKey));
  const picked = [];
  for (const pool of pools) {
    for (const row of pool || []) {
      if (picked.length >= 3) return picked;
      const k = titleKey(row);
      if (seen.has(k)) continue;
      seen.add(k);
      picked.push({ artist: row.artist, title: row.title });
    }
  }
  return picked.length >= 3 ? picked : null;
}

// iTunes lookup 回來的曲目清洗 (歌手模式的干擾池)。
// **一定要用 country=JP 查** —— tw storefront 會把日文歌手/歌名換成羅馬字或英譯
// (`Yorushika / Sunny`),那正是別的猜歌網站最惱人的地方。
//
// 三件事:
//   1. 丟掉卡拉OK與伴奏版 —— 歌名一樣但不是本人唱的。**要在去重之前擋**:
//      「春泥棒 (Off Vocal)」排在本尊前面的話,本尊會被當成重複丟掉
//   2. 同一首歌會以單曲/專輯/Live 各出現一次,用 trackId 與 titleKey 兩層去重
//   3. 只留 (artist, title) 與時長 (Spotify 點播比對用)
const NOT_VOCAL = /カラオケ|karaoke|instrumental|off[\s-]*vocal|オフ[・\s]?ボーカル|\binst\b/i;
function filterArtistTracks(results) {
  const out = [];
  const ids = new Set();
  const titles = new Set();
  for (const r of results || []) {
    if (!r || !r.trackName || !r.artistName) continue;
    if (NOT_VOCAL.test(r.trackName)) continue;
    const key = titleKey({ title: r.trackName });
    if (!key) continue;
    if ((r.trackId && ids.has(r.trackId)) || titles.has(key)) continue;
    if (r.trackId) ids.add(r.trackId);
    titles.add(key);
    out.push({
      artist: String(r.artistName).trim(), title: String(r.trackName).trim(),
      ...(r.trackTimeMillis ? { ms: r.trackTimeMillis } : {}),
    });
  }
  return out;
}

/**
 * 抓錯歌手時給使用者挑的候選:同一次搜尋裡出現的其他歌手,依出現次數取前 3。
 * 帶一首歌名當線索 —— 同名歌手光看名字分不出來。
 */
function artistCandidates(results, chosenId) {
  const by = new Map();
  for (const r of results || []) {
    if (!r || !r.artistId || !r.trackName || r.artistId === chosenId || r.primaryGenreName === 'カラオケ') continue;
    const c = by.get(r.artistId) || { id: r.artistId, artist: r.artistName, sample: r.trackName, n: 0 };
    c.n++;
    by.set(r.artistId, c);
  }
  return [...by.values()].sort((a, b) => b.n - a.n).slice(0, 3).map(({ n, ...c }) => c);
}

module.exports = { pickDistractors, filterArtistTracks, artistCandidates };
