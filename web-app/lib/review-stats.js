// 聆聽回顧的明細:故事卡與總表用。全是純函式;結果只給畫面,不送給 AI (前 20 名會白花額度)。
// rows = listening_history 的列 (played_at / first_play_ever 是本地時間字串),歌名合併規則同 aggregateReview
const { baseTitle, periodRange, nounishTerms } = require('./analysis');

const TOP = 20;
const LYRIC_MAX = 40;   // 再長的句子放不成一張大字卡
const keyOf = (r) => `${r.artist}|||${baseTitle(r.title)}`;
const day = (r) => String(r.played_at).slice(0, 10);

// 跟哪一段比。三個月一次只往前一個月,拿 offset + 1 會重疊兩個月,所以往前三期。
// 這期還沒過完就只取前一期同樣的天數
function compareRange(period, now, offset = 0) {
  const cur = periodRange(period, now, offset);
  const prev = periodRange(period, now, offset + (period === 'quarter' ? 3 : 1));
  if (now >= cur.end) return { key: prev.key, endKey: prev.endKey, label: prev.label };
  const s = prev.start;
  const days = Math.round((new Date(now.getFullYear(), now.getMonth(), now.getDate()) - cur.start) / 864e5) + 1;
  const end = new Date(s.getFullYear(), s.getMonth(), s.getDate() + days);
  if (end >= prev.end) return { key: prev.key, endKey: prev.endKey, label: prev.label };
  const last = new Date(end.getFullYear(), end.getMonth(), end.getDate() - 1);
  const pad = (n) => String(n).padStart(2, '0');
  const label = last.getMonth() === s.getMonth()
    ? `${s.getMonth() + 1} 月 1${last.getDate() > 1 ? '～' + last.getDate() : ''} 日`
    : `${s.getMonth() + 1} 月 1 日～${last.getMonth() + 1} 月 ${last.getDate()} 日`;
  return { key: prev.key, endKey: `${end.getFullYear()}-${pad(end.getMonth() + 1)}-${pad(end.getDate())}`, label };
}

// 依 key 分組,次數多的在前;同次數同名次 (1、2、2、4)
function rankBy(rows, key) {
  const m = new Map();
  for (const r of rows) {
    const k = key(r);
    if (!m.has(k)) m.set(k, []);
    m.get(k).push(r);
  }
  const list = [...m].map(([k, rs]) => ({ k, rows: rs, plays: rs.length })).sort((a, b) => b.plays - a.plays);
  list.forEach((x, i) => { x.rank = i && list[i - 1].plays === x.plays ? list[i - 1].rank : i + 1; });
  return list;
}
const mostTitle = (rows) => rankBy(rows, (r) => r.title)[0].k;   // 查歌詞、封面、連結都要完整歌名

const totalsOf = (rows) => ({
  plays: rows.length,
  minutes: Math.round(rows.reduce((n, r) => n + (r.duration || 0), 0) / 60),
  songs: new Set(rows.map(keyOf)).size,
  artists: new Set(rows.map((r) => r.artist)).size,
  days: new Set(rows.map(day)).size,
});

function reviewDetail(input, prevRows, { startKey, hasEarlier = false, firstPlays }) {
  const rows = [...input].sort((a, b) => a.played_at.localeCompare(b.played_at));
  const prev = prevRows && prevRows.length ? prevRows : null;
  const monthKeys = [];
  if (rows.length) {   // 從有紀錄的第一個月排到最後一個月,中間沒聽的月份也要留位子
    const last = rows[rows.length - 1].played_at.slice(0, 7);
    let [y, m] = rows[0].played_at.split('-').map(Number);
    for (let k; (k = `${y}-${String(m).padStart(2, '0')}`) <= last; m === 12 ? (y++, m = 1) : m++) monthKeys.push(k);
  }
  const perMonth = (rs) => monthKeys.map((k) => rs.filter((r) => r.played_at.startsWith(k)).length);
  const days = (rs) => new Set(rs.map(day)).size;
  const ranks = (key) => new Map(prev ? rankBy(prev, key).map((x) => [x.k, x.rank]) : []);
  const byArtist = (r) => r.artist;
  const prevArtist = ranks(byArtist), prevSong = ranks(keyOf);
  const artists = rankBy(rows, byArtist);
  const first = rows[0];
  return {
    totals: totalsOf(rows),
    prev: prev && totalsOf(prev),
    artists: artists.slice(0, TOP).map((a) => {
      const songs = rankBy(a.rows, keyOf);
      return { artist: a.k, plays: a.plays, days: days(a.rows), songs: songs.length, title: mostTitle(songs[0].rows), rank: a.rank, prevRank: prevArtist.get(a.k) ?? null, months: perMonth(a.rows) };
    }),
    songs: rankBy(rows, keyOf).slice(0, TOP).map((s) => ({
      artist: s.rows[0].artist, title: mostTitle(s.rows), plays: s.plays, days: days(s.rows), first: firstPlays.get(s.k) || s.rows[0].played_at,
      rank: s.rank, prevRank: prevSong.get(s.k) ?? null, months: perMonth(s.rows),
    })),
    first: first ? {
      artist: first.artist, title: first.title, at: first.played_at,
      sameDay: rankBy(rows.filter((r) => day(r) === day(first) && keyOf(r) !== keyOf(first)), keyOf).map((s) => ({ artist: s.rows[0].artist, title: s.rows[0].title, plays: s.plays })),
    } : null,
    months: monthKeys.map((key) => {
      const rs = rows.filter((r) => r.played_at.startsWith(key));
      const a = rankBy(rs, byArtist)[0];
      return { key, plays: rs.length, artist: a ? a.k : null, artistPlays: a ? a.plays : 0 };
    }),
    // 之前沒有紀錄的話每位都算「新的」,沒有意義
    fresh: hasEarlier ? artists.filter((a) => a.rows[0].first_play_ever >= startKey)
      .map((a) => ({ artist: a.k, plays: a.plays, title: a.rows[0].title, at: a.rows[0].played_at })) : [],
  };
}

// songs = 這期的歌,依播放次數排,{ artist, title, lines }。用斷詞比對而不是 includes:「世界」不算有「世」
const termsIn = (words, text) => {
  const has = nounishTerms([{ text }]);
  return words.map((w) => w.term).filter((t) => has.has(t));
};
function pickLyric(words, songs) {
  let best = null;
  for (const s of songs) {
    for (const l of s.lines) {
      if ([...l.text].length > LYRIC_MAX) continue;
      const terms = termsIn(words, l.text);
      if (terms.length > (best ? best.terms.length : 0)) best = { artist: s.artist, title: s.title, text: l.text, terms };
    }
  }
  return best;
}
function wordLines(words, songs) {
  const out = [];
  for (const w of words) {
    for (const s of songs) {
      const l = s.lines.find((x) => termsIn([w], x.text).length);
      if (l) { out.push({ term: w.term, text: l.text, artist: s.artist, title: s.title }); break; }
    }
  }
  return out;
}

module.exports = { compareRange, reviewDetail, pickLyric, wordLines };
