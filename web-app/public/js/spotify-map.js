// Spotify Web API 回應 → 畫面要的列 (音樂庫頁、搜尋浮層)。純函式,不打網路。
//
// **桌面與行動版共用這一份**:桌面的 server 只當唯讀代理 (回原始 JSON),行動版直接打 api.spotify.com,
// 兩邊拿到的是同一種 JSON,整理成畫面的邏輯只能有一份 —— 各寫各的會漂,而漂掉的症狀是
// 「手機上這一格沒封面」這種沒有錯誤訊息的落差。放 public/js 的理由同 scroll-zone.js:
// 瀏覽器 <script> 載得到,測試 require 得到。
//
// 2026-03 起 Development Mode 的資料形狀:播放清單的 `tracks` 改名 `items`、
// 清單曲目的 `track` 改名 `item`;兩種都認,改版前後的回應都吃得下。
(function (root) {
  const URI_RE = /^spotify:(track|album|artist|playlist):([A-Za-z0-9]{22})$/;

  /** 'spotify:album:xxx' → { type: 'album', id: 'xxx' };不合格式回 null */
  function parseUri(uri) {
    const m = URI_RE.exec(String(uri || ''));
    return m ? { type: m[1], id: m[2] } : null;
  }

  /** 封面:Spotify 給大到小排好的陣列。列表用小的 (省流量),格子用中的 */
  function pickImage(images, size = 'small') {
    const a = (images || []).filter((i) => i && i.url);
    if (!a.length) return '';
    if (size === 'large') return a[0].url;
    if (size === 'small') return a[a.length - 1].url;
    return a[Math.min(1, a.length - 1)].url;   // medium:第二張 (通常 300px)
  }

  const names = (artists) => (artists || []).map((a) => a && a.name).filter(Boolean).join(', ');
  const year = (date) => (String(date || '').match(/^\d{4}/) || [''])[0];
  const joinSub = (...parts) => parts.filter(Boolean).join(' · ');

  function track(t) {
    if (!t || !t.uri || t.is_local || t.type === 'episode') return null;
    return {
      kind: 'track', uri: t.uri, name: t.name || '',
      sub: joinSub(names(t.artists), t.album && t.album.name),
      image: pickImage(t.album && t.album.images),
      ms: t.duration_ms || 0,
      albumUri: (t.album && t.album.uri) || '',
      artistUri: ((t.artists || [])[0] || {}).uri || '',
    };
  }

  function playlist(p) {
    if (!p || !p.uri) return null;
    const total = ((p.items || p.tracks) || {}).total;
    return {
      kind: 'playlist', uri: p.uri, name: p.name || '',
      sub: joinSub(p.owner && p.owner.display_name, total != null ? `${total} 首` : ''),
      image: pickImage(p.images, 'medium'),
      ownerId: (p.owner && p.owner.id) || '',
      collaborative: !!p.collaborative,
    };
  }

  function album(a) {
    if (!a || !a.uri) return null;
    return {
      kind: 'album', uri: a.uri, name: a.name || '',
      sub: joinSub(names(a.artists), year(a.release_date)),
      image: pickImage(a.images, 'medium'),
    };
  }

  function artist(a) {
    if (!a || !a.uri) return null;
    return { kind: 'artist', uri: a.uri, name: a.name || '', sub: '歌手', image: pickImage(a.images, 'medium') };
  }

  const BY_TYPE = { track, playlist, album, artist };
  const clean = (arr) => arr.filter(Boolean);

  /**
   * 分頁回應的 items → 列。三種包裝都認:
   * - 一般的 `{ items: [obj] }` (/me/playlists、/me/top/*、/artists/{id}/albums)
   * - 收藏類的 `{ items: [{ album }] }`、`{ items: [{ track }] }` (/me/albums、/me/tracks)
   * - 清單曲目的 `{ items: [{ item }] }` (2026-03 起) 或 `{ items: [{ track }] }` (之前)
   * 追蹤的歌手外面多包一層 `{ artists: { items } }`,也在這裡剝。
   */
  function list(resp, kind) {
    const page = (resp && resp.artists && resp.artists.items) ? resp.artists : resp;
    const fn = BY_TYPE[kind];
    return clean(((page && page.items) || []).map((it) => {
      if (!it) return null;
      const obj = it[kind] || it.item || it.track || it;
      return fn(obj);
    }));
  }

  /** 搜尋回應 (/search?type=track,...) 的某一類 */
  function searchList(resp, kind) {
    return list(resp && resp[kind + 's'], kind);
  }

  /**
   * 最近播放 → 「最近播過的清單/專輯/歌手」(音樂庫頂端那排格子)。
   * 同一個來源連聽好幾首只算一次,保留第一次出現 (= 最近) 的順序。
   * 沒有 context 的 (從搜尋結果直接點的單曲) 退回那首歌的專輯 —— Spotify 自己也是這樣顯示。
   * 回傳的只有 uri/type,名字與封面要另外查 (/playlists/{id} 等),呼叫端負責快取。
   */
  function recentContexts(resp, max = 8) {
    const out = [];
    const seen = new Set();
    for (const it of (resp && resp.items) || []) {
      const ctx = it && it.context;
      let uri = ctx && ctx.uri;
      // 「已按讚的歌曲」的 context 是 spotify:user:<id>:collection,不是能單獨查名字的東西,跳過
      if (!parseUri(uri)) uri = it && it.track && it.track.album && it.track.album.uri;
      const p = parseUri(uri);
      if (!p || p.type === 'track' || seen.has(uri)) continue;
      seen.add(uri);
      out.push({ uri, type: p.type, id: p.id });
      if (out.length >= max) break;
    }
    return out;
  }

  /** 查單一物件 (/playlists/{id}、/albums/{id}、/artists/{id}) 的路徑。只要畫格子的欄位,省流量。**不要加 items/tracks 的 total**:那兩個欄位 2026-03 改過名,
   *  fields 濾一個不存在的欄位是賭 Spotify 會不會回 400,格子也用不到曲目數 */
  function lookupPath({ type, id }) {
    if (type === 'playlist') return `/playlists/${id}?fields=uri,name,images,owner(display_name,id),collaborative`;
    if (type === 'album') return `/albums/${id}`;
    if (type === 'artist') return `/artists/${id}`;
    return null;
  }

  /**
   * /me/player/play 的 body。
   * - 點清單/專輯裡的一首歌:從那首開始、接著播同一個 context (`offset.uri`)
   * - 歌手的 context 不吃 offset (Spotify 回 400),只能從頭播
   * - 沒有 context (搜尋結果):只播那一首
   */
  function playBody(contextUri, trackUri) {
    const ctx = parseUri(contextUri);
    if (ctx && ctx.type !== 'track') {
      return (trackUri && ctx.type !== 'artist') ? { context_uri: contextUri, offset: { uri: trackUri } } : { context_uri: contextUri };
    }
    return trackUri ? { uris: [trackUri] } : null;
  }

  /**
   * 這張清單看得到曲目嗎。2026-03 起清單曲目只對「自己建的或協作的」開放,
   * 別人的清單 items 整個不回 —— 詳細頁要事先知道,才不會畫一個永遠空的列表。
   */
  function canListTracks(pl, myId) {
    return !!pl && (pl.collaborative || (!!myId && pl.ownerId === myId));
  }

  /**
   * 正在播的那首 (用 `Accept-Language: ja` 打 /me/player/currently-playing 拿到的 item) → 快取鍵要用的原名。
   * 取代 iTunes 還原 (登入後才有):拿的是 track ID 本身,沒有「搜到翻唱/Live/同名別曲」這回事。
   * 2026-12-08 實測:
   * - **歌名從來不翻譯** (en/zh-TW/ja 都是 春泥棒),`Haru Dorobou` 是 Spotify 用戶端的顯示轉換,Web API 沒有這層
   * - **歌手跟著 Accept-Language 走**:ja = サカナクション/米津玄師、zh-TW = 魚韻 (就是那個譯名的來源)
   * - **ja 也會把西洋歌手音譯成片假名** (Coldplay → コールドプレイ),同 iTunes JP 的坑。
   *   擋法:ISRC 是日本發行 (JP 開頭) 才收;不然要名字帶平假名或漢字 (音譯永遠是純片假名,
   *   同 server.js acceptsItunesArtist 的第 2 條)。不收就用呼叫端給的原字串。
   * 用呼叫端的字串時,那個字串 (媒體 API) 只有第一位歌手,其餘的放 `others` —— **只拿來顯示,不進快取鍵**
   */
  const NOT_TRANSLITERATION = /[぀-ゟ㐀-鿿]/;
  function pickNames(item, fallbackArtist) {
    if (!item || !item.name || item.type === 'episode') return null;
    const ja = names(item.artists);
    const isrc = String((item.external_ids && item.external_ids.isrc) || '');
    // 主歌手自己是純片假名就不收:合作曲裡只要有一位漢字名 (藤原聡),整串會被當成「不是音譯」
    const first = String(((item.artists || [])[0] || {}).name || '');
    const artistOk = !!ja && (/^JP/i.test(isrc) || (NOT_TRANSLITERATION.test(ja) && !/^[ァ-ヿ・\s]+$/.test(first)));
    return { title: item.name, artist: artistOk ? ja : (fallbackArtist || ''), id: item.id || '', ms: item.duration_ms || 0, jp: /^JP/i.test(isrc),
      others: artistOk ? [] : (item.artists || []).slice(1).map((a) => a && a.name).filter(Boolean) };
  }

  /** currently-playing 可能比媒體 API 慢一拍、回的還是上一首:時長 ±2 秒才當成同一首。不知道時長就不擋 */
  function sameTrack(item, seconds) {
    if (!item) return false;
    if (!(seconds > 0) || !item.duration_ms) return true;
    return Math.abs(item.duration_ms / 1000 - seconds) <= 2;
  }

  const api = { URI_RE, parseUri, pickImage, track, playlist, album, artist, list, searchList, recentContexts, lookupPath, playBody, canListTracks, pickNames, sameTrack };
  if (typeof module !== 'undefined') module.exports = api;
  else root.SpotifyMap = api;
})(typeof window !== 'undefined' ? window : this);
