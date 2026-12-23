"""
中國音樂平台歌詞抓取 (網易雲 / QQ / 酷狗)

一次 API 回應同時給「日文歌詞」「中文譯文」,QQ 另外給「逐字時間 (QRC)」,
所以三樣東西一起抓回來,不用分開打網路。譯文與逐字時間用歌詞「文字」當 key
而非時間戳,因為歌詞可能來自 Lrclib,時間軸跟中國平台對不起來。

**曾經還抓過一條「逐音節羅馬字」軌當讀音提示,2026-08-05 移除。** 拿 utaten 的
人工注音當獨立裁判量了 161 首:羅馬字層動過的詞裡變對 95 / **變錯 193**,2:1 淨負。
機器產的羅馬字分不出 づ/ず、は/わ,轉回假名本來就有損。讀音提示現在只剩 utaten 那一層
(人標的),見 utaten.py 與 furigana_inject.get_hints()。**不要重新提案把它加回來。**
"""
import base64
import json
import re
import sys
import unicodedata
import zlib
from concurrent.futures import ThreadPoolExecutor

import lazy_requests as requests

import qrc_decrypt

TIMEOUT = 8
UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64)"

# 只留下日文/漢字/英數,用來比對兩邊的同一行歌詞
_STRIP = re.compile(r'[^\w぀-ヿ一-龯々]+')


def normalize_line(text: str) -> str:
    """把歌詞行正規化成比對用的 key (去空白與標點)"""
    return _STRIP.sub('', text or '')


def _pair_translations(pairs) -> dict:
    """
    (日文行, 譯文) 序列 -> {正規化後的日文行: 譯文}。三家來源的對齊方式不同
    (網易靠時間戳、酷狗/QQ 靠行序),但配對完之後都收斂成同一種形狀,所以只留這一份。

    兩種要丟掉的:
    - **譯文與原文相同** —— 網易的 tlyric 對沒翻譯的行 (英文副歌、間奏) 會原樣重複,
      留著會在畫面上變成同一句印兩次。
    - **正規化後是空的** —— QQ 的譯文軌對製作人員列會給 `//` 這種純標點佔位。
    """
    out = {}
    for jp_line, trans in pairs:
        key = normalize_line(jp_line)
        trans = (trans or '').strip()
        if not key or not trans or not normalize_line(trans) or normalize_line(trans) == key:
            continue
        out[key] = trans
    return out


def _name_key(text: str) -> str:
    """
    歌名/歌手名的比對鍵:全形半形先統一 (ＡＢＣ = ABC) 再正規化。
    **NFKC 只能加在這裡,不能加進 normalize_line** —— 那支的輸出是 lyrics_translations 的鍵,
    與 web-app/lib/translations.js 的 normalizeLine 必須逐字相同。
    """
    return normalize_line(unicodedata.normalize('NFKC', text or '')).lower()


def _loose_eq(query: str, found: str) -> bool:
    """正規化後互相包含就算命中 (歌名有 feat.、歌手名有樂團全稱等雜訊)"""
    q, f = _name_key(query), _name_key(found)
    return bool(q and f and (q in f or f in q))


# 版本尾綴:括號整塊、兩邊有空白的破折號之後、feat. 之後
_VERSION_TAIL = re.compile(r'\s*[(（\[【「『~〜].*$|\s+[-–—]\s+.*$|\s+(?:feat|ft)\.?\s.*$', re.I)


def _title_rank(query, found) -> int:
    """0 = 完全同名、1 = 只差版本尾綴 ((Live)、feat. …)、2 = 只是互相包含 (夜 / 夜に駆ける)"""
    if query is None or _name_key(query) == _name_key(found):
        return 0
    q, f = (_name_key(_VERSION_TAIL.sub('', unicodedata.normalize('NFKC', t or ''))) for t in (query, found))
    return 1 if q and q == f else 2


def _title_matches(query: str, found: str) -> bool:
    """
    確認搜尋結果真的是這首歌。歌詞抓錯整首都毀了,比讀音錯嚴重得多,
    所以正規化後兩邊必須互相包含才算數。
    """
    return _loose_eq(query, found)


def _pick_song(candidates, artist, duration=None, title=None):
    """
    從搜尋結果挑一首。candidates 為 [(song, 標題, 歌手, 時長秒)],呼叫端已先過 _title_matches。

    光比標題不夠:翻唱、同名曲、live 版都會撞。有歌手就比歌手,有時長就比時長 (±3 秒),
    兩者都只當「加分」,排序時平手就保留平台自己的相關性順序。

    歌手不合時**時長是唯一的證據**,所以要對得上 (同一個 ±3 秒) 才收;單憑歌手不合就退貨
    會誤殺太多 (歌手名在各平台寫法差異大,所以才有 artist_aliases 這張表),但放寬到 ±10 秒
    等於沒有把關 —— 神はサイコロを振らない 的「初恋」(239 秒) 就是這樣被判成林志美的粵語
    同名曲 (230 秒,差 9 秒),整首歌詞完全不對。沒有時長資訊時仍照舊放行。

    歌名只是互相包含的 (「夜」搜到「夜に駆ける」) 不算同一首,要另外有證據:有時長就要 ±3 秒,
    沒有時長就要歌手合。只差版本尾綴的不受這條限制。

    **artist 給空字串 + 有時長 = 只用歌名再試的那條路** (歌手寫法各平台差太多時):沒有歌手可以
    佐證,所以歌名要完全相同而且時長 ±1 秒。
    """
    def dur_gap(f_dur):
        return abs(f_dur - duration) if duration and f_dur else None

    def dur_ok(f_dur):
        gap = dur_gap(f_dur)
        return gap is not None and gap <= 3

    def plausible(item):
        _, f_title, f_artist, f_dur = item
        rank = _title_rank(title, f_title)
        if not artist and duration:
            return rank == 0 and f_dur and dur_gap(f_dur) <= 1
        if rank < 2:
            return True
        return dur_ok(f_dur) if dur_gap(f_dur) is not None else _loose_eq(artist, f_artist)

    candidates = [c for c in candidates if plausible(c)]
    if not candidates:
        return None

    def rank(item):
        _, f_title, f_artist, f_dur = item
        gap = dur_gap(f_dur)
        grade = 2 if gap is None or gap > 10 else 1 if gap > 3 else 0
        t_rank = _title_rank(title, f_title)
        return (not _loose_eq(artist, f_artist), t_rank == 2, grade, t_rank)

    best = min(range(len(candidates)), key=lambda i: rank(candidates[i]) + (i,))
    song, _, f_artist, f_dur = candidates[best]

    if duration and f_dur and not _loose_eq(artist, f_artist) and not dur_ok(f_dur):
        return None  # 歌手不合,時長也對不上 —— 幾乎確定是別首歌

    return song


# 歌手對得上、時長卻差超過這麼多秒 = 多半是另一個版本 (Live、試聽片段)
WEAK_GAP = 15


def _matched(cands, song, duration=None) -> dict:
    """
    配到的是哪一首 (備選歌詞清單要顯示)。weak = 時長差太多:先問別家,都沒有才用 ——
    直接丟掉的話,只有這種版本的歌會變成找不到。
    """
    _, f_title, f_artist, f_dur = next(c for c in cands if c[0] is song)
    return {"title": f_title, "artist": f_artist, "duration": f_dur,
            "weak": bool(duration and f_dur and abs(f_dur - duration) > WEAK_GAP)}


def _parse_lrc(text: str) -> dict:
    """LRC -> {時間(秒, 取到 0.1): 歌詞}"""
    out = {}
    for line in (text or '').split('\n'):
        m = re.match(r'\[(\d+):(\d+)[.:](\d+)\](.*)', line)
        if not m:
            continue
        ts = round(int(m.group(1)) * 60 + int(m.group(2)) + float('0.' + m.group(3)), 1)
        body = m.group(4).strip()
        if body:
            out[ts] = body
    return out


def _fetch_netease(artist: str, title: str, duration=None) -> dict:
    """網易雲：搜尋 -> 取 lrc + romalrc,用網易自己的時間戳把日文行與羅馬字行接起來"""
    headers = {"User-Agent": UA, "Referer": "https://music.163.com"}
    resp = requests.get(
        "https://music.163.com/api/search/get",
        params={"type": 1, "limit": 5, "s": f"{title} {artist}".strip()},
        headers=headers, timeout=TIMEOUT,
    )
    songs = (resp.json().get("result") or {}).get("songs") or []
    cands = [
        (s,
         s.get("name", ""),
         ' '.join(a.get("name", "") for a in (s.get("artists") or [])),
         (s.get("duration") or 0) / 1000.0)  # 網易的 duration 是毫秒
        for s in songs if _title_matches(title, s.get("name", ""))
    ]
    song = _pick_song(cands, artist, duration, title)
    if not song:
        return {}

    lyric = requests.get(
        "https://music.163.com/api/song/lyric",
        params={"id": song["id"], "lv": 1, "tv": -1},
        headers=headers, timeout=TIMEOUT,
    ).json()
    lrc = (lyric.get("lrc") or {}).get("lyric") or ''
    if not lrc:
        return {}

    # 譯文:tlyric 是另一份帶時間戳的 LRC,用主歌詞的時間戳對齊
    jp = _parse_lrc(lrc)
    trans_lrc = _parse_lrc((lyric.get("tlyric") or {}).get("lyric") or '')
    translations = _pair_translations(
        (jp_line, trans_lrc[ts]) for ts, jp_line in jp.items() if ts in trans_lrc
    )

    return {"lyrics": lrc, "translations": translations, "source": "NetEase",
            "matched": _matched(cands, song, duration)}


# krc 是 XOR + zlib 壓縮過的,這把金鑰是公開的固定值
_KRC_KEY = bytes([0x40, 0x47, 0x61, 0x77, 0x5e, 0x32, 0x74, 0x47,
                  0x51, 0x36, 0x31, 0x2d, 0xce, 0xd2, 0x6e, 0x69])


def _krc_to_lrc(krc_lines: list) -> str:
    """
    krc 主軌 -> 標準 LRC。
    krc 行格式:[起始毫秒,長度毫秒]<偏移,長度,0>字<偏移,長度,0>字
    """
    out = []
    for start_ms, text in krc_lines:
        total = start_ms / 1000.0
        out.append(f"[{int(total // 60):02d}:{total % 60:05.2f}]{text}")
    return '\n'.join(out)


def _fetch_kugou(artist: str, title: str, duration=None) -> dict:
    """酷狗：krc 內含 language 軌,type=0 是逐音節羅馬字,行序與主歌詞一一對應"""
    headers = {"User-Agent": UA}
    # 這幾個端點的 https 憑證主機名對不上,只能走 http
    found = requests.get(
        "http://mobilecdn.kugou.com/api/v3/search/song",
        params={"format": "json", "keyword": f"{title} {artist}".strip(), "page": 1, "pagesize": 5},
        headers=headers, timeout=TIMEOUT,
    ).json()
    info = (found.get("data") or {}).get("info") or []
    cands = [
        (s, s.get("songname", ""), s.get("singername", ""), float(s.get("duration") or 0))
        for s in info if _title_matches(title, s.get("songname", ""))
    ]
    song = _pick_song(cands, artist, duration, title)
    if not song:
        return {}

    cand = requests.get(
        "http://krcs.kugou.com/search",
        params={"ver": 1, "man": "yes", "client": "mobi", "hash": song["hash"]},
        headers=headers, timeout=TIMEOUT,
    ).json().get("candidates") or []
    if not cand:
        return {}

    dl = requests.get(
        "http://lyrics.kugou.com/download",
        params={"ver": 1, "client": "pc", "id": cand[0]["id"],
                "accesskey": cand[0]["accesskey"], "fmt": "krc", "charset": "utf8"},
        headers=headers, timeout=TIMEOUT,
    ).json()
    if not dl.get("content"):
        return {}

    raw = base64.b64decode(dl["content"])
    # 前 4 bytes 是 "krc1" 檔頭,之後才是加密內容
    krc = zlib.decompress(
        bytes(b ^ _KRC_KEY[i % 16] for i, b in enumerate(raw[4:]))
    ).decode("utf-8", "ignore")

    # 抽出主歌詞行:去掉逐字時間標記,只留起始時間與文字
    jp_lines = []
    for line in krc.split('\n'):
        m = re.match(r'^\[(\d+),\d+\](.*)$', line)
        if not m:
            continue
        jp_lines.append((int(m.group(1)), re.sub(r'<[^>]*>', '', m.group(2)).strip()))
    if not jp_lines:
        return {}

    # language 軌:type=1 是翻譯 (type=0 是羅馬字,已不再使用)。行序與主歌詞對齊
    translations = {}
    lang_tag = re.search(r'\[language:(.*?)\]', krc)
    if lang_tag:
        lang = json.loads(base64.b64decode(lang_tag.group(1)).decode("utf-8"))
        rows = next(
            (t.get("lyricContent") or [] for t in lang.get("content", []) if t.get("type") == 1),
            []
        )
        # 翻譯軌的每一列本身就是完整一句,但格式是 list
        translations = _pair_translations(
            (jp_line, ''.join(row)) for (_, jp_line), row in zip(jp_lines, rows)
        )

    return {"lyrics": _krc_to_lrc(jp_lines), "translations": translations, "source": "Kugou",
            "matched": _matched(cands, song, duration)}


def _qrc_lines(text: str) -> list:
    """QRC 主體 -> [(起始毫秒, 去掉逐字標記的文字)]。順便濾掉 [ti:]/[kana:] 之類的檔頭"""
    out = []
    for line in (text or '').split('\n'):
        m = re.match(r'^\[(\d+),\d+\](.*)$', line)
        if m:
            out.append((int(m.group(1)), re.sub(r'\(\d+,\d+\)', '', m.group(2)).strip()))
    return out


def _qrc_flow(text: str) -> dict:
    """
    QRC 主體 -> 整首歌的逐字時間流 {"flow": 正規化字元, "ms": [每字的絕對毫秒]}。

    QRC 的逐字標記寫在文字**後面**:`[0,529]Lemon - (0,33)米(33,66)津(99,33)`,
    括號裡是 (絕對起始毫秒, 長度毫秒)。一個 token 不一定只有一個字 (`Lemon - ` 是一個),
    所以 token 內把長度平均分給 normalize_line 保留下來的字元。

    刻意不逐行存:呼叫端 (web-app/lib/word-times.js) 要拿它去比對「當下的 cache.lyrics」,
    而兩邊的斷句常常不同 (網易切短行、QQ 併長行)。串成一條流再單調前進比對,
    實測行覆蓋率從 62% 拉到 98%。
    """
    flow, ms = [], []
    for line in (text or '').split('\n'):
        m = re.match(r'^\[(\d+),\d+\](.*)$', line)
        if not m:
            continue
        for tok in re.finditer(r'(.*?)\((\d+),(\d+)\)', m.group(2)):
            chars = normalize_line(tok.group(1))
            if not chars:
                continue
            start, dur = int(tok.group(2)), int(tok.group(3))
            step = dur / len(chars)
            for i, c in enumerate(chars):
                flow.append(c)
                ms.append(int(start + i * step))
    return {"flow": ''.join(flow), "ms": ms} if flow else {}


def _qq_plain_track(resp: str, tag: str) -> str:
    """取出某一軌的原始內容 (不解密)。譯文軌是明文 LRC,拿到就能直接餵 _parse_lrc"""
    m = re.search(rf'<{tag}[^>]*><!\[CDATA\[(.*?)\]\]></{tag}>', resp, re.S)
    return m.group(1).strip() if m else ''


def _qq_raw(resp: str, tag: str) -> str:
    """從 lyric_download 的回應裡取出某一軌並解密,回傳仍帶逐字標記的原始 QRC 主體"""
    m = re.search(rf'<{tag}[^>]*><!\[CDATA\[(.*?)\]\]></{tag}>', resp, re.S)
    if not m or not m.group(1).strip():
        return ''
    try:
        plain = qrc_decrypt.decrypt_qrc(m.group(1).strip())
    except Exception:
        return ''  # 翻譯軌有時是明文 LRC 而非 hex,解不開很正常
    # QRC 可能再包一層 XML,真正的內容在 LyricContent 屬性裡
    inner = re.search(r'LyricContent="(.*?)"', plain, re.S)
    return inner.group(1) if inner else plain


def _qq_track(resp: str, tag: str) -> list:
    """從 lyric_download 的回應裡取出某一軌並解密。空軌或解不開就回 []"""
    return _qrc_lines(_qq_raw(resp, tag))


def _qq_lyrics(song_id) -> dict:
    """用 QQ 的數字 musicid 取歌詞 + 羅馬字提示 + 譯文"""
    r = requests.post(
        "https://c.y.qq.com/qqmusic/fcgi-bin/lyric_download.fcg",
        data={"version": "15", "miniversion": "82", "lrctype": "4", "musicid": str(song_id)},
        headers={"User-Agent": UA, "Referer": "https://y.qq.com/"}, timeout=TIMEOUT,
    )
    # 這支端點不回 charset,requests 就猜成 ISO-8859-1。content/contentroma 是 hex ASCII 不受影響,
    # 但譯文軌 (contentts) 是明文 UTF-8,不指定就整段變亂碼。
    r.encoding = "utf-8"
    resp = r.text.replace("<!--", "").replace("-->", "")

    raw = _qq_raw(resp, "content")
    jp_lines = _qrc_lines(raw)
    if not jp_lines:
        return {}

    # 譯文軌實測是「明文標準 LRC」而非加密 QRC,所以不能走 _qq_track (它只解 QRC 那種
    # [起始毫秒,長度] 格式)。用時間戳跟主歌詞對齊,同網易 tlyric 的做法。
    trans_lrc = _parse_lrc(_qq_plain_track(resp, "contentts"))
    translations = _pair_translations(
        (jp_line, trans_lrc[round(start_ms / 1000.0, 1)])
        for start_ms, jp_line in jp_lines
        if round(start_ms / 1000.0, 1) in trans_lrc
    )

    return {"lyrics": _krc_to_lrc(jp_lines), "word_times": _qrc_flow(raw),
            "translations": translations, "source": "QQMusic"}


def _fetch_qqmusic(artist: str, title: str, duration=None) -> dict:
    """
    QQ 音樂:三家裡**唯一**給得出逐字時間的 (QRC),所以逐字卡拉OK整個功能靠它。

    注意:搜尋端點 (u.y.qq.com) 限流很兇,連打幾次就開始回空結果。被限流時就當作沒找到、
    自然降級,不必特別處理 —— 但那也代表逐字時間不能因為一次空結果就寫負快取
    (見 pytools._stash)。

    **module 是 DoSearchForQQMusicMobile 不是 ...Desktop。** Desktop 那支已經對任何字串都
    回 0 筆 (code 仍然是 0,不報錯,就是空 list) —— 純中文歌 `晴天 周杰伦` 也一樣,所以不是
    限流也不是日文的問題。它靜默死掉的期間 QQ 這一家等於整個不存在:歌詞快取裡 QQ 佔 0 首,
    逐字時間也一筆都拿不到。Mobile 那支同一句回 10 筆,結果放在
    `req.data.body.item_song` (欄位是 title 不是 name),其餘欄位形狀相同。
    """
    body = {
        "comm": {"ct": 19, "cv": 1859, "uin": "0"},  # 少了這塊會被回 code 2001
        "req": {
            "method": "DoSearchForQQMusicMobile",
            "module": "music.search.SearchCgiService",
            "param": {"num_per_page": 20, "page_num": 1, "query": f"{title} {artist}".strip(),
                      "search_type": 0, "grp": 1},
        },
    }
    found = requests.post(
        "https://u.y.qq.com/cgi-bin/musicu.fcg", json=body,
        headers={"User-Agent": UA, "Referer": "https://y.qq.com/"}, timeout=TIMEOUT,
    ).json()
    data = (((found.get("req") or {}).get("data") or {}).get("body") or {})
    songs = data.get("item_song") or (data.get("song") or {}).get("list") or []
    cands = [
        (s, s.get("title") or s.get("name", ""),
         '/'.join(a.get("name", "") for a in (s.get("singer") or [])),
         float(s.get("interval") or 0))  # interval 單位是秒
        for s in songs if _title_matches(title, s.get("title") or s.get("name", ""))
    ]
    song = _pick_song(cands, artist, duration, title)
    if not song:
        return {}

    result = _qq_lyrics(song["id"])
    if result:
        result["matched"] = _matched(cands, song, duration)
    return result


# 順序即 fetch() 的嘗試順序。QQ 排在酷狗前面:只有它給得出逐字時間,
# 被限流時自然落到酷狗,所以酷狗仍留著當保底。
_SOURCES = {"NetEase": _fetch_netease, "QQMusic": _fetch_qqmusic, "Kugou": _fetch_kugou}


def _try_source(name, artist, title, duration, failed):
    """問一家。連不上/格式壞掉記進 failed —— 呼叫端要分得出「沒有這首」與「沒問到」"""
    try:
        return _SOURCES[name](artist, title, duration)
    except Exception as e:
        print(f"[cn_music] {name} failed: {e}", file=sys.stderr)
        if failed is not None:
            failed.append(name)
        return {}


def fetch(artist: str, title: str, source: str = "auto", duration=None, failed=None) -> dict:
    """
    抓歌詞。source 可指定先問哪一家,沒有就依序往下問到有結果為止。
    任何一步失敗都退到下一個來源,全掛就回 {}。時長差太多的 (weak) 留到三家都問完才用。
    結果的 none = 這次問過、確定沒有這首的來源 (server 換一家重問時不必再問它們)。

    先問 QQ 時第二家同時問:QQ 常常沒有這首 (它排前面只為了逐字時間),依序就是白等一趟。
    採用順序不變,QQ 有的話第二家那份直接不用。
    """
    if source in _SOURCES:
        order = [source] + [s for s in _SOURCES if s != source]
    else:
        order = list(_SOURCES)

    ahead = {}
    if order[0] == "QQMusic":
        # 不用 with:它離開時會等第二家跑完
        pool = ThreadPoolExecutor(max_workers=2)
        ahead = {n: pool.submit(_try_source, n, artist, title, duration, failed) for n in order[:2]}
        pool.shutdown(wait=False)

    weak, none = {}, []
    for name in order:
        result = ahead[name].result() if name in ahead else _try_source(name, artist, title, duration, failed)
        if result.get("lyrics"):
            if not result.get("matched", {}).get("weak"):
                return {**result, "none": none}
            weak = weak or result
        elif name not in (failed or []):
            none.append(name)
    return {**weak, "none": none} if weak else {}


def fetch_all(artist: str, title: str, duration=None, failed=None) -> list:
    """每個平台各抓一筆,給備選歌詞視窗用。三家並行,結果照 _SOURCES 的順序 (不是完成先後)"""
    with ThreadPoolExecutor(max_workers=len(_SOURCES)) as pool:
        results = list(pool.map(
            lambda name: _try_source(name, artist, title, duration, failed), _SOURCES))
    return [r for r in results if r.get("lyrics")]


def _selftest():
    # (song, 標題, 歌手, 時長秒);呼叫端已過濾標題,這裡只驗歌手/時長的取捨
    real = ({"id": 1}, "夏風に溶ける", "りりあ。", 240.0)
    cover = ({"id": 2}, "夏風に溶ける", "某某翻唱", 300.0)

    # 歌手命中的優先,即使排在後面
    assert _pick_song([cover, real], "りりあ。")["id"] == 1
    # 沒有歌手線索時,時長對得上的勝出
    assert _pick_song([cover, real], "", 241.0)["id"] == 1
    # 歌手時長都對不上 -> 寧缺勿錯
    assert _pick_song([cover], "りりあ。", 240.0) is None
    # 但只有歌手不合 (沒時長可佐證) 仍然放行,歌手名各平台寫法差太多
    assert _pick_song([cover], "りりあ。")["id"] == 2
    # 時長差在容忍範圍內,歌手不合也放行
    assert _pick_song([({"id": 3}, "x", "別名寫法", 242.0)], "りりあ。", 240.0)["id"] == 3
    assert not _pick_song([], "a", 1)
    # 全形半形當成同名;歌詞鍵 normalize_line 不受影響
    assert _loose_eq("ＡＢＣ", "ABC") and normalize_line("ＡＢＣ") != "ABC"
    # 「夜」不是「夜に駆ける」:時長不合就丟、沒時長要歌手合;完全同名的優先
    yoru = ({"id": 4}, "夜に駆ける", "YOASOBI", 261.0)
    exact = ({"id": 5}, "夜", "ヨルシカ", 200.0)
    assert _pick_song([yoru], "ヨルシカ", 200.0, "夜") is None
    assert _pick_song([yoru], "ヨルシカ", None, "夜") is None
    assert _pick_song([({"id": 6}, "夜に駆ける", "ヨルシカ", 0), exact], "ヨルシカ", None, "夜")["id"] == 5
    # 只差版本尾綴的照收
    assert _pick_song([({"id": 7}, "夜 (Live)", "ヨルシカ", 220.0)], "ヨルシカ", 200.0, "夜")["id"] == 7
    # 同歌手:時長近的優先;差超過 15 秒標成 weak
    far, near = ({"id": 8}, "夜", "ヨルシカ", 147.0), ({"id": 9}, "夜", "ヨルシカ", 206.0)
    assert _pick_song([far, near], "ヨルシカ", 200.0, "夜")["id"] == 9
    assert _matched([far], far[0], 200.0)["weak"] and not _matched([near], near[0], 200.0)["weak"]
    # 只用歌名再試:完全同名而且 ±1 秒
    assert _pick_song([exact], "", 200.6, "夜")["id"] == 5
    assert _pick_song([exact], "", 202.0, "夜") is None
    assert _pick_song([yoru], "", 261.0, "夜") is None

    # weak 的那份要等三家都問完才用;失敗的來源記進 failed
    saved = dict(_SOURCES)
    try:
        def boom(*_):
            raise OSError("offline")
        _SOURCES.update(
            NetEase=lambda *_: {"lyrics": "w", "source": "NetEase", "matched": {"weak": True}},
            QQMusic=boom, Kugou=lambda *_: {"lyrics": "k", "source": "Kugou"})
        bad = []
        assert fetch("a", "t", "NetEase", 1, bad)["source"] == "Kugou" and bad == ["QQMusic"]
        assert [r["source"] for r in fetch_all("a", "t")] == ["NetEase", "Kugou"]
        _SOURCES["Kugou"] = lambda *_: {}
        assert fetch("a", "t", "NetEase")["source"] == "NetEase"
    finally:
        _SOURCES.update(saved)
    print("cn_music selftest ok")


if __name__ == "__main__":
    if sys.argv[1:2] == ["selftest"]:
        _selftest()
        sys.exit(0)
    artist = sys.argv[1] if len(sys.argv) > 2 else "サカナクション"
    title = sys.argv[2] if len(sys.argv) > 2 else "新宝島"
    source = sys.argv[3] if len(sys.argv) > 3 else "auto"
    r = fetch(artist, title, source)
    if not r:
        print(f"{artist} - {title}: 沒有結果", file=sys.stderr)
        sys.exit(1)
    lines = r["lyrics"].strip().split('\n')
    print(f"{artist} - {title} [{r['source']}]: {len(lines)} 行歌詞, "
          f"{len(r.get('translations') or {})} 筆譯文, "
          f"{'有' if r.get('word_times') else '沒有'}逐字時間", file=sys.stderr)
    print('\n'.join(lines[:3]))
