// web-app/public/js/spotify-map.js 的回歸測試 (桌面音樂庫頁與行動版共用的資料整理)。
// 執行: node tests/test_spotify_map.js
const M = require('../web-app/public/js/spotify-map');

let fails = 0;
const eq = (name, got, want) => {
  const ok = JSON.stringify(got) === JSON.stringify(want);
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${ok ? '' : `\n      got  ${JSON.stringify(got)}\n      want ${JSON.stringify(want)}`}`);
  if (!ok) fails++;
};

const ID = (c) => c.repeat(22);
const IMGS = [{ url: 'L', height: 640 }, { url: 'M', height: 300 }, { url: 'S', height: 64 }];
const T = (id, extra = {}) => ({
  type: 'track', uri: `spotify:track:${ID(id)}`, name: `歌${id}`, duration_ms: 1000,
  artists: [{ name: 'ヨルシカ', uri: `spotify:artist:${ID('a')}` }, { name: 'n-buna' }],
  album: { name: '盗作', uri: `spotify:album:${ID('b')}`, images: IMGS }, ...extra,
});

// parseUri / pickImage
eq('parseUri 拆出 type/id', M.parseUri(`spotify:album:${ID('x')}`), { type: 'album', id: ID('x') });
eq('parseUri 擋多帶東西', M.parseUri(`spotify:album:${ID('x')}:y`), null);
eq('parseUri 擋 collection', M.parseUri('spotify:user:abc:collection'), null);
eq('pickImage small/medium/large', [M.pickImage(IMGS), M.pickImage(IMGS, 'medium'), M.pickImage(IMGS, 'large')], ['S', 'M', 'L']);
eq('pickImage 只有一張', M.pickImage([{ url: 'only' }], 'medium'), 'only');
eq('pickImage 沒有圖', M.pickImage(null), '');

// track
eq('track 欄位', M.track(T('1')), {
  kind: 'track', uri: `spotify:track:${ID('1')}`, name: '歌1', sub: 'ヨルシカ, n-buna · 盗作',
  image: 'S', ms: 1000, albumUri: `spotify:album:${ID('b')}`, artistUri: `spotify:artist:${ID('a')}`,
});
eq('本機檔案略過', M.track(T('1', { is_local: true })), null);
eq('podcast 略過', M.track(T('1', { type: 'episode' })), null);

// 播放清單:2026-03 前後兩種 total
const P = (extra) => ({ uri: `spotify:playlist:${ID('p')}`, name: '通勤', images: IMGS, owner: { display_name: 'me', id: 'u1' }, ...extra });
eq('清單 items.total (新)', M.playlist(P({ items: { total: 42 } })).sub, 'me · 42 首');
eq('清單 tracks.total (舊)', M.playlist(P({ tracks: { total: 7 } })).sub, 'me · 7 首');
eq('清單沒有 total', M.playlist(P({})).sub, 'me');

// list:各種包裝
eq('一般分頁', M.list({ items: [P({}), null] }, 'playlist').length, 1);
eq('收藏的專輯 { album }', M.list({ items: [{ added_at: 'x', album: { uri: `spotify:album:${ID('b')}`, name: 'A', artists: [{ name: 'X' }], release_date: '2020-04-08', images: IMGS } }] }, 'album'),
  [{ kind: 'album', uri: `spotify:album:${ID('b')}`, name: 'A', sub: 'X · 2020', image: 'M' }]);
eq('清單曲目 { item } (新)', M.list({ items: [{ item: T('1') }, { item: null }] }, 'track').map((t) => t.name), ['歌1']);
eq('清單曲目 { track } (舊)', M.list({ items: [{ track: T('2') }] }, 'track').map((t) => t.name), ['歌2']);
eq('追蹤的歌手 { artists: { items } }', M.list({ artists: { items: [{ uri: `spotify:artist:${ID('a')}`, name: 'ヨルシカ', images: IMGS }] } }, 'artist'),
  [{ kind: 'artist', uri: `spotify:artist:${ID('a')}`, name: 'ヨルシカ', sub: '歌手', image: 'M' }]);
eq('top/artists 一般分頁', M.list({ items: [{ uri: `spotify:artist:${ID('c')}`, name: 'Vaundy' }] }, 'artist').map((a) => a.name), ['Vaundy']);
eq('空回應', M.list(null, 'track'), []);
eq('searchList', M.searchList({ tracks: { items: [T('3')] } }, 'track').map((t) => t.name), ['歌3']);

// recentContexts:去重、保留順序、沒有 context 退回專輯、collection 跳過
const R = (ctxUri, albumId = 'b') => ({ track: T('1', { album: { uri: `spotify:album:${ID(albumId)}`, images: [] } }), context: ctxUri ? { uri: ctxUri } : null });
const pl1 = `spotify:playlist:${ID('p')}`, pl2 = `spotify:playlist:${ID('q')}`;
eq('recentContexts', M.recentContexts({ items: [
  R(pl1), R(pl1), R(null, 'b'), R('spotify:user:abc:collection', 'c'), R(pl2), R(pl1),
] }), [
  { uri: pl1, type: 'playlist', id: ID('p') },
  { uri: `spotify:album:${ID('b')}`, type: 'album', id: ID('b') },
  { uri: `spotify:album:${ID('c')}`, type: 'album', id: ID('c') },
  { uri: pl2, type: 'playlist', id: ID('q') },
]);
eq('recentContexts 上限', M.recentContexts({ items: 'abcdefghij'.split('').map((c) => R(`spotify:playlist:${ID(c)}`)) }, 3).length, 3);

// lookupPath
eq('lookupPath 清單只要格子欄位', M.lookupPath({ type: 'playlist', id: ID('p') }).startsWith(`/playlists/${ID('p')}?fields=`), true);
eq('lookupPath track 不查', M.lookupPath({ type: 'track', id: ID('t') }), null);

// playBody
const tr = `spotify:track:${ID('1')}`;
eq('清單裡點一首 → offset', M.playBody(pl1, tr), { context_uri: pl1, offset: { uri: tr } });
eq('整張清單', M.playBody(pl1), { context_uri: pl1 });
eq('歌手 context 不帶 offset', M.playBody(`spotify:artist:${ID('a')}`, tr), { context_uri: `spotify:artist:${ID('a')}` });
eq('沒有 context → 只播那首', M.playBody(null, tr), { uris: [tr] });
eq('什麼都沒有', M.playBody(null, null), null);

// canListTracks
eq('自己的清單看得到曲目', M.canListTracks(M.playlist(P({})), 'u1'), true);
eq('別人的清單看不到', M.canListTracks(M.playlist(P({})), 'u2'), false);
eq('協作清單看得到', M.canListTracks(M.playlist(P({ collaborative: true })), 'u2'), true);
eq('不知道自己是誰 → 當看不到', M.canListTracks(M.playlist(P({})), ''), false);

// pickNames:歌手名的日文版 (Accept-Language: ja) 要不要採用。2026-12-08 實測的形狀
const J = (name, artists, isrc) => ({ id: 'i', name, duration_ms: 1000, artists: artists.map((n) => ({ name: n })), external_ids: isrc ? { isrc } : {} });
eq('日本發行 → 收日文歌手', M.pickNames(J('新宝島', ['サカナクション'], 'JPVI01527970'), 'sakanaction'),
  { title: '新宝島', artist: 'サカナクション', id: 'i', ms: 1000, jp: true, others: [] });
eq('西洋歌手的片假名音譯 → 用原字串', M.pickNames(J('Yellow', ['コールドプレイ'], 'GBAYE0000267'), 'Coldplay').artist, 'Coldplay');
eq('非 JP 的 ISRC,但帶漢字/平假名 → 收 (不可能是音譯)', M.pickNames(J('夜明け', ['なとり'], 'QZES52000001'), 'natori').artist, 'なとり');
eq('沒有 ISRC 的純片假名 → 不收', M.pickNames(J('X', ['コールドプレイ']), 'Coldplay').artist, 'Coldplay');
eq('多位歌手照 Spotify 的「, 」接起來', M.pickNames(J('T', ['ヨルシカ', 'n-buna'], 'JPPO02004291'), 'x').artist, 'ヨルシカ, n-buna');
eq('不收日文名時,其他歌手另外給 (只拿來顯示)', M.pickNames(J('Stranger', ['Snoop Dogg', 'Tori Kelly', 'Ado'], 'QZJ842618059'), 'Snoop Dogg'),
  { title: 'Stranger', artist: 'Snoop Dogg', id: 'i', ms: 1000, jp: false, others: ['Tori Kelly', 'Ado'] });
eq('主歌手是片假名音譯、合作的是漢字名 → 主歌手仍用原字串', M.pickNames(J('S', ['スヌープ・ドッグ', '藤原聡'], 'QZJ842618059'), 'Snoop Dogg').artist, 'Snoop Dogg');
eq('歌名一律用 Web API 的 (不翻譯)', M.pickNames(J('春泥棒', ['ヨルシカ'], 'JPPO02004291'), 'Yorushika').title, '春泥棒');
eq('ISRC 是 JP → jp 旗標 (英文團名的日文歌靠它去問 iTunes 原名)', M.pickNames(J('Kimishidai Ressha', ['ONE OK ROCK'], 'JPA901300001'), 'ONE OK ROCK').jp, true);
eq('非 JP 的 ISRC → 沒有 jp 旗標', M.pickNames(J('Yellow', ['Coldplay'], 'GBAYE0000267'), 'Coldplay').jp, false);
eq('沒有 item', M.pickNames(null, 'x'), null);
eq('podcast 不算', M.pickNames({ type: 'episode', name: 'ep' }, 'x'), null);

// sameTrack:currently-playing 可能還停在上一首
eq('時長吻合', M.sameTrack({ duration_ms: 305000 }, 304.2), true);
eq('時長差太多 = 上一首', M.sameTrack({ duration_ms: 305000 }, 250), false);
eq('不知道時長就不擋', M.sameTrack({ duration_ms: 305000 }, 0), true);
eq('沒有 item', M.sameTrack(null, 100), false);

console.log(fails ? `\n${fails} 項失敗` : '\n全部通過');
process.exitCode = fails ? 1 : 0;
