# Kanaric

Windows 桌面歌詞與聽歌統計工具。

Kanaric 會偵測 Spotify、Apple Music、YouTube Music 或其他支援 Windows 媒體控制的播放器，自動尋找同步歌詞，替日文漢字標註假名，並把歌詞顯示在桌面靈動島或完整儀表板中。

> 完整功能僅支援 Windows 10／11。媒體偵測依賴 Windows Media API。

## 你可以用它做什麼

- **自動同步歌詞**：切歌後自動搜尋，不必手動輸入歌名。
- **日文假名**：自動替漢字加上振假名，特殊讀音仍可直接手動修正並永久保存。
- **逐字填色**：有逐字時間資料時，歌詞與假名會跟著演唱進度逐字填色；沒有資料時自動退回整句高亮。
- **桌面靈動島**：透明置頂歌詞，可拖曳、吸附螢幕頂端，並記住每台螢幕的位置。
- **翻譯與羅馬拼音**：可在日文歌詞下顯示中文翻譯或羅馬拼音。
- **聽歌統計**：記錄有效聆聽、排行榜、活躍時段、熱力圖與每月／每年回顧，可以刪除單筆紀錄，也能匯出 CSV。
- **歌詞工具**：備選來源、手動編輯、逐首時間校正、段落循環、猜歌遊戲、備份與還原。

歌詞會依序嘗試多個來源，包括網易雲、QQ 音樂、酷狗、Musixmatch 與 Lrclib。找不到或品質不佳時，Kanaric 會自動改用其他來源。

## 安裝

桌面安裝版發布在 [GitHub Releases](https://github.com/bensionfang/Kanaric/releases) 時，可從該頁下載；若目前沒有可用安裝檔，請依照[從原始碼執行](#從原始碼執行)。安裝版包含執行所需元件，不必另外安裝 Python、Node.js 或 .NET。

安裝版的使用方式：

1. 到 Releases 下載最新的 `Kanaric-Setup-x.y.z.exe`。
2. 執行安裝檔。
3. 開啟 Spotify、YouTube Music 或其他播放器，播放一首歌。
4. Kanaric 會自動顯示歌曲資訊與同步歌詞。

安裝檔沒有數位簽章，因此 Windows SmartScreen 可能顯示「已保護您的電腦」。確認檔案來自本專案的 GitHub Releases 後，選擇「其他資訊」→「仍要執行」。

右上角 `X` 會結束整個程式。系統匣圖示可用來叫回視窗、顯示／隱藏靈動島、重置靈動島位置、安裝已下載的更新或結束程式。

## 第一次使用

### 一般歌詞頁

播放音樂後，首頁會自動顯示封面、歌名、歌手與同步歌詞；歌詞來源顯示在歌詞末尾。

- 點歌詞可跳到該時間。
- 滑鼠移進歌詞區時，右下角的 `− 0 秒 +` 可校正歌詞早晚（按住 Shift 一次 1 秒），每首歌分開保存。
- 備選歌詞可更換來源，搜不到時可自己輸入歌名歌手，並記住這首歌的關鍵字。
- 重新載入會重畫目前歌曲的快取歌詞與假名修正；原本找不到歌詞的歌會再搜一次。
- 歌詞編輯器可直接改每句的時間與歌詞、貼上歌詞，或開啟／拖入 `.lrc`、`.txt` 檔；歌曲正在播放時可以邊聽邊按空白鍵打點、從任一句開始播。支援復原，沒存的修改下次打開還在。
- 尚未偵測到歌曲時可從歌詞區開啟「音訊來源」；找不到歌詞時可直接搜尋備選歌詞或手動輸入歌名，載入失敗時可重試。
- 編輯模式可直接修正假名讀音：輸入羅馬拼音，按 Enter 儲存、Esc 取消，雙擊還原自動讀音。
- 段落循環可反覆播放想練習的區間。
- 用 Spotify 播放時，點播放列的歌名或歌手會在 Spotify 開啟對應的專輯或歌手，放大鏡按鈕可以搜尋歌曲。
  在設定選單的「Spotify 帳號」登入後（選填，需要自己在 Spotify Developer Dashboard 建一個 app），可以直接加入佇列、切換播放清單，側欄也會多一個「音樂庫」頁（最近播放、播放清單、追蹤的歌手、收藏的專輯），播放列還會多一顆愛心可以直接收藏；登入後日文歌的歌手名改由 Spotify 提供原名（不再靠 iTunes 猜）。加入佇列與播放需要 Premium。

### 靈動島

- 拖曳即可移動；靠近螢幕頂端放開會自動吸附，靠近正中央會自動置中。
- 滑鼠移上去可展開上一句、播放控制與進度條（可點可拖）。
- 右鍵選單：貼齊頂端、鎖定位置、點擊穿透、重置位置、切換第二行、微調時間軸、開啟儀表板。
- 第二行可選擇下一句、本句翻譯或本句羅馬拼音；文字大小、透明度、暫停時自動隱藏在設定選單調整。
- 多螢幕環境會分別記住位置；找不到島時可從系統匣「重置靈動島位置」。

## 常用快捷鍵

除了空白鍵，按鍵都能在設定選單的「工具列與快捷鍵」修改，只在歌詞頁（首頁）有效，選單或視窗開著時不作用。

| 預設按鍵 | 功能 |
|---|---|
| `空白鍵` | 播放／暫停（固定，不能改） |
| `←` / `→` | 歌詞提早／延後 0.1 秒（加 Shift：1 秒） |
| `↑` / `↓` | 跳到上一句／下一句 |
| `A` | A-B 段落循環 |
| `E` | 假名編輯模式 |
| `L` | 備選歌詞 |
| `R` | 重新載入存好的歌詞 |
| `D` | 靈動島開關 |
| `F` | 放大模式 |

## 設定與資料

左上角「⋯」打開設定選單，可調整歌詞文字大小、對齊方式、歌詞來源、音訊來源、翻譯、羅馬拼音、假名顯示、靈動島樣式、快捷鍵與工具列按鈕；安裝版還可以設定開機時自動啟動。

安裝版資料位於：

```text
%APPDATA%\Kanaric\
```

其中包含歌詞快取、設定、聽歌記錄、假名修正與逐首校正。解除安裝不會自動刪除這些資料。

「聆聽紀錄與資料」可備份成單一 `.db` 檔、從備份還原、匯出聽歌記錄 CSV、打開資料夾，或清除歌詞快取、聆聽紀錄、猜歌紀錄與 AI 分析。你編輯或套用過的歌詞、假名修正、時間校正、歌手別名與搜尋關鍵字不會被清除。備份不含 AI 的 API Key 與 Spotify 登入；還原前會把現有資料另存在資料庫旁邊（`.bak-restore-…`，留最近 3 份）。

Kanaric 沒有帳號或內建雲端同步；聽歌記錄保存在本機。搜尋歌詞時，歌曲名稱與歌手名稱會送往所選的外部歌詞來源。打開探索頁時，歌名與歌手名會送往 ja.wikipedia 查背景資料 (不需要 key)。設定好 AI 服務之後，按「分析」、開啟自動分析、產生聆聽回顧、問這首歌，或讓 AI 看過歌庫來找歌時，歌詞、你輸入的問題與聽歌統計會送往你選的 AI 服務 (Gemini、OpenAI、OpenRouter 或自訂網址)；選 Ollama 則只在本機處理、不會送出。

## 探索頁與 AI 分析

側欄的「探索」頁會顯示目前這首歌的背景 (來自 Wikipedia)、歌手資料,以及 AI 的逐句歌詞解析;統計頁的「回顧」可以請 AI 寫成文字 (統計本身不需要 AI)。歌曲頁可以直接問 AI 這首歌或某一句的意思,回答會附上根據的歌詞;歌庫可以用一句話描述心情來找歌 (登入 Spotify 可以直接播),歌手頁可以剖析這位歌手常寫的事與寫法。AI 功能是選填的,需要自己選一個 AI 服務並填入 API Key (Gemini 有免費額度；Ollama 在本機執行、不需要 key):

1. 申請 key,例如 Gemini 到 https://aistudio.google.com/apikey。
2. 在設定選單 → 「AI 分析」選服務商、貼上 key、選模型。key 只會送到該服務商的網址,只存在你的電腦,不會進備份;安裝版會加密保存,從原始碼以 `npm start` 執行時是明文存檔。

不填 key 時,背景與歌手資料照常可用。

## 常見問題

### 沒有顯示目前歌曲

確認播放器會出現在 Windows 的媒體控制面板，並在 Kanaric 設定中選擇正確的音訊來源。瀏覽器播放器通常必須先實際播放過音訊。

### 歌詞不準或找錯版本

先用 `←`／`→` 校正時間；內容錯誤時開啟「備選歌詞」更換來源，或到歌詞編輯器手動修改。

### 日文讀音不正確

進入假名編輯模式，點選該注音後輸入正確讀音。使用者修正的優先順序最高，重播同一首歌時會自動套用。

### 關閉聽歌記錄會怎樣

之後不再新增聆聽紀錄，統計與排行榜也會從側欄隱藏；既有資料不會因此被刪除。

## 從原始碼執行

開發環境需要 Windows 10／11、Git、Node.js LTS 與 Python 3.12。

```bat
winget install Git.Git OpenJS.NodeJS.LTS Python.Python.3.12
git clone https://github.com/bensionfang/Kanaric.git
cd Kanaric
python -m venv venv
venv\Scripts\activate
pip install -r requirements.txt
cd web-app
npm install
cd ..
dev.bat
```

`dev.bat` 是日常開發入口，會清除上一輪殘留的 Kanaric 進程，再啟動完整 Electron 桌面版。

其他指令需在 `web-app` 目錄執行：

```bash
npm start      # 只啟動本機網頁後端
npm run dev    # 使用 nodemon 啟動後端
npm run app    # Electron 視窗、系統匣與靈動島
npm run dist   # 建立 Windows NSIS 安裝檔
```

預設儀表板網址是 `http://localhost:5720`；連接埠被占用時會自動改用可用的本機連接埠。開發模式資料位於專案根目錄，與安裝版的 `%APPDATA%\Kanaric\` 分開。

## 架構

```text
Windows Media API
        ↓
python/media_monitor.py
        ↓
Node.js / Express / WebSocket / SQLite
        ├── 網頁儀表板
        ├── Electron 靈動島
        └── Python 歌詞與假名工具
```

- `web-app/server.js`：本機後端、歌詞來源、快取、設定與聽歌紀錄。
- `web-app/electron.js`：桌面視窗、系統匣與自動更新。
- `web-app/lib/`：後端用到的各個小模組（簡轉繁、翻譯合併、探索頁、Spotify 等）。
- `web-app/public/js/karaoke.js`：一般歌詞、靈動島與行動版共用的逐字填色。
- `python/media_monitor.py`：讀取 Windows 媒體狀態。
- `python/furigana_inject.py`：日文斷詞、假名標註與使用者修正。
- `python/reading_table.py`：歌詞常見讀音表，由 `scripts/build_reading_table.py` 產生。
- `python/cn_music.py`：網易雲、QQ 音樂與酷狗歌詞來源。
- `scripts/`：資料補全與整理用的一次性腳本。
- `tests/`：可直接以 Node.js 或專案虛擬環境中的 Python 執行的獨立回歸測試；在 `web-app/` 執行 `npm test` 可一次跑完。

## 行動版

`web-app/public/mobile/` 另有 iOS PWA 歌詞頁，使用 Spotify OAuth PKCE 取得播放狀態。它不會連回桌面版，必須自行部署後端並設定 Spotify redirect URI；專案提供 `Dockerfile` 與 `render.yaml` 作為唯讀雲端服務範本。第一次開啟時，設定頁會列出建立 Spotify app 與填 Redirect URI 的步驟。

## 致謝

桌面懸浮歌詞概念啟發自 [Lyricify](https://github.com/WXRIW/Lyricify-App) 的 Dynamic Lyrics Island。本專案的介面與主要程式碼為獨立實作。

`python/qrc_decrypt.py` 的 QQ QRC 解密邏輯移植自 Lyricify 的 `DESHelper.cs`，並由 C# 改寫為 Python。原作 Copyright 2023 XY Wang／WXRIW，採 Apache License 2.0；授權全文見 [`third_party/Lyricify-LICENSE-Apache-2.0.txt`](third_party/Lyricify-LICENSE-Apache-2.0.txt)。

## 授權

Kanaric 採 [GNU General Public License v3.0 或更新版本](LICENSE)。你可以使用、研究、修改與散布；若散布修改版本，也必須依 GPL 提供對應原始碼。

Copyright © 2026 Resuaumis
