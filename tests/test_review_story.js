// 故事卡:哪些卡片會出現、封面取色後的文字對比
const S = require('../web-app/public/js/review-story');
let fails = 0;
const check = (name, ok, extra = '') => { console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${ok ? '' : ' ' + extra}`); if (!ok) fails++; };

const artists = [9, 5, 4, 3, 2, 1].map((plays, i) => ({ artist: 'a' + i, plays }));
const full = {
  stats: { clock: { peak: {} }, persona: { label: 'x' } },
  review: { text: 'x' },
  detail: {
    totals: { plays: 24, songs: 12, artists: 6 }, artists, songs: [{ plays: 5 }], first: {},
    months: [{ plays: 1 }, { plays: 0 }, { plays: 3 }, { plays: 2 }], lyric: { text: 'x' }, fresh: [{}],
  },
};
const types = (patch = {}, review = full.review) => S.storyCards({ ...full, review, detail: { ...full.detail, ...patch } }).map((c) => c.type).join();
check('資料齊全:12 張', types() === 'intro,first,quiz,artists,songs,when,months,lyric,fresh,persona,ai,end', types());
check('歌手一張張翻,最多 5 位', S.storyCards(full).find((c) => c.type === 'artists').steps === 5);
check('像 11 月:2 位歌手、沒有前一期', types({ totals: { plays: 20, songs: 20, artists: 2 }, artists: artists.slice(0, 2), months: [{ plays: 20 }], lyric: null, fresh: [] }, null) === 'intro,first,songs,when,persona,end');
check('第一名同分 → 不猜', !types({ artists: [{ plays: 5 }, { plays: 5 }, { plays: 1 }, { plays: 1 }] }).includes('quiz'));
check('沒寫過 AI → 沒有那張', !types({}, null).includes('ai'));
check('有紀錄的月份不到 3 個 → 沒有每月主角', !types({ months: [{ plays: 1 }, { plays: 0 }, { plays: 1 }] }).includes('months'));
check('太少 → 不給播放', S.storyCards({ ...full, detail: { ...full.detail, totals: { plays: 9, songs: 9, artists: 3 } } }).length === 0
  && S.storyCards({ ...full, detail: { ...full.detail, totals: { plays: 30, songs: 4, artists: 3 } } }).length === 0);
check('沒有明細 → 不給播放', S.storyCards({ stats: {}, detail: null }).length === 0);

// AI 文字:短句、分頁
const old = '今年你總共聆聽了943次音樂，累計3634分鐘。陪伴你最久的歌手是播放108次的ずっと真夜中でいいのに。，其次為back number的104次；進入9月中旬後，孤獨逐漸浮現。' + '這是一句很長的話，'.repeat(8) + '結束。';
const sen = S.sentences(old, ['ずっと真夜中でいいのに。']);
check('斷句:歌手名裡的句號不斷,中英之間補空白', sen.length === 4 && sen[0] === '今年你總共聆聽了 943 次音樂，累計 3634 分鐘。' && sen[1].includes('ずっと真夜中でいいのに。，其次為 back number 的 104 次。'), JSON.stringify(sen));
const poemOf = (n) => ({ title: '詩', lines: Array.from({ length: n }, (_, i) => ({ text: 't' + i })) });
const pages = S.aiPages({ text: old, whenNote: '一。二。三。四。', poem: poemOf(6) }, []);
check('分頁:一頁最多 3 句,詩一頁 4 句,一句都不少', pages.every((p) => (p.lines || p.poem).length <= (p.poem ? 4 : 3)) && pages.filter((p) => p.title === '什麼時候聽').flatMap((p) => p.lines).join('') === '一。二。三。四。' && pages.filter((p) => p.poem).length === 2, JSON.stringify(pages));
check('AI 卡片的步數 = 頁數', S.storyCards({ ...full, review: { text: '一。二。三。四。' }, detail: { ...full.detail, artists, songs: [{ plays: 5, title: 'x' }] } }).find((c) => c.type === 'ai').steps === 2);

let worst = 99;
for (let r = 0; r < 256; r += 15) for (let g = 0; g < 256; g += 15) for (let b = 0; b < 256; b += 15) worst = Math.min(worst, S.contrast(S.accentFor([r, g, b])));
check('任何封面顏色,字的對比都有 4.5', worst >= 4.5, String(worst));
const hue = S.accentFor([200, 40, 40]).h;
check('紅封面還是紅的', hue < 15 || hue > 345, String(hue));
check('灰封面用 Kanaric 綠', S.accentFor([120, 120, 122]).h === S.accentFor(null).h);

console.log(fails ? `\n${fails} FAILED` : '\nALL PASS');
process.exit(fails ? 1 : 0);
