# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## What this is

A desktop floating-lyrics system (Windows-only for full functionality): it picks a playing media session via the Windows Media API (music apps preferred, or a user-chosen app), fetches synced lyrics from external sources, annotates Japanese kanji with furigana, and displays lyrics in a C# "Dynamic Island" overlay plus a web dashboard with listening stats. README.md and most code comments are in Traditional Chinese.

## Commands

```bash
# 日常開發的入口:repo 根的 dev.bat (= scripts/dev-cleanup.ps1 清殘留進程,再 npm run app)
dev.bat

# Python deps (repo root; a venv/ exists and is auto-detected by server.js)
pip install -r requirements.txt

# Node deps + run (everything starts from web-app/)
cd web-app
npm install
npm start        # node server.js — also spawns the Python media monitor on Windows
npm run dev      # nodemon
npm run app      # Electron shell: server + dashboard window + tray + island, one command

# Distribution (single NSIS installer, target machine needs no Python/Node)
npm run dist     # = build:py (PyInstaller → dist-py/) + electron-builder (→ web-app/release/)
```

- Web dashboard: http://localhost:5720 (預設值;被占用時自動改用空閒 port,靈動島視窗直接載入同一個 port 的 `/island`)
- **`dev.bat` 刻意只有三行純 ASCII,註解與清理邏輯全在 `scripts/dev-cleanup.ps1`。** cmd 用**系統字碼頁**讀 `.bat`,UTF-8 的中文註解會被誤解碼、多位元組字的殘餘位元組把後面的 ASCII 吃掉 (`chcp 65001` 也救不回來);而 `^` 行接續又要求檔案是 CRLF,LF-only 會把續行拆散、後面的註解片段當成指令跑 (症狀:exit 255 + 幾行「'xxx' 不是內部或外部命令」)。`.gitattributes` 的 `*.bat text eol=crlf` 釘住換行 —— **`core.autocrlf` 靠不住**,直接被寫出來的檔案不經過 checkout 的 smudge。
  - 清理是必要的:每跑一次就留一份殭屍 server (連帶 media monitor),久了佔住 5720 讓新的掉到隨機 port —— **port 一變 origin 就變,localStorage 整份失憶**,症狀是「使用說明每次啟動都重播」。
  - **認人的方式是「Kanaric pytools 的 parent」而不是比對 `node server.js`** (node 的 command line 只有 `node  server.js`,認不出是哪個專案),而且 **parent 要同時認 `node` 與 `electron`**:`npm run app` 之下佔著 port 的是 electron.exe,只認 node 會變成「python 被殺、真正的殭屍留著」。
  - 開頭的 `chcp 65001 >nul` 讓視窗用 UTF-8 顯示 node/python 的輸出 —— 繁中 Windows 的 console 預設 cp950,不切的話整個 server log 是亂碼 (2026-12-15 回報)。這行是純 ASCII,不受上面那條「cmd 用系統字碼頁讀 .bat」的限制。
  - 那支 `.ps1` 印訊息用 `Write-Output` 不是 `Write-Host`:後者寫的是 console host,`dev.bat` 的輸出被重導向到檔案時整行會消失,看起來像清理沒執行。

### 發版 (GitHub Release)

更新有**兩條路,不要合併**:打包版由 `electron-updater` 自己下載安裝 (`setupAutoUpdate()` in electron.js,
只在 `app.isPackaged` 時啟用);`npm start` 純 node 模式沒有主進程,只剩 `GET /api/update-check` 跳吐司
叫使用者自己去下載。`/api/update-check` 因此多回 `autoUpdate`/`ready` 兩個旗標,`checkForUpdate()`
(footer.ejs) 靠它決定要顯示哪一種提示 —— **打包版不該再叫人去手動下載**,那是錯的指示。

```bash
# 1. 改版號
#    web-app/package.json 的 "version" 改成新版號 (例如 1.1.0)

# 2. build 安裝檔
cd web-app && npm run dist   # 產物在 web-app/release/

# 3. 打 tag、推、建 release、附安裝檔 + latest.yml
git tag v1.1.0                # 一定要帶 v 前綴,server.js 用 /^v/ 剝掉再跟 package.json 比對
git push origin v1.1.0
gh release create v1.1.0 \
  "web-app/release/Kanaric-Setup-1.1.0.exe" \
  "web-app/release/latest.yml" \
  --title "v1.1.0" --notes "..."
```

**`latest.yml` 一定要一起上傳** —— electron-updater 是靠它比對版本的,漏了自動更新就完全不會發生
(而且不會報錯,只是安靜地什麼都沒做)。`build.publish` 設成 github provider 才會產出這個檔。
tag 沒帶 `v` 或漏推,純 node 模式的更新提醒也抓不到新版。安裝檔未簽章,`gh release create` 會直接
公開發布,屬於「發布公開內容」的動作,不要自動執行,要使用者自己按。
- 靈動島 = Electron 的一個視窗 (`web-app/island.js`),由 `npm run app` 一起帶起,沒有獨立進程也沒有 build 步驟。
- **跑全部測試:`cd web-app && npm test`** (`scripts/run-tests.js`,約 20 秒;`npm test -- lyrics` 只跑檔名含 lyrics 的)。它只是依序叫每個檔,順便設好 `NODE_PATH`、該用 electron 跑的用 electron。沒有測試框架或 linter。單獨跑也行 (找不到 express/sqlite3 就設 `NODE_PATH=web-app/node_modules`):`node tests/test_origin_guard.js` (同源守門)、`node tests/test_s2t.js` (簡轉繁)、`node tests/test_furigana_cache.js` (注音快取、補翻譯重試、跳轉回報)、`node tests/test_lrc_parse.js` (首頁的多時間戳)、`node tests/test_lyric_quality.js` (內嵌注音的歌詞守門)、`node tests/test_search_query.js` (繁轉簡 + 瀏覽器標題去噪)、`node tests/test_title_lines.js` (製作人員/版權列標記)、`node tests/test_translations.js` (中文譯文合併)、`node tests/test_romaji.js` (羅馬拼音)、`node tests/test_itunes_resolving.js` (iTunes 原名還原的時序)、`node tests/test_history_toggle.js` (聆聽紀錄開關 + 清除白名單)、`node tests/test_stats.js` (聆聽紀錄的寫入規則 + 統計/排行榜 API)、`node tests/test_settings_safety.js` (設定檔損壞、還原失敗)、`node tests/test_backup_restore.js` (備份/還原 + 還原前的驗證守門)、`node tests/test_scroll_zone.js` (歌詞自動捲動的三段判定)、`node tests/test_game.js` (猜歌的歌名比對、干擾選項、計分)、`node tests/test_island_position.js` (靈動島的多螢幕位置記憶)、`node tests/test_short_lines.js` (靈動島的短句合併)、`node tests/test_word_times.js` (逐字卡拉OK的跨來源比對)、`node tests/test_loop_end.js` (段落循環的尾段間奏防護)、`node tests/test_lrclib_duration.js` (lrclib 的時長守門)、`node tests/test_lyrics_delete.js` (單首歌詞刪除)、`node tests/test_no_lyrics.js` (標記無歌詞)、`node tests/test_editor_lrc.js` (編輯器的 LRC 解析/時間計算/檔案編碼)、`node tests/test_editor_api.js` (編輯器用的 API)、`node tests/test_lyrics_options_current.js` (備選歌詞的「使用中」版本)、`node tests/test_cloud_guard.js` (雲端 B1~B4)、`node tests/test_pkce.js` (行動版的 OAuth PKCE)、`node tests/test_mobile_playback.js` (行動版的播放位置插值)、`node tests/test_mobile_lyrics.js` (行動版的 LRC 解析)、`node tests/test_mobile_color.js` (行動版的封面主色採樣)、`node tests/test_cn_source_order.js` (中國三家的詢問順序)、`node tests/test_lyrics_search.js` (搜尋歌詞的主流程與寫入保護,假 python + 假 lrclib)、`node tests/test_spotify.js` (Spotify 登入/搜尋/錯誤碼,假 fetch)、`node tests/test_spotify_map.js` (音樂庫的資料整理,桌面與行動版共用)、`node tests/test_analysis.js`、`node tests/test_ai.js`、`node tests/test_explore.js`、`node tests/test_explore_render.js` (探索頁/AI 分析)、`node tests/test_explore_ask.js` (問這首歌/創作剖析)、`node tests/test_web_readings.js` (網路解讀的搜尋/引文回查/快取)、`node tests/test_review_stats.js`、`node tests/test_review_story.js` (聆聽回顧的明細統計與故事卡)、`venv/Scripts/python.exe python/web_articles.py` (爬蟲自我檢查,不打網路)、`venv/Scripts/python.exe tests/test_wiki_info.py` (Wikipedia 爬蟲)、`venv/Scripts/python.exe tests/test_cn_fetch.py` (三家的詢問順序與同時問)、`python tests/test_pick_session.py`、`python tests/test_lyric_diff.py` (編輯器的對照比對)、`python tests/test_furigana_hint.py` (Python 的要用 `venv/Scripts/python.exe`,系統 python 沒裝 fugashi)。
- `ROADMAP.md` (repo 根,**本機檔案,不進版控**) 記著 v1.0.0 之後的規劃與**明確不做的事**。動到「未來要做什麼」的討論先看它,免得重新提案已經否決過的方向 (雲端同步、換 tokenizer、離線辭典、Steam 式強制更新)。clone 下來沒有這個檔屬正常。
  主軸是**歌詞體驗**,不是學日文 —— 翻譯/查詞這類功能要進來,得先過「它讓歌詞更好讀嗎」這一關。

## 資料夾

- `python/`:全部 Python 模組 (下文只寫檔名的 `.py` 都在這裡)。`config.py`、`media_monitor.py` 的預設路徑往上一層找 repo 根的 DB 與 `settings.json`。
- `web-app/`:根層只留進入點與視窗 (`server.js`、`electron.js`、`island.js`、兩支 preload);其餘後端模組都在 `web-app/lib/` (下文只寫檔名的 `s2t.js`、`romaji.js` 等同此)。**新的後端模組放 `lib/`**。
- `scripts/` 批次腳本、`tests/` 測試、`backups/` 批次腳本的 DB 備份 (不進版控)。`AGENTS.md` 只是指向本檔,不要再複製一份。

## Architecture

One Node.js backend, multiple thin clients, with Python scripts as helpers spawned as child processes:

- **`web-app/server.js`** (~2600 lines, the whole backend): Express + WebSocket server owning all business logic — REST API routes, lyrics fetching (order driven by the `preferred_source` setting, with caching), artist-alias substitution, iTunes JP name resolution (undoes Spotify's auto-translation of Japanese titles), a 30-second "valid listen" state machine before writing history, and WebSocket broadcast of the current media state to all clients. `server.listen` binds `127.0.0.1` explicitly, not `0.0.0.0`, and **there is no auth on any route** — 安全性完全靠「只有本機、且只有同源」這兩條。
  - 同源守門是 server.js 的第一個 middleware,`cors()` 已經移除 (開 CORS 等於自己拆掉這道牆)。它同時看 `Origin` 與 `Sec-Fetch-Site`,兩層都必要:`Origin` 只有 fetch/XHR 會帶,`<script src>` 這類不帶,而 `Sec-Fetch-Site` 瀏覽器對所有請求都帶。兩個 header 都沒有 = 非瀏覽器客戶端 (curl、腳本),放行;靈動島現在是 Electron 視窗,兩個 header 都會帶,走的是同源那條。WebSocket 的 upgrade 不經過 express middleware,所以 `verifyClient` 要再擋一次。
  - **綁 127.0.0.1 擋不住跨站攻擊**,這是這道守門存在的理由:使用者開著 Kanaric 時瀏覽任一網頁,那個網頁就能打這裡的 API —— 跨站 POST `/api/settings` 把 `llm_base_url` 改成攻擊者的位址,再觸發 `/api/llm-models` 或 `/api/llm-furigana/run`,BYOK 的 API key 就送出去了。`<form>` POST 屬於 simple request,不觸發 preflight,所以光靠 CORS 設定擋不住。
  - **跨站的「頂層導覽」是例外,要放行** (`GET`/`HEAD` + `Sec-Fetch-Dest: document`):使用者從 README、聊天視窗點 `http://localhost:5720` 連結進來就是這種請求,擋掉只會讓人看到一行 JSON 錯誤。放行不開洞 —— 跨站 `<form>` POST 的 dest 也是 document,但方法是 POST,照樣擋住;`<img>`/`<script src>` 的 dest 是 image/script,iframe 內嵌是 iframe,都不是 document。**只認 dest 不要再比 mode**:mode 多擋不到東西,而且 undici 會把 fetch 的 `Sec-Fetch-Mode` 硬改成 `cors`,測試根本設不進去。
  - **外部來源 (不是 localhost 的頁面) 一律由設定 `mobile_origin` 明確指定**,判斷集中在 `isAllowedOrigin()`,middleware 與 `verifyClient` 共用。空值 = 一個外部來源都不放行。**不可以改成「Origin 等於請求的 Host 就放行」** —— 攻擊者把自己網域的 A record 指到 127.0.0.1 就能讓兩者相符 (DNS rebinding),整道守門形同虛設。存進來的值走 `new URL(v).origin` 正規化 (使用者多半整條網址貼進來),`updateSettings` 改到它就即時生效,不必重開 server。**初始化那行只能放在 `readSettings()` 定義之後** —— `SETTINGS_FILE` 是後面的 `const`,在守門那段呼叫會撞 TDZ。
  - 回歸測試:`node tests/test_origin_guard.js` (repo 根目錄,自己帶起一份 server)。動到這段 middleware、`ALLOWED_ORIGINS`/`mobile_origin`、或 WebSocket 的 `verifyClient` 就跑它。
  - 簡轉繁 = `web-app/lib/s2t.js` 的 `toTraditional()` (opencc-js `cn`→`tw`)。掛在**四個 `SELECT lyrics FROM cache` 的讀取點**,外加寫入前的兩個外部歌詞入口 (自動抓取、`/api/lyrics/custom` —— 它同時是「套用備選歌詞」的入口)。**讀取時轉是必要的**:只在寫入時轉的話,改版前就存在快取裡的歌詞永遠不會變繁體,使用者重載/重開都沒用。編輯器的 `/api/lyrics/update`、`/api/lyrics/save` 是使用者自己打的字,寫入時刻意不轉。
    - **日文歌詞本體絕不能過這個轉換** (日文漢字大量與簡體同形,`声`→`聲`、`学校`→`學校`),所以有假名就跳過 —— 跟 `furigana_inject.py` 是同一條假名分界規則。唯一的例外是已標 `#TITLE#` 的製作人員列:網易連日文歌都給簡體的 `作词 : …`,那幾列照轉。
    - 但**整行跳過會留下混進日文歌詞的簡體字** (網易的 `モザイクロール` 整份是簡體漢字打的:`爱/谁/终/伤`),所以其餘各行走 `fixStraySimplified()` **逐字**修:字在 **JIS X 0208** 裡 = 日文字,不動;不在裡面 = 不是日文字,才轉。判斷用 `TextDecoder('shift_jis')` 把整張 JIS 表倒出來當集合 (Node 的 TextDecoder 只能解碼,所以是反著建表),不必為此塞幾千字的常數進原始碼。
      - **轉的目標是新字體 (`cn`→`jp`) 不是繁體**:`弹`→`弾`、`脑`→`脳`、`摇`→`揺` 才是日文寫法,繁體形 (彈/腦/搖) 連 unidic 都查不到、注音會跟著壞。順帶把 QQ/酷狗給的傳統中文字形也收斂成日文形 (`噓`→`嘘`、`醬`→`醤`)。
      - **JIS 那道閘門不可以省** —— `cn`→`jp` 對日文本來就有的字照樣改 (`机`→`機`、`后`→`後`、`里`→`裏`、`干`→`幹`),整份直接轉會毀掉正常日文歌詞。相對地閘門也讓 `言叶` 修不成 `言葉` (`叶` 是合法日文漢字 かなう),這是刻意的取捨。
      - 全庫實測 (433 首日文歌) 只有 9 首的歌詞本體被改到,全部是真的簡體/傳統字殘留。因為掛在**讀取**點,舊快取不必 migration。
    - 回歸測試 `node tests/test_s2t.js`。邏輯獨立成一個檔案就是為了讓測試 require 得到而不必啟動 server。
    - 反向的 `toSimplified()` 只給**查中國平台**用:三家的搜尋結果標題是簡體,`cn_music._title_matches` 是正規化後互相包含,繁體歌名 (告白氣球) 永遠對不上簡體結果 (告白气球),整首歌 MISS。**不能無條件轉** —— 純漢字的日文歌名 (新宝島 → 新宝岛) 轉了反而查不到,所以 `fetchCnLyricsS2()` (server.js) 是「原名先查、全 MISS 且轉換後真的不同才用簡體重試一次」,成功路徑零額外請求。快取鍵不受影響:`pytools.py cnlyrics` 的 `searchTitle/searchArtist` 與存 DB 用的 `title/artist` 本來就分開。
  - **內嵌注音的歌詞在抓取階段就擋掉** (`web-app/lib/lyric-quality.js` 的 `hasInlineRuby()`)。網易的使用者上傳常有「漢字後面直接黏著讀音」的版本 (`とある言葉ことばが君きみに突つき刺ささり`),那種歌詞**沒有任何自動修法**:fugashi 會把 `言葉ことば` 當沒見過的詞硬斷,注音、譯文比對、猜歌的歌名比對全部跟著錯。
    - 判準是「漢字串後面接著的平假名長度 ≥ 漢字數 ×2」的比例 ≥ **0.85** (且至少 20 個漢字串)。全庫 433 首日文歌實測:內嵌注音那首 0.93、乾淨的最高 0.75、中位數 0.47,擋下來的就那一首。**門檻是拿一份樣本配出來的**,誤判的代價只是換下一個來源,所以抓緊一點。
    - 套用點是 `runLyricSearch()` 裡的 `take()`,每一家的候選都過 (網易/酷狗、fallback、lrclib)。同一道守門也擋**佔位文字** (`纯音乐，请欣赏` 這種,`isPlaceholder`)。**判斷只有 JS 這一份,不複製到 Python** —— 但 `cn_music.fetch()` 只有在「這家沒歌詞」時才會自己往下一家問,不知道被 JS 擋掉這回事,所以那段改成由 server 依序指定三家 (`cnOrder`) 重問;實測モザイクロール 網易是內嵌注音版、**酷狗那份乾淨**,不重問就白白掉到 fallback。成功路徑仍然只打一次。
    - **擋到最後全空的話,把擋下來的第一份拿回來用** (`rejected` 那格)。整個網路只有這種版本的歌是有的,那時「找不到歌詞」比一份難讀的歌詞更糟。
    - 讀取快取時也重抓一次 (`refreshCachedLyric`,**背景跑:先回快取裡那份**,抓到更好的才用帶 `refreshed: true` 的廣播換上,首頁正在循環或改假名時不換):改版前存進去的爛歌詞,別家有乾淨版本就換掉。三個限制條件都是必要的:**一個 process 只試一次** (`inlineRetried`,不然每次播都重抓)、**不先刪快取** (重抓沒有更好的還要靠它顯示)、**`[source:ManualEdit]` 完全不碰** (使用者自己編輯或親手套用的備選歌詞,即使是內嵌注音版也是他選的)。
    - **沒有自動修復** (把黏著的讀音拆掉還原成正常歌詞):原型做過,複合詞可以 (`言葉ことば` → `言葉`),但帶送假名的詞會拆爛 —— `触ふれない` 變成 `触ない`、`突つき` 拆不動。要靠的是使用者手動套用備選歌詞或用編輯器改,不要重新提案自動拆詞。
    - 回歸測試 `node tests/test_lyric_quality.js`。
  - **中文譯文 (`web-app/lib/translations.js`) 絕對不能存進 `cache`,只能在注音之後才併進廣播內容。** 理由是 `s2t.js` 的簡轉繁與 `furigana_inject.process_lrc` 的注音,**兩個 kana gate 都是「整份有沒有假名」而不是逐行**:譯文混進去會 (a) 不被轉繁 (b) 被 fugashi 標上一堆亂七八糟的音讀。所以譯文獨立存 `lyrics_translations` 表 (與 `utaten_hints`/`word_times` 同形,空 `{}` 是負快取),由 `mergeTranslations()` 在 `injectFurigana()` 之後插成 `[同一個時間戳]#TRANS#譯文` 行。
    - **`translations.js` 的 `normalizeLine()` 必須與 `cn_music.normalize_line` 產生逐字相同的字串**,對不上就是靜默失效 (沒有錯誤、沒有 log)。Python 的 `\w` 對 str 是 Unicode 感知的,JS 的 `\w` 只有 `[A-Za-z0-9_]`,所以 JS 那份要明寫 `\p{L}\p{N}\p{M}`。比對前還要 `stripRuby()` 把 `<rt>` 的內容**整塊**刪掉 —— 只脫標籤的話「夢<rt>ゆめ</rt>」會變成「夢ゆめ」,永遠對不上。
    - **歌詞來源常把兩三個短句併成一行 (中間全形空白),譯文的鍵卻是逐句的** —— 整行比對就整行 MISS,而且靜默。`lookupTranslation()` 因此在整行對不上時把行拆段、由長到短貪婪比對 (段落本身可能要合起來才是一個鍵:`いつしか海に流れ着いて 光って`),**任一段查不到就整行放棄** (只翻半句更難讀)。實測全庫 2612 行缺譯文 173 → 114 行,`米津玄師 / 春雷` 缺 38 → 13、`back number / 水平線` 缺 11 → 0。
    - 合併刻意在 `furiganaCache` **之外**:切換「顯示翻譯」不必重跑 python,快取也不用多一個比對維度 (對照 `kata` 那個旗標)。
    - 譯文只在抓歌詞時搭便車存下來,所以改版前的舊快取一首都沒有。`ensureTranslations()` 會在開了設定卻查無資料時背景補抓一次。**`translationJobs` 成功失敗都留著鍵** —— 抓失敗時 pytools 不會寫負快取,鍵一刪就變成「補抓 → rebroadcast → 還是沒有 → 再補抓」的無窮迴圈。 沒問齊的記 `failedAt`,滿 10 分鐘、又有人來問才重試。探索頁/手機 (quiet) 先觸發的,桌面後來也問就標 `loud`,補到了照樣推播。
    - 三家的譯文位置:網易 `tlyric` (自帶時間戳)、酷狗 krc `language` 軌 `type=1` (行序對齊)、QQ `contentts`。**QQ 那條是明文 LRC 而非加密 QRC**,所以走 `_qq_plain_track()` 不走 `_qq_track()`;而且那支端點不回 charset,`requests` 會猜成 ISO-8859-1 把譯文變亂碼,`r.encoding = "utf-8"` 不能拿掉 (主歌詞軌是 hex ASCII 所以看不出問題)。
    - 回歸測試 `node tests/test_translations.js`。
  - **羅馬拼音 (`web-app/lib/romaji.js`) 的讀音直接取自注音結果,不另外去要。** 注音後每個漢字詞都帶著 `<ruby>漢字<rt>かな</rt></ruby>`,整行的假名已經在畫面上了,假名→羅馬字是確定性轉換。反過來 (羅馬字→假名) 才有損失 (づ/ず、ぢ/じ 分不出來,助詞 は/へ/を 寫成 wa/e/o 就回不去) —— 那正是「拿平台的羅馬字軌回推讀音」那條路 2026-08-05 被砍掉的原因,**不要為了羅馬字再去要一份外部資料,那是把方向做反**。插入方式與 `#TRANS#` 完全一致,併在 `mergeTranslations` 之後,所以順序是 歌詞 / 羅馬字 / 譯文。設定 `show_romaji` (預設關) 在 server 端決定要不要併,所以它也在 `REBROADCAST_KEYS` 裡。
    - **詞的邊界靠 ruby 的 `data-hs`**:那是「這顆 ruby 佔整詞讀音的第幾個字」,`0` = 詞頭。**不能每個 ruby 邊界都斷** —— 送り仮名會把一個詞拆成好幾顆 ruby (噛み締め = 噛 + み + 締 + め,第二顆 `data-hs='2'`),每顆都斷會變成 `ka mi shi me`。
    - 夾在 ruby 之間、**整段正好是常見單字助詞**的才前後斷開 (の は が を に へ と で も や か ね よ),其餘黏著:全斷會裂開「聞こえる」,全不斷就是一長串沒空格的字母。助詞前的標點要先剝掉再判斷 (`も、` 很常見),片假名詞後面直接黏著助詞的 (`ドアを`) 另外拆一次 —— **只拆片假名**,平假名這樣拆會把 `ばか` 拆成 `ba ka`。
    - 已知取捨:助詞黏在送り仮名後面時 (`乾きの` 這種一整段 `きの`) 不會斷開,出來是 `kawakino`。要根治得讓 python 端輸出詞界,那要動 `build_ruby_html` 的核心迴圈,不值得。
    - **輸出要重新逃逸**:來源是已逃逸的歌詞,而比對讀音時會先解回實體字串,不逃逸等於把 `&lt;img&gt;` 還原成真標籤。
    - 靈動島**必須吃掉 `#ROMAJI#` 行** (`island.ejs` 的 `parseLrc`),不然每句歌詞後面會跟著一行羅馬字閃過去。收進 `romajis` 對照表後,島的「第二行顯示」多一個選項「本句羅馬拼音」(與「本句翻譯」共用 `pickLines` 那條路,沒有資料就退回「下一句歌詞」)。**`pickLines` 要先決定「第一行實際是哪一句」再挑第二行** —— 活躍位置落在空行 (間奏) 時第一行會提後面那句上來,先查譯文/羅馬字的話那次查的是空行的時間戳、查不到,第二行就掉回「下一句歌詞」:症狀是每經過一次音符符號,那句的第二行就換成下一句歌詞。
    - **要不要併進廣播由 `wantsExtraLine()` 決定:歌詞區的開關 **或** 島的第二行選了它。** 兩者是同一份廣播內容,只看歌詞區開關的話,島設成「本句翻譯/羅馬拼音」卻關著對應開關時,島上永遠是空的。
    - **但這也代表網頁的歌詞面板不能反過來看「內容裡有沒有那一行」來決定要不要畫**——島設成「本句羅馬拼音」時,即使歌詞區的「顯示羅馬拼音」是關的,廣播內容照樣帶 `#ROMAJI#`(為了島),面板若照單全收,關掉開關會沒有作用(2026-07-28 真實回報過)。修法是 `footer.ejs` 另外維護 `window.__lyricsPaneSettings`(SSR 用 `settings.show_romaji`/`show_translation` 初始化,`updateLyricsContentSetting` 切換時同步更新),`app.js` 的 `renderLyrics()` 判斷 `lyric.romaji && paneSettings.show_romaji` 才畫,不是看 `lyric.romaji` 有沒有值。
    - 樣式跟著歌詞本體走 (同字體、不斜體,只小一號):唱到那句一起反白、段落循環的綠底一起上、hover 一起變白 —— **`.lyrics-romaji` 要跟 `.lyrics-translation` 出現在同一組選擇器裡**,漏掉哪一組就是那個狀態下只有日文變、羅馬字不變。
    - 回歸測試 `node tests/test_romaji.js`。
  - **逐字卡拉OK (`web-app/lib/word-times.js`) 的逐字時間只有 QQ 的 QRC 有,而歌詞本體 65% 來自網易 —— 兩邊斷句不同,所以比對的是「整首歌串成一條字元流」而不是逐行。** 實測 (2026-08-02):網易的 `yrc` 公開 API 拿不到 (要 eapi 加密,19 首日文歌 × 3 種端點變體全空)、Lrclib 從來沒有;QQ 的 QRC 14 首抽樣有 12 首 (86%)。整行比對只有 62% 對得上 (網易切短行、QQ 併長行:`ぶっ飛んじゃってる` vs `ぶっ飛んじゃってる 自意識過剰`),改成字元流 + 單調前進比對後**中位數 98%**。
    - QRC 的逐字標記寫在文字**後面**:`[0,529]Lemon - (0,33)米(33,66)津(99,33)`,括號是 (絕對起始ms, 長度ms),一個 token 不一定只有一個字。`cn_music._qrc_flow()` 把 token 的長度平均分給 `normalize_line` 保留下來的字元,產出 `{flow, ms}` 存進新表 `word_times` (形狀同 `lyrics_translations`,空 `{}` 是負快取)。**`_qrc_lines` 不要改** —— 主歌詞那條路仍然要去標記。
    - **負快取 (`{}`) 只有「QQ 真的回了歌詞、那份就是沒有 QRC」才寫。** QQ 被限流時是靜默回空結果,跟「QQ 沒有這首」分不出來,寫下去就把整首歌永久判成沒有逐字 (同 `backfill_word_times.py` 的規則)。
    - **全有或全無:整首歌只要有一行對不上,整份就不插 `#WORDS#`** (`mergeWordTimes` 的 `matched < eligible`)。兩份資料不同源時本來就有幾行對不上 (合聲括號 `消えない（消えない）`、尾巴的 `yeah`/`oh`、斷句差太多),而使用者看到的是「這句逐字亮、下一句突然不亮」—— **那看起來像壞掉,比整首都不逐字更糟** (2026-08-04 回報)。全庫實測:有逐字資料的 27 首裡 **14 首整首對得上照舊逐字、13 首退回整行一起亮**;行級命中率本來是整體 96%、中位數 98%、最差 80%。
      - 正規化後是空的行 (純標點 `♪♪♪`) 不算進 `eligible`,不然那種行會害整首放棄。已經插好的行要算成「對上」,否則重複合併會把整首丟掉 (冪等性)。
      - **搭配的另一半是「QQ 有 QRC 時連歌詞本體也用 QQ 那份」** (`searchBestLyric` 的 `cnOrder` 把 `QQMusic` 排在偏好來源前面):本體與逐字同一份,行覆蓋率天生 100%。**QQ 那份沒有逐字時不佔位** —— 它沒有留下的理由,讓給偏好來源。判斷靠 `pytools cnlyrics` 單來源那條路多回的 `word` 旗標。
        - 成本是**只在快取 miss 時**可能多打一次 QQ 搜尋,而且常常不會多:`cn_music.fetch` 在「這家沒有」時自己就往下一家問,回來的 `source` 不是 QQ 就直接收下 (所以 `cnData.source === 'QQMusic' && !cnData.word` 才 `continue`)。
        - **「本體與逐字必須同來源才用」這條單獨拿出來會把功能整個關掉** —— 改版前全庫 27 首有逐字的歌,本體是 NetEase 14 / Lrclib 5 / 無標記 6 / ManualEdit 2,**QQ 0 首**。原因是順序:偏好來源預設 NetEase,而 `searchBestLyric` 抓到就早退,根本問不到 QQ。QQ 本體實測抓得到 (Lemon 55 行 / TATTOO 77 行 / 春雷 94 行,都帶逐字與譯文),而且斷句不見得比較長 (Lemon 平均 9.9 字/行 vs 網易 12.4)。
        - **舊快取靠 `/api/lyrics/fetch` 的 cache 命中處自己換** (`wordTimesMismatch`,與內嵌注音那條重抓共用 `inlineRetried`,一個 process 一首只試一次)。判準是「有逐字資料、但 `mergeWordTimes` 對這份本體回傳原字串」,重抓回來的還要**真的併得進去**才換 —— 不驗的話會為了一份同樣對不上的本體白換一次斷句。`cnOrder` 那條偏好只在**快取 miss** 時跑,所以沒有這個出口的話舊歌再聽一百次也不會變 (2026-08-08 實測:352 首有逐字資料,**177 首卡在這裡**,佔一半)。**`[source:ManualEdit]` 不碰。**
    - **毫秒是相對於每一行自己的時間戳**,不是絕對值:QQ 與網易是兩條時間軸,只有逐行重新對齊才對得上 (行內漂移只有幾百毫秒)。**收尾點要封頂** (前一段長度 ×2),不然接間奏的那一句最後一個字會慢慢填好幾秒 (實測 5456ms 被拉成 8362ms)。
    - 補抓沿用 **`ensureTranslations`** —— 它本來就是 `source:'all'`,pytools 一次把讀音提示/譯文/逐字時間全寫進去。**不要另外開一條抓取路徑。**
    - **ROADMAP 原本規劃的 `data-cs`/`data-clen` 不必做,`furigana_inject.py` 一行都沒動**:瀏覽器端 `TreeWalker` 略過 `<rt>` 走文字節點,得到的就是原始行的字元序 (`stripRuby` 已經在賭同一件事)。
    - **填色吃的一定要是「真實播放位置」,每一端的提前量都要自己減回去。** 島是 `now - LEAD`,網頁是 `karaokeFill` 裡的 `position - WEB_APP_LYRICS_ADVANCE` (0.25 秒);那兩個提前量是為了讓下一句早一點上畫面,不是播放位置。漏減的症狀是「逐字填色整首都比聽到的快」,而且因為換行本來就該提早,單看畫面很難指認 —— 網頁版漏了這一減直到 2026-08-08 才發現。行動版沒有提前量,所以不必減。
    - 畫面在 `app.js`:行變成 active 時就地把文字節點切成一字一顆 `<span class="kc">` (切過就打旗標,不還原),每幀只動邊界那一兩顆。**不用整行的 `background-clip` 漸層** —— 32px 的歌詞會換行,水平漸層對第二列的位置是錯的;只有「正在唱的那一個字」做局部漸層,換行天然正確。**注音也逐字填**:切分時記下每顆 ruby 蓋住的字元範圍 (`lineEl.__rubies`),唱到範圍的幾成、上面的假名就填幾成 (`みらい` 跟著 `未来` 從 0 走到 100%)。整塊一次亮的話漢字還在半途、假名已經全白,看起來像壞掉。**`rt` 可以整塊套水平漸層** —— 它很短不會換行,跟歌詞本體不同。`rt` 在當前句要 `transition: none`,不然補間會把「唱到哪」糊掉。
    - **三端的 CSS 都是「每一顆 `.kc` / `rt` 都套同一條 `background-clip: text` 漸層」,唱過的靠 `--k: 100%`、還沒唱的 `0%`。只給「正在唱的那一顆」套是錯的** —— `background-clip: text` 會關掉次像素抗鋸齒,同一個顏色畫出來就是比較細比較暗,那顆字未填的那半會比旁邊還沒唱到的字暗一截 (實測同一個字平均亮度 42.4 vs 47.4,2026-08-04 回報)。連帶地 `karaoke.js` **換掉/清掉狀態時要 `removeProperty('--k')`** —— 行內值權重比 class 高,不清的話那顆字唱過了還停在當時的百分比。
    - **沒有逐字資料就整行一起變白** (`.lyrics-line.active` 本來的行為),`karaokeFill` 直接早退、連字元 span 都不切。做過「用整句時間平均分給每個字」的勻速掃光又拿掉了:那是猜的,句中有停頓或長音就明顯對不上,而「一行一行換」至少永遠是對的。連帶地 `rt` 的 `rt-pending`/`rt-now`/`rt-sung` 三個 class 只有真的在填時才掛得上,沒有逐字的歌 rt 一個 class 都沒有、走 `.lyrics-line.active rt` 整塊變白 —— **`transition: none` 因此要寫在那三條上而不是寫在 `.lyrics-line.active rt`**,整行一起換的歌照舊要有 0.2s 補間。
    - **沒有開關,有逐字就套。** 這跟 `show_romaji`/`show_translation` 不是同一類東西:那兩個是「多顯示一行資訊」,卡拉OK填色只是同一行歌詞的高亮方式,有逐字就逐字亮、沒有就整句勻速亮,使用者沒有理由要去選。**不要為它加設定。**
    - 舊的 `.lyrics-line.active rt { color:#fff }` 已經拿掉:當前句的注音改成跟著它的漢字逐字亮,不再一次全白。
    - **填色的實作只有 `web-app/public/js/karaoke.js` 一份,三個端共用** (歌詞區 / 靈動島 / 行動版)。各寫一份就是靜默失效的來源 —— 哪一端漏掉一個狀態不會有錯誤訊息,只是那裡不會動。放 `public/js` 是為了讓瀏覽器 `<script>` 載得到,同 `scroll-zone.js`/`song-key.js` 的先例。**行動版刻意不複製一份進 `public/mobile/`**,而是 `<script src="../js/karaoke.js">` + `sw.js` 的 `SHELL_EXTRA` 放行那條路徑 (它不在 `/mobile/` 底下,`fetch` 事件的條件要跟著加,否則離線抓不到)。
    - **島與行動版的 `parseLrc` 各要認 `#WORDS#`**(同 `#ROMAJI#` 的理由):三個客戶端吃的是同一份廣播字串,不收進對照表就會多出一行數字閃過去。
    - 島的兩個坑:**`paint()` 換掉 innerHTML 時一定要把 `node.__kc`/`__kcNow` 作廢**,不然填色會去改上一句那批死掉的 span (畫面完全不動,而且沒有錯誤訊息);**填色要排在重繪之後、而且在「行沒換就早退」之外**,並且用 `now - 0.5` 而不是 `now` —— 那 0.5 秒是「提早換行抵銷淡入動畫」的補償,不是真實播放位置,拿它填色整句會快半秒。
    - 行動版的 `rejectSel` 要傳 `'rt, .tr'`:譯文在手機上是 `<p>` 的子 `<span class="tr">`,不像桌面是另一顆 div,不排除就會被切成字元、跟著填色。
    - 備選歌詞視窗的格式標籤有三種:**逐字** (黃,QQ 的 QRC) / **逐行** (綠,LRC,只有行級時間) / **純文字** (灰,TXT,沒有時間軸)。標籤寫中文,檔案格式名放在 hover 說明裡;桌面、編輯器、行動版三處同一套。旗標 `hasWords` 由 `pytools cnlyrics` 的 `source:'all'` 逐筆帶出來 —— **不能只看 DB 有沒有 stash**,那是整首歌一份、只記第一個有的來源,分不出是哪一筆候選。標的是**那份檔案本身的格式**,不是「選了它才有卡拉OK」:逐字時間是跨來源比對回來的,選 NetEase 那份照樣會填。
    - **舊庫幾乎沒有逐字資料,而且不是抓不到,是根本沒查過** (2026-08-05 實測:429 首日文歌只有 29 首有、**0 首負快取、400 首從沒查過**)。`word_times` 只在「播到那首歌 **而且** 走 `source:'all'` 那條路」時才寫得進去,所以改版前就在庫裡的歌永遠輪不到。補全用 `venv\Scripts\python.exe scripts/backfill_word_times.py` (同 `backfill_utaten.py` 的形狀:已查過的跳過、中斷可重跑、每首之間睡 2 秒)。
      - **只問 QQ,而且配不到歌時不寫負快取** —— QQ 的搜尋端點被限流時是「靜默回空結果」,跟「這首歌 QQ 沒有」分不出來,寫下去就等於因為一次限流把整首歌**永久**判成沒有逐字。連續 8 首配不到就當作被限流、整支停下來 (`GIVE_UP_AFTER`)。只有「QQ 真的回了歌詞、那份就是沒有 QRC」才寫 `{}`。
      - 時長從 `listening_history` 的平均撈 (只是 `_pick_song` 的加分證據,沒有就算了)。配到別首歌不會亂填 —— `word-times.js` 是整首歌字元流比對,對不上就整份丟掉。
    - **酷狗不值得當第二個逐字來源** (2026-08-05 實測 18 首):QQ 78% / 酷狗 78%,而**聯集只多一首,那首還只有 1 行** (藤井風 / 旅路),湊不成整首、會被「全有或全無」擋掉。krc 行內確實有 `<offset,length,0>` 標記且長度非零,但那是**相對位移**(QRC 是絕對值)要多一套換算 —— 換算寫了也救不到任何一首。**不要重新提案。**
    - 回歸測試 `node tests/test_word_times.js`。
  - **備選歌詞視窗手動輸入關鍵字時,`pytools cnlyrics` 不准搭便車寫快取** (`stash: false`,2026-08-05)。`_stash` 存的鍵是 **(artist, title) = 正在播的那首**,查的卻是 `searchTitle/searchArtist` —— 平常兩者是同一首歌的不同寫法所以正確,但那個輸入框讓使用者打**任何**歌名,那時等於把別首歌的譯文與逐字時間蓋到現在這首上。實測踩過:在 muque 那首播放時搜 `ヨルシカ / 春泥棒`,muque 的 `word_times` 就變成春泥棒的字元流,而「全有或全無」只會表現成「這首突然不逐字了」,**沒有任何錯誤訊息**。判準是 `buildSearchQuery` 回傳的 `explicit`(= 這次請求帶了 searchTitle/searchArtist)。前端**每次**搜備選歌詞都會帶那兩個參數(沒改過就等於歌名本身),所以實際效果是**整支 `/api/lyrics/options` 都不寫快取** —— 那是刻意的:那條路的角色是「瀏覽候選」,而正規的寫入點(播放時的 `searchBestLyric`、`ensureTranslations`、`scripts/backfill_word_times.py`)一個都沒少,不必為了省一次請求去冒蓋錯歌的風險。存起來的 per-song `search_overrides` 也不受影響 —— 那是「同一首歌換個名字查」,走 `explicit=false` 的播放路徑,照舊要寫。
  - **備選歌詞清單的第一個是搜尋當下 cache 裡那份** (`withCurrent`,2026-12-17):沒有它的話換了版本就換不回來 —— 原本那份常常不在候選裡 (ManualEdit、fallback、或被前 5 筆擠掉)。標 `origin`,`current` 跟著 `/api/lyrics/custom` 換 (前端也就地換)。畫面上**只標「使用中」**,而且那份永遠排第一 (使用者明確不要「原本的」標籤;原本那份不標、留在「其他版本」裡照樣點得回去)。每列多顯示**行數** (`optLineCount`,跳過製作人員列):同名的候選原本只看得出來源不同。列第一句試過又拿掉 (各家第一句幾乎都一樣)。「使用中」只靠膠囊與排第一,**不要做左側色條** (使用者兩次指出那是 AI 味的樣子)。**整份清單最多一個 current**,比對 (`lyricsBody`) **要算時間戳**:QQ 與酷狗常給一字不差、只有時間軸不同的兩份,不算時間戳就兩份都標「使用中」;候選裡有跟 origin 同一份的就標那份候選、不另外放 origin。使用中那列的「逐字」**看畫面而不是看檔案**:逐字時間是跨來源併進來的,本體是哪家都可能逐字亮,所以 `state` 每次替每份算 `fills` = `word_times` 併得進這份本體 (`mergeWordTimes` 有變化),前端對使用中那份看 `hasWords || fills`。**不要只在搜尋當下算一次** —— 換了版本、或逐字時間晚到,標籤就錯 (2026-12-30 回報)。跟它同一份的候選拿掉 (`lyricsBody` 比對,時間戳與 `[source:]` 不算)。放在 `job.options` 裡而不是另外一欄,行動版 `/api/lyrics/pick` 才挑得到它。
    - 首頁浮層與歌詞編輯器共用 `lyrics-tools.js` 的 `optionsListHtml` / `bindOptionsList` (歌名、來源都是外部字串,逃逸只寫在那裡),進度都靠問 `/api/lyrics/options/state`。整頁只有一個輪詢計時器,清單跟「它是哪首歌的」綁在一起存 (`setLyricsOptions`) —— 不綁的話搜尋途中換歌,上一首的歌詞會存到新歌底下。
    - 每列顯示的歌名歌手是**來源說它是哪一首** (`matched`),計分用的仍是搜尋字串;時長差 3 秒以上標「比這首歌長 N 秒」並往後排,不剔除。`state` 的 `failed` = 有來源沒問到,畫面要說「有來源連不上」而不是「找不到」。
    - 自動搜備選 (`auto_lyrics_options`) **只在找不到歌詞時跑**,不是每次換歌都跑。
  - **`searchOptions` (備選歌詞) 的三家是並行的,不要改回依序 `await`。** 它跟 `searchBestLyric` 不同:
    那邊抓到好歌詞就早退,依序是省請求;這邊要收集**全部**候選、沒有早退,依序就只是把延遲加起來。
    實測同一首歌 (`ヨルシカ / 春泥棒`,真實網路):**依序 27.2 秒 → 並行 18.0 秒**,剩下的時間是最慢
    那一家。
    - **各家收在自己的桶子裡,最後依固定順序 (cn → fallback → lrclib) 串起來**,不要照完成先後 push:
      `finalizeOptions` 遇到同分是穩定排序,照完成順序會讓前 5 筆每次跑都不一樣。
    - 代價是 cn 與 fallback 兩個 `spawnPy` 會同時存在。桌面無感;雲端那台這支端點本來就限流 5 次/5 分鐘。
    - **`search_fallback.py` 內部的三家 provider 也是並行的** (NetEase/Lrclib/Musixmatch;Megalobiz 585 首只中過 1 首、每次多等 2 秒,拿掉了,不要加回來) (`gather_providers`,`ThreadPoolExecutor`),
      同樣不要改回依序 `for`。它是那 18 秒剩下的主因:實測 `YOASOBI / 夜に駆ける` 的備選歌詞搜尋,
      有用的候選 4.7 秒就到齊,之後**整整 11 秒**都在等這四家依序跑完(而且那一次一筆都沒回)。
      並行後整支 15.6 秒 → **9.3 秒**;`ヨルシカ / 春泥棒` 27.2 → 18.0 → **13.0 秒**。
      - **內層的 query 變體迴圈維持依序**:那是有優先度的 (原名 → 羅馬字 → …),第一個命中就該停。
      - `gather_providers` 回 dict 而不是 list,**呼叫端一律照 `providers` 的順序重組** —— `source`
        名稱會顯示在 UI 的來源標示上,照完成先後收就是每次跑排出來不一樣。
      - 整輪有 25 秒預算 (`GATHER_BUDGET`),到了就用手上有的。
      - `--all` 以外那條路 (主歌詞抓取) **刻意維持依序**:它抓到就早退,並行等於白打三家的請求。
      - 回歸測試 `venv\Scripts\python.exe tests/test_fallback_parallel.py` (把
        `fetch_single_provider` 換成會睡覺的假貨,不打真的網路)。
  - **`_fetch_qqmusic` 的搜尋 module 是 `DoSearchForQQMusicMobile` 不是 `...Desktop`。** Desktop 那支已經對任何字串都回 0 筆 (`code` 仍然是 0、空 list,不報錯),純中文歌 `晴天 周杰伦` 也一樣 —— 不是限流也不是日文的問題。它靜默死掉的期間 QQ 這一家等於整個不存在:歌詞快取 378 首裡 QQ 佔 0 首,羅馬字提示也少了唯一把 `私` 讀對的來源。Mobile 那支的結果在 `req.data.body.item_song`,欄位是 `title` 不是 `name`,其餘形狀相同。
  - **瀏覽器 (YouTube) 來源的三道處理都以 `web-app/lib/browser-query.js` 的 `isMusicAppSource()` 為閘門** (`MUSIC_APPS` 是 `media_monitor.py` 那份的手動鏡射;未知來源保守當音樂 app)。
    - 歌名去噪 `cleanBrowserQuery()`:含噪音關鍵字的整塊括號、`「」`/`『』`/`【】` 內文優先當歌名、無括號的尾綴噪音 (Official Music Video / MV / 中文字幕…)、尾段確實等於歌手時的 `歌名／歌手`、開頭確實等於歌手時的 `歌手 - 歌名` (YouTube 最常見的形狀,不剝的話快取鍵是「ヨルシカ - 春泥棒」,跟 Spotify 聽的「春泥棒」分裂成兩筆)、歌手的 `- Topic`/`VEVO` 尾綴。全部剝光時退回原始標題。`歌名／歌手` 與 `歌手 - 歌名` 用同一條判準 (正規化後互相包含),對不上就原樣留著 —— 所以歌名本身帶連字號的 (`怪獣の花唄 - replica -`) 不受影響。
    - **套用點是 `handleMediaUpdate` 的第一步 (去噪 → iTunes 還原 → `canonicalArtist` 別名收斂)**,不是只洗搜尋字串:每張表的鍵都是 (artist, title),不進場洗的話「Chevon-シェボン / ダンス・デカダンス／Chevon 【Lyric Video】」會跟 Spotify 聽的同一首在 cache 與排行榜分裂成兩筆 (`base_title` 只剝圓括號,`【】` 不在範圍)。原字串留在 `original_title`/`original_artist`。音樂 app 來源一個字都不動 —— `(Live)`/`(feat. …)` 是真的版本資訊。
    - `global.logListen` 對瀏覽器來源多一道閘門:**cache 裡沒有這首的歌詞就不記錄**。YouTube 上聽歌與看雜談影片是同一個 session,不擋的話「第1回ぶいすぽスポーツテストを見て…」這種影片會混進統計與排行榜。副作用是在 YouTube 聽的、真的找不到歌詞的冷門歌也不會被記錄。
    - `currentDuration()` 對瀏覽器來源回 `null`:YouTube 的 MV 含前奏/對白/outro 比音源長,而 `_pick_song` 在歌手對不上時要求 ±3 秒才收,拿影片長度當證據只會把正確的歌退貨。同理 `getResolvedMetadata` 也不吃瀏覽器來源的時長。
    - 回歸測試:`node tests/test_search_query.js` (去噪規則 + `isMusicAppSource` + `toSimplified`)、`node tests/test_history_toggle.js` (logListen 的瀏覽器閘門)、`node tests/test_itunes_resolving.js` (進場去噪與音樂 app 不去噪)。
  - 不要為了「手機/別台電腦也能連」把 bind 改寬 —— 那要先做真正的 auth,同源守門對區網另一台機器沒有意義。
- **Python scripts (`python/`)** are stateless workers `server.js` spawns via `child_process`, always through the **`pytools.py` dispatcher** (`spawnPy()` in server.js): `pytools.py monitor|furigana|fallback|cnlyrics|minimize|seek|media-action|sessions|diff`. In dev it runs `venv python python/pytools.py <sub>`; in the packaged app the `PYTOOLS_EXE` env var points at the PyInstaller-built `pytools.exe`.
  - **`main()` 開頭把 stdin **與** stdout 都 `reconfigure(encoding='utf-8')` —— 兩行都必要,少一行就是 bug。** 打包的 `pytools.exe` **不吃 `PYTHONIOENCODING`** (spawnPy 有設也沒用),stdio 編碼跟著 OS codepage 走。node 一律以 UTF-8 寫含日文的 JSON 進 stdin,所以在非 UTF-8 codepage 的機器 (**繁中 Windows 預設 cp950**) 上,stdin 會用 Big5 解 → 日文變亂碼 → `json.loads` 崩 → **假名整份消失** (furigana/cnlyrics/diff 都讀 stdin,全中)。曾經只補了 stdout,漏掉 stdin,害兩個不同使用者的打包版假名全掛。**開發機若開了 Windows「Beta: 使用 Unicode UTF-8」(codepage 65001) 會完全遮掉這個 bug** —— 打包版在你機器上跑得好、cp950 使用者卻壞,`chcp 950` 也模擬不出來 (系統層設定蓋不掉);要嘛在真 cp950 機器測,要嘛信這條。clone 跑原始碼不受影響:一般 `python.exe` (非 frozen) 對重導向 stdin 預設就給 UTF-8。
  - The underlying modules:
  - `media_monitor.py` — long-running; polls Windows Media API via `winrt` and emits one JSON line per state change on stdout. `server.js` parses these lines and auto-restarts the process on exit (unless `global.isShuttingDown`).
    - **`pick_session()` is the single source-selection rule**, shared by the monitor loop and the one-shot `seek` / `media-action` / `sessions` subcommands — don't inline a session filter anywhere else (all four used to hardcode `"spotify"` separately). The `media_source` setting holds either `'auto'` or an exact `source_app_user_model_id`. Auto = playing music app (`MUSIC_APPS`) > paused music app > any playing session; the paused-music tier deliberately outranks other playing sessions so a background video can't steal the lyrics while Spotify is paused. An explicitly chosen app that isn't running yields nothing rather than silently falling back.
    - The monitor re-reads `settings.json` when its mtime changes, so switching source takes effect live — there is no "restart the monitor on settings change" path and none should be added.
    - The empty (no session) payload must keep listing **every** field, because `handleMediaUpdate` merges shallowly (`currentMediaState = { ...currentMediaState, ...state }`); an omitted key leaves the previous song's value on screen.
  - `reading_table.py` — generated data, see 讀音表 below.
  - `furigana_inject.py` — one-shot; JSON in via stdin, lyrics with furigana out via stdout. Readings come from fugashi/unidic-lite, then get corrected in three layers, each beating the last: `apply_hint()` (utaten 的人工注音, aligned to the tokens with difflib) → `_COMMON_READING` (a tiny table of words the automatic sources get wrong — 私 → わたし、良い/好い/善い → いい；比對的是**整個斷詞**,所以活用形 `良く` 與複合詞 `仲良く` 都不受影響,而 `格好良い`/`気持ち良い` 斷成兩詞後正好得到 かっこいい/きもちいい) → `word_corrections` from the DB (user's manual edits, always final).
    - **「有沒有假名」是日文歌/中文歌的分界線,兩個地方共用這條規則**:`process_lrc()` 整份沒假名就原文回傳 (中文歌的漢字丟給 fugashi 只會得到亂七八糟的音讀,也順便省掉 `get_hints()` 的網路請求);`web-app/lib/s2t.js` 的簡轉繁同理只在沒假名時動手。
    - **`_SPLIT_WORD` 是「unidic 把兩個詞黏成一個罕見詞條」的拆詞表** (`道君` ドウクン、`中君` ナカノキミ)。黏詞讓兩個字**同時**標錯,要套在 `apply_hint` 之後 —— 先拆的話 hint 會按原本的黏詞邊界把錯讀音貼回來。**只能是列表,不可以寫成「名詞尾巴是君就拆」的通則**:`道君`/`中君` 與 `諸君`/`暴君`/`主君`/`若君` 全都是「名詞 普通名詞 一般」,詞性與讀音形狀都分不出來,寫通則會把 諸君(しょくん) 拆成 諸+君。實測 429 首日文歌只黏出這兩個詞,增長率低,手動加即可。回歸測試 `tests/test_furigana_hint.py` 第 8 組。
    - **阿拉伯數字 + 量詞 (`apply_numbers`,2026-12-16)**:fugashi 對數字不給讀音,量詞照字典音單獨讀,所以 `2人` 標成 人(にん)、`1日` 標成 日(か)。兩張表:`_NUM_WORD` 是念法拆不開的整組 (ひとり/ふたり/はたち/ふつか~とおか…,合成一個詞標在「2人」上;`1日` 前面是「月」才是 ついたち,否則 いちにち),`_COUNTER_SOUND` 只改量詞的音便、看數字**末位** (20分 = にじゅっ + ぷん,不必會念整個數字)。**只收「量詞的 rt 會錯」的**:4時/9月 這種只有數字念法特殊的不動,數字本身也不標。全庫實測改到 57 處,全是這幾種。同樣在 `apply_hint` 之後。回歸測試 `test_furigana_hint.py` 第 11 組。
    - `katakana_ruby` 設定 (預設關) 讓純片假名的詞也標平假名 ruby (`class='kata-ruby'`,刻意不是 `editable-ruby`:純字形轉換,不進 `word_corrections`)。讀音直接用 `kata2hira()`,不查字典,長音符 `ー` 保留。旗標由 server.js 讀 `settings.json` 後隨 stdin JSON 傳進來 —— 因此 `furiganaCache` 的命中條件除了歌詞本身還要比對這個旗標,`/api/settings` 收到它時也要 `rebroadcastLyrics()`,否則切換設定要等換歌才生效。
    - `build_ruby_html()` 裡「讀音 = 原文」的詞 (unidic 查不到的字,中文歌整行都是) 削掉前後綴後 `root_orig` 會變空字串 —— 那個分支必須把 `orig` 原樣 append 回去,否則整個詞會從畫面上消失。這就是舊版「中文歌缺字」的成因,回歸測試在 `tests/test_furigana_hint.py`。
  - `cn_music.py` — client for NetEase / QQMusic / Kugou. One API call per platform yields the LRC **and** the Chinese translation track; QQ's QRC additionally carries per-character timings (`word_times`). 三樣東西一起抓回來,不用分開打網路。
    - **逐音節羅馬字那條軌 (NetEase `romalrc`、QQ `contentroma`、Kugou krc `type=0`) 已於 2026-08-05 整個移除** —— 拿 utaten 當獨立裁判量 161 首,那層動過的詞裡變對 95 / **變錯 193**,2:1 淨負。連帶刪掉的有 `cn_music.romaji_to_hira`／`fetch_hints`、`db.get/save_romaji_hints`、`pytools._stash` 的那一段,以及網易 lyric 端點的 `rv` 參數。`romaji_hints` 表在 2026-12 由 server.js 開機時 `DROP TABLE IF EXISTS` 拿掉了。**不要重新提案把它加回來。**
    - **`_SOURCES` order is the try order.** QQ deliberately sits ahead of Kugou: 只有它給得出逐字時間。QQ's *search* endpoint (`u.y.qq.com`) rate-limits hard and starts returning empty results after a burst — that's expected, it just falls through to Kugou.
    - `_pick_song()` gates every source's search results: the title must match, then artist and duration (±3s) break ties. 歌手不合時**時長是唯一的證據**,所以要落在同一個 ±3 秒才收 —— 單憑歌手不合就退貨會誤殺太多 (あいみょん 在 QQ 叫「爱缪」),但放寬到 ±10 秒等於沒把關:神はサイコロを振らない 的「初恋」(239 秒) 就那樣被判成林志美的粵語同名曲 (230 秒)。沒有時長資訊時照舊放行。同名 > 版本尾綴 > 只是包含 (`_title_rank`);時長差超過 15 秒的標 `weak`,三家與 lrclib 都沒有才用它。三家都沒有時 server 再用「只看歌名」試一次 (`titleOnly`),要完全同名而且 ±1 秒。回歸測試 `tests/test_pick_song.py`。 Duration comes from `currentMediaState` in server.js and is what stops the 147-second preview clips QQ loves to return.
  - `qrc_decrypt.py` — pure-Python 3DES for QQ's QRC lyrics. **Do not replace this with a crypto library**: QQ uses a widely-copied C DES implementation with two typo'd S-box entries (sbox2 has a 15 that should be 2; sbox4 has a 10 that should be 13), so standard DES cannot decrypt it. Ported from Lyricify's `DESHelper.cs`.
  - `search_fallback.py` — one-shot fallback lyrics scraper when the preferred source misses. The main path asks Musixmatch only (NetEase and Lrclib were already asked by server.js), then retries all three providers with the iTunes JP title; `--all` (備選歌詞) asks all three from the start. QQ is not fetched here; `cn_music._fetch_qqmusic` (working `musicu.fcg` endpoint) owns QQ. The old `fetch_qqmusic()` here (dead `client_search_cp` endpoint, HTTP 500) was removed.
- **靈動島 (`web-app/island.js` + `preload-island.js` + `views/island.ejs` + `public/css/island.css`)** — Electron 的 frameless 透明置頂視窗,載入 server 的 `/island`,靠 WebSocket 廣播吃資料,是純顯示端。
  - **視窗歸主進程管,頁面只負責畫。** 拖曳時 renderer 只在 mousedown/mouseup 各送一次 IPC,移動期間由主進程自己輪詢 `screen.getCursorScreenPoint()` 並 `setBounds` —— 逐幀送 IPC 會掉幀,`-webkit-app-region: drag` 則沒有拖曳結束事件、做不了吸附判定。吸附動畫是 easeOutQuart,沿用舊 C# 島的曲線。
    - **拖曳取樣與吸附動畫的間隔跟著 `display.displayFrequency` 走 (`frameMs`),不要寫回 60Hz/16ms。** 原則 (超過螢幕更新率的取樣畫面吃不到) 沒變,但寫死等於假設所有人都是 60Hz 螢幕 —— 開發機實測 Electron 回報 **180Hz**,寫死 60 就是把畫面砍成三分之一。成本量過:一次 `setBounds` 中位數 **0.68ms**、p95 1.18ms (透明視窗、1080p),180Hz 的 5.5ms 預算裡很寬鬆。夾在 60~240Hz 之間:低的擋驅動回報 0,高的擋 4ms 以下的 timer (那時瓶頸換成 `setBounds` 本身,只是空燒 CPU)。
  - **視窗比藥丸大是刻意的,但那圈透明邊不該吃掉點擊。** 大出來的來源有兩個:左右各 `EDGE` (docked 的外擴角畫在那裡)、換行時「只長不縮」的高度。解法**不是**把視窗縮回去 —— 那正是那兩條規則要避免的閃爍 —— 而是整扇窗預設 `setIgnoreMouseEvents(true)`,游標真的落在藥丸上時才打開 (`startHitTest` in island.js)。實測:視窗 739px 寬時收合的藥丸只有 473px,兩側各 133px 從「會被島吃掉」變成穿透。
    - **命中判定是主進程輪詢游標 (30Hz),不要改用 `setIgnoreMouseEvents(true, { forward: true })` + renderer 的 mousemove。** Electron 33 實測那個選項在這個視窗上**一則 mousemove 都沒送進 renderer** (在 `ipcMain` 那端加 log 量過,0 則),而沒有 forward 就等於「一旦切成穿透就永遠回不來」,整個功能靜默失效。輪詢跟拖曳是同一招 (`screen.getCursorScreenPoint`),一次取樣只是點在不在矩形內,沒有 `setBounds` 那種成本。
    - **hover 展開因此也改由主進程驅動 (`island:hover`),不再用 `#island` 的 mouseenter/mouseleave。** 藥丸以外是穿透的、收不到事件,而且離開藥丸的那一瞬間正好會被切成穿透 —— DOM 那條有機會整個收不到 `mouseleave`,島就卡在展開狀態。用瀏覽器直接開 `/island` 除錯時沒有主進程,`if (!window.islandBridge)` 退回 DOM 事件。
    - **藥丸尺寸要另外送 (`island:pill`),不可以併進 `island:resize`**:那支有「尺寸沒變就不送」的早退,而歌詞模式下視窗寬固定為整首最寬、逐句不變,**藥丸寬卻是逐句在變的**,跟著早退就送不出去,短行的兩側會一直被當成島。
    - **貼齊頂端時要補 `EDGE` 的外擴角**:那兩塊是 `#island` 的 `::before`/`::after`,畫在藥丸矩形之外、高度只有 `EDGE`,不補的話最左最右那兩個角點不到。
    - **暫停淡出 (`.idle`) 且沒展開時整扇窗穿透** (`island:ghost`,renderer 的 `syncGhost()` 在淡出/恢復/展開/收合四處同步)。opacity 0 不會讓點擊穿透,不做這條的話螢幕頂端是一塊隱形擋板。hover 照常輪詢,但淡出中要停 700ms (`HOVER_IN_IDLE`) 才展開現身,展開後才吃點擊。
    - **放開拖曳才夾回工作區** (拖曳中不夾),離水平中線 24px 內吸到正中央 (`CENTER_SNAP`);`island:resize` 在不吸附時夾住下緣,放在螢幕下半部的島展開時往上讓而不是長進工作列底下。
    - **拖曳中 (`dragTimer` 有值) 不切換**:島被螢幕邊緣卡住時游標會滑出藥丸,那時切成穿透就收不到 `mouseup`,拖曳卡在按下狀態。
  - **`body` 是 `align-items: flex-start`,不可以改回 `center`。** 逐句換行時視窗高度是「只長不縮」的 (`island.js` 的 `growOnly`,為了不讓透明視窗每句都改尺寸而閃),所以兩行變一行之後視窗會比島高一截 —— 置中的話那一截平分到上下兩邊,吸附狀態下島就浮在螢幕頂端下面貼不上去 (2026-08-04 回報)。對齊上緣則多出來的高度全留在下面,那裡是透明的。
  - **`--island-bg` 的 alpha 就是 `--island-opacity` 本身,不要再乘係數。** 乘 0.9 的話設定裡的「100%」其實是 90%,底下的桌面永遠透出來一點。
  - **快歌的短句併成一行 (`public/js/short-lines.js` 的 `mergeShortLines`,2026-12-17)**:換歌時 (`setLyrics`) 把相鄰短句併起來,湊到顯示 1.2 秒就停、一組最多 3 句、不跨間奏 (空行),而且**只併「寬度不超過整首原本最寬」的**,視窗幾何一格不變。全庫短於 1.2 秒的句子 3.1%,集中在 55/580 首快歌 (Eve / 逃避行 65 句 → 51 句)。
    - **不做「每句最短停留」(延後換行,LimbusLyric-Plus 的做法)**:畫面會比歌聲晚,而且晚掉的時間一路累積。合併的時間軸完全不動。
    - 譯文/羅馬字串起來放在組頭的時間戳;逐字折線平移到合併行 (字元索引 + 前面幾句的字數與分隔字、毫秒 + 時間差),**有一句沒逐字就整組不填色**。字數要跟 `karaokeSplit` 數的一樣 (`karaokeLen`:rt 不算、實體算一個字)。
    - 只給島用:歌詞區一次看得到很多行,沒有「讀不完」的問題。回歸測試 `node tests/test_short_lines.js`。
  - **島的字級是自己的設定 (`island_font_size`,18~32,預設 24)**,只改 `--island-fs`,圓角/封面/等化器全從它推。改了要 `measureChrome` + 重量整首,所以它在 `applySettings` 的 `disp` 簽章裡。仍然**不跟主頁的 `font_size` 連動** (理由見 `applySettings` 的註解)。
  - **島頁載入自架字型 (`/vendor/fonts.css`),字型晚到要重量**:`document.fonts` 的 `loadingdone` 時整份重量一次。不重量的話先用退回字型量的寬比 Outfit 窄,尾字被 `#lines` 切掉。
  - **透明度 < 100% 時字加陰影用 `filter: drop-shadow` 不用 `text-shadow`** (`html.translucent`):卡拉OK填色是 `background-clip: text`,text-shadow 會畫在填色上面把整行弄髒。
  - **歌名畫面的寬度上限 `NAME_MAX` (520px)**,超過就照播放列的跑馬燈 (`common.js` 的 `setMarqueeText`):截住、右緣淡出、換歌等 1 秒捲一輪,展開時再捲一輪 (網頁那邊是游標移開後才捲,捲到一半移回來會停住)。`showName` 收的是**已逃逸的 HTML** (歌名可能帶 `<`),寬度重量用 `songHtml` 而不是 `textContent` (跑馬燈有複本)。
  - **沒歌詞時歌名後面接淡色「· 無歌詞」**,跟「還在抓」(只有歌名) 分得出來。前奏/尾奏顯示的是 `nameHtml` (不含標示)。
  - **尾奏退回歌名** (`tailEnd`):最後一句唱完 = 接著的空行時間戳,沒有空行就是「中位句長 ×2,下限 3 秒」。中位數不用平均,同行動版 `medianGap`。
  - **`resolving` 期間先換成暫定歌名** (`resolvingKey`),不換的話會停在上一首好幾秒。**`songKey` 不可以記成暫定的鍵**:名字沒變時定案後會被當成同一首,永遠不抓歌詞。
  - 只有 `not_found`/`no_lyrics` 才寫「無歌詞」;沒問到 (`error`、斷線) 留著歌名,30 秒後再問一次。沒有時間軸的歌詞寫「無同步歌詞」。
  - `frame()` 找目前句**從上一幀的答案 (`hintI`) 往後走**,往回 seek 時退回從頭掃;答案與從頭掃完全一樣 (亂數 2000 個位置實測)。
  - 「暫停時自動隱藏」(`island_auto_hide`,預設開) 關掉就不排淡出計時器。指定了來源 app 時「等待播放…」改寫成「等待 <app>…」(`waitingText`,取 AUMID `!` 後面那段)。
  - **`LEAD` (提早換行的補償) 直接吃掉逐字填色的尾巴**:島提早 LEAD 秒換行,而填色用的是真實播放位置,所以每句最後 LEAD 秒永遠填不到。舊值 0.5 是 C# 島時代沿用的 (那時沒有逐字填色),快歌一句才 1.2 秒 = 最後四成的字沒亮就跳下一句。現在是 0.2,等於 `.lyric-anim` 的實際長度。**要調大之前先想清楚這件事。**
  - 島也是**設定的寫入方** (拖曳結束存 `island_x/island_y/island_docked`),所以主進程走 `global.updateSettings()` —— 那是 `POST /api/settings` 的同一支實作,才會一起發 `settings_updated`,不會島與網頁各存各的。同理主進程讀設定用 `global.readSettings`。
  - **每一行的寬度是 JS 量完寫死在元素上的 (`paint` 的 `style.width`),`#lines` 只負責置中與裁切。** 讓行寬跟著藥丸伸縮的話,那 0.32 秒的 width 補間期間裡面的 `<ruby>` 與逐字 span 每一幀都要重排,而那正是淡入動畫與卡拉OK填色在跑的時候 —— 症狀就是「換行不順」。整首歌的行寬在 `measureSong()` 換歌時一次量完存進 Map (歌詞/譯文/羅馬字,主行與第二行兩種字級各一份),換行那一幀只查表,實測 0.4ms。
    - `#measure > div` **一定要 `width: max-content`**:`#measure` 是絕對定位、寬度 shrink-to-fit,裡面的 block 子元素會全部被撐成「最寬那一行」的寬度,逐行量出來的值就全一樣了。
    - `#lines` 的 `overflow: hidden` 要配 **`padding: 5px 0` + `margin: -5px 0`**:`line-height: 1.15` 比字體實際的墨水盒窄,英文下伸部 (`g j p q y _`) 會超出行盒 3.3px、括號與逗號 2.3px,`rt` 又有 `translateY(-2px)` 往上跑 —— 切在行盒邊緣就是「第二句是英文時 g 的尾巴不見了」(2026-08-07 回報)。padding 撐開裁切框、負 margin 原數抵銷,島的高度一格都不變。**只加上下**,左右要繼續貼著藥丸切。
    - `chromeW`(封面+等化器+gap+padding)的 `gap` 要讀 `#top` 而不是 `#island`(`#island` 是直向、gap 0)。
  - **hover = 展開模式** (`.expanded`,進出各有 180/220ms 延遲,不然滑鼠掃過螢幕上緣就彈開):上一句 (`#l0`) + 控制列 (⏯⏭ 一列,打 `/api/media-control`) + 進度條 (點擊或拖曳 seek,放開才打 `/api/seek`) + 截斷的「歌名 - 歌手」小字 (`#ctrl-song`,歌詞模式下島上本來看不到在播哪首)。三件事共用同一個狀態,因為島沒有多餘的手勢可用 (左鍵按住給拖曳、右鍵給選單)。
    - **單擊島不做任何事 (2026-12-21)**:以前單擊切換吸附,只是想點一下島就往下跳 28px 還寫進設定,使用者決定拿掉。切換吸附、鎖定、點擊穿透、重置位置、第二行、時間軸 ±0.1 秒、開儀表板、關島全收在**右鍵選單** (`island:menu`,主進程每次現組,勾選狀態才是現在的設定)。時間軸由 renderer 自己 POST `/api/lyrics/offset` (`island:offset`),它才知道現在的歌名與偏移。mousedown 只認左鍵,不然右鍵也會開始拖。
    - **拖進度條時要叫主進程暫停命中判定 (`island:hold`)**,理由同拖曳中不切換:游標拖出藥丸時整扇窗被切成穿透,之後的 pointermove/pointerup 全收不到。
    - **「點擊穿透」設定 (`island_clickthrough`) 走跟淡出同一條 ghost**:沒展開時一律穿透,停 0.7 秒展開後才吃點擊 (右鍵選單也要展開後才叫得出來)。
    - **展開時幾何要整個凍結**:藥丸寬固定成 `max(songMaxW, CTRL_MIN_W)`、換行不回報視窗尺寸、`#l0`/`#l2` 沒內容時留空位、沒有 ruby 的行用 `.no-ruby` 補上注音那一截高度。少一項,hover 期間換句時控制列就在使用者手下移位,而他正要去點它。
    - **`.no-ruby` 的高度補償不可以改用 flex + `align-items: center` 置中** —— flex 會把 `display: ruby` 的子元素 blockify,注音整個掉到漢字那一行、把漢字往下擠 (2026-08-07 回報)。補 `padding-top` 才對,而且補在**上面**,漢字的位置才跟隔壁行對齊。要靠 `.has-ruby`(整首歌真的有注音)當閘門,否則中文歌每一行都補、整個島白白高一截。
    - **上排 (`#top`) 一定要是自己一個容器,不可以改回 `#island { flex-wrap: wrap }` 讓控制列自己換行。** flex-wrap 的規則是「放不下就整行換行」而不是「先壓縮」,而島的寬度有 0.32s 的 CSS transition —— 過渡中島比內容窄的那幾幀,封面/歌詞/等化器會各自跳成一列。後果不只是難看:`fitSize` 就是在設完 `style.width` 的當下量 `offsetHeight`,量到的是換行後的高度 (實測 157px 變 242px),那個值會直接 `setBounds` 到視窗上。
    - `#lines` 要 `flex: 1` 吃掉多餘的寬度:展開時藥丸寬是固定的而本句可能短很多,不吃掉的話多出來的空間全被推到右邊,封面與歌詞擠在左半邊。
    - **`document` 的 mousedown 要 `if (e.target.closest('#ctrl')) return`** —— 不擋的話按鈕按下去是在拖島。連帶好處:`downAt` 留 null,mouseup 自己早退。
    - **進度條的位置不套 `offset`、也不套那 +0.5 秒補償** (`playPos()` 與 `frame()` 的 `now` 是兩件事):那兩個是歌詞對齊用的,不是真實播放位置。進度更新要放在 `frame()` 對 `lyrics.length` 的早退**之前**,找不到歌詞的歌也要會動。時長是 0 (瀏覽器來源,`currentDuration()` 回 null) 就整條收起來。填色用 **`transform: scaleX()` 不用 `width`**,那是每一幀都在寫的東西。
    - 「上一首」刻意拿掉,控制列是**一列**:`[⏯][⏭] 進度條 時間`。`CTRL_MIN_W` 是 400:一列的話進度條要跟按鈕、時間、歌名小字共用寬度 (歌名最多 30%、軌道保底 96px)。只影響歌詞很短的歌,24px 字的一般歌詞行本來就比 400 寬。
    - 猜歌中 (`gameMask`) 不展開:控制列的「下一首」會打亂 `game.js` 自己的切歌流程 (同一支 API)。
  - **多螢幕位置記憶**:位置判定全在 **`web-app/lib/island-position.js`** (純函式,不 require electron,理由同 `s2t.js`;`lib/**` 已在 `build.files` 白名單)。設定 `island_pos` 是「每台螢幕一組座標」,`island_display` 記最後用的那台。
    - **鍵是工作區幾何 (`x,y,WxH`) 而不是 `display.id`** —— Windows 的 id 是每次列舉時生成的,重開機或重接線就可能變,存進 settings.json 後對不上等於沒記。
    - 順序:記住的那台還在 → `island_pos` 裡任一還在的 → 舊的 `island_x/y` (相容) → 主螢幕上緣置中,最後一律夾進工作區。`resetIslandPosition()` **要一併清掉 `island_pos`/`island_display`**,只清 `island_x/y` 的話下次開島又跳回舊位置。
    - `screen` 的 `display-added`/`display-removed`/`display-metrics-changed` 三個事件都重跑一次落位,否則螢幕拔掉後島會留在一個不存在的座標上 (看起來就是「島不見了」)。
    - 回歸測試 `node tests/test_island_position.js`。
  - 網頁的島開關 (`/api/island/status`、`/api/island/toggle`) 只是轉呼叫主進程掛上來的 `global.openIsland/closeIsland/isIslandOpen`。**純 node (`npm start`) 沒有主進程,回 `available:false`**,前端吐司提示需要桌面版 —— 不要為了讓純 node 也能開島而把島改回獨立進程。
  - preload 暴露的物件叫 **`window.islandBridge` 而不是 `island`**:頁面裡有 `<div id="island">`,瀏覽器的具名元素會占用 `window.island`,讓「不在 Electron 裡就降級成空實作」的判斷失效 (直接用瀏覽器開 `/island` 除錯就會壞)。
  - 舊的 C# WPF 島 (`DynamicIslandUI/`) 已刪除,要回頭參考就翻 git 歷史 (commit `ca16b66` 之前)。
  - **歌詞是外部來源的字串,而前端 (`app.js` 的 `pane.innerHTML`) 與靈動島都是 innerHTML 畫的 —— 送到畫面上的每一段外部文字都必須逃逸。** 不逃逸的話,網易/QQ/酷狗上任何人上傳一份帶 `<img onerror=…>` 的歌詞,就能在同源執行腳本:改 `llm_base_url` 再觸發 `/api/llm-furigana/run`,BYOK 的 key 就送出去了。同源守門完全擋不到,因為腳本本來就在同源裡跑。
    - 逃逸點分兩處,**因為歌詞本體要自己產 `<ruby>`,逃逸必須在產標籤之前**:`furigana_inject.py` 在分詞前 `html.escape(text)` (`build_ruby_html`、中文歌的提早退出、`#TITLE#` 列、`[ar:]` meta 列四條路徑都要);譯文不經過 python,由 `translations.js` 的 `escapeHtml()` 自己來。
    - 連帶的坑:譯文的比對鍵是 python 用**未逃逸**的原文算的,所以 `stripRuby()` 要把實體字串解回來 —— 不解的話 `Don't` → `Don&#x27;t` → 正規化成 `Donx27t`,含 `'` 或 `&` 的行永遠對不上譯文,而且是靜默失效。
    - 回歸測試:`python tests/test_furigana_hint.py` 第 7 組、`node tests/test_translations.js`。
- **`web-app/views/*.ejs` + `web-app/public/`** — web frontend (lyrics editor, leaderboard, stats).
  - **第三方字型/圖示/Chart.js 一律自架在 `public/vendor/`,不准改回 CDN。** 打包版是離線桌面 app,走 CDN 的話斷網時圖示全變空框、字型退回系統預設、統計圖整個不出現。重抓/升級版本用 `scripts/fetch_vendor_assets.py` (跑完把 `?v=` 往上加)。**Chart.js 只掛在 `stats.ejs`** —— 只有那一頁用,放 header 等於每頁多載 208 KB。刻意**不做 icon subset**:全站 77 個圖示全是字面常數,subset 之後新增圖示會靜默變空框,不值得省那 100 KB。
  - **每頁共用的前端邏輯在 `public/js/common.js`,不要搬回 `footer.ejs` 內嵌。** 那 1000 行內嵌時每次換頁都要重傳 (~60 KB) 且永遠不進快取。留在 footer 的只有需要 EJS 插值的那三行 (`window.__initialMedia` 等)。那支 `<script>` **刻意不加 `defer`** —— 它要在原本內嵌的位置同步執行,順序與時機才跟改版前一致 (各頁自己的 inline script 有可能在它之後才跑)。
    - **移除一個功能時,`common.js` 的 `tourSteps` (使用說明導覽) 要一起改 —— 它是最容易被漏掉的一份文案。** LLM 讀音校正整套在 2026-08-04 刪掉,但導覽到 2026-08-05 都還在教使用者按魔杖鈕、去「AI 讀音校正」小節填 API Key,而那些元素連 DOM 都不長:導覽走的是「元素不存在 → 卡片置中不畫框」那條**正常**分支,沒有錯誤、沒有 log,只有真的點開使用說明的人看得到。同一批要看的還有 `sourceTourSteps`、`targetMissing` 那段附註文字、README。
    - **改了 `public/js/*.js` 要把對應 `<script src>` 的 `?v=` 往上加** (同 `style.css` 的先例),不然舊使用者的瀏覽器一直吃快取裡那份,症狀是「改的東西像是沒生效」。只動註解就不必加 —— 那等於叫所有人白重載一次。
  - **封面不內嵌進 HTML,SSR 只給 `media.hasCover` 這個旗標 + `/api/current-media/cover` 這個網址。** base64 封面實測 **175 KB,佔整份 `currentMediaState` 的 99.8%**,內嵌等於每換一次頁就重傳一次,而 base64 的 PNG 幾乎壓不掉、gzip 也救不了。改成端點之後瀏覽器靠 ETag revalidate,同一首歌重載只回 304。實測首頁的 gzip 後大小 **272 KB → 6.8 KB**、編輯器 282 KB → 17 KB。
  - `app.use(compression())` 在同源守門**之後**、static 之前。本機看不出來,雲端那台的行動網路才是重點 (手機首載的 `index.html` 67 KB、每首帶 `<ruby>` 的歌詞幾十 KB,壓完剩約四分之一)。
- **`lyrics_data.db`** (repo root, SQLite, WAL mode): tables `cache` (lyrics keyed by artist+title), `listening_history`, `sync_offsets`, `word_corrections` (user furigana overrides), `utaten_hints` (utaten 的人工注音,見下), `artist_aliases` (maps Spotify's translated artist names back to originals, e.g. 魚韻 → サカナクション), `word_times` (逐字卡拉OK的時間資料,見上面那節), `lyrics_translations` (中文譯文), `search_overrides` (逐首歌的自訂搜尋關鍵字), `no_lyrics` (標記為「各站都沒收錄」的歌), `game_history` (猜歌的每題結果), `game_scores` (猜歌的整局成績). Path configurable via `DB_PATH` env var. The .db file is gitignored (`*.db`),每台機器各自初始化。
  - **歌手名收斂在 `handleMediaUpdate` 做,只此一處。** 每張表的鍵都是 (artist, title),而不同播放 app 對同一位歌手給不同寫法 (Spotify 給「魚韻」、YouTube 給「サカナクション」),同一首歌就會分裂成兩筆。解法是進 `handleMediaUpdate` 時就用 `artistAliases` Map (開機載入 `artist_aliases` 全表,`/api/aliases` 增刪後同步更新;`handleMediaUpdate` 是同步的,不能在那等 `db.get`) 把名字換成正規名,下游的 cache、listening_history、Python 端讀音提示全部自動一致。**不要在各處寫入點各包一次,也不要為了「分開不同來源」把 source 加進主鍵** —— 實測重複全來自 metadata 字串,加 source 一列都修不掉,反而讓五張表都要改鍵。舊資料用 `scripts/merge_aliases.py` 一次性收斂 (預設 dry-run,`--apply` 才寫入並自動備份)。
  - `listening_history` 另有 `base_title` (virtual generated column,剝掉第一個括號起的尾綴):統計/排行榜一律 GROUP BY 它,讓 `(Live)`/`(feat. …)` 算同一首。**歌詞類的表刻意不加這欄** —— Live 版歌詞本來就不同,必須分開快取。定義同時寫在 server.js 建表處與 `db.py`,改一邊要改兩邊。
  - **`track_history` 設定 (預設 true) 的閘門只在 `global.logListen`,不要在別處再判斷一次。** `listening_history` 只有這一個寫入點 (換新歌、暫停後續播兩條計時器路徑共用);判斷刻意放在計時器「觸發時」而非排程時,使用者播到一半關掉就真的不會被記錄。關閉時側欄的統計數據/排行榜也一起隱藏 (`.nav-stats-item`,SSR 靠 `res.locals.settings` 決定,不然會閃一下才隱藏),但**路由保留** —— 關掉是「不記錄 / 不礙眼」,不是鎖起來。舊的 `/api/play-event` 是雲端同步時代的遺留、沒有任何呼叫者,已刪除,不要為了「外部 agent 也能回報」加回來。
  - **清除功能 (`/api/db-clear`) 的白名單寫死在 `CLEAR_TARGETS`,只碰得到可重建的資料。** `cache`/`utaten_hints`/`lyrics_translations`/`word_times` 清掉只是下次重抓;`word_corrections`、`sync_offsets`、`artist_aliases`、`search_overrides` 是使用者親手打的,**任何清除路徑都不准碰**,`/api/db-usage` 只顯示筆數。清 `lyrics` 要一併清記憶體的 `furiganaCache` 與 `itunesCache`,否則已刪的歌詞還會被吐出來;最後一定要 `VACUUM`,不然檔案不會真的變小。`utaten_hints` 這類是 Python 端 (`db.py`) 建的,**全新安裝上可能不存在** —— 這幾條 `db.run` 的 callback 不能省,沒 callback 的 "no such table" 會被 node-sqlite3 丟成未捕捉例外、整個 server 掛掉。回歸測試 `node tests/test_history_toggle.js`。
  - **備份/還原 (`/api/backup`、`/api/restore`) 是那批「不可重建」資料唯一的救生艇。** 備份 = **單一 `.db` 檔**:`VACUUM INTO` 產生壓實且與 WAL 一致的快照 (所以不必打包 `-wal`/`-shm`,也不必引入 zip 函式庫),再把 `settings.json` 的內容寫進備份檔自己的 `_backup_meta` 表。**`secrets.json` (AI 服務的 API key,探索頁用) 刻意不進備份** —— 備份檔會被隨手複製傳送。還原走 `express.raw`,前端直接把 File 當 body 送,不為了一支路由裝 multer;**動現有資料前一定要先驗 `_backup_meta.app === 'Kanaric'`**,否則隨便一個 sqlite 檔都能蓋掉使用者心血,而且要先複製一份 `.bak-restore-*` 救援檔。還原成功後 `db.close()` 已經執行,這支 server 不能再服務,靠 `global.relaunchApp()` (electron.js 掛的) 重開;純 node 模式沒有它,改成請使用者手動重啟。回歸測試 `node tests/test_backup_restore.js`。
  - **`GET /api/history.csv` 是「給人讀」的匯出,跟備份是兩件事** —— 備份是二進位整庫快照、用來還原;CSV 是一張表,丟進 Excel 或自己寫腳本分析。**BOM 不能省**,Excel 開沒有 BOM 的 UTF-8 CSV 會用系統 codepage 解、日文歌名整片亂碼。一併匯出 `base_title` (統計都 GROUP BY 它),自己算才跟站上的排行榜對得起來。
  - **`GET /api/stats/heatmap` 只回有資料的那幾天**,補零的 300 多天由前端照日曆長網格時當 0 即可。`strftime`/`date` 兩處都要 `'localtime'` —— `played_at` 存的是 UTC,不轉的話跨日那幾筆會落在錯的格子。前端 (`stats.ejs` 的 `renderHeatmap`) 三個坑:組鍵**不能用 `toISOString()`** (那是 UTC,台灣時區整批差一天);分級用「該日次數 / 有聽歌那幾天的第 95 百分位」—— 不寫死門檻 (聽歌量差一個數量級),也不用最大值 (有一天爆量,其他天就全擠在最淺那階);補到本週週六才畫得出完整一欄,但未來的格子要 `hm-future` 透明,不然看起來像「那天沒聽歌」。網格靠 CSS `grid-auto-flow: column` + `grid-template-rows: repeat(7,...)` 自己填成 7 列,**不用 Chart.js** (它沒有這種圖,純 DOM 還天然帶 title tooltip)。
  - **一次播放只記一筆** (2026-12-22):`writeListen` 用 `INSERT … WHERE NOT EXISTS` 擋掉 `LISTEN_MS × 0.8` 秒內的同一首 —— 同時開著好幾個 server (殭屍進程、dev 與打包版) 會各記一次,實測有過 54 筆同一秒的重複。計時器觸發時才讀 `currentMediaState`:換歌那一刻的專輯與長度常常還是上一首的。監控丟例外的那則 (`rawState.error`) 3 秒內忽略,不然會被當成停止、同一首重新計時再記一次。
    - **單曲循環要計次**:同一首從結尾 5 秒內跳回開頭 5 秒內才算重播,從中段拖回去不算。`LISTEN_MS` 環境變數只給測試縮短用。
    - 寫入或刪除單筆都廣播 `history_updated`,**統計頁靠它更新,不要加回輪詢**。
  - 體積實測 (2026-07,393 首歌 / 349 筆紀錄 = 1.7 MB):`cache` 每首約 1.2 KB、每首歌的附屬資料 (譯文/注音/逐字) 各約 1 KB 上下,而 `listening_history` 每筆只有 31 bytes (佔全庫 0.6%)。**要談資料庫大小,施力點是歌詞快取,不是聆聽紀錄。**

### Desktop packaging (Electron)

`web-app/electron.js` is the desktop shell: it injects env vars (`DATA_DIR`, `DB_PATH`, `LYRICS_DB_PATH`, `LYRICS_SETTINGS_PATH`, `PYTOOLS_EXE`), then `require('./server.js')` in the main process, opens a BrowserWindow on the chosen port, adds a tray icon (右上角 X = 直接結束 app,不再縮到系統匣;托盤仍留著「結束」與更新安裝入口 + 雙擊顯示視窗), and wires the island window (`wireIsland()` → `global.openIsland/closeIsland/isIslandOpen`). **In packaged mode all user data lives in `%APPDATA%/Kanaric/`**; in dev mode (`npm run app`) no paths are overridden, so the repo-root DB/settings are used. Cloud/Render deployment was removed (the old `/api/sync-state` endpoint is gone); the sqlite3/Node version pins for Render GLIBC no longer apply.

### 品牌:Kanaric (kana + lyric),作者 Resuaumis

產品名 **Kanaric**、appId `com.resuaumis.kanaric`、著作權 `Copyright © 2026 Resuaumis`。

`productName` 是主動因:它決定安裝的 exe、安裝資料夾、桌面/開始選單捷徑名,以及 `app.getPath('userData')` 指向的 `%APPDATA%/Kanaric/`。島已經是 app 的視窗,不再有第二份資料夾名要同步。

setup 的檔名則由 `build.nsis.artifactName` 決定,**刻意寫死成 `Kanaric-Setup-<version>.exe`,不要拿掉也不要加空格**:預設檔名帶空格,而 GitHub 上傳資產時會把空格換成句點,`latest.yml` 裡的 `path` 又是連字號,三邊對不上 electron-updater 就抓 404 —— 一樣是靜默失敗 (見上面發版那節)。

GitHub repo 也已改名 `bensionfang/Kanaric`,`server.js` 的 `GITHUB_REPO` 跟著改了 —— 這個常數是 update-check 打 API 用的,跟 repo 名綁定(不是產品名),repo 再改名就要一起改,不然抓不到 release。

**Icon 待辦**:`build.win.icon` 目前**還沒設**,electron-builder 用預設 Electron 圖示。等使用者給圖檔後:轉多尺寸 `.ico` 放 `web-app/build/icon.ico` 並在 `build.win` 補 `"icon"`;256px png 放 `web-app/public/img/icon.png`,`electron.js` 的 `TRAY_ICON` 從寫死的 base64 改 `createFromPath` 讀它(視窗圖示、系統匣、啟動畫面三處都吃這一個常數)。要細調 setup 本身的圖示再於 `build.nsis` 加 `installerIcon`/`uninstallerIcon`/`installerHeaderIcon`。

**啟動畫面**:`electron.js` 的 `createSplash()` —— frameless 透明小窗,icon 脈動 + 字樣淡入,圖直接吃 `TRAY_ICON.toDataURL()`。主視窗改成 `show: false`,`did-finish-load` 時才 reveal(不是 `ready-to-show`:`did-fail-load` 重試後它不會再觸發),另壓 8 秒 timeout 保底。

改完重跑 `npm run dist`,新 setup 出在 `web-app/release/`。安裝檔未簽章 (SmartScreen 會擋,屬預期)。

`build.files` 是**白名單**:`lib/**` 整個收進去,新模組放那裡就不必改;放在 `web-app/` 根層的 js 檔 (`island.js`、`preload-island.js` 這類) 一定要逐一加進去,否則 dev 正常、打包版一啟動就 MODULE_NOT_FOUND。

**雲端部署的檔案不會被打包進安裝檔,不必特別處理。** `build.files` 的路徑是相對 `web-app/`,而 `Dockerfile`、`render.yaml`、`.dockerignore`、`tests/`、`scripts/` 全在 repo 根層、也都不在清單裡 —— 白名單天生就把它們排除了。唯一會跟著進安裝檔的行動版檔案是 `public/mobile/` 那 ~100 KB 靜態頁 (`public/**` 收得到),那是刻意留的:打包版的 server 照樣服務 `http://127.0.0.1:5720/mobile/`,而那個位址本來就是 Spotify 註冊過的 redirect URI。**不要為了「桌面版用不到行動版」把它從白名單挖掉** —— 挖了要多寫一條排除規則,省下的 100 KB 沒有意義。

### Data flow (the key sequence)

1. `media_monitor.py` (or an edge agent) reports a track change → `handleMediaUpdate` → WebSocket broadcast to all clients.
   - **廣播走 `broadcastMediaState()` 節流,不要改回直接 `global.broadcast`。** 監控每 0.1 秒推一次,
     而 `currentMediaState` 是淺層合併的 —— 封面一旦收到就一直留在裡面,直接廣播等於每秒把幾十 KB 的
     base64 PNG 送十次。實測(有歌在播):節流前 **5 秒 46 則 / 7870 KB**,節流後 **5 秒 5 則 / 1.5 KB**。
     本機看不出來,**遠端客戶端走行動網路就是每分鐘 90 MB**。
   - 規則兩條:**只有 `position` 在動時降到 1 秒一次**(島、猜歌、行動版都自己內插,不靠廣播密度);
     **`position` 以外的欄位一變就立刻送**(暫停圖示、換歌不能延遲一秒)。
   - **封面沒變就整個不送那個鍵**。四個消費端都判斷 `thumbnail !== undefined` 才動封面,漏送不會清掉畫面。
     新連上的客戶端拿的是 `init`,那份仍然是完整狀態。
   - **網頁端也吃這條廣播,不要改回輪詢 `/api/current-media`** (2026-08-04 才接上去)。那支回的是
     **整份** `currentMediaState`——含 base64 封面,實測一則 **246 KB**。改之前有**兩個**輪詢:
     `app.js` 的 `pollSystemMedia` 每 **100ms**(只有首頁),與 `footer.ejs` 的 `syncPlayerBar` 每 **1 秒**
     (**每一頁**都跑,統計/排行榜/編輯器都在內)。實測 8 秒內的 `/api/current-media` 流量:
     首頁 **82 次 / 20.2 MB**,其餘每頁 **9 次 / 2.2 MB**;改完是每頁 **1 次 / 246 KB**(那一次是
     socket 連上之前的開場)。節流那段本來就寫好了,只是網頁端一直沒接。
     - **連線開在 `footer.ejs`,每一頁只有一條。** 它暴露 `window.onMediaMessage(fn)` 讓各頁掛 handler;
       `app.js` 的 `connectLyricsSocket` 只是去登記,**不要退回自己 `new WebSocket`**。
       **那段 socket 程式碼必須放在 `if (!document.getElementById('lyrics-scroll'))` 之外** ——
       那個判斷是「非首頁」,包進去的話首頁沒有 `onMediaMessage`,`app.js` 一呼叫就 TypeError、整支死掉
       (實作時真的踩到)。
     - **`window.__mediaSocketAlive` 是必要的,不是防禦性程式**:兩個保底輪詢都要看它才早退。
       只把間隔從 100ms 改成 2 秒的話,每 2 秒仍然要拉 246 KB = 常態 123 KB/s,問題只是變小不是消失。
     - **封面的更新因此搬出「換歌」分支,自己比對前後值**(`app.js` 的 `lastThumbnail`、`footer.ejs`
       的 `barThumb`)。掛在換歌分支裡有兩個洞:廣播沒送 `thumbnail` 那幾則會走 `else` 把封面打回
       預設圖(舊判斷是 truthy 不是 `!== undefined`);而封面比歌名晚幾則才到時,換歌分支早就跑完了,
       那首歌會一直顯示上一首的封面。
     - 驗法:Playwright 換掉 `window.WebSocket` 直接餵 `media_state`——真的 ws 物件關在
       `connectMediaSocket` 的閉包裡,頁面外拿不到。流量則用 `page.on('response')` 累加真實 bytes。
2. Lyrics are lazy-loaded: the **web frontend** reacts to the broadcast by calling `GET /api/lyrics/fetch`; the server checks the SQLite cache, applies artist aliases, fetches externally on miss, runs furigana injection, then broadcasts the result. **靈動島換歌時也會自己打同一支** (`island.ejs` 的 `setLyrics` 那段,含 `/api/lyrics/offset`) —— 它不是純靠廣播的顯示端,島先開著再換歌時廣播已經發過了。同一首歌兩邊各打一次沒關係:第二次是 cache 命中。
   - **iTunes 查詢「失敗」與「查過了,確定不用還原」不能混為一談。** `getResolvedMetadata` 的失敗路徑寫的是 `{ ..., failedAt }`,`cachedResolution()` 會把過了 `ITUNES_RETRY_MS` (預設 60 秒) 的失敗當成沒查過。舊版失敗也寫成一般結果,一次 3 秒逾時就讓那首歌**整個 process 生命週期**都不再嘗試還原,期間抓的歌詞用未還原的名字寫進 `cache` 與 `listening_history`,永久分裂 (實測 TUYU / ツユ 底下各存了同樣四首歌,排行榜也跟著錯)。冷卻**不能設成 0** —— 媒體監控每 0.1 秒更新一次,不擋就是請求風暴,而且永遠不定案。回歸測試 `node tests/test_itunes_resolving.js` 有一組驗這個 (用 `ITUNES_RETRY_MS` 縮短等待)。
   - **iTunes JP 給的「歌手名」要另外把關,不能沿用「含假名就收」** —— 它會把西洋歌手音譯成純片假名 (`Coldplay` → `コールドプレイ`、`Juice WRLD` → `ジュース・ワールド`),而片假名也算假名,舊版因此會把整批西洋歌改名寫進 `cache` 的鍵與排行榜。判準在 `acceptsItunesArtist()`,三條依序:(1) 原歌手名帶 CJK = 被翻譯過,結果一定是還原 (`魚韻` → `サカナクション`,曲風是「ロック」也照收);(2) 結果帶平假名或漢字 (`なとり`、`藤井 風`) —— **音譯永遠是純片假名**,帶平假名漢字就不可能是音譯;(3) 純片假名 + 原名純 ASCII 才看 `primaryGenreName`,`J-Pop`/`アニメ` 才收 (`レトロリロン` ✅ / `コールドプレイ` ❌)。
     - **曲風只能當正面訊號,反過來不成立**:實測 `サカナクション` 是「ロック」、`ずっと真夜中でいいのに。` 也是「ロック」、`LiSA` 是「アニメ」。
     - `primaryGenreName` 是 `カラオケ` 的整筆丟掉:羅馬字歌名很容易搜到翻唱版 (`Yorushika / Haru Dorobou` 的第一個 hit 是「歌っちゃ王」),那種結果歌名歌手都有假名,別的閘門攔不住。
     - 歌手不可信時**只丟掉歌手、歌名的還原照留**。**時長幫不上這個忙** —— `Coldplay / Yellow` 是對的歌、時長完全吻合,只是那份名字是音譯;時長證明的是「同一首歌」,不是「名字是原名」。
     - 這一切只在 `hasKana(title)` 早退**沒有**觸發時才跑,所以歌名有假名的 (`きらり`、`10月無口な君を忘れる`) 仍然不查歌手 —— `artist_aliases` 補的正是這個盲區,加上 iTunes 給不了的純偏好 (`Jay Chou` → `周杰倫`,iTunes 自己就登記羅馬字)。
     - 舊資料用 `scripts/restore_jp_titles.py` 一次性收斂 (預設 dry-run,`--apply` 才寫入並備份)。**它的採用條件刻意比 server.js 嚴**:線上判錯只是一時標錯,批次判錯是合併資料列、不可逆。實測 iTunes JP 會把西洋歌音譯成片假名 (`Juice WRLD` → `ジュース・ワールド`),「含假名」擋不住,所以要「時長 ±3 秒吻合」或「新歌名含**平假名**」兩條之一,其餘列進人工確認清單。
       - **人工確認清單不會自己消化掉,`--pick` 是它唯一的出口** (dry-run 印編號,`--apply --pick 3,7` 挑著套)。曾經以為「正常聽歌累積出真實時長之後再跑一次」就會過,實測 (2026-08-04) 是錯的:那批是**孤兒列** —— 現在播放早就直接還原成日文名,英文名那列不會再進 `listening_history`;少數有進過的 `duration` 也是 **180** (`writeListen` 拿不到時長時的寫死預設),而時長閘門本來就排除它。編號要對每一筆 review 都遞增 (含被挑走的),否則挑掉幾筆之後號碼會位移。
       - **`scripts/merge_aliases.py` (歌手別名收斂) 的 `merge()` 是同一個形狀,同樣的坑要一起看** —— 兩支刻意沒合併成共用模組 (一支改 artist+title、一支只改 artist),但改任一支的改名邏輯要看另一支。
       - **`merge_one` 的負快取 (空 `{}`) 不跟著改名,直接丟掉。** `utaten_hints`/`lyrics_translations`/`word_times` 都用 `{}` 當負快取,而它的語意是「用**舊名**查過了,那邊沒有」——改名的整個用意就是新名查得到 (utaten 只收日文歌名,英文名底下必然是 `{}`),搬過去等於讓那首歌永遠不再查,剛好抵銷這支腳本的目的。丟掉零損失,下次播到自然重查。
       - `scripts/` 底下**會印日文的腳本一律要在開頭 `sys.stdout.reconfigure(encoding='utf-8')`** —— cp950 的 console 印到長音符 `ー` 就 `UnicodeEncodeError` 整支炸掉 (同 `pytools.py` 那條坑)。
   - **`state.resolving` 是「歌名還沒定案」的旗標,前端必須等它變 false 才抓歌詞。** iTunes 日文原名還原 (`getResolvedMetadata`) 是非同步的,`handleMediaUpdate` 不能等,所以換歌後頭幾百毫秒 state 帶的是原始歌名、幾秒後才換成日文原名。前端是靠「title 變了」判斷換歌的,沒有這個旗標就會用兩個不同的鍵各抓一次歌詞 —— 第二次多半撞到來源限流拿到空的,把已經抓對的歌詞蓋成「找不到歌詞」,要重新載入才好。
   - `itunesCache` 的佔位項帶 `pending: true`,`getResolvedMetadata` **每一條 return 前都要覆寫掉它** (含假名早退、查到、例外三條)。漏掉任何一條,那首歌的 `resolving` 永遠是 true,歌詞就完全不會抓。回歸測試 `node tests/test_itunes_resolving.js`。
   - 前端 (`app.js`) 用 `lastLyricsKey` 判斷要不要抓,跟 `lastMediaTitle` 分開:換歌時 `lastMediaTitle` 會變兩次 (原名 → 還原後),歌詞只該抓最後定案的那次。
   - **自動抓到的歌詞只能走 `saveAutoLyric()` 寫進 `cache`**:條件寫在 SQL 裡,`[source:ManualEdit]` 絕不蓋掉 (搜尋要跑好幾秒,使用者可能剛好在這段期間存檔)。使用者給的歌詞 (套用備選、編輯器存檔、貼上) 一律經過 `markManual()` 標記,並解除「無歌詞」標記。
   - **第一次找歌詞的速度 (2026-12-23 實測)**:一般約 2 秒,全都沒有約 7 秒 (改之前 3 / 15 秒)。
     - `cn_music.fetch` 先問 QQ 時**第二家同時問**,採用順序不變;QQ 有就不等第二家 (`pytools` 印完結果直接 `os._exit`)。
     - 回傳的 `none` = 這次確定沒有的來源,`askCn` 換一家重問時跳過。連不上的不算 `none`。
     - 備援 `first_match` 一次問三種歌名寫法,照順序採用。來源說是純音樂 (`纯音乐`)、lrclib 也確定沒有時不跑備援;lrclib 沒問到就照跑。
     - `itunes_jp_name` **一定要核對**:有長度看 ±3 秒,沒有才看歌手。iTunes 查不到時照樣回一首熱門歌,以前會把 Eve 的歌詞存給不存在的歌。
     - Musixmatch 的搜尋對日文已經不準 (查 Lemon 米津玄師 回 Doja Cat),備援現在幾乎只剩 iTunes 原名那條有用。
     - QQ 短時間問太多會被限流 (回空結果),量速度或跑批次時,QQ 突然都沒有就是這個,不是程式壞了。
   - `searchBestLyric()` 同一首同時只跑一次 (首頁與島換歌時各打一次)。順序:中國三家 → lrclib (`/api/get`,沒中再 `/api/search`) → 只用歌名再試 → 備援。搜到一半換歌就停 (`source: 'cancelled'`);換歌後先等 0.6 秒才開始搜,連按下一首不會每首都搜。
   - **找不到時不廣播空歌詞**,並在記憶體記 10 分鐘不再搜 (`notFoundAt`;使用者按重新載入帶 `retry=1` 跳過)。lrclib 連不上又全空回 `error`,不算找過。標記為無歌詞的空廣播是另一回事,要留著。
   - 音樂 app 的歌名查詢前也要剝版本尾綴 (`searchTitleOf`:Remaster / Live / feat. / with / ver.),只影響搜尋字串,快取鍵不變。
3. A track is only written to `listening_history` after 30 seconds of accumulated actual playback (pause/resume-aware timer in `server.js`).

### 歌詞自動捲動 (三段規則)

判定在 `web-app/public/js/scroll-zone.js` 的 `scrollZoneAction()` (純函式,獨立成檔是為了測試不必起瀏覽器),
呼叫點只有 `app.js` 的 `applyAutoScroll()` (換行時)。畫面依活動行位置分三段:**中間帶 (中線 ±15% 高度,下限一行高) 置中**、
**上半/下半只換高亮不捲動** (行隨換句往下漂,漂進中間帶就恢復逐句置中)、**離開畫面才停手並跳出「恢復同步」按鈕**。
中間帶**刻意不對稱**:上緣 35%、下緣 90% (下半部只剩最後 10%) —— 上面是「往下漂進同步」的緩衝,下面是「已經偏低了」,不需要那麼長。
兩邊各保底容得下一行 (`中線 ∓ 一行高`),否則一次換句就可能整個跨過中間帶。

- **置中是黏著狀態 (`autoCenter`),不是每句重算幾何** —— 置中後下一句的中心必定往下偏一行 (行高 + 行距),
  帶譯文的高行會落在中間帶外,純幾何判定就變成「置中一次又往下漂,最後漂出畫面」。`nextScrollState()` 因此在
  `autoCenter` 為 true 時直接置中不看幾何,只有使用者自己捲才脫離,漂回中間帶才黏回去。
- **滾輪/觸控不再停掉同步** —— 手動捲動只掛 `scroll` listener 更新按鈕可見性 (`updateSyncPanel()`) 與解除 `autoCenter`,
  捲回畫面內按鈕自己消失。刻意不在 scroll 裡置中:使用者手指還在滑時把畫面搶走很難用。
  **scroll 事件必須配合「最近 1 秒內有手勢」(wheel/touch/pointerdown/keydown) 才算使用者捲動** —— scroll 事件本身分不出誰捲的,
  移動或縮放視窗、點別的元素造成的重排都會發 scroll,只看 scroll 就會在使用者什麼都沒做時脫離同步、歌詞一句句漂到下半部。
  自己的平滑捲動另外靠 `programmaticScrollUntil` (scrollend + 500ms 保底) 濾掉,不濾就等於置中完立刻自我解除。
  視窗 `resize` 時若還在同步模式就重新置中 (行會被重排推偏)。
- `adjacent` (新行號 = 舊行號 +1) 這個參數要**先於** offscreen 判斷:seek / 換歌 / 重畫的目標行常在畫面外,一律置中,
  否則點歌詞跳轉會變成「不捲過去還跳出按鈕」。
- `scrollLocked` 只剩一個硬鎖來源:編輯假名中 (`startRubyEdit`),由 `endRubyLock()` 解鎖,**不強制捲回正在唱的那句** (改的常常是別句)。
- 上/下一句快捷鍵走 `stepLyric()` = 跳過去唱 (seek);連按從 `lyricSeekFocusIndex` 接著算。沒有時間軸的歌詞只捲畫面。
- `renderLyrics()` 在 `autoCenter` 為 false 時留住 `scrollTop`,並當場把活動行接回來 —— 留給下一幀的話行號從 -1 跳過去,會被當成 seek 而置中。

### 設定選單與使用說明 (2026-12-22)

- **設定以 server 的 `settings.json` 為準,localStorage 只是副本** (快捷鍵、工具列顯示、對齊、字級、`tourSeen`、`lastVersion`)。
  localStorage 綁 origin,port 一變就空了。`header.ejs` 的 inline script 每次載入先用 SSR 的值蓋過去,server 沒有而本機有的補傳一次。
  新增這類鍵要加進那裡的 `LOCAL_KEYS`;**只輸出清單上的鍵,不要整份 settings 印進頁面**。「顯示」也要存 `'1'`,刪鍵的話 server 的 `'0'` 會蓋回來。
- 填畫面只有 `common.js` 的 `applySettings()`,載入與 `settings_updated` 廣播共用。正在操作的滑桿要跳過,不然會被自己上一筆的廣播拉回去。
  `saveSettingsToServer` 失敗會吐司並重抓設定把開關退回去。
- `writeSettings()` 先寫暫存檔再換名;壞掉的設定檔複製成 `settings.json.bad` 再從空的開始,不會無聲蓋掉。
- **主選單不可以加 `overflow`**:子選單是它的絕對定位子元素,會整個被裁掉。800×600 靠 `@media (max-height: 760px)` 縮列距,加一列就要重量。
  子選單位置由 `placeSection()` 擺,用 `offsetTop/offsetHeight` 量 (展開動畫有 scale,`getBoundingClientRect` 會偏小)。
- 從別的按鈕打開選單時,同一下 click 會冒泡到「點外面就關」,靠 `holdMenu()` 擋。
- **視窗 (`openModal`/`closeModal`/`confirmDialog`) 在 `common.js`,每頁共用**,`#confirm-modal` 在 `footer.ejs`。不要再用原生 `confirm()`。
- 清除歌詞快取保留 `[source:ManualEdit]` 那些 (與它們的注音、譯文、逐字),那是使用者的心血。還原的救援檔用 `VACUUM INTO`,只留最近 3 份;換檔失敗會放回原本的。
- 導覽 10 步全在首頁,不跨頁。按鍵在 window 捕獲階段攔下來 (`tourKeys`),不然 → 會去調歌詞時間;主導覽期間背後 inert,迷你導覽不行 (它要用選單)。
- `/api/island/toggle` 可帶 `open` 布林;沒帶才是切換。AI 的服務商與模型選了就存 (`saveAiChoice`,不測連線),Key 清空不等於清除,清除走另一顆鈕。
- 桌面版:`setWindowOpenHandler` 把外部連結開在系統瀏覽器;「打開資料夾」路徑寫死在主進程;開機自動啟動直接讀寫系統登入項目、只給安裝版。
- 回歸測試 `node tests/test_settings_safety.js`。

### 統計頁 (`/stats`,2026-12-22)

三個分頁 (總覽/回顧/排行榜) 是真的連結,狀態在 hash,`showTab()` 在面板之後立刻同步跑一次才不會先閃總覽。
- 資料由 `LOADERS` + `dirty` 管:收到 `history_updated` 或切回前景時全部標髒,只重抓看得到的那一頁。**回顧正在看時不重抓** (要掃整個歌詞庫)。
- 每個載入函式都有自己的序號,慢回應不可以蓋掉新的;背景更新失敗時留著舊畫面。查詢失敗要回 500,不要假裝是 0。
- **統計 SQL 的 GROUP BY 不要寫跟真實欄位同名的別名** —— SQLite 會認成欄位本身,沒有專輯資訊的歌因此全併成一列過。這種歌現在各自算一張「歌名 - Single」。
- 畫面顯示 `base_title`,連到探索頁要用 `link_title` (有歌詞的那個完整歌名),不然 `(feat. …)` 的歌會連到沒有歌詞的頁面。
- 趨勢、前後期比較、連續天數都由前端從熱力圖那份每日資料算,不另外開 API。
- 歌手佔比的分母是**全部播放**,所以一定有「其他」;只拿前五名互比會把 11% 畫成 24%。
- 這一頁記得的類別/期間存 localStorage `kanaric.stats`,刻意不進 settings.json (掉了無妨)。
- 歌手封面依序載入,沒查過的 server 端要排隊問 iTunes。

### 切換畫面的動畫 (2026-12-31)

- **側欄換頁**用瀏覽器內建的 `@view-transition { navigation: auto }`:側欄與播放列不動,其餘淡入淡出 0.2 秒。
  `view-transition-name` 只在換頁那一刻掛 (`html.vt`,header.ejs 的 `pageswap`/`pagereveal`),平常掛著會多出疊放層、蓋住設定選單。
  `<link rel="expect" href="#player-bar" blocking="render">` 不可以拿掉,不然第一幀還沒有播放列,它會閃一下。
- **頁內換畫面**用 `common.js` 的 `slideIn(el, dir)`:往裡面走從右邊進來,返回從左邊。探索頁由 `MutationObserver` 等內容真的畫出來才播;
  歌庫 ↔ 歌手頁時頭像從原位飛過去 (`takeOff`/`land`)。WAAPI 不吃 CSS 的減少動態規則,要自己判斷。
- 視窗被蓋住時瀏覽器會放棄換頁動畫 (`Page already revealed`),直接換頁,不是壞掉。

### 無障礙 (2026-12-22)

- **焦點框是全域的 `:focus-visible` 白框** (style.css)。新的 CSS 不要寫 `outline: none`,除非自己補一個看得見的樣子;程式移過去的容器 (`main`、`#ex-root`…) 例外。
- 次要文字用 `--text-dim` (`#8e8e8e`,剛好過 4.5:1),不要再調暗;綠底一律黑字。可按的東西至少 24×24。
- 共用函式在 `common.js` 檔首,不要各頁再寫:`setPressed` (class + `aria-pressed`)、`langAttr`/`setLang` (有假名才標 `lang="ja"`,全漢字的歌名分不出來就不標)、`smoothScroll` (系統設成減少動態就直接跳)、`paintPlayModes`。
- 選單、視窗、浮層開著時全域快捷鍵不作用 (app.js)。Esc 一次只關一層,焦點回到打開它的按鈕。
- 視窗太矮 (或放大顯示) 時 `fitMenu()` 用 `zoom` 把主選單縮進畫面 —— 它不能加 `overflow`。`placeSection()` 的位置因此要除以 zoom。
- 自畫的下拉 (`select-menu.js`) 自己處理鍵盤:↑↓/Home/End 移動、Enter/空白鍵套用、Esc 關掉。
- 換頁 (探索、音樂庫、猜歌結算) 後要把焦點移到新內容,不然會掉回整頁最前面。音樂庫卡片是 `div` + `.lib-link` (它的 `::after` 撐滿整張卡),不要包成一顆按鈕 —— 裡面還有播放鍵。
- 段落循環點選模式按 Enter = 選目前這句。
- 行動版:關起來的底部卡片要 `visibility: hidden`,開著時背後 `inert`,關掉後焦點回到那一句 (`backToLine`)。進度條疊著一支看不見的原生 range,手指仍走 `.hit` 自己的拖曳。編輯假名時歌詞行拿掉 `role="button"`。
- 靈動島的吸附動畫在系統減少動態時用 1ms,不能是 0 或跳過 (`done` 要照跑)。

### 首頁與播放列的幾條規則 (2026-12-22)

- **注音失敗也要逃逸** (`escapeLyrics`,server.js):python 掛掉時頂上的原始歌詞沒經過 `html.escape`,而客戶端是 innerHTML 畫的。
- `mediaAction` / `setPlayIcon` 只有 `lyrics-tools.js` 一份,每頁共用。按下去先換圖示,2.5 秒內擋掉還帶舊狀態的廣播;失敗就換回來並吐司。`/api/media-control` 與 `/api/seek` 帶 `wait: true` 才等 python 結果 (失敗 502;跳轉走 `lyrics-tools.js` 的 `postSeek`);猜歌也帶 (排隊送),島不帶,照舊立刻回。只抓得到「沒有播放器 / 指令丟例外」,播放器收下卻沒動作的分不出來。
- 島開關時主進程廣播 `island_state`,播放列按鈕與設定選單靠它同步。首頁也要接 `sync_offset_updated`,不然島調過的偏移會被下一次 ± 蓋掉。
- 偏移改動後重算位置要加回 `WEB_APP_LYRICS_ADVANCE`,同 `syncLoop`。
- `--lyrics-active` (當前句顏色) 與 `--lyrics-inactive` 一起由 `applyCoverColor` 設,依底色亮度分三段:≤80 白字、未唱的 .5;80~117 白字、未唱的 .7;>117 黑字、未唱的黑 .7。117 是白字與黑字對比打平的地方,每一段都有 3:1 (大字的下限,`test_mobile_color.js` 逐階掃過)。歌詞相關 CSS 不要再寫死 `#fff`,注音/譯文也不要再疊 `opacity`。
- 沒有歌曲長度就顯示 `--:--` 並停用滑桿,不猜。滑桿放開要靠 `pointerup` 晚一幀解除 `isScrubbing`:值沒變時沒有 `change`,先解除則會讀到舊值。
- 微調面板平常隱藏,滑進歌詞區、鍵盤焦點、或用快捷鍵調整 (`.flash`) 時才出現。
- 回歸測試 `node tests/test_scroll_zone.js`。

### 猜歌小遊戲 (`/game`,2026-12-22 重寫流程)

邊聽邊猜:題目就是**現在正在播的那首歌**,app 控播放、藏答案、判分。局面狀態全在前端 (`public/js/game.js`),
server 只補選項並記每題結果 (`game_history`) 與整局成績 (`game_scores`)。純函式獨立成檔,測試 require 得到:
`web-app/lib/game.js` (干擾選項、iTunes 曲目清洗、候選歌手)、`public/js/song-key.js` (歌名正規化、認歌手、認廣告、
挑 Spotify 搜尋結果,前後端共用)、`public/js/game-score.js` (計分)。

**流程是一台狀態機** (`S.phase`:wait 切歌中 / loading 抓選項、對位置 / ask / reveal)。
- 廣播與 100ms 的計時器都只推 `step()` 一個入口 (播放器當掉、斷線時沒有廣播,逾時要靠自己的鐘)。
- **每個 `await` 之後都要確認還是同一局、同一題** (`S !== g` / `g.answer !== mine` / `g.turn !== turn`)。
  漏掉的症狀是按了結束之後舊的那題自己活過來,碼表繼續跑、繼續送 seek。
- **播放器指令一律走 `queue` 排隊** (`wait: true`,5 秒逾時)。server 每個指令各開一個 python,不等前一個就不保證
  先後:剛切題就按結束,`pause` 會比 `next` 早到。佇列裡的函式要用 `sendNow`,呼叫 `control()` 會等到自己。
- 連線用每頁共用的 `onMediaMessage` / `sendMediaSocket`,不自己開。`<script>` 因此排在 footer 之後。

**選項與歌名比對**
- **題庫只有一種來源:指定一位歌手,必填** (`POST /api/game/artist`)。四個選項才不能靠「歌手不對」刷掉。
  選項不顯示歌手名:連動曲的歌手是聯名寫法,寫出來等於公布答案。
- 干擾選項的順序是 還沒考過的曲目 → 考過的 → 歌詞快取裡同歌手。**不夠就回 `not_enough` 結束,不拿別人的歌湊**。
- **比對一律用 `titleKey` (只看歌名)**,`songKey` 已刪:連動曲在曲目池的歌手收斂成正規名,播放器給的是聯名寫法,
  比歌手就會出現兩個一樣的選項而只有一個算對。`baseTitle` 不能剝過頭 —— `Defeat` 的 feat、開頭的【】、沒空白的連字號都要留。
- 正確選項顯示的是曲目清單裡的寫法 (`label`),不是播放器給的:`春泥棒 - Live` 混在三個乾淨的歌名裡一眼就認得。
- 干擾項也要排掉 iTunes 還原前的原名 (`original_title`)。

**iTunes (`/api/game/artist`)**:`country=JP` 與 `entity=song` 不能改 (artist entity 只給羅馬字)。
- 一次載入 2 次請求:search (選歌手 + 補連動曲 + 候選歌手) 與 lookup (曲目)。結果放 `gameArtistCache` 6 小時,失敗不放。
  頭像佇列 (`queuedItunes`) 會讓它先走,403/429 分開回 `quota`。
- `lookup` 只有本人掛主名的歌,連動曲靠 search 補:**只認 `artistName` 含這位歌手,不比 `trackName`** (翻唱的歌名常寫著原唱)。
  補的標 `extra: true`,只當干擾選項,不算進全曲目的分母。
- 上限 200 筆是 iTunes 的,`capped` 時畫面要說「可能不全」。`candidates` 是同一次搜尋裡的其他歌手 (「不是這位？」)。
- 最近三位存 localStorage `kanaric.game.artists` (不存曲目);玩法、起點、玩過沒存 `kanaric.game.prefs`。

**出題**
- **`resolving` 是 true 就等**,不然答案會在作答途中換掉。判斷「換歌了沒」用還原前的歌名 (`songId()`)。
- 開局與每次切歌,`S.songId` 記的是「現在正在播的那首」,不是上一題。
- 別人的歌跳過 (`isArtistSong`);廣告只等它播完 (`isAd`),廣告期間按不了下一首;`resolving` 同理。
- 考過的歌所有玩法都跳過。全曲目連續 25 首沒有新的就**問**「再找找看 / 結算」,不自己結束;其他玩法連續 8 首就清掉紀錄允許重複。
- `next` 送了 8 秒沒換:位置有歸零 = 清單只有一首、照出題;沒歸零 = 播放器沒理,重試 2 次後請使用者手動換。
  **不可以直接拿它出題** —— 開局前播放列就寫著它的歌名。
- 起點:換歌滿 0.4 秒才算 (第一刻的長度常是上一首的),隨機落在 10%~95%、至少留 20 秒尾巴。
  **位置就定位、確定在播才開始計時** (最多等 3 秒)。沒有時長 (瀏覽器來源) 不 seek。
- 快播完就跳回起點繞圈 (`keepQuestionPlaying`)。`loopGuard` 不可以省,不然每 100ms 送一次 seek。
- **作答中歌被換掉 = 這題不算** (不扣命、不斷連勝、考過的紀錄收回),直接拿現在這首重新出題。以前當成跳過會扣一條命。
- **自動補 `play` 只在我們剛送完 next/seek 的 6 秒內** (`resumeUntil`),補一次就關窗,廣告也算 —— 暫停時開局切到廣告,
  不補就永遠卡住。窗外是使用者自己按的:停碼表,給一顆「繼續播放」。
- **`shuffle` 是 toggle 不是 setter**,已經開著就不要送。是我們開的,結束時才關回去;中途使用者自己關了就不碰。
- 結束送 `pause`。除此之外遊戲不送 `pause`。

**Spotify 點播**:玩法是全曲目、已登入、來源是 Spotify 時 (`canPlayDirect`),直接 `play` 還沒考過的曲目,全曲目才真的跑得完。
- 會換掉使用者的播放佇列,開始畫面要寫。Spotify 沒有的歌記進 `notOnSpotify`,結算時標出來。
- 一首都還沒點成就失敗 (不是 Premium、沒有裝置) 才退回 `next`;點過之後佇列已經沒了,退回去只會播到推薦的別人的歌。
- `pickSpotifyTrack`:歌名要一樣,再加歌手或時長其一。羅馬字歌名才退而看「歌手 + 時長」。
- 沒登入時全曲目只能「記錄 + 跳過」,比對的又是 iTunes 清單而不是播放清單,100% 常常到不了,所以**沒考到的一定要列出來**。
  出過就算考過 (答錯也算)。

**計分** (`game-score.js`):答對 = 基本 1 + 速度 `5 × 2^(−t/10)` + 連勝 (第 2 題起每題 +1,上限 +5)。
**答錯 −1,跳過 0 (但連勝歸零、三條命扣一條),兩者不可以混為一談** —— 跳過也扣分的話使用者會亂按。
速度分是連續曲線,不要改回分段門檻。分數有小數,累加要 `round1`;有正負號的地方用 `fmtDelta`。總分可以是負的。
- 最佳成績 (`game_scores`,依 歌手 + 玩法 + 起點) 只收照規則打完的 10 題與三條命;中途按結束的不算。

**答案會從三個地方洩出去**:靈動島、播放列、歌詞。開局收起靈動島 (`syncIslandForGame`,是我們收的才開回來),
播放列連同側欄 `display:none` (`body.game-masked`,用 CSS —— 歌名每秒被寫回 DOM)。離開只有「結束」一條路。
- **「遊戲進行中」綁在 WebSocket 連線上** (`isGameActive()`),關頁就解除。旗標卡住 = 聆聽紀錄永久停寫。
  閘門只在 `global.logListen`。
- `CLEAR_TARGETS.game` = `game_history` + `game_scores`,不跟聆聽紀錄合併清。

**畫面**:三個畫面都不可以出現頁面捲軸 (800×600 以說明收起來為準),加東西前先騰空間。
- 輸入區與歌手卡互斥;說明是 `<details>`,玩過一局後預設收起;矮視窗另有一段 `max-height: 780px` 縮間距。
- 出題畫面靠 `#game-play` 的固定高度框住,戰績列表才會自己捲。**≤900px 也維持兩欄**,疊成一欄會蓋住左邊、「結束」被裁掉。
- 開始鈕不停用,缺東西就吐司說缺什麼。鍵盤:1~4 作答、空白鍵跳過/下一題;換題後焦點放在 `#game-options` 而不是第一個選項,
  不然空白鍵會變成選它。

**做過又移除、不要重新提案**:貼 Spotify/YouTube 播放清單連結、拿本局出現過的歌優先當干擾項、提示 (給一句歌詞)、選項顯示歌手名。

回歸測試:`node tests/test_game.js`、`node tests/test_history_toggle.js` 最後兩項 (遊戲中不寫入 + 關頁後恢復)。

### Spotify 帳號 (選填登入,2026-12)

播放列的歌名/歌手跳轉與搜尋浮層分兩層,**沒登入是預設、而且要一直能用**:
- **沒登入**:只走 `spotify:search:<查詢>` 連結 (主進程 `shell.openExternal`,URI 由主進程組,頁面只給查詢字串)。
  歌名搜「專輯名 + 歌手」、歌手搜第一位歌手;查詢用 `original_*` (Spotify 自己給的寫法,iTunes 還原後的日文名它不一定搜得到)。
  搜尋浮層打字按 Enter 也是開 Spotify 的搜尋頁。**來源不是 Spotify 又沒登入時,浮層按鈕整顆收起來**。
- **登入後**:浮層列出搜尋結果 (加入佇列 / 立即播放) 與「我的播放清單」(點了 `context_uri` 從頭播),
  歌名/歌手用 `/me/player/currently-playing` 的 URI 開到確切的專輯頁/歌手頁 (拿不到就退回搜尋),
  側欄多一個「音樂庫」頁。

實作:server 端 `web-app/lib/spotify.js` (`createSpotify().register(app)`),前端 `public/js/spotify.js`
(歌名跳轉也搬進這支了,`common.js` 不再有)。回歸測試 `node tests/test_spotify.js` (假 fetch,不打網路)。

- **讀的一律走唯讀代理 `GET /api/spotify/get?path=…`,回 Spotify 的原始 JSON**;整理成畫面用
  `public/js/spotify-map.js` (`SpotifyMap`,行動版直接打 Spotify 拿到同一種 JSON,所以整理邏輯只有一份)。
  **不要再為某個畫面加專用的 GET 路由** —— 那等於在 server 再寫一份欄位整理,兩份會漂。
  - 代理是**白名單** (`READ_PATHS`,ID 一律 22 碼 base62),路徑用 `new URL(path, 'https://x')` 解析後比
    `origin` —— `//evil.example/me` 這種會被解成別的 host,一定要擋。`/search` 的 `limit` 在這裡夾到 10。
  - 寫的 (佇列、播放) 各自一條 POST、各自驗 URI;`play` 收 `{ context, track }`,body 由 `SpotifyMap.playBody` 組
    (清單/專輯帶 `offset`,歌手不吃 offset)。
  - 錯誤回應帶 `status` (Spotify 原本的狀態碼):音樂庫要分得出「這張清單不在了 (404)」。
- **改 `SCOPE` = 舊登入全部要重連。** `spotify.json` 記著授權時的 scope,對不上 `status` 回
  `loggedIn:false, rescope:true`。**scope 只在授權碼交換時寫**,refresh 換發的 token 不寫 —— 寫了就會把舊權限的
  登入標成新的,音樂庫打下去全是 403。
- **音樂庫頁 (`/library`,`public/js/library.js`)**:最近播放 (8 格,`recentContexts` + 逐個查名字,查過的存
  localStorage 一天、404 也記)、我的播放清單、最近常聽的歌手 (`/me/top/artists?time_range=short_term`)、
  追蹤的歌手、收藏的專輯,外加搜尋與 hash 路由的詳細頁 (`#/album/ID`…)。側欄的連結**一律顯示**
  (沒登入時頁面是 `loginPrompt` 引導去連接 —— 只在登入後出現的話,沒登入的人根本不知道有這一頁)。它借用 `spotify.js` 暴露的
  `window.KanaricSpotify` (同一套錯誤訊息與登入狀態),所以 `library.ejs` 的 `<script>` 要排在 footer 之後。
  - **別人建的清單看不到曲目** (2026-03 起),詳細頁先用 `canListTracks` 判斷,不要畫一個永遠空白的列表。
  - 歌手頁沒有熱門曲目 (那支端點被拿掉了),只列專輯 (`limit=10`)。
  - **每一頁留著自己的 DOM 與捲動位置** (`pages`,最多 10 頁、10 分鐘過期),返回直接放回去不重抓。慢回應寫進自己那頁的 DOM。
    每一區各自失敗、各自「重試」。曲目一次 50 筆,「載入更多」跟著 `next` 走;本機檔、Podcast、已下架的列不出來,要寫出少了幾首。
  - 「已按讚的歌曲」(`#/liked`) 沒有 context 可以播,送 `uris` (最多 100 首)。免費帳號或沒有裝置時改在 Spotify 打開,不只吐錯誤。

- **token 存在 server 的 `DATA_DIR/spotify.json`,不像行動版存在頁面 localStorage。** 主視窗載的是
  `http://localhost:PORT`,而 Spotify 只收 `127.0.0.1` 的 loopback redirect URI —— 授權導回來的頁面跟主視窗是
  兩個 origin,頁面存的東西主視窗讀不到。所以 redirect URI 是 server 自己的 `/spotify/callback`,
  用 PKCE 交換 (沒有 client secret)。**`spotify.json` 不進備份**,理由同 `secrets.json`。
  - redirect URI 由 `req.socket.localPort` 組,port 不是 5720 時要另外註冊那條;設定小節直接把它秀出來讓人複製。
  - callback 是跨站頂層導覽 GET,同源守門本來就放行;CSRF 靠 `state` (一次性,10 分鐘過期)。
  - 授權頁開在**系統瀏覽器** (`spotify:auth` IPC,只認 `https://accounts.spotify.com/authorize?` 開頭),
    那邊多半已經登入 Spotify;完成後 server 廣播 `spotify_status`,頁面自己更新。
  - **只有 `invalid_grant` 才算登出,斷線/逾時/5xx 是 `offline`,登入留著。** 同時只換一次 token (`refreshing`):refresh token
    會輪替,並行換會互相作廢 (音樂庫一打開就是五個請求同時來)。等待途中登出的,換回來的 token 不可以再寫回去。
  - refresh 失敗 (400 invalid_grant = 使用者撤銷授權) 就當登出。登出只清 refresh token,Client ID 留著。
- **2026-03 起 Development Mode 的規則**:app 擁有者要 Premium、一個 Client ID 最多 5 位使用者 ——
  所以 Client ID 由使用者自己在 Dashboard 建 (同行動版)。`/search` 的 `limit` **上限 10** (再大會 400);
  播放清單物件的 `tracks` 改名 `items` (`count` 兩種都認);`GET /me` 拿不到 `product`,判斷不了是不是 Premium。
- 404 只有 `/me/player*` 才是 `no_device`,其餘是 `not_found`;讀取的 403 是 `forbidden`。429 帶 `retryAfter`,畫面寫得出幾秒後再試。
- 錯誤碼:`premium` 只認 `reason === 'PREMIUM_REQUIRED'` 或訊息含 premium —— **其他 403 不當成免費帳號**
  (同行動版 `control()` 那條教訓);`NO_ACTIVE_DEVICE`/404 → `no_device`;429 → `quota`。
- 送給 Spotify 或 `shell.openExternal` 的 URI 一律過 `URI_RE` (`spotify:(track|album|artist|playlist):<22 碼>`)。
- **沒有接進工具列的快捷鍵/隱藏設定** (`TOOLBAR_TOOLS`):那套的顯示狀態會跟「不是 Spotify 就收起來」打架。
- **收藏 (愛心,2026-12-08)**:播放列 `#spot-like`、行動版 `#like-btn`,登入 + 來源是 Spotify 才出現。
  **2026-02 起 `/me/tracks` 的 PUT/DELETE 被拿掉了**,統一走 `PUT|DELETE /me/library?uris=` (收 URI 不收 ID),
  查有沒有收藏是 `/me/library/contains?uris=` (已進 `READ_PATHS`)。桌面走 `POST /api/spotify/save { uri, on }`
  (只收 track URI)。scope 多了 `user-library-modify` —— 跟音樂庫那批一起加,使用者只重新連接一次。
  桌面靠 `currently-playing` 拿 URI,**時長對不上 (`SpotifyMap.sameTrack`) 就等一下再問**:媒體 API 換歌比 Web API 快一拍。
- **登入後歌名還原改問 Spotify,不問 iTunes** (`server.js` 的 `spotifyResolve`,判斷在 `SpotifyMap.pickNames`,
  桌面與行動版共用)。拿的是正在播的那首 track 本身,沒有「拿字串去搜、搜到翻唱/Live」這回事。2026-12-08 實測:
  - **Web API 的歌名從來不翻譯** (en/zh-TW/ja 都是 `春泥棒`);`Haru Dorobou` 是用戶端的顯示轉換,只出現在媒體 API。
  - **歌手名跟著 `Accept-Language` 走**:`ja` = サカナクション、`zh-TW` = 魚韻 (那個譯名就是從這裡來的)。
  - **`ja` 一樣會把西洋歌手音譯成片假名** (Coldplay → コールドプレイ)。閘門:ISRC 以 `JP` 開頭,
    或名字帶平假名/漢字 (音譯永遠是純片假名) 才收;否則用原字串。
  - 排在 `hasKana` 早退**之前**:`アイデンティティ / 魚韻` 這種歌名有假名、歌手被翻譯的,以前只能靠手動別名。
  - **例外:Spotify 目錄裡本來就只有羅馬字名的日文歌** (`Inuka catka de shinumade kenkashiyou!`,ISRC 是 JP,Web API 也回羅馬字)。歌名不含假名漢字、歌手含的時候,改問 iTunes JP (`itunesJpTitle`),**只收時長 ±3 秒吻合**的。舊版直接信 Spotify,快取鍵是羅馬字、歌詞抓成別首。
  - **也有 Web API 直接回中文譯名的** (2026-12-17:`Penthouse / 隔壁的青澀甜蜜戀愛`,原名 `隣の恋は青`,ISRC JP)—— 所以觸發條件是「歌名沒有**假名**」而不是「沒有漢字」。全漢字的原名 (`一難`) 照樣會問一次,靠 `sameName` 擋回來:**那裡的正規化要留漢字假名** (`\p{L}\p{N}`),只留 a-z0-9 的話全漢字歌名都正規化成空字串、每首都「同名」。譯名搜到的常是別人的中文歌 (`太甲AI / 隔壁的座位`),所以 hit、`sameName` 與 `lookup` 用的 artistId 都要**歌手對得上** (`sameName` 不比歌手的話,英文譯名 `Bouquet` = `花束のような人生を君に` 會撞到 Courtney Berry 的同名歌、被判成「原名就是 Bouquet」);搜不到就用歌手名再搜一次拿 artistId,再走 ±1 秒唯一那條。
  - 沒登入的 iTunes 那條同理擋一道 `stranger`:英文歌手名被換成「歌名歌手都沒有假名」的結果、時長又對不上,就是別人的中文歌,不改名 (條件 (2) 原本會因為歌手名帶漢字就收)。帶假名的 (`なとり`) 照舊不看時長。
  - 搜尋只給得出 Live 版時 (`Yuugure Zoi`:搜到的是 315 秒的 Live,錄音室版 `夕暮れ沿い` 246.27 秒搜不到) 再翻歌手的 iTunes 曲目 (`lookup`,一次請求):時長 **±1 秒** (±1.5 會把 244.8 秒的 `フィラメント` 收進來)、不帶原名沒有的版本尾綴 (同長度的 `ノーダウト (Live)` 靠這條排掉),**剛好一首**才收。**iTunes 有一首歌名等於 Spotify 原名的就整個不動** —— 沒有這道閘門的話,`Pretender` 會被換成同長度的 `ゼロのままでいられたら` (實測踩到)。比名字時兩邊都要剝版本尾綴,不然 `Subtitle - … LIVE at STADIUM 2025` 會變成 `115万キロのフィルム`。
  - iTunes 給的歌名多了原名沒有的版本尾綴 (`(LIVE)`) 就剝掉 (`dropAddedVersion`,兩條路都套):錄音室版常常搜不到,Live 版時長又剛好在 ±3 秒內。
  - **沒登入時連 `await` 都不能多** —— iTunes 那條要在同一個 tick 送出,`test_itunes_resolving` 的冷卻測試就是靠這個。
    拿不到 (逾時、還停在上一首、403) 一律退回 iTunes。
  - **「還停在上一首」光比時長擋不住** (`lastSpotifyId`,2026-12-17):`451` (210s) 接 `恋の前ならえ` (209.4s) 差不到 2 秒,新歌被改名成上一首、聆聽紀錄也記成上一首。會走到還原就代表媒體 API 換成了別首 (同一首有 `itunesCache` 擋著),所以 currently-playing 回的 id 跟上次還原的一樣 = 還沒換過來,等 1.5 秒再問 (最多 3 次),都一樣就退回 iTunes。
  - **多位歌手 (`artist_names`,2026-12-23)**:Windows 媒體 API 只給第一位。登入 Spotify 時其餘歌手放 `state.artist_names`,**只給播放列與靈動島顯示**;`artist` 仍是每張表的鍵,不可以改成完整寫法 (舊的歌詞、時間微調、手改假名會全部對不上)。播放列由 `paintArtist()` 自己比對前後值,因為它常比歌名晚到。
  - 行動版:`loadLyrics` 前用 `/tracks/{id}` 帶 `Accept-Language: ja` 問一次 (用 ID,不會有上一首的問題),
    結果送 `/api/lyrics`。快取命中就不問。
  - 副作用:以前 iTunes 沒還原成功、留著羅馬字歌手名的歌,登入後會換成日文名的新鍵,聆聽紀錄可能分成兩筆 ——
    用 `scripts/merge_aliases.py` 收斂。
- 猜歌的全曲目玩法登入後會直接點播 (`/me/player/play` 帶 `uris`),見「猜歌小遊戲」那節。

### 卡拉OK模式 — 已移除 (2026-11-30)

`/karaoke` 字幕機、MV 背景 (`yt_search.py`、`mv_choices`)、Chrome 擴充套件 (`browser-extension/`)、
YouTube 點歌協定、音高紀錄 (`karaoke_pitch_takes`)、native messaging 全部刪除:開發成果不到預期。
要翻實作看 git 歷史 (commit `b3eee17` 之前)。**逐字填色 (`public/js/karaoke.js`) 不屬於這次移除**,
它是歌詞區/靈動島/行動版共用的高亮方式,名字裡的 karaoke 是歷史遺留。
舊 DB 裡的 `mv_choices`/`karaoke_pitch_takes` 兩張表由 server.js 開機時 `DROP TABLE IF EXISTS` 清掉 (同一段還有 `romaji_hints` 與 `game_history.hints` 欄位)。

主視窗是 `frame: false`,右上角三顆視窗按鈕靠 **`preload-main.js`** 暴露的 `window.windowControls`
(IPC `window:minimize|maximize|close`,只收主視窗自己送的)。以前掛在卡拉OK的 preload 上,拆的時候要留著它。

### Furigana editing (web frontend)

The pen button in the player bar toggles **ruby edit mode** (`toggleRubyEditMode()` in `app.js`, which puts `ruby-edit-mode` on `<body>`). There is no modal — editing happens inline on the lyrics themselves:

- CSS suppresses the normal whole-line hover (the Spotify-style white + underline that means "click to seek") and instead highlights only the hovered `ruby.editable-ruby`.
- **Click** makes that ruby's `<rt>` `contentEditable` and selects it. Typing romaji converts to kana live (`romajiToHiragana()`). Enter or blur saves, Escape cancels. Auto-scroll is paused during editing (`scrollLocked = true`) so the line doesn't slide away mid-edit; `endRubyLock()` on exit. No client-side reload after saving — the server's `lyrics_updated` broadcast redraws it.
- **Double-click** resets the word to its automatic reading via `POST /api/furigana/reset`, which DELETEs the `word_corrections` row. This is not the same as saving an empty string — an empty correction means "this word has no furigana" and is a stored override.
- The edit unit is the whole morpheme (`ruby.dataset.orig`), not the single kanji clicked, matching the `word_corrections` primary key `(artist, title, word)`. But one morpheme can render as *several* rubies when okurigana splits it (噛み締め → 噛(か) + 締(し)), so each ruby also carries `data-hs`/`data-hlen`: the offset and length of the slice of the whole-word reading it owns. Clicking edits only that slice in place; on save `finishRubyEdit()` splices it back into `data-hira` before POSTing. Getting this wrong makes clicking one kanji visibly corrupt its neighbour's reading.
- Both save and reset call `invalidateFurigana()` then `rebroadcastLyrics()` server-side, which re-injects and pushes to every client (web + island) when the edited song is the one playing.
- The global hotkey handler must keep ignoring `isContentEditable` targets, or arrow keys typed into a ruby would fire the sync-offset hotkeys.

- 改到一半不能被別的事打斷 (2026-12-23):`lyrics_updated` 進來時正在編輯就先留著 (`heldLyricsUpdate`,重畫會讓輸入框失焦、把半截讀音存進去),結束編輯才套;換歌時要在 `lastMediaTitle` 換掉**之前**先 `finishRubyEdit(true)`,不然會存到新歌底下。存檔失敗要把畫面改回原本的讀音。

### 注音的速度與快取 (2026-12-23)

一支注音約 0.2 秒,幾乎全是 python 啟動,真正注音只要 0.02 秒。所以施力點是「少開幾支」與「少 import」:
- **`furiganaCache` 存的是 Promise**,首頁與島同時抓只開一支。**只有改假名 (`/api/furigana/correct`、`reset`) 與換歌詞 (`saveAutoLyric`) 才 `invalidateFurigana`,不要搬回 `rebroadcastLyrics`** —— 切翻譯、補到譯文時注音沒變。連改兩次時 `rebroadcastSeq` 擋掉晚回來的舊結果。
- 切歌詞內容的設定只存檔,畫面等 server 的廣播,前端不要再自己抓一次。
- `cn_music` / `utaten` 用 `import lazy_requests as requests`:requests 本身要載入 0.3 秒,而注音多半用不到網路。不要改回直接 import。它的 `get`/`post` 共用一個 Session,同一台主機第二次請求省下交握 (網易 0.9 → 0.6 秒)。
- 注音上限 30 秒 (`spawnPyJson`),逾時先給沒有注音的歌詞、不留快取。utaten 沒連上的那份 (`hintsFailed`) 只留 10 分鐘。
- 常駐 python 注音程序評估過,不做:剩下的 0.2 秒不值得多養一個進程。監控的 10Hz 輪詢只佔單核 0.9%,也不必改。
- 存假名的羅馬字轉換用 `romaji-input.js`,不經 python —— 以前 python 沒回東西會存成空字串,那是「這個詞不標假名」。

### Furigana accuracy: what has already been tried

Reading errors are **not** a tokenizer problem, and swapping dictionaries is a dead end. Measured against the user's hand-made `word_corrections` rows as ground truth:

| engine | hits |
|---|---|
| unidic-lite (current) | 28/48 |
| full unidic 3.1.0 (775 MB) | 28/48 — *identical on every single word* |
| ipadic | 26/48 |
| Sudachi (core, mode C) | 26/48 |

Don't re-run this. The errors that remain are mostly single-kanji on'yomi/kun'yomi coin-flips (談 はなし/だん, 角 かど/かく, 相 あい/そう) that no dictionary can settle without context. The two levers that *do* work are **better source data** (adding QQ's romaji track fixed 私, which fugashi and Kugou both got wrong) and, if ever needed, an **LLM pass for homograph disambiguation** — designed below, not yet implemented.

### 讀音表:從舊歌的人工注音學 (2026-12-23)

`reading_table.py` (709 條,隨程式附上,**由 `scripts/build_reading_table.py --write` 產生,不要手改**) 記著「字典會念錯、而歌詞裡通常怎麼念」。
給沒有 utaten 注音的歌用 (utaten 現在查不到新歌)。沒看過的歌實測 **94.6% → 96.0%**,改對 383 / 改錯 42;字典最大宗的錯是 何 (なん → なに)。
- 順序:分詞 → utaten 整行 → **讀音表** (這一行沒有 utaten 才用) → 數字/私/親族規則 → utaten 逐詞 → 使用者手改。有 utaten 或手改的詞,整個單位跳過。
- 鍵是「前文|單位|後文」,單位 = 中間沒有假名與空白的整串漢字詞,由細到粗查。拆成單詞學的話 何度 會變 なにど。
- **投票算「不同的前後文」不算幾首歌**:9 首歌都唱 いつの間に,不代表 ビルの間 也念 ま。最細那層 (前兩個詞) 才看幾首歌。
- 套用時只改真的不同的那個詞,拆不開才合併 (一|歩 → 一歩):合併會改掉 `word_corrections` 的鍵。
- 量的時候,只隔著空白的兩段漢字不能當答案 (中間沒有假名可以定位)。
- 歌手刻意的特殊念法 (静寂=しじま) 學不來,那只能靠人工注音或手改。
- **Windows 內建的 `JapanesePhoneticAnalyzer`** (免費、離線,一行 2ms) 也量過:單獨用改對 756 / 改錯 403,疊在讀音表上還能再多對一點,但改錯也多、要多一個 winrt 套件、沒裝日文的電腦能不能用還不知道。使用者決定先只做讀音表。

### utaten 的人工注音 (**現在唯一的**外部讀音提示,2026-08-04)

`utaten.py` — 爬 utaten.com 的 ふりがな 歌詞。它是**人標的**,而且伺服器端就渲染成
`<span class="ruby"><span class="rb">漢字</span><span class="rt">かな</span></span>`,不必跑 JS。

拿使用者手改的 `word_corrections` 當標準答案量過 (`scripts/measure_hints.py`;右欄是全庫 utaten 補全後重量的):

| 層 | 命中 (39 詞 / 25 首) | 補全後 (43 詞 / 28 首) | 拔掉羅馬字之後 (43 詞 / 28 首) |
|---|---|---|---|
| L0 只有 fugashi 字典 | 26/39 (67%) | 29/43 (67%) | 29/43 (67%) |
| ~~＋羅馬字 hint~~ (已移除) | **25/39 (64%)** ← 淨負 | 28/43 (65%) ← 仍淨負 | — |
| ＋utaten | **34/39 (87%)** | **38/43 (88%)** | **38/43 (88%)** |

**最右欄就是拔掉羅馬字層之後重跑的數字:一個詞都沒掉**(2026-08-05)。那層在這份樣本裡
本來就完全被 utaten 蓋掉,而它真正的傷害在**沒有 utaten 的那 13%** —— 用
`word_corrections` 當標準答案量不出來,因為那是「使用者看到錯了才手改」的詞,羅馬字層
修對的永遠不會變成一筆 correction,功勞與過失在這張表裡都是隱形的。要看它的真實表現得
拿 utaten 的逐詞注音當**獨立裁判**:161 首裡變對 95 / **變錯 193**,2:1 淨負,所以拔掉。

`--diff` 把同一份資料反過來讀:不是「管線命中幾個」而是「哪幾筆**手改與 utaten 不一致**」
(實跑 5/43,另列出「詞已不在現在的歌詞裡」的死資料)。**只讀不寫,也不要自動刪** ——
`我愛你` 的 `我 うお` 是華語音譯,手改才是對的那一方,沒有任何日文注音來源會有它。

`静寂=しじま`、`談=はなし`、`外=はず`、`逸=はぐ`、`退=ど` 這種字典全滅的特殊唸法它都對。

- **存兩份:`lines` 與 `words`,兩份都必要。**
  - `lines` = `{normalize_line(行): 整行假名}`,直接餵 `apply_hint()`,位置對齊
    (同一個字在不同句可能不同讀音)。
  - `words` = utaten 原生的逐詞讀音,**套用點在 `build_ruby_html` 的 `root_orig` 那一層**
    (不是 token 迴圈:utaten 的 `<rb>` 只有漢字核心 `静寂`,而 fugashi 的 token 常常連著送り仮名
    `覚束ぬ`,比 token 對不上;`root_orig` 正是削掉前後綴後的漢字核心,也就是 `word_corrections`
    的同一把鍵)。**這一層讓命中從 29/39 跳到 34/39** —— `apply_hint` 是按「fugashi 預測的讀音長度」
    去切整行 hint 的,兩邊長度差太多時 (せいじゃく 5 字 vs しじま 3 字) 它的守門會整個放棄,
    而那正是最需要修的那種詞。
  - `words` **只收整首歌讀音唯一的詞**:同一個漢字在不同句唸法不同時 (花人局 的 夜 = よ/よる)
    沒有前後文可判斷,硬套會把對的那句改錯,那種留給 `lines` 處理。
  - `_COMMON_READING` 仍然在 `words` 之上 (那四筆是使用者驗證過的,不該被爬蟲蓋掉);
    `word_corrections` 永遠最上層。
- **2026-12-18 起站方的搜尋對程式一律回 200 + 空白頁** (瀏覽器開得到結果,多半是在擋程式,不要去繞過)。
  空白頁與錯誤碼都丟例外、當成「沒問到」(`_check`),**不可以存成負快取** —— 之前連續 31 首新歌因此被永久判成沒有人工注音 (已清掉)。
  恢復之前,新歌只有字典注音;舊歌存過的不受影響。
- **搜尋只用歌名,歌手當排序訊號不當條件** —— utaten 用日文歌手名 (`SPITZ` 在那邊叫 `スピッツ`),
  把歌手塞進查詢字串會直接查不到。
- **搜不到時 utaten 回的是一頁推薦清單,裡面照樣有幾十個 `/lyric/` 連結** —— 所以**不能只看有沒有
  `/lyric/`**,要看有沒有 `<table class="searchResult">`。這條踩過,害覆蓋率量成 100%。
- **驗證順序:歌手＋歌名都對得上就採用;對不上才退回行重疊率 (`MIN_OVERLAP` 0.30)。**
  **不要把重疊率變成無條件的門檻** —— 它分不出「不同首歌」與「同一首但斷句不同」:實測
  `サカナクション / アイデンティティ` 只有 8%、`Vaundy / 花占い` 28%,兩首都是對的歌,
  只是 utaten 那份的斷句與標注範圍不同。修掉這條之後覆蓋率 67% → 77%。
  歌手名兩邊寫法常常不同 (`SPITZ` / `スピッツ`),所以歌手對不上時仍然需要重疊率當退路。
- 原名查不到才用 `clean_title()` 去噪重試一次,成功路徑零額外請求。剝三種:`feat.`、左括號之後、
  **破折號尾綴** (` - Live`、` - replica -`、` - ALBUM ver.`)。剝成原曲名是刻意的 —— Live/replica
  是同一份歌詞,注音本來就該一樣;剝過頭的代價只是多打一次搜尋,採用仍要過驗證。
  - **破折號兩邊都要有空白**:沒空白的連字號多半是歌名/團名本身 (`go!go!vanillas`、`n-buna`)。
  - **`_strip_artist_prefix` 一定要排在破折號尾綴前面** —— `ヨルシカ - 春泥棒`、
    `くるり - 琥珀色の街、上海蟹の朝` 是歌手名黏進歌名開頭,剝尾巴只會剩下歌手名。
    判準同 `cleanBrowserQuery` 的「開頭確實等於歌手」(正規化後互相包含),歌手欄可能是
    `ヨルシカ / n-buna / ヨルシカ` 這種複合寫法所以逐段比。**這條讓涵蓋率 85% → 87%。**
- 快取表 `utaten_hints`,形狀同 `lyrics_translations`,**空 `{}` 是負快取**(查過了,utaten 沒這首)。
  平常播到那首歌時順手抓一次;`scripts/backfill_utaten.py` 是一次性補全 (每首之間睡 1 秒,
  這是別人家的網站)。
- **`apply_hint` 不可以加「候選必須與原讀音等長」的門檻。** 那道閘門是 LLM 時代為了擋截斷加的,
  utaten 給的是完整假名,長度變化本身就是正解 (`夜 よる → よ`)。回歸測試 `test_furigana_hint.py`
  第 10 組釘住這條。
- 涵蓋率**全庫實測 87%**(2026-08-04 跑完 `backfill_utaten.py` + 兩輪歌名還原 + `clean_title`
  補剝破折號尾綴:426 首日文歌,有注音 370 / 落空 56)。找到的歌大約 7 成的行有注音。
  - **落空的兩大類都救不到**:(a) 約 20 首**官方歌名本來就是英文** (`水中スピカ / Oshiroi`、
    `muque / TIME`、`NOMELON NOLEMON / SUGAR` —— iTunes JP 自己也登記這個名字);(b) 約 38 首是
    **獨立樂團** (NOMELON NOLEMON 11、CLAN QUEEN 6、Lavt 3、harha 2…),他們連日文歌名的歌 utaten
    也沒收。後者是天花板,**換第二家救不到,而且沒有第二家**(見上一條)。
    **95% 不在射程內,不要再為此找來源;歌名還原這條也已經拉到底 (77% → 85%)。**
  - **utaten 的行重疊率是比時長更好用的歌名證據** —— `scripts/recover_jp_titles.py` 就是這條:
    抓歌手的 iTunes **JP** 曲目列,用「歌詞最後一個時間戳 vs 曲長」排序候選 (時間戳是曲長的下界),
    逐個打 utaten 算行重疊,`≥60%` 採用。對「這首歌沒進過聆聽紀錄」免疫,那正是
    `restore_jp_titles.py` 卡住 28 首的原因。實測對的 78~100%、錯的 0~14%,訊號分得很開。
    - **限制:它分不出原曲/Live版/翻唱** (歌詞一樣)。所以是補時長的不足不是取代 —— 時長證明
      「同一個錄音」,行重疊證明「同一首歌的內容」。腳本因此**只改歌名不改歌手**,候選全取自
      這位歌手自己的曲目列,翻唱從一開始就不在候選裡。
    - **不要排除「庫裡已經有的歌名」**:加過那條,剛好擋掉最該修的情況 (`go!go!vanillas` 的
      `HEIAN` 與 `平安` 兩列同時存在,正是要合併的分裂)。守門本來就是重疊率。
    - **先擋掉「iTunes JP 自己就登記這個英文歌名」的**:30 個目標裡 20 個是這種,
      不擋就是白打 5 次 utaten 再回報「對不上」,看起來像判斷失敗。請求數 94 → 36。
    - **`utaten.fetch_hints` 連不上回 `None`,`{}` 才是「真的沒這首」** —— `None` 不可以存成負快取。
      連打同一位歌手時會踩到 timeout,間隔要 2 秒 (backfill 的 1 秒不夠)。腳本冪等,漏判重跑就好。
  剩下的落空有一半是**歌名還沒還原成日文** (`Could I be yours?`、`HEIAN`) —— 那是
  ROADMAP 的人工確認清單,不是 utaten 的問題;其餘是 utaten 真的沒收 (獨立樂團、新歌)。
- **沒有第二個注音來源可用** (2026-08-04 探過)。uta-net、petitlyrics 的歌曲頁都沒有 ruby;
  kasi-time 網域已死、utamap 連不上;j-lyric / kashinavi 本來就沒有注音功能。
  **要提升覆蓋率,施力點是歌名還原,不是再找一家。**
- **羅馬字那層已於 2026-08-05 拔掉,量測見上面那張表。不要重新提案加回來。**
- 回歸測試 `venv\Scripts\python.exe tests/test_utaten.py` (不打網路);
  `python python/utaten.py` 是打真站的自我檢查,動到解析或搜尋時跑它。
  `tests/test_recover_titles.py` 釘住 `recover_jp_titles.py` 的候選挑選 (排序要取絕對值、
  不可以排除庫裡已有的歌名)。

### LLM 讀音校正 — 已移除 (2026-08-04)

**量過,淨零,拆掉。不要重新提案。** BYOK 的整套 (`llm_furigana.py`、`llm_hints` 表、
`/api/llm-key`、`/api/llm-furigana/run`、`/api/llm-models`、`secrets.json` + Electron safeStorage、
設定選單的「AI 讀音校正」小節、播放列的魔杖鈕、`apply_hint` 的 `mark` 參數與長度閘門) 全部刪除。

最後一次量測 (5 首歌 16 個詞):字典 9/16 → ＋羅馬字 10/16 → **＋LLM 10/16**。長度閘門確實把它從
淨負 (9/16) 拉回淨零,但也就是淨零。它實際動到的 15 個詞裡約 6 對 8 錯,而且錯的都是它應該要贏的
地方:`無難 ぶなん→ぶかん` (fugashi 本來是對的)、`局 もたせ→きょく` (歌名 `花人局` 就在 prompt
第一行)、`鍵 かぎ→くぎ`。**全曲上下文沒有幫上忙** —— prompt 本來就送整首歌 + 歌名 + 歌手。

順帶消失的是全 app 最敏感的表面:不再有 API key 要保管,`spawnPy` 也不再往環境變數塞任何祕密。
(2026-12 探索頁又帶回一把 BYOK key —— AI 服務的 key,綁定儲存時的網址、不經 `spawnPy`,見「探索頁 / AI 分析」那節。)

### 歌詞編輯器 (`/editor`,2026-12-22 重寫)

`views/editor.ejs` 只剩 HTML 與 CSS;狀態與畫面在 `public/js/editor.js`,LRC ↔ 列、時間計算、檔案編碼判斷在
`public/js/editor-lrc.js` (純函式,測試 require 得到)。`editor.js` 排在 footer 之後載入 (要 `onMediaMessage`)。

- **狀態只有一份 `doc`,每次改動都 `commit()` 進 `hist`**。復原、「未儲存」、草稿都由它推出來,不要另外記旗標。
- **貼上、開檔、套用備選都只放進編輯區,按「儲存」才寫 DB** —— 跟首頁的備選歌詞 (點了就寫) 不同。
  外來的歌詞先過 `/api/lyrics/prepare` (轉繁體 + 標製作人員,不寫入)。
  **存檔的 `/api/lyrics/update` 不可以重標**,不然使用者取消的勾會被打回去。
- **沒存的修改靠 localStorage 草稿,不用 `beforeunload`** (Electron 不會跳對話框,只會讓視窗關不掉)。
  換歌時要先 `flushDraft()` 再換 `song`:只清計時器的話,剛丟掉的草稿下次又冒出來。
- 列的 `time` 是使用者看到的字串,`''` = 沒有時間軸。整首都沒時間就照純文字存 (不要補 `[00:00.00]`);
  打錯的不給存;只有一部分沒時間時先問過。存檔前依時間排序。
- **打點、試聽的時間要扣/加這首的 `sync_offset`** (歌詞時間 = 播放位置 − 偏移),**不加 `WEB_APP_LYRICS_ADVANCE`**。
  只有正在播的就是正在編的那首才能用。
- 視窗共用 `common.js` 的 `openModal`/`closeModal` (Esc、點遮罩、焦點、背後 inert),載入時搬到 `<body>` 底下 —— 留在
  `.app-container` 裡會連自己一起 inert。貼上框有字時點遮罩不關。
- 點浮層外面關閉的判斷用 `composedPath()` 不用 `e.target.closest()`:按鈕圖示在 click 途中會被換成轉圈。
- 對照區 (`lyric_diff.py`) **比文字,讀音只用來標示「寫法不同」**。以前只比讀音,查不到讀音的漢字會被濾掉而變成「完全一致」。
- `/api/songs` 連「無歌詞」的歌一起回 (`noLyrics` 旗標),最近存的在前;`POST /api/aliases` 會攤平成最終名並擋繞圈
  (`canonicalArtist` 只查一層)。
- **一行多個時間戳 (`[00:10][00:50]副歌`) 要抓全部**:`(\[…\])+` 只留最後一次重複,`title-lines.js` 與
  `furigana_inject.py` 都曾因此把副歌的第一次弄丟 (在寫入時就丟了,救不回來,只能重抓)。編輯器會展開成一列一個時間。

### Credit / title lines

Lines like `作詞：米津玄師` and copyright boilerplate are prefixed with `#TITLE#` so clients can style or skip them. `autoMarkTitleLines()` in **`web-app/lib/title-lines.js`** is the **only** implementation — a duplicate Python copy in `utils.py` was deleted; don't reintroduce one. (It lived inline in `server.js` until it got its own file, for the same reason as `s2t.js`: so the test can require it without starting a server.)

三條規則,順序無所謂但職責不同:

- **`isCreditLabel()` — 標籤式 (`作詞 : 某某`)。判斷的是冒號前那一段,`{1,40}` 字,不是整行長度。** 這是最容易寫錯的地方:製作人員多的時候值會很長 (實測有 109 字的 `编曲 : A/B/…/T`),舊版用 `text.length < 40` 當守門,那批全部漏標。**真正在把關的是「標籤裡有沒有關鍵字」**,日文歌詞裡的真冒號 (`Q:本日の出来栄えは…`、`目が開いてく4:30 A.M.`、`Give me "5:00上がり"`、`16:9の端を…`) 全部是敗在沒有關鍵字,不是敗在長度。
  - **上限曾經是 8 字,那是照中文標籤 (`作詞`/`編曲`) 配的,英文職位名是多字詞組,整批被擋掉** (2026-08-09):`Rec & Mix Engineer：` (18)、`Mastering Engineer：` (18)、`Sound Direction：` (15)、`Lyrics，Composition，Arrangement：` (34) —— `ずっと真夜中でいいのに。/ 消えてしまいそうです` 一首就漏了 5 行。放寬到 40 後全庫 465 首**多標 9 行、全部是真的製作人員列、零誤判**。
  - 同一批補上的關鍵字:`trumpet`/`trombone`/`sax`/`violin`/`cello`/`flute`/`horn`/`percussion`/`direction`/`manipulator`。**是子字串比對,所以 `mixing`/`recording`/`mastering` 不必列** (`mix`/`record`/`master` 已涵蓋)。
- **`isCreditPlain()` — 無冒號式 (`Vocal 初音ミク`)**,這條才需要 `length < 40`,而且**只在標頭區塊內 (`headerIntact`) 才算數**。`music`/`bass`/`lyric`/`drum` 這些關鍵字在英文歌詞正文裡到處都是,不設限就會把唱出來的句子藏成製作人員列 —— 全庫實測誤殺 11 行 (`Greatest music saves the day`、`君へのlyric 隠したlipstick`、`Turn it bass turn it beats`)。標籤式與版權聲明不受這個限制:收在**歌尾**的製作人員列 (實測 TEST/FAST、Kroi/Hyper) 一律是有冒號的那種寫法。
- **`isCopyrightClaim()`** — 版權聲明獨立計分 (命中 ≥3 個「未經/許可/授權/不得…」),因為那種行又長又沒冒號,兩條規則都接不住。
- **`isSongNameLine()` — 歌名行 (整行就是歌名)。判準是「前面每一行都已經是製作人員列」,不是行號、也不是時間戳。** 兩個都實測過都錯:ヨルシカ「あぶく」第 4 行 (t=23.6s) 是唱出來的歌名,前面三行是真歌詞;反過來 muque「TIME」的歌名行在 t=11.6s,但前後都是製作人員列,是真標頭。還要求前面**至少有一行**製作人員列 —— 第 1 行就是歌名時無從判斷是標頭還是開口唱歌名 (WurtS「分かってないよ」第 1、2 行都是歌名),寧可漏標。這條規則需要歌名,所以 `autoMarkTitleLines(lrcText, songTitle)` 有第二個參數,**五個呼叫點都要傳**;沒傳就整條跳過。比對前 `normalizeName` 會把 `「」『』《》""` 剝掉 —— 網易/QQ 的標頭常寫成 `「夜の踊り子」`,不剝就永遠對不上 (全庫漏標 2 首)。剝了也不會誤傷唱出來的引號句,「前面每一行都是製作人員列」那道閘門還壓著。
  - **歌名的版本尾綴兩邊寫法常常不同**:播放器給破折號 (`クズリ念 - Live in Studio_温蔵庫`)、QQ 的標頭給括號 (`クズリ念 (Live in Studio_温蔵庫) - 歌手`),只認一種就整行漏標。`titleVariants()` 因此把「原樣 / 剝括號 / 剝破折號尾綴 / 兩個都剝」四種都拿去比;破折號一樣要**兩邊有空白**,不然會剝爛 `n-buna`、`go!go!vanillas`。
  - **「歌名真的被唱出來」不是理論問題,全庫 53 首有這種行** (`Stand By You` 16 次、`ロックな君とはお別れだ` 8 次),而現行閘門一首都沒誤判 —— 因為那些行前面一定有真歌詞。**任何放寬 (改用行號、時間戳、或允許重複出現) 都會直接踩到這 53 首。**

`CREDIT_KEYWORDS` 與 `LABEL_ONLY_KEYWORDS` **刻意分成兩張表**:單字的 `詞`/`曲`/`鼓`/`唱` 只能在標籤位置比對 (中文歌常見 `词：周杰伦`),放進 `isCreditPlain` 會把「この曲が終わる前に」這種正文整批誤殺。回歸測試 `node tests/test_title_lines.js`,案例全部取自真實快取。

**規則改好之後,舊快取要用 `node scripts/remark_title_lines.js` 補標** (預設 dry-run,`--apply` 才寫入並自動備份)。`autoMarkTitleLines` 只在**寫入時**跑,改進規則不會回頭重標,症狀是畫面上出現一行超長的「歌詞」、實際是一整排編曲名單 (實測最長 109 字)。**它的守門是「重標結果只准多出 `#TITLE#` 前綴」** (外加時間戳後的空白被吃掉,那是 `autoMarkTitleLines` 本來就會做的),其餘任何差異一律跳過那一列 —— 寧可漏標也不要讓一支批次腳本動到歌詞本身。

`config.py` holds the DB path for standalone Python use; `settings.json` (repo root) holds UI settings served via `/api/settings`.

## 探索頁 / AI 分析 (作業分支 hw/explore-ai)

- 檔案:`wiki_info.py` (ja.wikipedia 歌曲/歌手背景,`pytools.py wiki`)、`web-app/lib/explore.js` (路由)、`analysis.js` (歌詞切行與 AI 輸出驗證)、`ai.js` (Gemini 原生 + OpenAI 相容兩種格式)、`secrets.js` (key 保管)、`public/js/explore.js` + `explore-render.js`、`public/js/review.js` (統計頁的 AI 聆聽回顧)、`views/explore.ejs`。
- **BYOK key 存 `DATA_DIR/secrets.json` (Electron safeStorage 加密),不進備份。四家服務商網址寫死在 `ai.js` 的 `PROVIDERS`,只有 `custom` 可填;key 依「有效 Base URL」分開存 (`keys` map),只會送到存它時的那個網址 —— 換服務商不影響別家的 key,改 custom 網址就丟掉舊網址的 key;只改檔案裡的 baseUrl/provider 帶不走 key (能直接搬 keys[] 條目的人本來就握有這台機器)。** 理由:舊的 `llm_base_url` 可被跨站 POST 改成攻擊者位址,key 就送出去了 (見「LLM 讀音校正 — 已移除」)。`GET` 只回 `keysSet` (哪些 id 有 key),永不回 key 本身;`/api/ai-models?provider=` 的參數只是 id 查表、不是網址;每個 fetch 都 `redirect:'error'`。舊的 `gemini_api_key(_enc)` 與過渡期的 `key/keyUrl` 形狀會自動遷移。
- **反目標**:(1) AI 不准編造背景事實 —— 背景只來自 Wikipedia,AI 只做歌詞逐句/段落解析與回顧文字;(2) AI 翻譯絕不進 `cache` 或 `lyrics_translations`,只存 `song_analysis`。
- **AI 也會摘要爬到的 Wikipedia 文字,而且只摘要那段文字** (`explore.js` 的 `summaryPrompt`,寫回 `song_info`/`artist_info` 的 `summary`)。prompt 明令「只能根據提供的文字,沒有就回空字串」;爬到的原文是空的就根本不呼叫。摘要是在 `analyze()` 裡順便做的,它走 `info()` 取資料 —— DB 還沒有就當場爬 (與同時進行的爬蟲共用 `once()`),不可以改回直接 SELECT,不然「先按分析、背景還沒爬完」那次永遠沒有摘要。
- 聆聽回顧在該期間 0 次播放時直接回空字串,不打 AI 也不寫 `listening_reviews`。
- **聆聽回顧的三塊 (2026-12-16) 都不靠 `song_analysis`**:那張表覆蓋率很低 (實測今年 453 首只分析 4 首,情緒 98% 是「未分析」),靠它的東西 demo 時是空的。
  - **本期的字** (`periodWords`):本期播過的歌詞依播放加權、跟整個 `cache` 比,至少 3 首歌才算。漢字串**後面要接助詞/標點/行尾才算詞** (`nounishTerms`) —— 不擋的話全是動詞字幹 (叫/慣/似合),外加 `FUNCTION_KANJI` 擋形式名詞 (程/様/事)。中文歌連分母都不算。不分詞的近似,要更準得接 fugashi。
  - **執念曲** (`obsessions`):同一天聽 ≥3 次,每首只留最多的那天。
  - **拼貼詩**:最常聽的 5 首歌的句子編號給 AI,**AI 只回編號、原句由程式填回** (`validatePoem`),它改不了也編不出句子;不到 4 句整塊不顯示。
  - prompt 明令**不准揣測使用者的心情或生活** —— 實測第一版寫出「你當時正被創作焦慮攫取」。未分析過半就叫它不要談情緒。回顧文字走 `prose()` (日文字形轉中文,「」《》內不動)。
  - **聆聽人格** (`listeningPersona`,借 Wrapped 的 Sound Status):四個指標各有門檻 (每首平均次數 2.5、前兩位歌手 50%、新歌手 30%、深夜 50%),過門檻的取「值 ÷ 門檻」最大的,都沒過 = 雜食型。**全由規則算,AI 只拿結果寫文字。** 這段期間之前沒有任何聆聽紀錄時,探險型不判 (`hasEarlier`) —— 不然每位歌手都算「新的」,實測今年 = 100%。
  - **聆聽時鐘** (`listeningClock`,借 stats.fm 的 listening clock):星期 (週一 = 0) × 24 小時,沿用熱力圖的 `.hm-box` 色階。`peak.label` 是給 AI 的人話 —— 只給 `day` 索引時它讀錯 (day=1 寫成週一);`grid` 不送進 prompt。
  - **收據** (借 Wrapped 的 Receipts):故事卡右上角的 i 點開「怎麼算的」,列規則與實際數字,由 stats 組出來,不經 AI。
  - **歌手名由程式修** (`fixNames`):flash-lite 連兩次把 `Chevon` 寫成 `Chevorn`/`Cheveon`,prompt 叫它照抄沒用。只修單一英文單字的名字 (開頭相同、差 ≤ 長度/4 個字母)。
  - **回顧 = 播放入口 + 全螢幕故事卡**:「回顧」分頁只有期間與「播放回顧」(`review.js`),內容全在故事卡 (`public/js/review-story.js`,最多 12 張,條件不到就整張跳過,`storyCards` 是純函式)。少於 10 次或 5 首歌不給播放。**入口頁不可以露出任何結果 (使用者 2026-12-31),看過了也一樣,每次都要重播** —— 類型、名次、封面、AI 文字、用封面取的顏色都算破梗;總表做過又拿掉了,不要加回來。「你是 XX 型」獨立一張,放在數字都看完之後。設計與參考來源在 `docs/superpowers/specs/2026-12-23-review-stories-design.md` (本機檔案)。
    - 明細 (前 20 名、每月、第一首、新歌手、一句歌詞) 由 `review-stats.js` 算,放在 `detail`,**不可以併進 `stats`** —— `stats` 會整份送給 AI。
    - **跟上一期比**:這期還沒過完只取前一期同樣的天數;「三個月」往前三期 (offset 一次只動一個月,拿下一期會重疊兩個月);前一期開頭時還沒開始記錄就不比。同次數同名次。
    - 顏色 (`--h/--s/--l`) 取自這期第一名歌曲的封面,`accentFor` 保證黑底上 4.5:1 以上。漸層只待在邊緣 (遮罩固定,換卡只移動光團),字壓在平的深色上。
    - 播放器用共用的 `openModal`;按鍵在 window 捕獲階段攔。封面一次只問一張,畫面上要的插隊。
    - 統計一律現算,存著的 AI 文字可能跟現在的數字不同,所以「怎麼算的」寫出撰寫日期。
    - **故事卡裡不可以出現捲動** (使用者明確不要):AI 文字由 `sentences()` 斷成短句、`aiPages()` 分頁 (一頁最多 3 句,詩 4 句),「看完整」分兩欄,太多就列前 16 筆並寫出還有幾筆。加內容要在 800×600 重量一次。斷句要傳歌手名,`ずっと真夜中でいいのに。` 的句號不是句尾。
  - **統計每次開都由程式現算,不需要 AI 也看得到** (2026-12-22):`GET /api/review?period&offset` 回 `{ review, stats, detail, label, hasPrev, later }`,**不呼叫 AI、不寫表**;只有按「請 AI 寫回顧」才打 AI。所以存下來的文字可能比統計舊,畫面寫「之後又聽了 N 次」。`offset` 是往前幾期,各期各存一份。
  - AI 回空文字當失敗,不可以蓋掉原本那份。彙整以 base title 合併版本,但 `title` 留最常播的完整寫法 (查歌詞與連結要用)。
- **有中文版 Wikipedia 就一起抓** (`wiki_info.fetch_zh`:日文頁的跨語言連結 → `/zh-tw/` 讓 Wikipedia 自己轉繁體),存成 `data.zh = {text,url}` 或 `null`。基本資料 (infobox) 仍取日文版。**兩版落差很大而且方向不固定** (Lemon 日文 1357 / 中文 357 字;ヨルシカ 日文 287 / 中文 1584),所以前端先給中文、可切日文版 (**不加「原文」「哪一版比較多」這類標籤,使用者只要看到資訊**);AI 摘要則兩版一起給 (矛盾以日文版為準)。改版前的快取沒有 `zh` 鍵,`cachedWiki` 會補抓一次,失敗先用舊的。zh 頁有兩個 `mw-parser-output` (第一個是空殼) 而且「目次」是 h2,`_sections` 取最長那個並跳過目次。
- **Wikipedia 負快取規則:只有「真的查無此頁」才寫 `{}`;4xx/5xx/逾時回 `None`,一律不快取** (否則一次限流就把整首歌永久判成沒背景)。
- **歌手介紹的章節標題每個條目都不同** (来歴/概要/略歴/経歴…),`parse_artist` 要認得一整組;只認来歴時 Chevon 只抓到 84 字 (實際 1474)。抓的範圍改了要把 `ARTIST_V` (wiki_info.py) 與 `WIKI_ARTIST_V` (explore.js) 一起加一,舊快取才會重抓。歌手介紹存成 `data.intro` (`sections` 固定四種標題 + `timeline` 年表,`validateIntro` 丟掉原文沒有的年份與整句日文);還沒有的歌手頁自己打一次 `/api/explore/artist-intro`,做好之前先顯示舊的 `summary`。
- Wikipedia 的空結果 30 天後重查 (新歌的條目常常晚幾週才有)。
- **AI 的錯誤要講得出原因**:`AiError(code, message)` 可以帶自己的說明,路由一律回 `e.message`。`quota` 分「今天用完」「太密集,幾秒後再試」「餘額不足」(402),
  `bad_model` = 模型不存在。沒設定好的那幾種 (`needsSetup`) 前端直接打開設定小節,不要只吐一句錯誤。設定改好時 `common.js` 發 `ai-config` 事件,探索頁當場換掉按鈕。
- **歌詞解析成功就先寫 DB,背景摘要在那之後才做**:摘要撞到額度時,已經花掉的那次解析不可以跟著丟掉。
- **離開頁面分析照跑**:`/api/explore/song` 回 `analyzingMs`,頁面用 `join: true` 接上進度,不會再花一次額度 (沒在跑就回 `{done:true}`)。離開後才失敗的用吐司說。
- `readingsPending` 照實說現在在做什麼:`queue` 排隊、`search` 搜尋、`read` 整理找到的文章 (含重整舊版那份,那次不搜尋)、`retry` 服務太忙等重試、`false`。不要合併成一句「正在搜尋」—— 沒在搜的時候也那樣寫,使用者一眼看得出是假的。
- 解不開的 key (換電腦、重灌) 密文留著 (`broken`),畫面請人重新貼;只有使用者自己清除才刪。
- 沒有時間軸的歌詞也能分析 (`ms: null`),只是不跟播放。歌曲頁剛好是正在播的那首時也會跟著捲 (`.follow`)。捲動規則與「恢復同步」按鈕跟歌詞頁共用 `scroll-zone.js` (`v.auto` = 歌詞頁的 `autoCenter`),點情緒曲線跳去別段也算捲開。
- 正在播放頁收到 `lyrics_updated` 會重抓,**內容真的不同才重畫** (`redraw`,留住捲動與選取)。快取沒歌詞時背景只找一次,不可以找不到就再找。
- 中文翻譯開關只切 `.no-trans`,不重畫整頁。
- **探索頁查歌詞只讀快取** (`getLyricsStateless` 的 `cacheOnly`):外部搜尋 30 幾秒,而且「找不到」不會被記住,沒歌詞的歌每次打開都卡那麼久。正在播的歌快取沒有時,前端背景打 `/api/lyrics/fetch` (歌詞頁同一條,會寫快取),抓到再重畫。
- **歌庫列的是 `cache` 裡有歌詞的歌手,不是分析過的** (新安裝/沒 key 的人才不會看到一整頁空白);播放次數用 `base_title` 同一條運算式 (`BASE_TITLE_SQL`),跟統計頁、排行榜對得起來。
- 歌手頁「全部分析」是**依序**一首一首打 (並行會撞每分鐘限額),`quota`/`busy`/`unreachable` 與沒設定好的那幾種整批停,其他錯誤跳過那首。**停止要打 `POST /api/explore/analyze/stop`** (`stopBatch`):只停前端迴圈的話,跑到一半的那首與背景搜尋還會繼續。它只中斷帶 `batch: true` 的,`signal` 一路傳到 `ai.js` 的 fetch 與重試等待,回 `stopped`、不存半份。開始前先問過 (首數 × 最多 6 次請求),同時只准一首在跑。頭像走 `/api/explore/artist-image` (iTunes 專輯封面,同猜歌;歌手名要對得上才收),結果存 `artist_images` 表 (查不到也存空字串,失敗不存),每位歌手只查一次。歌庫格子依序要 (不並行),**真的要打 iTunes 的請求在 server 端排隊、間隔 3.5 秒** (`queuedItunes`) —— 上百位歌手一次打會撞 iTunes 約 20 次/分鐘的節流。第一次開歌庫要幾分鐘才補齊,之後全部命中 DB。
- **合作曲 (`song_artists` 表,2026-12-23)**:播放時由 `rememberArtists` 記下全部歌手。歌詞、分析、播放紀錄都只有主歌手那一份,歌庫與歌手頁靠 `guestSongs()` 把同一首列到每位歌手底下,列上帶 `artist` = 主歌手 (連結與分析要用它)。舊歌要再播一次才有名單。
- 「整首分析」不列「第 N 句」(使用者:很分心)。根據的句子由 `R.linked` 掛在說明文字本身,點了跳過去。
- 全部分析時,分析好的歌由 `moveUp` 當場搬到「已分析的歌」,不等整批結束。歌曲列不顯示播放次數,只用來排序 (`data-p`)。已分析與未分析各自從 1 編號,跟著目前的排序與篩選。
- 日文字串要標 `lang="ja"` (`jaAttr`):整頁是 zh-TW,不標的話中文字型缺的字 (楽、収) 會換字型,同一段話粗細不一。沒有 AI 摘要時的 Wikipedia 原文可展開全文。
- 網路解讀的搜尋 prompt **日文關鍵字排前面** (考察/意味/インタビュー):日文歌的解讀幾乎都是日文寫的。
- 舊的 YouTube 標題分裂 (`ヨルシカ / n-buna | ヨルシカ - 春泥棒`) 用 `scripts/merge_browser_titles.py` 收斂 (dry-run,`--apply` 備份後寫入)。**只收看得出是影片標題的** (歌手前綴、`／歌手`、【MV】這類) —— `cleanBrowserQuery` 會剝 `(feat.)`/`(Live)`,那對 Spotify 的歌名是真的版本資訊,而資料庫分不出一列來自哪個 app。
- `CLEAR_TARGETS.analysis` = `song_analysis`/`song_info`/`artist_info`/`listening_reviews`/`song_readings`,皆可重建。
- **歌詞解析 prompt 帶讀音、跨曲母題,並剪掉事實宣稱** (`analysis.js`):
  - 歌詞以 `漢字(かな)` 送出 (`rubyReading`,只認 `editable-ruby`),要 AI 解釋讀音與一般讀法不同的當て字 —— 讀音來自 utaten 的人工注音,是這個 app 獨有的資料。
  - `artistMotifs`:這位歌手在 `cache` 裡的其他歌,挑出「在他的歌裡比在整個庫裡常見兩倍以上」的漢字串。不比整個庫的話 君/心/夢 會洗版。
  - `dropFactClaims`:summary/段落/逐句註解裡提到年份、訪談、タイアップ的**句子**剪掉 (其餘句子留著),譯文不過濾。關鍵字比對,擋不到換句話說,是 prompt【界線】之外的第二道。
- **分析格式第 4 版:每個情緒與每則說明都要附歌詞引文,程式回查 (2026-12-23)**。定義與文獻依據在 `EMOTION_DEFS` (core/need/clue/versus) 與 `NOTE_TYPES`,prompt 與頁面的 ⓘ (`guide`) 用同一份。
  - **十種情緒**:喜悅、喜愛、安心、昂揚、希望、懷念、悲傷、不安、憤怒、厭惡 (Lazarus 1993、Hepper 2024、PO-EMO)。離別、戀愛、孤獨是題材,歸 `themes`。`explore-render.js` 的 `EMOTION_ORDER` 要一致,舊分類的顏色留在 `OLD_COLORS`。
  - **先舉證再選,靠欄位順序**:`sections` 裡 evidence 排在 emotion 前,整首的 `summary` 排在分段之後。**巢狀物件也要 `propertyOrdering`** (`obj()` 一律補上),Gemini 不給就照字母排。
  - `cite()` 是唯一的引文回查:先看那一行,再找前後兩行 (段落證據是整段);別行真的有這段就只能搬過去或丟掉,整首都沒有才當成抄錯一兩字。比對前兩邊都過 `normKey` (剝讀音含片假名、空白、大小寫、全半形),**存的一律是歌詞原文的片段**,不然再驗一次會對不上。沒有證據的段落 `emotion` 是 null (畫面「依據不足」);次要情緒 `emotion2` 要有自己的證據;重複段沒舉證就沿用第一次的,AI 漏標或指錯段的由 `sharedLines` (六成句子相同) 補上。整首 `emotions` 由各段依行數加總,不問 AI。
  - `lineNotes` 是 `{ type, quote, ref, note }`,七種類型之外的丟;重複與對比、前後呼應要兩段引文。**沒有最低則數** —— 下限會逼出換句話說的湊數註解。`summary` 三點、`perspective` 三欄、`themeRefs`、`keywords[].support` 都要指得到歌詞。
  - `fixQuotes` 不可以改「別行真的有」的引文:`空っぽ同士の胸で` 與 `空っぽ同士の腕で` 只差一字,改了就把呼應改沒了。
  - **`validateAnalysis` 對自己的輸出要冪等** (每次讀出來都會再驗一次)。第 3 版照舊顯示 (字串註解),不自動重跑,也不進歌手頁與回顧的情緒統計。
  - 程式只驗得到引文真假與格式,驗不到解讀對不對。設計與文獻在 `docs/superpowers/specs/2026-12-23-emotion-evidence-design.md` (本機檔案)。
- **情緒曲線與註解卡 (第 2 版起)**:每段多 `emotion`+`intensity` (1~5,夾住) 畫成歌詞區上方的**情緒曲線** (`explore-render.js` 的 `renderCurve`:每段一點,x = 段落中點在全曲的位置、y = 強度,Catmull-Rom 接成平滑曲線,線與面積用各段情緒色的橫向漸層;SVG 拉伸填滿寬度,點與段名是疊在上面的 HTML,才不會被拉成橢圓。使用者明確要連續曲線、不要長條)、`perspective` (敘事視角,看不出來寫「不明」)、`keywords` (關鍵意象,**詞必須真的在歌詞裡**:行號錯就找第一次出現,找不到整筆丟)。**註解不插在歌詞中間** (Genius 式):點一句 → 右欄最上面的註解卡 (`renderNote`:引用該句 + 這句註解 + 所在段落在講什麼)。「展開全部註解」做過又拿掉了 (使用者:兩個只留一個)。歌詞本身是**螢光筆**:每句塗上所在段落的情緒色 (`.ex-mk`,下半截),有註解的句子另加虛線底線 (`.ex-hl`)。曲線上的點**只在點選/唱到時亮**,捲動經過不亮;正在播放模式下沒點選時註解卡跟著唱到的句子走。**Gemini 會偷懶** (實測アポトーシス 68 句只給 6 則註解、一段 18 行),所以 `songSchema(lineCount)` 依行數把段落的 `minItems` (行數/8) 寫進 schema,prompt 禁止「凸顯孤寂」這類空話。譯文用探索頁自己的「中文翻譯」開關 (`kanaric.explore.trans`,預設開),不跟歌詞頁的顯示設定 —— 這頁是讀歌詞用的。從歌庫進來的歌曲頁底色吃 iTunes 找到的**那首歌**封面 (`/api/explore/artist-image?name&title`,`applyCoverColor` 同一套數學),找不到用主要情緒色調暗;播放列封面的 load 事件在歌曲頁不蓋過去。舊分析沒有 `v` 時 `outdated: true`,畫面照舊畫、只多一顆「重新分析 (新版)」。`validateAnalysis` 第二個參數改收歌詞行陣列 (關鍵詞要回查),仍相容數字。
  - 2026-12-15 評估過、**不做**的純統計文字探勘 (537 首實測):詞彙豐富度 (差距小、被英文與副歌重複干擾)、共現網路 (一首歌的片語與 Live 重複版洗版,單一歌手太稀)、TF-IDF 相似歌 (分數 0.1~0.2,只有 25% 同歌手,要先去重)、詞性比例 (被英文當名詞干擾)、LDA (歌詞太短)。重複度乾淨但太淺。
- **AI 逐句譯文 (分析格式第 3 版)**:探索頁的每句中文**優先用 AI 譯文**,沒有才退回平台譯文。
  - **歌詞區/靈動島/行動版也一樣 (2026-12-17)**:`applyTranslations` 先查 `song_analysis`,`aiTranslationMap()` (analysis.js) 確認歌詞 hash 沒變、有譯文,就**整首**改用 AI 譯文,不然退回平台。**不逐行混用**:兩份譯文人稱語氣不同,混著接前後句讀不順 (使用者決定)。只在合併時讀,不寫進 `cache`/`lyrics_translations`。分析存檔後 `createExplore` 的 `onAnalyzed` 呼叫 `rebroadcastLyrics`,正在播的這首立刻換成 AI 譯文。平台譯文是使用者上傳的,常跨行重組再切回原行數:アポトーシス 67 句經 Haiku 盲判有 11 句錯位、11 句誤譯、10 句加料,放在「日文正下方」的版面上會對錯句。
  - **翻譯是另一次請求 (`buildTranslationPrompt`,2026-12-23)**,先寫 `story` 再翻。以前跟歌詞解析合在同一次省額度,結果小模型只會照字面翻,比喻翻不出來;同一個模型 (3.5-flash-lite) 單獨翻就好很多。在合併的 prompt 裡加規則、多一欄「真正的意思」都試過沒用;換大模型 (3.5-flash) 差不多好但一首 55 秒、會逾時。翻譯失敗時解析照存,沿用上次的譯文。
  - **手改譯文 (`translation_edits`,2026-12-23)**:探索頁點一句 → 註解卡「修改翻譯」。鍵是 (歌手, 歌名, `normalizeLine(歌詞行)`),重複的句子共用一筆,換了歌詞版本只要那句一樣就還在。優先於 AI 與平台譯文 (`R.transOf`、`mergeTranslations` 的第三個參數),歌詞區/島/手機都吃得到。跟 `word_corrections` 同一類:清除功能不碰、備份帶著、改名腳本要搬。打到一半的字在 `v.draft`,離開那句就存。
  - `toTaiwanPhrases` 的詞庫一半是電腦術語 (溢出→溢位、對象→物件、支持→支援、循環→迴圈),歌詞會用到的列在 `KEEP_PHRASES`,看到新的就加。`妳` 一律換成 `你`。
  - **譯文不可以給 `minItems`**:幾十句的下限 (實測 54) 讓 Gemini 回 400 `schema produces a constraint that has too many states`,整個分析失敗。要翻哪幾句由 prompt 列行號。`sections` 的 minItems (個位數) 沒事。
  - prompt **不附平台譯文**:三首實測,給了會照抄 (STRANGER THAN HEAVEN 35 句抄 35 句),寫明「不要照抄」也沒用,不要重新提案。只列要翻的行號 (`firstOccurrences`:重複的句子只翻第一次)。
  - **註解 prompt (2026-12-15 依アポトーシス實測調整)**:每則要講出「譯文看不到的東西」(修辭、指出行號的呼應、選詞、語氣),並列出不合格寫法 (換句話說、空話)。第 4 版起沒有下限,引文規則見上。譯文另加「不要逐字直譯」「跨行的句子依中文語序分給兩行」「ダーリン 寫回英文並拼對」(實測寫成 Darring)。
  - **強度有基準** (`INTENSITY_GUIDE`,寫進 prompt):強度 1=平淡敘述 … 5=全曲高點、最多兩段。改 `EMOTIONS` 要一起改 `EMOTION_DEFS`。
  - **重複段**:prompt 要求重複的歌詞切成與第一次相同的範圍;AI 仍常漏標,`validateAnalysis` 對「逐句一樣」的段落自動補 `repeatOf` (部分一樣的不標)。畫面標成「副歌(重複)」。只有幾句重複、不成段的,點那句時註解卡顯示「這句第一次出現在第 N 句」,點了跳過去。
  - 註解/說明的程式檢查 (存檔時跑,**讀出來時也再跑一次**,舊分析不必重做):`fixQuotes` 把「」引文差一兩字的換回那行原文 (差太多當轉述不動)、剝 `漢字(かな)` 讀音括號;`fixJapaneseForms` (s2t.js) 把說明與譯文裡不在 Big5 的日文字形換成中文 (煩悩→煩惱;芸/余 這種兩邊通用的不動,「」內不動);`教ソ（教祖）` 這種打錯又自己更正的留括號內。
  - 程式檢查在 `fixTranslations`:重複句抄第一次的譯文、`s2t.toTaiwanPhrases` (opencc `t`→`twp`,視頻→影片) 轉用語、比原句長 2.5 倍以上記進 `transLong` (先記不重翻,累積夠多再決定)。
  - 只在 Electron 裡驗得到真的 AI 呼叫:key 是 safeStorage 加密的,純 `node server.js` 讀不到 (回 `no_key`)。Windows 的 curl 送日文 body 要用 `--data-binary @檔案`,直接 `-d` 會被編碼弄壞、找不到歌。
- **問這首歌 (`POST /api/explore/ask`),2026-12-23**:prompt 與把關都在 `lib/explore-ask.js`。
  - 回答每一點都要附引文:歌詞走 `cite()`,Wikipedia 與網路解讀比子字串,對不上整點丟;只引歌詞的那點再過 `dropFactClaims`。`unsure` 沒有引文,也要過 `dropFactClaims`。對話存頁面的 localStorage (每首 10 題、最多 20 首),server 不存。不必先分析過那首歌。
  - 問到一半的狀態放在 `asks[歌手|||歌名]`,不放 `view` —— 換頁回來是新的 `view`,放在那裡就看不到進度,還會讓人再花一次請求。`renderAsk` 的外殼只建一次,之後只換內容,不然會打斷輸入法與焦點。
  - 問答區是註解卡旁邊的另一塊,不要塞進 `renderNote` —— 跟唱時註解卡每句重畫,會把打到一半的問題清掉。
  - **做過又移除、不要重新提案**:用一句話找歌 (AI 先把整個歌庫寫成索引 `song_tags` 再挑)。只看得懂歌詞、答不了曲風節奏,使用者覺得多餘 (2026-12-31)。
- **創作剖析 (`artist_essays`,2026-12-23)**:歌手頁,最常聽的 15 首 (同首不同版本只算一首,至少 5 首) 一次請求。每點至少引兩首不同的歌 (「例外的一首」只要一首)。
  - 存的是歌名 + 行號 + 引文,**每次讀出來都對現在的歌詞再驗一次**,歌詞換過或歌名改過的引文自己消失。
  - 放在左欄最後 (很長,會把情緒分布推走)。讀 `cache` 要過 `toTraditional`,不然引文是簡體。
  - 不准講早期/晚期:歌庫不知道歌的先後。只算主歌手的歌,客串的不算。
- **探索頁的狀態規則 (2026-12-23 優化)**:
  - 離開歌曲一律走 `leaveView()` (存改到一半的譯文、記捲動位置與選的句子);同一首換內容走 `setData()` + `redraw()`,不要直接 `v.data = …; renderSong()`。
  - **選的句子與改到一半的譯文認歌詞原文,不認行號** —— 途中歌詞可能換版本,認行號會把譯文存到別句。沒存成的放 `lostDrafts`,回到那句還在。
  - 分析寫進 DB 就清掉 `analyzeStart`:後面只剩背景摘要,結果已經看得到,不要再顯示「分析中」。
  - 歌手頁分析完是原地重畫 (`again`),不清成載入中,捲動位置才留得住。還原位置後,使用者自己捲動過就不要再補設。
  - 歌詞區只佔一個 Tab 位置,用 ↑↓ 走;焦點在註解卡或問答框裡時,跟唱不換註解卡。
  - 視窗 ≤900px 時右欄拆開排在歌詞下面,註解卡黏在畫面下緣。小視窗的 `@media` 要放在 explore.css 最後面,放中間會被後面的規則蓋掉。
- **網路上的解讀 (`song_readings`)**:Gemini `google_search` grounding 只拿網址 (`ai.searchWeb`,回答本身丟掉) → `web_articles.py` (`pytools.py articles`) 自己爬 → AI 整理成 3~6 點 → `validateReadings` 回查。
  - **每一點都要附一段逐字引文,程式在那篇文章裡找得到才留** (正規化後子字串,至少 6 字)。「有出處」不是 AI 自己說了算。**而且要真的在講這首歌** (2026-12-30:薄明光線 三點全是 ノックブーツ 的話):AI 先填 `song`/`topic`,只留歌詞意思、創作想法、唱法編曲;程式再用 `aboutSong` 查引文往前最近提到的是哪首歌 (頁面標題有歌名的整篇放行)。規則改了把 `READINGS_V` 加一,舊的先不顯示、用原網址重爬重整,不花搜尋。可以講事實 (這裡有來源),但 kind 要分 creator (訪談/官方) / fan。
  - **免費方案的搜尋額度依模型分組**(2026-12-16 使用者的 AI Studio 額度頁):Gemini 3 以後 0/0 (一律 429)、Gemini 2 / 2.5 有 1.5K/天但那些模型對新帳號已停用 (404) 或被轉去 3.5 (`gemini-2.5-flash`,照樣 429)、**Gemma 4 (`gemma-4-31b-it`/`26b`) 在 Default 組有 1.5K/天**。所以 `searchWeb` 先用 `SEARCH_FALLBACK` (Gemma),設定的模型排最後;被拒、滿載、逾時都換下一個。**Gemma 不給 groundingChunks,而且自己決定要不要搜** —— 只丟關鍵字時它不搜、憑記憶編答案 (把 Chevon 編成遊戲角色)。所以搜尋 prompt (`readingsSearchPrompt`) 用英文明令「一定要搜、不准憑記憶、只列網址」,`searchWeb` 從回答文字抓網址,**只收 `vertexaisearch.cloud.google.com/grounding-api-redirect/` 的轉址連結** (搜尋當下產生的 token,模型編不出來)。一次要 70~92 秒,四組關鍵字時 120 秒連續逾時,所以兩組 + `SEARCH_TIMEOUT_MS` 180 秒;免費方案常態 503,實測 20 分鐘 6 輪全失敗也發生過。Gemma 的搜尋請求帶 `thinkingLevel: 'minimal'` (不想直接答,實測 38 秒,其他值 400);搜尋**每個模型只打一次**不走 5/15 秒重試,全部失敗 (busy/failed) 由 `explore.js` 的 `READINGS_BACKOFF_MS` 在背景 5/15/30 分鐘後重試。**搜尋是一條隊伍 (`readingQueue`),一次一首,碰到滿載整隊一起等** —— 每首各自重試的話,全部分析二十幾首就是上百次注定失敗的請求 (2026-12-30 實測)。單獨打開的歌插隊、馬上試。搜尋回過 429 的模型一小時內跳過 (`noSearchQuota`)。**使用者明確決定保留 Gemma 搜尋 (2026-12-16),不要因為它常失敗就提案拿掉** —— 失敗只少一塊,不擋分析。**分析不等網路解讀**:它在背景寫 DB,`/api/explore/song` 回 `readingsPending`,頁面每 15 秒問一次。
  - 只有 Gemini 原生格式有搜尋,其他服務商 `searchWeb` 回 null,整塊不顯示 —— 不要為了它每家各寫一個搜尋 adapter。
  - 不用 key 的搜尋走不通 (2026-12-15 實測):DuckDuckGo HTML 對程式請求回 202 驗證頁、Bing 不跑 JS 不給結果。
  - 爬蟲把關:歌詞轉貼/串流/影片/社群網域直接丟 (`JUNK`)、正文要同時有歌名與歌手、短於 300 字丟掉 (巴哈姆特內文要跑 JS,爬到的只是外殼)、**手動跟轉址且每一跳都擋非公網位址** —— 網址是外部給的,可能轉回 127.0.0.1 打 Kanaric 自己的 API。
  - 快取:有結果就一直用;**空結果也存,但 7 天後重搜** (`READINGS_RETRY_MS`,新文章會出現,不能永久負快取);搜尋/爬蟲失敗 (`AiError`、spawn 掛掉) 不寫。跟歌詞解析並行跑,失敗不擋分析。
  - 實測涵蓋率:熱門歌 (春泥棒) 7 篇考察爬得到 5 篇;冷門歌 (CLAN QUEEN、NOMELON NOLEMON) 搜到的全是歌詞站與翻譯文,**一篇解讀都沒有**。這塊是錦上添花,冷門歌靠的是純歌詞解析。
- 額度用完 (429) 也會換備援模型打一次 (額度依模型分開);備援也失敗就顯示原本的額度訊息。
- **備援模型失敗時回報原本的 `busy`**:滿載時備援常常也滿載,而且拖很久才回 503 (實測 51 秒),一逾時就變成 `failed`,使用者看到「分析失敗」會以為是程式壞了。
- 備援是 **`gemini-3.1-flash-lite`** (免費 500 次/天、另一代模型)。**不要用 `gemini-3.5-flash`**:它被轉去 3.6-flash,免費一天只有 20 次。
- **分析用的不是 Gemini 時,網路搜尋借 Gemini 的 key** (`getSearchConfig` = `secrets.getConfigFor('gemini')`):key 仍只送去 Gemini 的網址;沒存過 Gemini key 就整塊不顯示。
- **重試完還是 503 就換備援模型打一次** (`GEMINI_BUSY_FALLBACK`,只在 Gemini 的分析):滿載是「那一個模型」滿載,各模型容量分開。**preview 模型最常 503** (2026-12-15:使用者設的是 `gemini-3-flash-preview`,常態滿載;同時段 3.5-flash-lite / 3.5-flash 各 3 次全 200)。`gemini-3.5-flash` 實際回應的 `modelVersion` 是 `gemini-3.6-flash` (被 Google 自動轉)。
- Gemini 503 (模型滿載) 先自動等 5 秒、15 秒各重試一次 (`BUSY_RETRY_MS`,測試用 `AI_BUSY_RETRY_MS` 縮短),還是 503 才回 `busy`。滿載是一陣一陣的:實測同一分鐘小請求 200、整首分析 503,幾分鐘後同一個請求 200 (16 秒,68 句全翻),其餘非 2xx 會在 server log 印狀態碼與服務商訊息 (不含 key) —— 以前一律 `failed` 又不記 log,「分析失敗」查不出原因。要重現真的 AI 呼叫可寫個小 Electron 腳本:`app.setPath('userData', %APPDATA%/kanaric)` 才解得開 safeStorage。
- 模型由使用者在設定選 (下拉自動抓服務商的清單,可「手動輸入…」),Gemini 預設 `gemini-3.5-flash-lite`。**`gemini-2.5-flash` 已淘汰但不會報錯**:請求被 Google 自動轉去 `gemini-3.5-flash-lite` (回應的 `modelVersion` 看得到),而 `/models` 仍把它寫成「Stable version」,API 沒有淘汰標記,所以清單分不出來。清單會濾掉生圖/語音/音樂/代理人模型 (`NOT_TEXT`),那些也能 generateContent 但做不了分析。其他被汰換的模型症狀是 404/400,換一個即可。openai 格式只送 `json_object` + prompt 內附 schema,並剝掉 ```json 圍欄,輸出一律靠 `validateAnalysis` 把關。網路層錯誤回 `unreachable` (連不上),逾時仍是 `failed`。
- 回歸測試:`node tests/test_analysis.js`、`test_ai.js`、`test_explore.js`、`test_explore_render.js`、`test_web_readings.js`、`venv/Scripts/python.exe tests/test_wiki_info.py`、`venv/Scripts/python.exe python/web_articles.py`。

## 行動版（進行中）

iOS PWA 版規格在 `docs/mobile/PWA-SPEC.md`。動到 `web-app/public/mobile/` 或
`/api/lyrics` 端點之前，先讀那份規格，特別是「明確不做」那一節。
**`docs/` 整個在 `.gitignore` 裡 (同 `ROADMAP.md`,是本機檔案)，所以 README 或任何進版控的
文件都不可以連過去 —— GitHub 上會是死連結。clone 下來沒有這個資料夾屬正常。**

Phase 1（靜態頁 + Spotify OAuth PKCE）、Phase 2（輪詢 + 本地插值 + 進度條）、
Phase 3+4（同步歌詞 + 注音）、Phase 5（PWA 化）已完成:`web-app/public/mobile/index.html`
+ `pkce.js` + `playback.js` + `lyrics.js`（純函式獨立成檔的理由同 `public/js/scroll-zone.js`,
測試 require 得到)+ `manifest.json` + `sw.js`。**五個階段都做完了,規格 §7 沒有第 6 階段。**

**後端在 Render 上,不在使用者的電腦上** —— 見下面「雲端唯讀部署」。**手機端零安裝是硬目標:
不要 VPN、不要使用者的電腦開著。** 早期評估過的 Tailscale Serve 那條路因此否決,程式碼與註解
都已清掉,只有 `docs/mobile/PWA-SPEC.md` 那份舊規格還可能提到,以這裡為準。

- **插值的時間軸一律用 `performance.now()`,不可以用 `Date.now()`** —— 後者被系統校時影響會整段跳。
  快照 (`snapshot()`) 記下量測當下的 `at`,`positionAt()` 就是「上次量到的位置 + 之後經過的時間」,
  暫停中不前進、夾在歌曲長度內。每次輪詢回來就覆蓋快照,drift 自動歸零。
- 輪詢間隔由 `pollDelay()` 決定 (播放 3 秒 / 暫停 15 秒),**沒有播放狀態時當暫停**,不要空轉打 API。
  `document.hidden` 時不排下一次 (Safari 背景會凍結 timer),回前景靠 `visibilitychange` 立刻補打一次校正。
- **`pollSeq`:每次輪詢、每個播放指令都加一,回來對不上就丟** —— 不丟的話按下暫停,圖示會跳回播放中半秒。
  位置的量測時間取來回的中點 (最多扣半秒)。429 記在 `blockedUntil`,誰來排都不准提早問。
- **204 (沒有裝置) 不清歌詞**,當成暫停 (`idle`);只在「剛變成這樣」時加密輪詢,每次都算的話永遠停不下來。
- **`getToken()` 只有 `invalid_grant` 才算登出,連不上是丟例外** —— 斷線時刪掉 refresh token,人在外面根本登不回來。
  同時只更新一次 (`refreshing`):refresh token 會輪替,並行換會互相作廢。
- **進度條由 rAF 每幀寫 `width`,所以那個元素刻意不掛 CSS transition** —— 兩邊會互相打架而變黏。
  rAF 在分頁隱藏時瀏覽器自己會停,不必自己管。
- `poll()` 回傳「下次要等多久」的覆寫值:429 照 `Retry-After` 等、401 只清掉記憶體的 access token
  讓下一輪自己用 refresh token 換 (不要退回登入畫面),其餘回 null 走預設間隔。
- 回歸測試 `node tests/test_mobile_playback.js`。

**歌詞走 `GET /api/lyrics`（server.js,行動版專用的無狀態查詢),刻意不共用 `/api/lyrics/fetch`**:
- **不廣播**。`/api/lyrics/fetch` 每條路徑都 `global.broadcast({type:'lyrics_updated'})`,
  手機在播的歌會把桌面與靈動島上顯示的歌詞換掉。
- **自己做歌名還原** (`canonicalArtist` → `getResolvedMetadata` → 再 `canonicalArtist` 一次)。
  手機這條路沒有 `handleMediaUpdate`,Spotify 給的是 `Haru Dorobou` / `魚韻`,不還原就跟桌面的
  cache 鍵分裂,日文歌也查不到。因為是 `await` 的,沒有桌面那個 `state.resolving` 競態。
- **回的是桌面版同一份「帶 `<ruby>` 的 LRC 字串」,不是規格 §4.1 寫的 `lines[]`/`tokens[]`**:
  注音 HTML 已經產好且 `furigana_inject.py` 分詞前就逃逸過,前端 `innerHTML` 畫得出來 ——
  規格第 3 點「給 furigana_inject.py 加 JSON token 輸出模式」因此不必做,Phase 3 與 Phase 4 一起完成。
- 前端用**相對路徑**打它 = 同源請求(頁面本來就是這台 server 服務的),守門一行都不用改,
  設定裡填好 `mobile_origin` 即可。
- `lyrics.js` 的 `parseLrc` **只吃掉 `#TITLE#`**(那不是歌詞)。`#TRANS#`/`#ROMAJI#`/`#WORDS#`
  都掛回同時間戳的那句(`l.trans`/`l.romaji`/`l.words`),**不自成一行**。
- 置中靠寫 `pane.scrollTop`(`scrollTo({behavior:'smooth'})`)而不是 `scrollIntoView` ——
  後者會連整頁的祖先容器一起捲。**只在換行時動**,每幀寫等於吃掉使用者的手動捲動。
- **自動捲動走桌面同一支 `public/js/scroll-zone.js` 的三段規則,不是無條件置中**(2026-08-08)。
  改版前每次換行都 `scrollTo` 置中,使用者往下翻看後面的歌詞,下一句一到(幾秒內)就被拉回來。
  `autoCenter` 是黏著狀態,理由與桌面完全相同(置中後下一句必定往下偏一行,純幾何判定會
  「置中一次又漂出去」)。
  - **脫離同步認 `touchmove` 而不是 `scroll`**:桌面要多一套「最近 1 秒內有手勢」的濾波,是因為
    `scroll` 分不出誰捲的(平滑捲動、視窗重排都會發);這一頁只有手指捲得動它,直接認手勢最省。
    單純點一下不會發 `touchmove`,所以點歌詞跳轉不受影響。
  - 活動行被捲出畫面時跳出「回到目前這句」(`#resync`)。可見性**重用 `scrollZoneAction` 的
    `offscreen`**,不要另外寫一份幾何 —— 兩份會漂,而漂掉的症狀是按鈕該出來時不出來。
  - 按鈕包在 `.lyrics-wrap` 裡絕對定位:放進 `#lyrics` 會跟著捲走,放進 body 那條 flex 則會在
    出現/消失時把歌詞區的高度推來推去。**`#lyrics` 的 `position: relative` 一個字都沒動**。
- `activeIndex(lines, posMs, hint)` 的 `hint` 是「上一幀的答案」。rAF 每幀都要問一次,而原本是
  每幀線性掃全曲(100 行 × 120fps = 每秒一萬多次比較,同時 Wake Lock 正壓著螢幕不熄)。
  **傳錯不會算錯**,只是退回從 -1 開始的線性掃描。
- 進度條**可以拖了**(2026-08-08,`pointerdown/move/up` + `setPointerCapture`,`.hit` 要
  `touch-action: none`)。拖曳期間 `frame()` 靠 `dragRatio` 早退,不然每幀會把手指的位置蓋掉。
- `paintProgress()` 是進度條與時間的**唯一**寫入點,而且**值沒變就不寫**:rAF 是每幀跑的,
  暫停時位置根本不動。`render()` 的「沒有歌」那條也要走它 —— 繞過去的話它記的「上次寫了什麼」
  會過期,下一首歌開頭剛好也算出 0% 時就不寫了,進度條停在上一首的位置。
- `schedule()` 在「快播完」時把下一次輪詢排在歌曲結束那一刻(+400ms 餘裕,下限 500ms)。
  平常 3 秒一次 = 換歌最慢 3 秒才發現,歌詞跟著晚 3 秒才開始抓。**只有播放中且知道長度時才縮**,
  一首歌只會踩到一次。
- 長按設循環點的那半秒有 `.pressing` 回饋:**`transition-delay: 150ms` 是關鍵** —— 一般點擊在
  那之前 class 就被移掉了,完全看不到;撐過去之後背景用 350ms 浮起來,浮滿正好是觸發的那一刻。
  CSS 要排在 `.loop` 後面(同特異度,後者勝)。順帶 `navigator.vibrate?.(15)`:Android 有、iOS 沒有。
- **第一次啟動跳一張手勢說明卡** (`#guide`,`kanaric.mobile.guideSeen`,設定頁有「再看一次」)。
  手勢全是隱形的,而桌面有整套 `tourSteps`。改了手勢或頂列按鈕要一起改這張卡。
  卡片蓋在歌詞區上方 (z-index 8,在 scrim 9 / 假名編輯卡 10 之下),**寫測試時要先收掉它**,
  不然點歌詞會點到卡片。「再看一次」要先 `showTab('lyrics')` —— 卡片在歌詞頁裡。
- **`/js/` 底下那幾支共用檔的清單存在三個地方,加檔案時三邊一起改**:`sw.js` 的 `EXTRA_PATHS`
  (離線抓得到)、`server.js` 的 `MOBILE_SHELL_EXTRA`(雲端 B1 允許清單,漏了就 404)、
  `tests/test_cloud_guard.js` 的靜態頁清單。漏掉任一個都是靜默失敗:`<script>` 404 →
  `karaokePaint`/`nextScrollState` 未定義 → `frame()` 的 rAF 一碰到就丟例外,而
  `requestAnimationFrame` 在函式最後一行,例外一丟就再也沒有下一幀(整頁凍住)。
- 回歸測試 `node tests/test_mobile_lyrics.js`(含 `activeIndex` 的 hint 不准改變答案)、
  `node tests/test_scroll_zone.js`、`node tests/test_cloud_guard.js`。
  **手勢與捲動這類要瀏覽器才驗得到的,repo 裡刻意沒有** —— 這裡沒有 test runner 也不裝 playwright,
  要驗就照 `.claude/skills/verify` 那條把 playwright 裝進 scratchpad。

**音樂庫分頁 (2026-12-08)**:桌面 `/library` (`public/js/library.js`) 的手機版,分頁列因此是四個
(歌詞 / 音樂庫 / 備選歌詞 / 設定)。區塊與行為照抄桌面:搜尋 (`/search` 四類一次打,`limit` 上限 10)、
最近播放 8 格 (`recentContexts` + 逐個 `lookupPath` 查名字,存 `kanaric.mobile.lookup` 一天,404 也記)、
我的播放清單、最近常聽的歌手、追蹤的歌手、收藏的專輯 (各自橫向捲動,一區失敗只顯示在那一區),
外加專輯/清單/歌手詳細頁。
- **直接打 `api.spotify.com` (`spGet`),整理一律用 `../js/spotify-map.js` 的 `SpotifyMap`**,
  不在 `index.html` 另寫欄位整理 —— 桌面走 server 代理、手機直接打,拿到的是同一種 JSON。
- 子畫面用自己的堆疊 (`libStack`) + 返回鍵,**不走 `location.hash`**:這一頁的網址是 OAuth 的 `redirect_uri`。
  第一次切進分頁才載,之後保留畫面;登出時清掉堆疊 (換帳號不能看到上一個人的清單)。
  **每一層留著自己的 DOM 與捲動位置**,返回時直接放回去,不重抓、不跳回最上面;慢回應寫進自己那層的 DOM,換頁了也不會畫錯地方。
  首頁放超過 10 分鐘才重載。每一區各自失敗、各自有「重試」。
- 「載入更多」跟著 Spotify 回的 `next` 走 (一次 50 筆)。「已按讚的歌曲」沒有可以播的 context,送已載入的那些歌 (最多 100 首)。
- 播放列的歌名/歌手點了開專輯頁/歌手頁 (`openInLib`);不在歌詞頁時點那條是回歌詞頁。
- 寫的動作 (播放、從這首開始播、加入佇列) **走既有的 `control()`**,錯誤處理同一套:只有 `PREMIUM_REQUIRED`
  /訊息含 premium 才當免費帳號、404 先 `transferToDevice()`、429 看 `Retry-After`。`control()` 多一個 `body`
  參數 (`SpotifyMap.playBody`) 並回傳成功與否;**404 轉移成功後要把原指令再送一次** —— 轉移只是叫醒裝置
  (接著播原本的東西),不重送的話人按的那張清單根本沒播。點整列 = 從這首開始播 (Spotify app 的習慣),
  搜尋到的單曲沒有 context,只播那一首。
- 別人建的清單 (`canListTracks` 為 false) 直接寫「Spotify 只開放播放,看不到曲目」,不打 `/items`。
- `SCOPE` 多了 `user-read-recently-played user-follow-read user-library-read user-top-read`,
  舊登入靠 `kanaric.mobile.scope` 的守門自動清掉 refresh token 並提示重新連接。
- 沒有封面時畫 `.lib-ph` 色塊,**不引用桌面的 `/img/cover-placeholder.svg`** —— 那不在雲端 B1 允許清單裡。

**PWA 化 (Phase 5)**:
- **Service Worker (`sw.js`) 只快取 app shell 那六個檔,API 一律走網路** (規格 §5.2)。`fetch` 事件對
  非 `/mobile/` 的路徑**直接 return 不 respondWith**,`/api/lyrics` 與 Spotify 的兩支 API 因此完全
  不經過它。shell 走 cache-first + 背景更新,所以**改了 `index.html`/`*.js` 要把 `CACHE` 的版號往上加**,
  不然舊 shell 會一直命中(`activate` 只清版號不同的)。背景那條 `fetch` 一定要 `.catch` ——
  離線時沒接住就是每次載入一個未處理的 rejection。
- **歌詞快取用 localStorage 不是規格 §4.3 寫的 IndexedDB**:一首幾 KB,不值得為它引入非同步 API。
  整份存在**一個鍵底下的 map** (`kanaric.mobile.lyrics`,id → `/api/lyrics` 的回應),不是一首一個鍵 ——
  淘汰最舊的直接靠物件的鍵順序,不必掃整個 localStorage。**「找不到歌詞」不進快取**,存下去等於永遠不再重試。
- **Wake Lock 在 `visibilitychange` 回前景時要重拿** (規格 §5.3 點名的坑):分頁一隱藏系統就釋放了,
  只在進場拿一次的話切回來螢幕照樣熄。低電量模式會直接拒絕請求,那是正常情況,不要當錯誤吐給使用者。
- **`manifest.json` 目前沒有 `icons`** —— repo 還沒有 app 圖檔 (同「Icon 待辦」那節)。iOS 的 standalone
  是靠 `apple-mobile-web-app-capable` meta 生效的,不缺 manifest 也能跑;有圖之後補 `icons` 與
  `<link rel="apple-touch-icon">` (iOS 那條**只吃 PNG**)。
- **lrclib 備援 (規格 §4.2)**:server 連不上 (電腦關機) 或它也沒有歌詞時,前端**直接**打
  `https://lrclib.net/api/get`。能這樣打是因為 lrclib 有給 CORS header —— **中國平台那三家都沒有**,
  而且 QQ 是 QRC (3DES)、酷狗是 krc (zlib + XOR),手機端沒有路,不要重新提案。
  - 拿到的是**沒有注音的純 LRC**,而且**沒有經過 `furigana_inject.py`,沒有人幫它逃逸過** ——
    畫面是 innerHTML 畫的,所以自己 `escapeHtml()` **整份 LRC 字串**再交給 `parseLrc` (時間戳是 ASCII,不受影響)。
  - **刻意不寫進快取**:存下去的話電腦開回來也永遠換不成有注音的那份。
  - `artist_name` 只送第一位歌手 (`firstArtist`;`snapshot()` 把多位歌手 join 成一串,整串送過去查不到)。
- **歌詞的結果分三種:有 / 各站都沒有 / 沒問到** (`fetchLyrics`,2026-12-22)。`/api/lyrics` 回 `error`/`cancelled`、斷線、5xx
  都是沒問到:20/40/80 秒自己重試,網路恢復、回前景、改了 Token 也會補問 (`retryLyrics`),畫面不可以說「找不到」。
  - 伺服器多半睡著了 (14 分鐘內沒有成功回應) 才寫「喚醒伺服器中」,並先用 lrclib 頂著,回來再換上 (正在循環就不換,只寫快取)。
  - `/api/lyrics` 的 `pending: true` = 翻譯/逐字還在背景補:先顯示,每 8 秒再問,最多三次,補到就換上並定案。
  - 連按下一首時等停下來 1 秒才查 (Spotify 回報換歌本身就要半秒以上,設 0.6 秒擋不住)。
  - 剩 40 秒時用 `/me/player/queue` 預抓下一首,403 就整個不做 (**不要為它改 `SCOPE`**,那會逼所有人重新連接)。
  - 播放中每 10 分鐘戳一次 `manifest.json?wake=1`:聽的都是快取裡的歌時 server 會睡著。
- **換內容一律走 `resetActive()`** (拿掉 `.on`、清填色、`activeLine = -1`、補 `before-start`、下一次換行不捲動)。
  漏一步的症狀各不同:前奏整頁全白、沒有任何一句反白、或看到別處的人被拉回來。
- 行號只差一句 (含輪詢校正時退一句) 照三段規則,差很多才算跳轉而置中。編輯假名中只換高亮不捲動。
- **新版自己換上**:回前景 `registration.update()`,`controllerchange` 後在安全時重載 (編輯、打字、循環、等著從 Spotify 回來時不做;
  第一次安裝也會發這個事件,所以載入時已有 controller 才算)。
- SW 需要 secure context:Render 的 HTTPS 與 `127.0.0.1` 都算,`file://` 直接開不算 (註冊失敗就算了,不影響其他功能)。

**介面 (2026-12-08 改版:桌面同款深色 + 底部分頁)**:視覺語言照抄桌面 —— 純黑外殼、內容是圓角面板
(`.page`)、**只有歌詞面板吃封面主色** (`--cover-bg`,`paintBg` 不再塗 body)、Spotify 綠、
Outfit (介面) / Poppins (歌詞,700)。`<body>` 是 `height: 100dvh` 的直向 flex 且 `overflow: hidden`,
**整頁不捲動,只有各頁內容區自己捲**。順序:頂列 → 頁面 → 播放列 → 分頁列。
- 四個分頁 `showTab()`:歌詞 / 音樂庫 / 備選歌詞 / 設定 (取代舊的左側抽屜)。**不在歌詞頁時播放列縮成迷你那條**
  (`body:not(.tab-lyrics)` 的 CSS,只留封面、歌名、`#mini-play`)。歌詞頁藏著時 `pane.clientHeight`
  是 0,`syncLyrics` 因此**不做捲動判定**(量到的幾何全是 0,會被判成 offscreen 而脫離同步);
  切回歌詞頁由 `showTab` 自己瞬移對回目前這句。
- 歌詞頁頂列右邊 = 桌面播放列右側那排工具:時間軸微調 (浮在歌詞右上的膠囊)、段落循環的點選模式
  (`body.loop-pick`,點一句設 A、再點一句設 B,選完自動退出;長按照舊能設)、假名編輯、重新載入。
- 播放列 = 桌面 `.player-bar`:封面縮圖 + 歌名/歌手  / 時間-進度條-時間 / 隨機-上一首-
  播放-下一首-循環。隨機與循環打 `PUT /me/player/shuffle|repeat`,狀態從 `snapshot()` 的
  `shuffle`/`repeat` 讀;循環照 Spotify 三段 off → context → track。
  - **`control()` 的樂觀更新排在 `await getToken()` 之前**:連按兩下循環時第二下要看到第一下的結果,
    不然兩下送出同一個 state。patch 沒帶 `progressMs` 時要補「現在的位置」,否則 `at` 換成現在、
    位置卻是上次輪詢的,進度條會倒退。
  - 404 自救的 `transferToDevice()` 排除 `pause`/`shuffle`/`repeat` —— 它帶 `play: true`,
    按個設定不該把歌放出來。
  - 失敗時還原樂觀更新並吐司 (`fail`)。**操作失敗不可以寫進狀態列**,0.4 秒後的校正輪詢就把它清掉了。
  - 上/下一首成功後歌名先變淡 (`.pending`),Spotify 還沒換好就隔 0.7 秒再問,最多三次。
- 狀態訊息 (`.msg`) 疊在播放列上緣、不佔版面,不然一出現歌詞就跳一次。橫放 (高 ≤ 500px) 播放列壓成一列。
- 圖示是頁內 `<symbol>` + `<use>`,**不載桌面的 Font Awesome**:整包 150 KB 要進雲端白名單與 SW 快取,
  這一頁只用十幾個。字型則是 `/vendor/fonts` 的三支自架檔 (Outfit 可變字型一支吃全部字重),
  跟 `/js/` 共用檔走同一份三處清單 (見上)。
- `#art` 的 `crossorigin="anonymous"` 一樣是主色採樣的前提,要寫在 HTML 屬性上。
- 歌詞區上下用 `mask-image` 淡出,與頂列/播放列接觸的地方不會硬生生被切斷。**`-webkit-` 前綴不能省**
  (iOS Safari 到現在只認前綴版)。**上緣的淡出寫成固定 `20px` 而不是 %**:寫 % 的話面板一變高淡出區
  就跟著長,又會蓋回第一句。
- **第一句貼在畫面上方而不是正中央**,所以 `.lyrics` 的上緣留白只有 26px(要大於那 20px 淡出,否則第一句
  一開始就是半透明的)。捲不上去時 `scrollTo` 自己會夾住,`syncLyrics` 那條置中邏輯不必改。
  **下緣的 45vh 不能拿掉** —— 沒有它最後幾句永遠捲不到畫面中央,會卡在最底下。
- **`100dvh` 不是 `100vh`** —— Safari 分頁模式的網址列會吃掉高度,`vh` 量的是「網址列收起來時」的值,
  底部播放列會被切掉一截。standalone 模式看不出來,用瀏覽器開就很明顯。
- 歌詞區的 **`position: relative` 不可以拿掉**(理由同改版前:置中靠 `el.offsetTop`,沒有它
  `offsetParent` 變成 `<body>`,多算了頂列的高度)。
- 封面主色 = **`public/mobile/color.js` 的 `pickBg()`**,純函式獨立成檔的理由同 `lyrics.js`。
  數學**照抄電腦版** (`public/js/app.js` 的 `coverImg.onload`):RGB 平均 → ×0.65 壓暗 →
  感知亮度 (`0.299r+0.587g+0.114b`) 決定歌詞用黑字或白字 (80 / 117 三段,見「首頁與播放列的幾條規則」)。兩邊要看起來是同一個 app,
  不要另外發明一套。
  - 正在唱的字色 `--lyric-fg` 也由它決定,門檻 117 (同桌面 `applyCoverColor`);歌詞相關 CSS 不要寫死白色。
  - **`<img crossorigin="anonymous">` 是前提**:不加的話 canvas 被跨網域污染,`getImageData` 直接丟
    SecurityError。**屬性要寫在 HTML 上** —— 設完 `src` 才補是不生效的。已實測 `i.scdn.co` 有回
    `Access-Control-Allow-Origin: *`。取不到就退回 `FALLBACK`,不要讓整頁跟著壞。
  - 採樣前先把圖縮到 32×32:平均色一樣,但少讀幾十萬個像素。
  - `getComputedStyle(document.body).backgroundColor` **驗不到這件事** —— body 的背景會傳播到
    viewport,computed 值仍是原本的 `--bg`。要驗看 `document.body.style.backgroundColor` 或直接截圖。
- **播放控制需要 `user-modify-playback-state` scope,而改 scope 會讓已存的 `refresh_token` 失效。**
  舊 token 打控制端點只回 403,症狀看起來像「Premium 沒生效」,使用者無從猜起。所以 localStorage 存
  `kanaric.mobile.scope` 記住上次授權用的 scope,進場比對不一致就清掉 refresh token 並提示重新連接。
  **動 `SCOPE` 常數時這段守門不能省。**
  - 控制端點回 204 且不回新狀態,所以 `control()` 要**先改本地快照再送出**(樂觀更新),否則畫面要等
    下一輪輪詢(最多 3 秒)才動,按起來像沒反應;送完 400ms 補一次 `tick()` 校正。
  - **403 不是只有「要 Premium」一種,不可以一律當成免費帳號**。Spotify 對「這個指令在目前狀態下
    不合法」也回 403(`Player command failed: Restriction violated`,`reason` 多半是 `UNKNOWN`)——
    已經暫停了還送 pause、裝置正在切換的那一瞬間都會踩到。舊版把所有 403 都拿去
    `canControl = false` + 收起整排控制鈕(而且要重新載入才會回來),症狀就是**使用者用著用著
    突然被告知「要會員才能控制播放」**(2026-08-02 真實回報)。判準改成看
    `error.reason === 'PREMIUM_REQUIRED'` 或 message 含 premium,其餘只吐一句並排一次校正輪詢
    (樂觀更新已經改過本地狀態,不校正的話圖示會停在錯的那一邊)。
  - **404 不等於「Spotify 沒開」,先自己救一次再說**:暫停一陣子後裝置只是從活躍名單掉出去
    (`/me/player` 回 204、控制端點回 404),app 其實還活著,`/me/player/devices` 常常還列得到它,
    轉移過去就會開始播。所以 `control()` 收到 404 會先跑一次 `transferToDevice()`,失敗才顯示
    救援鈕;只吐錯誤叫使用者去按救援鈕等於同一件事要按兩下。
  - **但「控制中心還顯示著 Spotify」不代表 `/devices` 列得到它** —— 這兩個是解耦的,曾經據此
    推論過所以特別記下來 (2026-08-02 使用者實測推翻):控制中心是 **iOS 本機**的 now-playing
    狀態,app 被系統凍結後仍然留著;`/me/player/devices` 是 **Spotify 雲端**的 Connect 註冊表,
    app 一跟後端斷線就從上面消失。落到「控制中心有、`/devices` 空」的狀態時 **Web API 真的
    無能為力**,只有系統遙控指令 (控制中心本身、或捷徑的「播放/暫停」) 叫得動它 —— 所以那條
    訊息直接寫「請從控制中心按一次播放」,不要只報告一個查不下去的事實。
  - 救援鈕看得見時,輪詢間隔壓到 3 秒(平常暫停是 15 秒)。使用者那時正在想辦法讓它開始播,
    而**拉下控制中心不算頁面隱藏**,`visibilitychange` 那條補不到 —— 不壓的話人按了播放要等
    十幾秒畫面才動,會以為壞掉。
    - **轉移失敗的原因要帶出來** (`transferHint`):手機上沒有 devtools,「列表是空的」「只有受限
      裝置」「查詢失敗」「轉移被拒 403/404」全吐同一句「找不到播放裝置」的話,使用者與我們都
      查不出是哪一種。**轉移那個 PUT 的回應也一定要檢查** —— 不看的話會回報成功而畫面什麼都
      沒發生 (它照樣可能回 404 裝置剛消失、403 非 Premium)。
    - 抽屜裡的「版本」欄直接讀 `caches.keys()` 拿 SW 的快取名字,**不要另外維護一個版號常數**
      (兩份一定會漂)。它存在的理由:改了 `sw.js` 的 `CACHE` 之後沒重整的裝置會一直吃舊 shell,
      症狀是「新功能像是沒做」,而回報者根本無從得知自己在哪一版。
    **但 `pause` 要排除** —— 轉移是帶 `play: true` 的,對「按暫停卻找不到裝置」做這件事會變成
    按暫停反而開始播。
  - **控制中心本身碰不到**:那個 now-playing 是 Spotify 用 `MPNowPlayingInfoCenter` 註冊的,
    遙控指令走 `MPRemoteCommandCenter` 回到那個 app,網頁沒有 API 插得進去。`navigator.mediaSession`
    只管這一頁自己播的媒體;真要搶那個位置得在本頁播無聲音訊,那會把 Spotify 擠掉、而且控制中心會
    顯示 Kanaric 在播但實際發聲的是 Spotify。**不要提案這條。**
- 設定頁**全部是純前端項目**:歌詞字級、對齊、
  顯示日文假名(`body.no-furigana` 把 `rt` 藏起來)、中文翻譯(`body.no-trans`)、羅馬拼音
  (`body.no-romaji`)、歌詞來源(唯讀)、Client ID / Token、連接/登出。全部存 localStorage 的
  `kanaric.mobile.prefs`。**Client ID / Token 的 input 只有這一份** —— 未登入時
  自動切到設定頁,不再另外做一個 setup 卡片,免得兩個畫面各存各的。「連接 Spotify」與「登出」
  依 refresh token 在不在**互斥顯示**,同時出現只會讓人猶豫該按哪顆(要換 Client ID 就先登出再連接)。
- **中文翻譯與羅馬拼音 (2026-08-04) 都是 `injectFurigana(..., { force: true })` 一律併進來,
  要不要畫由手機自己的 `body.no-trans` / `body.no-romaji` 決定。** 這樣切換開關不必重打端點,
  前端快取裡的那份也永遠是完整的(雲端那台的 `settings.json` 是預設值、桌面那台的設定是
  使用者自己的,兩邊都不該決定手機顯示什麼)。`/api/lyrics` 與 `/api/lyrics/pick` 兩支都要傳
  `force` —— 漏一支的症狀是「套用備選歌詞之後羅馬字消失」。
  - **`force` 併在 `injectFurigana` 裡面,不要改回在端點外面補一次 `applyTranslations`。**
    外面補的那次看不到 `#WORDS#` 已經插在歌詞行後面了(`mergeTranslations`/`mergeRomaji` 的
    防重複只看**下一行**),桌面開著 `show_translation` 時同一句會插出兩行譯文。
  - **片假名的平假名也一樣** (2026-12-22):一律帶 `kata=1` 要,開關只切 `body.no-kata` (藏 `.kata-ruby rt`)。
    快取因此一首只有一份 (`<trackId>|kr`)。以前依開關分兩份,切換要重抓、還會弄丟挑過的備選歌詞。
    改版前的 `<trackId>|r` 在 `cachedLyrics()` 仍讀得到。
  - `parseLrc` 把三種標記行都掛回同一個時間戳的那句,`showLyrics` 依 歌詞 / `.rj` / `.tr` 的
    順序畫(與桌面同序);**卡拉OK的 `rejectSel` 要一起排除 `.rj`**,不然羅馬字會被切成字元跟著填色。
- 回歸測試 `node tests/test_mobile_color.js`。

**歌詞工具 (2026-08-02,2026-12-08 搬進分頁)**:微調時間軸、段落循環、假名編輯、重新載入在歌詞頁頂列
(要邊聽邊用);備選歌詞與段落循環的狀態/取消鈕在「備選歌詞」分頁。備選歌詞另外加一支端點。
搬法的總則是 **雲端那台的 B1 允許清單是 GET-only**,所以桌面用 POST 寫 DB 的一律改成寫手機自己的
localStorage —— 不是偷懶,雲端本來就刻意不帶使用者手打的資料,而且手機與桌面的視覺延遲不同,
共用一個偏移值反而錯。

- **假名編輯 (本機,2026-12-08)**:桌面 `word_corrections` 的手機版,存 `kanaric.mobile.corrections`
  (`{'歌手|||歌名': {詞: 讀音}}`,鍵用 server 還原後的 `lyricsMeta`,同桌面)。**修正在畫面前才套**
  (`lyrics.js` 的 `applyCorrections`),快取裡存的仍是原樣 —— 刪掉修正就回到自動讀音,不必重抓。
  - 單位是**整個斷詞** (`data-orig` = furigana_inject 的 root_orig)。一個詞可能拆成好幾顆 ruby
    (噛み締め → 噛(か) み 締(し) め),所以比對的是「詞頭 (`data-hs='0'`) + 同詞的後續幾顆與夾在中間的假名」
    整組,再用 `splitInternalKana` (照抄 python 的 `split_internal_kana`) 依新讀音重切。
    **regex 綁著 `_ruby()` 產的 HTML 格式**,動 python 那邊的屬性順序/引號就要一起改,否則靜默失效
    (`tests/test_mobile_lyrics.js` 的樣本是真實產出,會擋下來)。
  - 空字串 = 「這個詞不要標假名」,是一筆修正 (同桌面);讀音是使用者打的字,畫之前要逃逸。
  - 手機上不做桌面那種就地 `contentEditable` 的 `<rt>`(0.5em 太難點),改成點漢字彈出底部卡片,
    改的是**整詞讀音**;卡片裡的「還原自動讀音」= 桌面的雙擊。**`focus()` 要在點擊的同一個事件裡**,
    iOS 才肯叫出鍵盤。羅馬字轉假名與桌面共用 `public/js/romaji-input.js`。
  - 刻意沒有筆數上限:那是使用者親手打的,不是快取。不跟電腦版同步 (雲端不帶使用者手打的資料)。

- **微調時間軸**存 `kanaric.mobile.offsets`(`{trackId: 秒}`,上限 200),±0.1 秒一格。
  **套用點只有 `syncLyrics(pos - offsetMs)`,進度條與時間顯示不能減** —— 那是真實播放位置(桌面同理)。
  連帶地點歌詞跳轉與循環跳回都要 `lines[i].ms + offsetMs`,不加就會跳到偏移前的位置。
  改完要 `resetActive()`,不然高亮要等下一句才更新。±鈕按住連續調;調過的歌工具圖示亮著。
- **段落循環**是長按歌詞 500ms 設 A/B(不做模式開關,短按仍然是跳轉)。A、B 存的是**行號**不是秒。
  - **`suppressClick` 要在 pointerdown 清掉而不是在 click 裡消耗** —— 長按之後不保證會有 click,
    留著 true 就會吃掉下一次真正的點擊。
  - iOS 的選取泡泡要**兩件一起**才擋得住:`.lyrics p` 的 `-webkit-touch-callout/user-select`
    加上歌詞區 `preventDefault` 掉 `contextmenu`,少一件就會看到泡泡蓋在歌詞上。
  - **跳回時那個 2 秒的 `loopSeekUntil` 窗是必要的**:`seek()` 是樂觀更新,本地位置立刻回到 A,
    但 400ms 後補的那次輪詢很可能拿到 Spotify 還沒跳完的舊位置(≈B),`setTrack` 一寫回去下一幀
    又觸發,就變成每秒狂送 seek 打爆限流。桌面用 `pendingSeekTarget` 擋同一件事。
  - 終點算在 `lyrics.js` 的 `loopEndMs()`(純函式,理由同 `parseLrc`),數學照桌面的 `loopEndTime()`:
    B 的下一句開頭,離太遠(尾段間奏)就提早在 `B + 一句長 × 1.6`。「一句長」= `medianGap()`,
    取**中位數**不是平均(平均會被尾段間奏拉爆),且只算正的間隔(副歌重複行的差是 0)。
  - 終點最晚夾在歌曲結束前半秒:等到真的唱完,播放器已經自己換下一首了。
  - 取消的入口有三個:「備選歌詞」分頁的「取消循環」鈕、循環中再按一次書籤,以及**在反白的那幾句上連點兩下**。
    連點是自己判的(記上一次點的行號與時間,300ms 內同一句且那句有 `.loop` 就取消),
    **不要改用 `dblclick`** —— iOS 的雙擊同時是縮放手勢,交給瀏覽器判會多一層不確定性。
    第一下照舊會跳轉(那句本來就在循環段內,跳過去無害),第二下只取消、不再跳。
  - 換歌 / 重新載入 / 套用備選歌詞都 `clearLoop()`,行號只對得上同一份歌詞。**不做跨頁記憶**。
- **重新載入**是再問一次 server,**問到了才換掉現在這份** (先刪再抓的話,失敗時連原本的都沒了)。不是強制上網重抓
  (語意與桌面 `lyrics-tools.js` 一致):雲端 cache 裡若是一份爛歌詞,重載還是它,那時要用備選歌詞。
  偏移值不清,那是使用者調的。
- **備選歌詞**多一支 **`GET /api/lyrics/pick?title&artist&id=指紋`**:從記憶體的 `optionJobs` 取那一份
  (`id` 是 `state` 給的內容指紋,**不要用位置**:搜尋途中清單會重排;`index` 只為了還沒更新的舊 shell 留著),
  跑 `toTraditional` → `autoMarkTitleLines` → `injectFurigana` → `applyTranslations`,回**與
  `/api/lyrics` 完全相同的形狀**。
  - **不寫 DB、不廣播**(同 `/api/lyrics` 的規矩:手機換歌詞不能動到桌面與靈動島)。持久化是手機把回應
    寫進自己的 localStorage 快取 —— 那是 `loadLyrics` 的第一順位,所以「套用」自然是永久的,直到重新載入。
  - 找不到 job 或那一份回 **409**,前端看到就自己重跑一次搜尋。
  - 挑過的 `id` 跟著存進手機的快取 (`picked`),「使用中」以它為準。開工作那支回 429 要當場停掉輪詢並說明,
    不然畫面會一直「搜尋中」到逾時。
  - `options` 要帶 `duration_ms`:雲端那台不知道在播什麼,不帶就標不出「比這首歌長幾秒」。
  - 逾時從 server **真的開始搜**才起算 70 秒 (冷啟動就要一分鐘)。切到這一頁會問一次 `state`,重開 app 也接得回搜尋中的工作。
  - 沒有時間軸的候選也能套用 (`plainLines`):只畫、不同步、不能點。
  - 端點的鍵是 **server 還原後的 (title, artist)**,不是 Spotify 給的原字串 —— 所以前端記 `lyricsMeta`
    (`/api/lyrics` 回應裡的那兩欄),用它去打 options/state/pick。
  - `optionJobs` 加了 **20 筆上限**:那個 Map 本來只增不減,每個 job 帶著五份完整歌詞,
    在雲端那台(512MB、公開端點)就是慢性漏。
  - `/api/lyrics/options/state` 多吃 **`brief=1`**(拔掉歌詞本體):一次搜尋要輪詢十幾次,
    每次夾帶五份完整歌詞就是幾百 KB 的行動網路流量,而手機在按下去之前不需要內文。
  - **自訂搜尋關鍵字 (2026-08-08)**:抽屜裡兩個輸入框,搜不到時自己打歌名/歌手 (桌面
    `lyrics-tools.js` 的 `manualSearchLyrics`)。手機比桌面更需要它 —— Spotify 給的常是羅馬字名,
    iTunes 還原失敗整首就查不到。server 端**本來就支援**,只是手機沒送那兩個參數。
    - **帶 `searchTitle`/`searchArtist` 就一定要一起帶 `force=1`**:`startOptionsJob` 對同一個
      `(artist,title)` 有現成的 job 就直接回傳,不 force 的話換了關鍵字什麼都不會發生,
      而且**沒有任何錯誤訊息**。
    - **`optQuery()` (state/pick 用的鍵) 不准帶自訂關鍵字** —— server 的 `jobKey` 就是
      `artist|||title`,帶別的進去 state/pick 就查不到那個 job。
    - **只有真的改過輸入框才帶**:帶了就是 server 那邊的 `explicit`,它刻意不寫快取
      (那兩張表的鍵是「正在播的這首」,而輸入框讓人打任何歌名)。沒改就不帶,快取照舊寫得進去。
    - 打過的關鍵字存 localStorage 的 `kanaric.mobile.search` (桌面 `search_overrides` 的手機版,
      那張表要 POST 所以搬不過來)。**只影響備選歌詞那條路** —— `/api/lyrics` 不吃 `searchTitle`;
      但挑中的那份本來就會寫進本機快取,所以效果一樣是持久的。改回歌名本身 = 清掉覆蓋。
  - **候選的格式標籤與桌面同一套三分法** (`optFormat`:逐字 / 逐行 / 純文字)。舊版只分
    LRC / 純文字,看不出哪一份帶逐字時間。**`brief=1` 只拔 `lyrics` 本體**,`hasWords`/`isSynced`
    本來就在回應裡,不必動 server。
  - **B1 允許清單多放行這三支 GET,限流各自分桶**:`options` 5/5 分鐘(最貴,實測 25.7 秒)、
    `options/state` **不計入**(不然輪詢會把自己擋掉)、`pick` 沿用 30/分。
    `/api/lyrics/custom` 這類寫入路由**維持 404**。
  - 回歸測試 `node tests/test_cloud_guard.js`(三支的 token 閘門 + 分桶限流 + 寫入路由仍是 404)。

**做過又移除的:鏡像模式** (2026-07-28,commit `8bef724` 加入、同日移除)。手機連 server 的
WebSocket 直接吃 `media_state` 廣播、不打 Spotify,角色跟靈動島一樣。**移除的理由不是它不好用,
是它要求手機連得到使用者的電腦**(當時是 VPN),違反零安裝。要翻實作看 git 歷史,不要重新提案。
(那次順手做的 `broadcastMediaState()` 節流留下來了,那是獨立的修正。)

### 雲端唯讀部署 (Render)

**為什麼存在**:使用者家裡沒有固網,電腦靠手機分享上網 —— 人一離開家,電腦就完全斷網,
行動版只剩 lrclib。所以「家裡放一台常開機器」那條路不成立,歌詞後端必須在雲端。

跑的是**同一份 `server.js`**,靠 `CLOUD_MODE=1` 開四個閘門,**桌面模式的行為一個字都不變**:

- **B1 允許清單 middleware** —— 放在同源守門**之前**。非 GET/HEAD 一律 404;只放行
  `/mobile/*` 與 `GET /api/lyrics`(要 `X-Kanaric-Token`);其餘**回 404 而不是 403**,
  連「有這條路但你沒權限」都不透露。`/api/settings`、`/api/restore`、`/api/db-clear`、
  `/api/llm-key` 因此在那台**根本不存在**,不必為了上雲做帳號系統。
  - `/` 與 `/mobile`(少了結尾斜線)**302 轉到 `/mobile/`**,使用者只要記一個網域。
    **是轉址不是把頁面搬到根路徑** —— 搬過去 `redirect_uri` 會變成 origin + `/`,而
    `<script src="pkce.js">` 那三支相對路徑會指到 `/pkce.js` 全部 404。用 302 不用 301,
    301 會被瀏覽器硬快取,以後想改就改不動。
  - **`MOBILE_TOKEN` 沒設定時一律 401**。不能只寫 `req.get(...) !== process.env.MOBILE_TOKEN` ——
    兩邊都是 `undefined` 會相等而放行,設定漏了就變成公開的免費歌詞 API 且沒有任何徵兆。
  - **限流是必要的不是防禦性程式**:每次 cache miss 都會打三家平台 + spawn 一個 Python 程序,
    被洗會吃光 512 MB 那台的 CPU,還可能害這台 IP 被三家封鎖。前端 `poll()` 本來就看得懂
    429 + `Retry-After`。
- **B2 綁 `0.0.0.0` 且用 Render 指定的 `PORT`**,不走 `findFreePort` —— 換一個 port,
  Render 探測不到會判定部署失敗。「不綁 0.0.0.0」那段註解的理由在雲端不成立(沒有寫入路由、沒有 key)。
- **B3 `PUBLIC_ORIGIN` 加進 `ALLOWED_ORIGINS`**:那台的頁面是它自己服務的(同源),
  Safari 對同源 GET 多半不送 `Origin`,但送了就會撞守門。
- **B4 `verifyClient` 一律回 false**:雲端沒有正當的 WebSocket 客戶端,而 upgrade 不經過
  express middleware,B1 擋不到它。

**中國三家從 `singapore` region 打得通,已實測** (2026-08-01,線上第一首歌的「歌詞來源」
是 NetEase)。這是上雲前最後一個未知數 —— 全不通的話那台只剩 lrclib,連中文譯文與逐字時間
都會整個沒有。動 region 之前要重驗這件事:線上看「歌詞來源」那一列寫什麼,
或直接在那台機器上跑 `python3 scripts/check_cn_reachability.py` (只要 requests + jaconv,
不必裝 fugashi/unidic;必須從 repo 根目錄跑)。

**已知落差,不是 bug**:
- 雲端**沒有 `word_corrections` / `artist_aliases`**(使用者定案不帶上去)。注音等於少掉最上面
  那一層(utaten + `_COMMON_READING` 仍在),手改過的那幾十個詞在雲端會回到自動讀音。
- **磁碟是暫時的**:Render 免費方案重啟就清空,歌詞快取每次都要重抓。它本來就是快取。
- **冷啟動 30~60 秒**(閒置 15 分鐘休眠)。前端等超過 3 秒會把狀態改成「喚醒伺服器中」,
  **刻意不加 timeout 中斷請求** —— 中斷了就永遠喚不醒。
  - 使用者端的解法是 **iOS 捷徑的自動化**(零程式改動):「當我打開 Spotify」→ 立即執行 →
    **「取得 URL 的內容」** 打 `https://<服務>.onrender.com/mobile/manifest.json?wake=1`。
    挑歌那幾十秒剛好拿來讓 Render 起來,切到 Kanaric 時歌詞多半已經抓得到。
    - **一定要選「立即執行」**(iOS 16.4+),否則 iOS 只推一則通知等使用者點,等於沒省到時間。
    - 動作只有「取得 URL 的內容」能用:它是唯一「在捷徑內部真的送出 GET 又不把人踢出 Spotify」的。
      「打開 URL」會跳去 Safari 顯示一坨 JSON;「URL」/「從輸入項目取得 URL」/「取得 URL 組件」
      根本不連網(分別是常數、抽取、字串拆解);「展開 URL」是追短網址的 redirect,語意不對而且
      `manifest.json` 沒有 redirect,行為不保證。
    - **打靜態檔不打 `/api/lyrics`**,理由同 `index.html` 裡那段喚醒 ping 的註解:那支會查 DB、
      spawn Python、對外打三家平台,拿它當喚醒可能害那台的 IP 被三家限流。

部署檔:`Dockerfile`(node:20-bookworm-slim + venv;`requirements.txt` 現場 `grep -v '^winrt'`,
**不維護第二份清單**,兩份一定會漂)、`.dockerignore`、`render.yaml`。
`server.js` 的 `venvPythonPath` 在 Linux 上找不到 `venv/Scripts/python.exe` 會 fallback 到 `python`,
Dockerfile 的 venv 正好讓 PATH 上有它 —— 零程式碼改動。

回歸測試 `node tests/test_cloud_guard.js`。**動到 B1~B4 任何一處都要跑它**,
而且 `tests/test_origin_guard.js`(非雲端)也要照舊全過,那是桌面模式沒被改壞的證明。

**規格 §6.1 那條最高風險已實測過關 (2026-07-28)**:iPhone 從主畫面圖示啟動、跑完整個
授權導回後仍在 standalone (`navigator.standalone === true`,沒有掉回 Safari)。整個 PWA
方案成立,不必再重測 —— 當時頁面上那列 `standalone` 是為這條驗收留的,**驗完已經拿掉**
(連同 `progress_ms`/`is_playing`/`track id` 三列除錯資訊),要重驗自己在 console 打一次就好。

- **這一頁不經過 Kanaric 的 API,只打 `accounts.spotify.com` 與 `api.spotify.com`。**
  所以同源守門一行都不用改:`express.static` 已經在服務 `public/`,頁面自己的 `<script src>`
  是 same-origin,而從授權頁導回來是「跨站頂層導覽 GET + `Sec-Fetch-Dest: document`」,
  正好命中守門既有的例外。
- **`redirect_uri` 由 `location.origin + location.pathname` 推出來**,同一份程式碼在
  `http://127.0.0.1:5720/mobile/`(loopback 是 Spotify 唯一不強制 HTTPS 的形式,而且**必須是
  IP 不能寫 localhost**)與 `https://<服務>.onrender.com/mobile/` 都正確 —— 兩條都要在
  Spotify Dashboard 註冊。結尾的 `index.html` 一定要剝掉,對不上就是 INVALID_CLIENT。
- Client ID 存 localStorage(公開值);`refresh_token` 存 localStorage、`access_token` 只在記憶體。
  **不可以引入 client secret**,PKCE 就是為了不需要它。
- **行動版打 `/api/lyrics` 是同源請求**(頁面由雲端那台自己服務),守門一行都不用改。
  規格 §4.1 寫的「加 CORS header」是錯的方向(開 CORS 等於自己拆掉那道牆)。桌面這台的
  `mobile_origin` 因此預設留空 —— 沒有任何外部來源需要放行。
