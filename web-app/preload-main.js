// 主視窗是無邊框的 (frame: false),右上角的最小化/最大化/關閉是 header.ejs 自己畫的按鈕。
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('windowControls', {
  minimize: () => ipcRenderer.invoke('window:minimize'),
  maximize: () => ipcRenderer.invoke('window:maximize'),
  close: () => ipcRenderer.invoke('window:close'),
  // 播放列點歌名/歌手 → 在 Spotify app 搜尋。只傳查詢字串,URI 由主進程組
  openSpotifySearch: (q) => ipcRenderer.invoke('spotify:search', q),
  openSpotifyUri: (uri) => ipcRenderer.invoke('spotify:open', uri),
  openSpotifyAuth: (url) => ipcRenderer.invoke('spotify:auth', url),
});
