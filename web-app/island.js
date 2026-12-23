/**
 * 靈動島 (Electron 視窗版)
 *
 * 島是 app 的一個 frameless 透明置頂視窗,不是獨立程式 —— app 結束它就跟著消失,
 * 設定與歌詞跟網頁共用同一份來源 (views/island.ejs 直接接 server 的 WebSocket 廣播)。
 *
 * 拖曳刻意不用 -webkit-app-region: drag (沒有拖曳結束事件,做不了吸附判定),
 * 也不用「每次 mousemove 送一次 IPC」(跨進程,60Hz 下容易掉幀)。
 * 改成:renderer 只在按下/放開各送一次 IPC,移動期間由主進程自己讀游標
 * (screen.getCursorScreenPoint) 並 setBounds —— 全程在主進程,沒有 per-frame IPC。
 */
const { BrowserWindow, screen, ipcMain, Menu, systemPreferences } = require('electron');
const path = require('path');
const { displayKey, pickPosition } = require('./lib/island-position.js');

// 視窗要比島本體寬:貼齊頂端時左右的「外擴角」畫在這段透明邊裡
const EDGE = 24;
const BASE_WIDTH = 420;   // 開窗時的起始尺寸,之後由頁面量到的內容尺寸接手
const BASE_HEIGHT = 64;
const MIN_WIDTH = 220;
const MIN_HEIGHT = 36;
const DOCK_THRESHOLD = 2;   // 視窗頂端離工作區頂端多近就算吸附
const CENTER_SNAP = 24;     // 放開時離水平中線多近就吸到正中央
// 拖曳取樣與吸附動畫的更新間隔 = **螢幕的更新率**,不要寫死。
// 原則沒變 (超過螢幕更新率的取樣畫面吃不到,只是多一次 setBounds),但寫死 60/16ms 等於
// 假設所有人都是 60Hz 螢幕 —— 120/180Hz 的機器上那是把畫面砍成一半到三分之一。
// 成本量過 (透明視窗、1080p):一次 setBounds 中位數 0.68ms、p95 1.18ms、最差 2.06ms,
// 180Hz 的 5.5ms 預算裡很寬鬆。上下都夾住:低的擋住驅動回報 0/怪值,高的擋住 240Hz 以上
// 排出 4ms 以下的 timer (那時瓶頸換成 setBounds 本身,只是空燒 CPU)。
// ponytail: 拖曳中途跨到另一台更新率不同的螢幕不會重算,開始拖時是哪台就用哪台。
function frameMs(point) {
  const hz = screen.getDisplayNearestPoint(point).displayFrequency || 60;
  return Math.round(1000 / Math.min(Math.max(hz, 60), 240));
}

let win = null;
let dragTimer = null;
let dockAnim = null;
let serverPort = 5720;

function settings() {
  try { return global.readSettings ? global.readSettings() : {}; } catch (e) { return {}; }
}

// 只是開窗時的起始尺寸。真正的寬高由頁面量完內容回報 (island:resize) —— 行數、假名開關
// 會影響實際高度,在這裡用公式猜一定會錯。島的字級固定,不隨 font_size 變 (見 island.ejs)。
function windowSize() {
  return {
    width: BASE_WIDTH + EDGE * 2,
    height: BASE_HEIGHT
  };
}

// 位置判定 (含多螢幕記憶與防呆) 全在 island-position.js,這裡只負責餵現況給它
function startPosition(width, height) {
  return pickPosition(settings(), screen.getAllDisplays(), { width, height }, screen.getPrimaryDisplay());
}

// 螢幕熱插拔:記住的那台被拔掉/插回來/改解析度,島都要跟著重新落位,
// 否則島會留在一個已經不存在的座標上 (看起來就是「島不見了」)。
let screenWatched = false;
function watchScreens() {
  if (screenWatched) return;
  screenWatched = true;
  const relocate = () => {
    if (!win) return;
    const b = win.getBounds();
    const { x, y, docked } = startPosition(b.width, b.height);
    win.setBounds({ x, y, width: b.width, height: b.height });
    win.webContents.send('island:docked', docked);
  };
  screen.on('display-added', relocate);
  screen.on('display-removed', relocate);
  screen.on('display-metrics-changed', relocate);
}

function openIsland(port) {
  if (port) serverPort = port;
  if (win) { win.show(); return win; }

  const { width, height } = windowSize();
  const { x, y, docked } = startPosition(width, height);
  watchScreens();

  win = new BrowserWindow({
    width, height, x, y,
    frame: false,
    transparent: true,
    resizable: false,        // transparent 視窗改尺寸會閃,尺寸只在設定變更時由程式調
    alwaysOnTop: true,
    skipTaskbar: true,
    hasShadow: false,
    show: false,
    webPreferences: { preload: path.join(__dirname, 'preload-island.js') }
  });
  // 'screen-saver' 這一層才蓋得過全螢幕播放的影片
  win.setAlwaysOnTop(true, 'screen-saver');
  win.loadURL(`http://127.0.0.1:${serverPort}/island`);
  win.once('ready-to-show', () => {
    if (!win) return;
    win.show();
    setIgnore(true);
    startHitTest();
    win.webContents.send('island:docked', docked);
  });
  win.on('closed', () => { stopDrag(); stopHitTest(); win = null; notifyState(false); });
  notifyState(true);
  return win;
}

// 網頁工具列的島按鈕要跟著亮/滅:島也能從自己的右鍵選單、系統匣關掉,網頁不廣播就不知道
function notifyState(open) {
  if (global.broadcast) global.broadcast({ type: 'island_state', open });
}

function closeIsland() {
  if (win) win.destroy();   // close 事件沒人攔,destroy 比較直接;closed 會清掉 win
  win = null;
  stopDrag();
  stopHitTest();
  clearInterval(dockAnim);
}

function isIslandOpen() { return !!win; }

// 拖到奇怪的地方 (或存了一個已拔掉的螢幕座標) 時的退路:清掉記住的位置,回到主螢幕上方置中
function resetIslandPosition() {
  clearInterval(dockAnim);   // 吸附動畫還在跑的話會把 y 拉回去,重置就白做了
  if (global.updateSettings) {
    // 每台螢幕的記錄也要一起清 —— 只清 island_x/y 的話,下次開島又從 island_pos 跳回舊位置
    try {
      global.updateSettings({
        island_x: null, island_y: null, island_docked: true,
        island_pos: {}, island_display: null
      });
    } catch (e) {}
  }
  if (!win) return;
  const b = win.getBounds();
  const { workArea } = screen.getPrimaryDisplay();
  win.setBounds({
    x: Math.round(workArea.x + (workArea.width - b.width) / 2),
    y: workArea.y, width: b.width, height: b.height
  });
  win.webContents.send('island:docked', true);
}


function stopDrag() {
  if (dragTimer) { clearInterval(dragTimer); dragTimer = null; }
}

// 位置存兩份:island_pos 是「每台螢幕各記一組」(多螢幕記憶的正路),
// island_x/y 留著當退路 —— 改版前的設定、以及 island_pos 裡的螢幕全被拔掉時還有東西可用。
// updateSettings 是淺層合併,所以整份 map 要自己併好再交出去,不能只傳新增的那一筆。
function savePosition(docked) {
  if (!win || !global.updateSettings) return;
  const b = win.getBounds();
  const key = displayKey(screen.getDisplayNearestPoint({ x: b.x, y: b.y }));
  const s = settings();
  const pos = Object.assign({}, s.island_pos);
  pos[key] = { x: b.x, y: b.y, docked: !!docked };
  try {
    global.updateSettings({
      island_x: b.x, island_y: b.y, island_docked: !!docked,
      island_pos: pos, island_display: key
    });
  } catch (e) {}
}

// 吸附/脫離都用同一段:把視窗 y 用 easing 推到目標,同時告訴 renderer 切圓角
// targetX 省略 = 只動 y (單擊切吸附);放開拖曳時夾回工作區 / 置中磁吸會連 x 一起帶
function animateY(targetY, ms = 260, done, targetX) {
  if (!win) return;
  if (systemPreferences.getAnimationSettings().prefersReducedMotion) ms = 1;   // 直接到位;不能是 0,done 要照跑
  clearInterval(dockAnim);
  const { x: startX, y: startY } = win.getBounds();
  const endX = targetX == null ? startX : targetX;
  const startAt = Date.now();
  dockAnim = setInterval(() => {
    if (!win) return clearInterval(dockAnim);
    const t = Math.min(1, (Date.now() - startAt) / ms);
    const ease = 1 - Math.pow(1 - t, 4);   // easeOutQuart,跟舊的 C# 島同一條曲線
    const b = win.getBounds();
    win.setBounds({ ...b,
      x: Math.round(startX + (endX - startX) * ease),
      y: Math.round(startY + (targetY - startY) * ease) });
    if (t >= 1) { clearInterval(dockAnim); if (done) done(); }
    // 跟拖曳同一個間隔 (見 frameMs)。放手後的吸附動畫比拖曳更容易看出卡頓 —— 拖曳的位置
    // 有游標當參考,吸附是純動畫,只跑 60Hz 的話在高更新率螢幕上是唯一會被看出來的那段。
  }, frameMs({ x: win.getBounds().x, y: startY }));
}

ipcMain.on('island:drag-start', () => {
  if (!win || settings().island_locked) return;
  clearInterval(dockAnim);
  const cursor = screen.getCursorScreenPoint();
  const b = win.getBounds();
  const offX = cursor.x - b.x;
  const offY = cursor.y - b.y;
  let wasDocked = true;

  stopDrag();
  dragTimer = setInterval(() => {
    if (!win) return stopDrag();
    const c = screen.getCursorScreenPoint();
    const bounds = win.getBounds();
    win.setBounds({ x: c.x - offX, y: c.y - offY, width: bounds.width, height: bounds.height });
    // 往下拖離吸附區的瞬間就恢復圓角,不等放開 (舊島的手感)
    const top = screen.getDisplayNearestPoint(c).workArea.y;
    const docked = (c.y - offY) - top < DOCK_THRESHOLD;
    if (docked !== wasDocked) {
      wasDocked = docked;
      win.webContents.send('island:docked', docked);
    }
  }, frameMs(cursor));
});

ipcMain.on('island:drag-end', () => {
  stopDrag();
  // 鎖定時 drag-start 就沒開始拖,這裡也要跟著早退 —— 否則在島上點一下就會白寫一次 settings.json
  if (!win || settings().island_locked) return;
  const b = win.getBounds();
  // 用視窗中心找螢幕:跨兩台放開時夾進「大半在上面」的那台,而不是左上角碰巧落在的那台
  const wa = screen.getDisplayNearestPoint({ x: b.x + b.width / 2, y: b.y + b.height / 2 }).workArea;
  // 拖曳中不夾 (游標當參考,卡在邊緣反而難拖),**放開才把它收回工作區** ——
  // 不收的話島可以被拖出螢幕一半,而且那個位置會被存下來
  let x = Math.min(Math.max(b.x, wa.x), wa.x + wa.width - b.width);
  const y = Math.min(Math.max(b.y, wa.y), wa.y + wa.height - b.height);
  // 水平置中磁吸:拖回正中央只靠手對不準,中心離中線 CENTER_SNAP 以內就吸過去
  const center = wa.x + (wa.width - b.width) / 2;
  if (Math.abs(x - center) < CENTER_SNAP) x = Math.round(center);
  const docked = y - wa.y < DOCK_THRESHOLD;
  win.webContents.send('island:docked', docked);
  if (docked) animateY(wa.y, 220, () => savePosition(true), x);
  else if (x !== b.x || y !== b.y) animateY(y, 220, () => savePosition(false), x);
  else savePosition(false);
});

// 在「貼齊頂端」與「浮在下面一點」之間切換。**入口只剩右鍵選單** —— 以前是單擊島,
// 只是想點一下 (或誤點) 島就往下跳 28px 還寫進設定,使用者決定拿掉 (2026-12-21)。
function isDocked() {
  const b = win.getBounds();
  return b.y - screen.getDisplayNearestPoint({ x: b.x, y: b.y }).workArea.y < DOCK_THRESHOLD;
}
function toggleDock() {
  if (!win || settings().island_locked) return;
  const b = win.getBounds();
  const { workArea } = screen.getDisplayNearestPoint({ x: b.x, y: b.y });
  const docked = isDocked();
  win.webContents.send('island:docked', !docked);
  animateY(docked ? workArea.y + 28 : workArea.y, 260, () => savePosition(!docked));
}
ipcMain.on('island:toggle-dock', toggleDock);

// ── 右鍵選單 ──
// 島沒有多餘的手勢可用 (按住 = 拖曳、hover = 展開),不常用的操作全收在這裡。
// 選單每次現組:勾選狀態要反映「現在」的設定 (網頁那邊可能剛改過)。
// 時間軸由 renderer 自己 POST —— 它才知道現在這首歌的歌名與目前的偏移量。
ipcMain.on('island:menu', (_e, info) => {
  if (!win) return;
  const s = settings();
  const set = (patch) => { try { global.updateSettings && global.updateSettings(patch); } catch (e) {} };
  const hasSong = !!(info && info.hasSong);
  const off = info && Number.isFinite(info.offset) ? info.offset : 0;
  const line2 = ['translation', 'romaji'].includes(s.island_line2) ? s.island_line2 : 'next';
  const twoLines = Number(s.island_lines) !== 1;
  const radio = (label, value) => ({
    label, type: 'radio', checked: line2 === value, enabled: twoLines,
    click: () => set({ island_line2: value })
  });
  const sendOffset = (v) => win && win.webContents.send('island:offset', v);
  Menu.buildFromTemplate([
    { label: '開啟儀表板', click: () => global.showDashboard && global.showDashboard() },
    { type: 'separator' },
    { label: '貼齊螢幕頂端', type: 'checkbox', checked: isDocked(), enabled: !s.island_locked, click: toggleDock },
    { label: '鎖定位置', type: 'checkbox', checked: !!s.island_locked, click: () => set({ island_locked: !s.island_locked }) },
    { label: '點擊穿透', type: 'checkbox', checked: !!s.island_clickthrough,
      click: () => set({ island_clickthrough: !s.island_clickthrough }) },
    { label: '重置位置', click: resetIslandPosition },
    { type: 'separator' },
    { label: '第二行顯示', submenu: [radio('下一句歌詞', 'next'), radio('本句翻譯', 'translation'), radio('本句羅馬拼音', 'romaji')] },
    { label: `時間軸 (目前 ${off > 0 ? '+' : ''}${off.toFixed(1)} 秒)`, enabled: hasSong, submenu: [
      { label: '歌詞提早 0.1 秒', click: () => sendOffset(-0.1) },
      { label: '歌詞延後 0.1 秒', click: () => sendOffset(0.1) },
      { label: '歸零', enabled: off !== 0, click: () => sendOffset('reset') }
    ] },
    { type: 'separator' },
    { label: '關閉靈動島', click: closeIsland }
  ]).popup({ window: win });
});

// ── 透明區點擊穿透 ──
// 視窗刻意比藥丸大 (左右各 EDGE 的外擴角空間、換行時只長不縮的高度),代價是那圈透明邊
// 照樣吃掉點擊。解法不是把視窗縮回去 —— 那正是那兩條規則在避免的閃爍 —— 而是整扇窗預設
// setIgnoreMouseEvents(true),游標真的落在藥丸上時才打開。
//
// **命中判定跟拖曳走同一招:主進程自己讀游標,不靠 `forward: true`。**
// Electron 33 實測那個選項在這個視窗上一則 mousemove 都沒送進 renderer (加 log 量過,0 則),
// 而沒有 forward 就等於「一旦穿透就永遠回不來」。改成主進程輪詢游標之後也順便沒有了
// 「離開藥丸的瞬間剛好被切成穿透、mouseleave 收不到」的競態,所以 hover 展開也由這裡驅動。
const HIT_HZ = 30;   // 一次取樣只是點在不在矩形內,不像拖曳那樣每次都 setBounds,不必省
let hitTimer = null, pillW = 0, pillH = 0, ignoring = false, hovering = false, ghost = false, holding = false;

// 藥丸在視窗裡的位置:body 是 justify-content:center + align-items:flex-start,
// 所以水平置中、上緣貼齊視窗頂端 (那兩條 CSS 是刻意的,見 island.css)。
function overPill(c) {
  const b = win.getBounds();
  const w = Math.min(pillW, b.width);
  const x = b.x + Math.round((b.width - w) / 2);
  if (c.y < b.y || c.y > b.y + pillH) return false;
  if (c.x >= x && c.x <= x + w) return true;
  // 貼齊頂端時左右長出去的「外擴角」是 #island 的 ::before/::after,畫在藥丸矩形之外,
  // 高度只有 EDGE —— 不補這一段,吸附狀態下最左最右那兩個角會點不到。
  const wa = screen.getDisplayNearestPoint({ x: b.x, y: b.y }).workArea;
  if (b.y - wa.y >= DOCK_THRESHOLD || c.y > b.y + EDGE) return false;
  return c.x >= x - EDGE && c.x <= x + w + EDGE;
}

function startHitTest() {
  if (hitTimer) return;
  hitTimer = setInterval(() => {
    if (!win) return;
    // 拖曳中不切換:島被螢幕邊緣卡住時游標會滑出藥丸,那時切成穿透就收不到 mouseup,
    // 拖曳會卡在按下狀態。
    // 拖進度條 (holding) 同理:游標拖出藥丸時切成穿透,pointerup 就收不到
    if (dragTimer || holding) return;
    // **還不知道藥丸多大時整扇窗都吃滑鼠 (fail open)** —— 反過來的話,頁面若在送出第一次
    // island:pill 之前卡住,島就完全點不到也拖不動,而且沒有任何徵兆。hover 則維持關閉,
    // 不然開島的第一個 tick 會在游標根本不在島上時就展開。
    const known = pillH > 0;
    const on = known && overPill(screen.getCursorScreenPoint());
    // ghost = 暫停淡出中 (opacity 0) 且沒展開:看不見的島不准吃點擊,不然螢幕頂端等於
    // 一塊隱形擋板 (正好擋在瀏覽器分頁列上)。hover 照樣送 —— 停久一點島會自己展開現身,
    // 展開後 renderer 就把 ghost 關掉,控制列才按得到。
    setIgnore(known && (!on || ghost));
    if (on === hovering) return;
    hovering = on;
    win.webContents.send('island:hover', on);
  }, Math.round(1000 / HIT_HZ));
}

function setIgnore(ignore) {
  if (!win || ignore === ignoring) return;
  ignoring = ignore;
  win.setIgnoreMouseEvents(ignore);
}

function stopHitTest() {
  clearInterval(hitTimer);
  hitTimer = null;
  ignoring = hovering = ghost = holding = false;
  pillW = pillH = 0;
}

ipcMain.on('island:ghost', (_e, on) => { ghost = !!on; });
ipcMain.on('island:hold', (_e, on) => { holding = !!on; });

// 藥丸自己的尺寸 (不是視窗的:歌詞模式下視窗寬固定為整首最寬,短行的藥丸窄很多)。
// **不能併進 island:resize** —— 那支有「尺寸沒變就不送」的早退,而藥丸寬是逐句在變的。
ipcMain.on('island:pill', (_e, s) => {
  if (!s) return;
  pillW = Math.round(s.w);
  pillH = Math.round(s.h);
});

// 頁面量完內容要多大就回報,視窗跟著縮放 —— 島才會「貼著歌詞」而不是一個固定的大黑框。
// 寬度以中心點為錨 (視窗置中時看起來就是兩邊一起收);寬高各留 8px 死區,免得逐句抖動。
// 高度也吃頁面量到的值:ruby 有沒有顯示、一行還兩行、字體大小,全部自動貼合,不用維護對照表。
// 逐行切換時「只長不縮」:短行藥丸靠 CSS 在視窗內收窄 (不閃),只有更寬的行才把視窗撐大一次
// (透明視窗改尺寸會閃,次數壓到最低)。歌名/前奏/設定變更 growOnly=false,讓視窗剛好貼合、
// 允許縮回 —— 那些是低頻事件,而歌名通常比歌詞行寬,不放它縮的話整首歌會卡在歌名的寬度。
let maxW = 0, maxH = 0;
ipcMain.on('island:resize', (_e, size) => {
  if (!win || !size) return;
  const b = win.getBounds();
  const wa = screen.getDisplayNearestPoint({ x: b.x, y: b.y }).workArea;
  const wantW = Math.max(MIN_WIDTH, Math.min(Math.round(size.width) + EDGE * 2, wa.width));
  const wantH = size.height ? Math.max(MIN_HEIGHT, Math.round(size.height)) : b.height;
  const width = maxW = size.growOnly ? Math.max(maxW, wantW) : wantW;
  const height = maxH = size.growOnly ? Math.max(maxH, wantH) : wantH;
  if (Math.abs(width - b.width) < 8 && Math.abs(height - b.height) < 8) return;
  const centerX = b.x + b.width / 2;
  const x = Math.round(Math.min(Math.max(centerX - width / 2, wa.x), wa.x + wa.width - width));
  // 吸附狀態下高度變化不能把島往下推,上緣要一直貼著工作區頂端
  // 不吸附時下緣要夾住:島放在螢幕下半部時,展開或一行變兩行會往下長到工作列底下
  const y = b.y - wa.y < DOCK_THRESHOLD ? wa.y
    : Math.max(wa.y, Math.min(b.y, wa.y + wa.height - height));
  win.setBounds({ x, y, width, height });
});

module.exports = { openIsland, closeIsland, isIslandOpen, resetIslandPosition };
