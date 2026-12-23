"""
歌詞搜尋備用模組
當主要的 syncedlyrics 庫找不到合適結果，或需要取得其他來源的歌詞時，
此腳本作為 CLI 供其他語言(或需要獨立執行時)呼叫，主要封裝了 QQMusic 等搜尋邏輯。
"""
import sys
import os
import re
import json
import threading
import time
import syncedlyrics
import requests
from concurrent.futures import ThreadPoolExecutor, wait

# 平假名/片假名 (日文獨有)。iTunes 日區還原只在結果含假名時才採用,
# 中文歌正確名沒假名,避免被日區隨便一個 hit 帶偏。
def _has_kana(s):
    return bool(re.search(r'[぀-ヿ]', s or ''))

# QQ 音樂歌詞由 cn_music.py 的 musicu.fcg 端點處理,這裡不再自行抓 QQ。

def fetch_single_provider(query, provider):
    """透過 syncedlyrics 套件向單一供應商請求歌詞"""
    try:
        return syncedlyrics.search(query, providers=[provider])
    except Exception as e:
        print(f"[fallback] {provider} failed: {e}", file=sys.stderr)
        return None


# server 端 30 秒就砍掉整支 (PY_TIMEOUT_MS),砍掉 = 已經找到的也一起沒了。
# 所以自己先在 25 秒收手,把手上有的交出去
GATHER_BUDGET = 25


def gather_providers(providers, queries, budget=None, failed=None):
    """
    每一家 provider 問到第一個命中的 query 變體為止,回 {provider: 歌詞或 None}。

    **四家是並行的,不要改回依序 for。** 它們互不相依,而 `--all` 這條路要收集全部候選、
    沒有早退,依序就只是把延遲加起來 —— 實測整支備選歌詞搜尋 15.6 秒裡有 11 秒全在這裡
    (而且那一次四家一筆都沒回)。內層的 query 變體迴圈**維持依序**:那是有優先度的
    (原名 → 羅馬字 → …),第一個命中就該收。

    回傳是 dict 而不是 list,呼叫端一律照 `providers` 的順序重組 —— source 名稱會顯示在
    UI 的來源標示上,照完成先後收就是每次跑排出來不一樣 (同 server.js searchOptions 的桶子)。

    budget 秒內沒回來的那家當作沒有 (記進 failed),不等它。
    """
    def first_hit(p):
        for q_title, q_artist in queries:
            lyric = fetch_single_provider(f"{q_title} {q_artist}", p)
            if lyric:
                return lyric
        return None

    if not providers:
        return {}
    # fetch_single_provider 自己把例外吞掉了,所以 result() 不會炸出來。
    # 不用 with:它離開時會等所有執行緒跑完,時間預算就沒有意義了
    pool = ThreadPoolExecutor(max_workers=len(providers))
    futures = {p: pool.submit(first_hit, p) for p in providers}
    done, _ = wait(futures.values(), timeout=budget)
    pool.shutdown(wait=False, cancel_futures=True)
    if failed is not None:
        failed += [p for p in providers if futures[p] not in done]
    return {p: (f.result() if f in done else None) for p, f in futures.items()}

from cn_music import _name_key
from utils import text_to_romaji_query, romaji_to_hiragana
from db import db

def generate_queries(t, a):
    """
    同一首歌的幾種搜尋寫法,有優先度 (第一個命中就收)。**原名永遠第一個。**

    - 羅馬字寫法只在含假名時加:純漢字的歌名轉出來常是中文歌 (告白氣球 → kokuhaku kikyuu)。
    - 平假名寫法只在整串都轉得乾淨時加:英文歌名會轉成「lえもん」「しゃぺ おf よう」這種
      不存在的字串,每一個都是白打的請求。
    """
    a = db.get_artist_alias(a)   # 先過濾別名

    queries = []
    def add_q(qt, qa):
        if qt and qa and (qt, qa) not in queries:
            queries.append((qt, qa))

    def hira(s):
        h = romaji_to_hiragana(s)
        return h if h and h != s and not re.search(r'[a-zA-Z]', h) else None

    def romaji(s):
        return text_to_romaji_query(s) if _has_kana(s) else None

    ht, ha, rt, ra = hira(t), hira(a), romaji(t), romaji(a)

    add_q(t, a)
    add_q(t, ha)
    add_q(ht, ha)
    add_q(ht, a)
    if rt:
        add_q(rt, a)
        add_q(rt.replace(" ", ""), a)
    add_q(t, ra)
    if rt:
        add_q(rt, ra)
        add_q(rt.replace(" ", ""), ra)
    return queries


def fits_duration(lyric, duration):
    """歌詞最後一個時間戳超過曲長 5 秒以上 = 一定是別首歌 (或別的版本)。沒有時長或沒有時間軸就放行"""
    stamps = re.findall(r'\[(\d+):(\d+(?:\.\d+)?)\]', lyric or '')
    return not duration or not stamps or max(int(m) * 60 + float(s) for m, s in stamps) <= duration + 5


def itunes_jp_name(title, artist, duration=None):
    """
    iTunes 日區登記的 (歌名, 歌手)。沒有、跟原本一樣、或不含假名都回 None。

    **一定要核對是不是同一首**:iTunes 對查不到的字串照樣回一首熱門歌 (不存在的歌名 → Eve 的
    ドラマツルギー),照收就會存成別人的歌詞。有長度就看長度 (±3 秒,同 server.js 的
    itunesJpTitle);沒有才看歌手 —— 只看歌手擋不住同一位歌手的別首歌。
    """
    try:
        resp = requests.get("https://itunes.apple.com/search", timeout=5, params={
            "term": f"{title} {artist}", "entity": "song", "limit": 1, "country": "jp"})
        hits = resp.json().get("results", []) if resp.status_code == 200 else []
        if hits:
            name = (hits[0].get("trackName", title), hits[0].get("artistName", artist))
            ms = hits[0].get("trackTimeMillis")
            if duration and ms:
                same = abs(ms / 1000 - duration) <= 3
            else:
                got, want = _name_key(name[1]), _name_key(artist)
                same = bool(got and want) and (got in want or want in got)
            if same and name != (title, artist) and any(map(_has_kana, name)):
                return name
    except Exception as e:
        print(f"[fallback] iTunes failed: {e}", file=sys.stderr)
    return None


def first_match(queries, providers, duration=None):
    """
    回 (歌詞, provider),依 queries × providers 的順序取第一個長度合理的。
    一次問三個:都沒有的歌要把 6 種寫法全問完,依序是 9 秒。採用順序不變 (pool.map 照順序給)。
    """
    pairs = [(f"{t} {a}", p) for t, a in queries for p in providers]
    pool = ThreadPoolExecutor(max_workers=3)
    try:
        for (_, p), lyric in zip(pairs, pool.map(lambda x: fetch_single_provider(*x), pairs)):
            if lyric and fits_duration(lyric, duration):
                return lyric, p
        return None, None
    finally:
        pool.shutdown(wait=False, cancel_futures=True)


# Megalobiz 不在裡面:585 首歌只中過 1 首,每次還要多等 2 秒。
# Kugou / QQMusic 由 cn_music.py 處理,syncedlyrics 不認得
PROVIDERS = ["NetEase", "Lrclib", "Musixmatch"]


def main():
    """
    pytools.py fallback <title> <artist> [--all] [--duration=秒],結果印成一行 JSON。
    --all 收集每一家的候選 (備選歌詞視窗);沒有就是主歌詞的備援,找到一份就停。
    """
    if len(sys.argv) < 3:
        print(json.dumps({"success": False, "error": "Missing title or artist"}))
        return

    title, artist, flags = sys.argv[1], sys.argv[2], sys.argv[3:]
    duration = next((float(f.split("=", 1)[1]) for f in flags if f.startswith("--duration=")), None)

    if "--all" in flags:
        deadline = time.monotonic() + GATHER_BUDGET
        failed = []
        # 各家並行,見 gather_providers
        hits = gather_providers(PROVIDERS, generate_queries(title, artist), GATHER_BUDGET, failed)
        results = [{"lyrics": hits[p], "source": p} for p in PROVIDERS if hits[p]]
        if not results and deadline - time.monotonic() > 6:   # iTunes 自己最多 5 秒
            name = itunes_jp_name(title, artist, duration)
            if name:
                hits = gather_providers(PROVIDERS, generate_queries(*name), deadline - time.monotonic(), failed)
                results = [{"lyrics": hits[p], "source": f"iTunes_Fallback({p})"} for p in PROVIDERS if hits[p]]
        print(json.dumps({"success": True, "results": results, "failed": sorted(set(failed))}), flush=True)
        # 還有執行緒卡在網路上的話,直譯器結束前會等它 —— 結果已經印了,直接走人
        if threading.active_count() > 1:
            os._exit(0)
        return

    # 主路徑只剩 Musixmatch:NetEase / Lrclib 由 server 用自己的 client 查過了 (那邊核對得到歌名與
    # 時長),syncedlyrics 只會拿字串搜尋第一筆,會配到同一位歌手的別首歌。
    # 換成 iTunes 日文原名之後 server 那邊沒查過這個名字,所以三家都問。
    lyric, source = first_match(generate_queries(title, artist), ["Musixmatch"], duration)
    if not lyric:
        name = itunes_jp_name(title, artist, duration)
        if name:
            lyric, p = first_match([name], PROVIDERS, duration)
            source = f"iTunes_Fallback({p})"
    if lyric:
        print(json.dumps({"success": True, "lyrics": lyric, "source": source}))
    else:
        print(json.dumps({"success": False, "error": "Not found"}))
    sys.stdout.flush()
    if threading.active_count() > 1:   # 同 --all:不等還卡在網路上的
        os._exit(0)


if __name__ == "__main__":
    main()
