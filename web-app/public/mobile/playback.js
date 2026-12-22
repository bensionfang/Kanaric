/**
 * 行動版的播放狀態插值 (規格 §3.3 / §3.4)。純函式,獨立成檔的理由同 pkce.js:
 * 測試 require 得到,瀏覽器則當一般 <script> 載入。
 *
 * 時間軸一律用 performance.now() 傳進來,**不要用 Date.now()** —— 那個會被系統校時
 * 與時區調整往前後跳,插值就會突然跳一大段。
 */

const POLL_PLAYING_MS = 3000;   // 規格 §3.3;Spotify 的限流是 30 秒滾動窗,3 秒很安全
const POLL_PAUSED_MS = 15000;

/** 一次 GET /me/player 的回應 → 內部狀態。沒有 item (204 或空裝置) 回 null */
function snapshot(data, now) {
  const item = data && data.item;
  if (!item) {
    // Podcast 與廣告沒有 item (要帶 additional_types 才給),但「在播什麼、有沒有在播」說得出來。
    // 做成一份沒有長度的快照:播放/暫停鍵與輪詢頻率照常運作,畫面則寫明沒有歌詞
    const kind = data && data.currently_playing_type;
    if (kind !== 'episode' && kind !== 'ad') return null;
    return { id: kind, kind, title: kind === 'ad' ? '廣告' : 'Podcast', artist: '', firstArtist: '', durationMs: 0,
             art: '', albumUri: '', artistUri: '', progressMs: data.progress_ms || 0, isPlaying: !!data.is_playing,
             shuffle: !!data.shuffle_state, repeat: data.repeat_state || 'off', at: now };
  }
  return {
    // 本機音樂檔的 id 是 null,不補的話每一首都是「同一首」:不抓歌詞、快取也混在一起
    id: item.id || item.uri || '',
    title: item.name,
    artist: (item.artists || []).map((a) => a.name).join(', '),
    firstArtist: ((item.artists || [])[0] || {}).name || '',   // lrclib 只吃一位;不能用逗號切 (Tyler, The Creator)
    albumUri: (item.album && item.album.uri) || '',
    artistUri: ((item.artists || [])[0] || {}).uri || '',
    durationMs: item.duration_ms || 0,
    // images 由大到小,[0] 是 640px。單曲/podcast 可能整個沒有 album,取不到就空字串
    art: ((item.album && item.album.images || [])[0] || {}).url || '',
    progressMs: data.progress_ms || 0,
    isPlaying: !!data.is_playing,
    shuffle: !!data.shuffle_state,
    repeat: data.repeat_state || 'off',   // off | context | track,與 /me/player/repeat 的 state 同一組值
    at: now,                      // 這份快照是在哪個時間點量的
  };
}

/**
 * 插值出「現在」的播放位置:上次量到的位置 + 之後經過的時間。
 * 暫停中不前進;夾在歌曲長度內,免得輪詢空窗期進度條爆出去。
 */
function positionAt(track, now) {
  if (!track) return 0;
  const elapsed = track.isPlaying ? Math.max(0, now - track.at) : 0;
  return Math.min(track.progressMs + elapsed, track.durationMs || Infinity);
}

/** 播放中 3 秒、暫停中 15 秒 (沒有狀態時當暫停,不要空轉打 API) */
function pollDelay(track) {
  return track && track.isPlaying ? POLL_PLAYING_MS : POLL_PAUSED_MS;
}

if (typeof module !== 'undefined') {
  module.exports = { snapshot, positionAt, pollDelay, POLL_PLAYING_MS, POLL_PAUSED_MS };
}
