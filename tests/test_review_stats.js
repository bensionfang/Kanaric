// 回顧的明細統計 (review-stats.js):比較區間、前 20 名、每月、新歌手、挑歌詞
const R = require('../web-app/lib/review-stats');
const A = require('../web-app/lib/analysis');
let fails = 0;
const check = (name, ok, extra = '') => { console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${ok ? '' : ' ' + extra}`); if (!ok) fails++; };
const J = JSON.stringify;

// 比較區間
const now = new Date(2026, 11, 23, 15);
let c = R.compareRange('month', now, 0);
check('這個月還沒過完:比上個月同樣天數', c.key === '2026-11-01' && c.endKey === '2026-11-24' && c.label === '11 月 1～23 日', J(c));
c = R.compareRange('month', now, 1);
check('已經過完的月:比整個月', c.key === '2026-10-01' && c.endKey === '2026-11-01' && c.label === '2026 年 10 月', J(c));
c = R.compareRange('quarter', now, 0);
check('三個月:跟再前面三個月比,不重疊', c.key === '2026-07-01' && c.endKey === '2026-09-23' && c.label === '7 月 1 日～9 月 22 日', J(c));
c = R.compareRange('month', new Date(2026, 2, 31), 0);
check('3/31 比 2 月:不超出 2 月', c.key === '2026-02-01' && c.endKey === '2026-03-01' && c.label === '2026 年 2 月', J(c));
c = R.compareRange('year', new Date(2026, 0, 5), 0);
check('年:去年同樣天數', c.key === '2025-01-01' && c.endKey === '2025-01-06', J(c));

const row = (artist, title, played_at, first = '2026-06-01 00:00:00') => ({ artist, title, played_at, duration: 180, first_play_ever: first });
const rows = [
  row('A', '歌一', '2026-11-03 10:00:00'),
  row('B', '歌二', '2026-10-02 09:00:00', '2026-10-02 09:00:00'),
  row('A', '歌一 (Live)', '2026-11-03 12:00:00'),
  row('A', '歌一', '2026-12-05 10:00:00'),
  row('C', '歌三', '2026-12-06 10:00:00'),
];
const prev = [row('C', '歌三', '2026-07-01 10:00:00'), row('C', '歌三', '2026-07-02 10:00:00'), row('A', '歌一', '2026-07-02 11:00:00')];
const d = R.reviewDetail(rows, prev, { startKey: '2026-10-01', hasEarlier: true, firstPlays: new Map([['A|||歌一', '2026-06-20 08:00:00']]) });
check('總數', J(d.totals) === '{"plays":5,"minutes":15,"songs":3,"artists":3,"days":4}', J(d.totals));
check('前一期總數', d.prev.plays === 3 && d.prev.artists === 2);
check('歌手:次數、天數、歌數、最常聽', J(d.artists[0]) === J({ artist: 'A', plays: 3, days: 2, songs: 1, title: '歌一', rank: 1, prevRank: 2, months: [0, 2, 1] }), J(d.artists[0]));
check('同次數同名次', d.artists[1].rank === 2 && d.artists[2].rank === 2);
check('上一期沒有 → prevRank null', d.artists.find((a) => a.artist === 'B').prevRank === null);
check('歌曲:Live 合併、紀錄中第一次', d.songs[0].title === '歌一' && d.songs[0].plays === 3 && d.songs[0].days === 2 && d.songs[0].first === '2026-06-20 08:00:00', J(d.songs[0]));
check('這期第一首依時間,不依列的順序', d.first.title === '歌二' && d.first.at === '2026-10-02 09:00:00' && d.first.sameDay.length === 0, J(d.first));
check('每月主角', J(d.months.map((m) => [m.key, m.plays, m.artist, m.artistPlays])) === '[["2026-10",1,"B",1],["2026-11",2,"A",2],["2026-12",2,"A",1]]', J(d.months));
check('新歌手', J(d.fresh) === J([{ artist: 'B', plays: 1, title: '歌二', at: '2026-10-02 09:00:00' }]), J(d.fresh));
const none = R.reviewDetail(rows, null, { startKey: '2026-10-01', hasEarlier: false, firstPlays: new Map() });
check('沒有前一期:不比、不判新歌手', none.prev === null && none.artists[0].prevRank === null && none.fresh.length === 0);
check('最多 20 名', R.reviewDetail(Array.from({ length: 30 }, (_, i) => row('x' + i, 't' + i, '2026-12-01 10:00:00')), null, { startKey: '2026-12-01', firstPlays: new Map() }).artists.length === 20);
check('同一天還聽了什麼', R.reviewDetail([row('A', '一', '2026-12-01 10:00:00'), row('A', '二', '2026-12-01 11:00:00'), row('A', '二', '2026-12-01 12:00:00')], null, { startKey: '2026-12-01', firstPlays: new Map() }).first.sameDay.map((s) => s.title).join() === '二');

// 挑歌詞
const L = (...t) => t.map((text) => ({ text }));
const words = [{ term: '夜' }, { term: '夢' }, { term: '世' }];
const songs = [
  { artist: 'A', title: '一', lines: L('夜に笑う', '世界が回る', '夜の夢を見た') },
  { artist: 'B', title: '二', lines: L('夢と夜が続く') },
];
check('挑含最多本期的字的一句,同分取較常聽的歌', J(R.pickLyric(words, songs)) === J({ artist: 'A', title: '一', text: '夜の夢を見た', terms: ['夜', '夢'] }), J(R.pickLyric(words, songs)));
check('世界 不算 世;每個字附一句', J(R.wordLines(words, songs).map((w) => [w.term, w.text])) === J([['夜', '夜に笑う'], ['夢', '夜の夢を見た']]), J(R.wordLines(words, songs)));
check('沒有字就沒有歌詞', R.pickLyric([], songs) === null && R.pickLyric(words, []) === null);
check('太長的句子不選', R.pickLyric([{ term: '夜' }], [{ artist: 'A', title: '一', lines: L('夜の' + 'あ'.repeat(50)) }]) === null);

console.log(fails ? `\n${fails} FAILED` : '\nALL PASS');
process.exit(fails ? 1 : 0);
