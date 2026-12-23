"""
search_fallback.gather_providers 的回歸測試。

  venv\\Scripts\\python.exe tests/test_fallback_parallel.py

釘住兩件事:
  1. **四家真的並行** —— 依序的話備選歌詞搜尋 15.6 秒裡有 11 秒是白等的。
  2. **結果照 providers 的順序,不照完成先後** —— source 名稱會顯示在 UI 的來源標示上,
     照完成先後收就是每次跑排出來不一樣 (慢的那家先回時最明顯)。

不打真的網路:把 fetch_single_provider 換成會睡覺的假貨。
"""
import os
import sys
import time

if sys.stdout.encoding and sys.stdout.encoding.lower() != 'utf-8':
    sys.stdout.reconfigure(encoding='utf-8')   # 繁中 Windows 預設 cp950,中文訊息會變亂碼

sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', 'python'))

import search_fallback

failed = 0


def check(ok, label, detail=""):
    global failed
    if not ok:
        failed += 1
    print(f"{'PASS' if ok else 'FAIL'}  {label}{': ' + detail if detail else ''}")


PROVIDERS = ["NetEase", "Lrclib", "Musixmatch", "Megalobiz"]
QUERIES = [("歌名", "歌手"), ("romaji", "artist")]

# 每家的 (延遲秒數, 哪一個 query 變體才命中 / None = 這家沒有)
PLAN = {
    "NetEase":   (0.6, None),   # 最慢又沒東西 —— 依序的話它會擋住後面三家
    "Lrclib":    (0.2, 0),
    "Musixmatch": (0.2, 1),     # 第一個變體沒中,第二個才中
    "Megalobiz": (0.1, None),
}

calls = []


def fake_fetch(query, provider):
    delay, hit_idx = PLAN[provider]
    time.sleep(delay)
    calls.append((provider, query))
    if hit_idx is None:
        return None
    return f"[{provider}] lyrics" if query == f"{QUERIES[hit_idx][0]} {QUERIES[hit_idx][1]}" else None


search_fallback.fetch_single_provider = fake_fetch

t0 = time.monotonic()
hits = search_fallback.gather_providers(PROVIDERS, QUERIES)
elapsed = time.monotonic() - t0

# 一家自己要花的時間:命中前的每個變體都要問一次,沒命中的得把變體走完
cost = {p: PLAN[p][0] * (len(QUERIES) if PLAN[p][1] is None else PLAN[p][1] + 1)
        for p in PROVIDERS}
sequential = sum(cost.values())   # 依序 = 相加
slowest = max(cost.values())      # 並行 = 最慢那家

# 門檻取兩者的中間值:比對「相加」而不是比對某個寫死的秒數,CI 機器慢也不會偽陽性。
# (直接寫 slowest * 1.05 會在忙碌的機器上抖成紅色 —— 這支測的是「有沒有並行」,不是效能基準)
check(elapsed < (slowest + sequential) / 2, "四家並行 (時間接近最慢那家,不是四家相加)",
      f"{elapsed:.2f}s (最慢一家 {slowest:.2f}s / 依序要 {sequential:.2f}s)")

check(hits["Lrclib"] == "[Lrclib] lyrics" and hits["Musixmatch"] == "[Musixmatch] lyrics",
      "有歌詞的兩家都收得到")
check(hits["NetEase"] is None and hits["Megalobiz"] is None,
      "沒歌詞的回 None (呼叫端才好過濾掉)")

# 呼叫端就是這樣重組的 (search_fallback.main 的 return_all 分支)
order = [p for p in PROVIDERS if hits[p]]
check(order == ["Lrclib", "Musixmatch"], "順序照 providers 而不是完成先後",
      " / ".join(order))

# 內層的 query 變體要維持依序 + 第一個命中就停:Lrclib 第一個就中,不該再問第二個
lrclib_calls = [q for p, q in calls if p == "Lrclib"]
check(len(lrclib_calls) == 1, "命中就不再問下一個 query 變體", f"{len(lrclib_calls)} 次")
mm_calls = [q for p, q in calls if p == "Musixmatch"]
check(mm_calls == ["歌名 歌手", "romaji artist"], "沒命中才往下一個變體,而且照原順序",
      " → ".join(mm_calls))

check(search_fallback.gather_providers([], QUERIES) == {},
      "providers 空清單不炸 (ThreadPoolExecutor 的 max_workers 不能是 0)")

# 時間預算:超時的那家不等,已經有的照樣交出來
late = []
t0 = time.monotonic()
hits = search_fallback.gather_providers(PROVIDERS, QUERIES, budget=0.5, failed=late)
check(time.monotonic() - t0 < 0.9 and hits["Lrclib"] == "[Lrclib] lyrics" and hits["NetEase"] is None,
      "超過時間預算就先交出已經找到的", f"{time.monotonic() - t0:.2f}s")
check(late == ["NetEase"], "沒等到的那家記進 failed", str(late))

# 搜尋寫法:原名第一;不造「lえもん」「kokuhaku kikyuu」這種關鍵字
search_fallback.db.get_artist_alias = lambda a: a
gq = search_fallback.generate_queries
check(gq("Lemon", "米津玄師") == [("Lemon", "米津玄師")], "英文歌名不轉假名", str(gq("Lemon", "米津玄師")))
check(gq("告白氣球", "周杰倫") == [("告白氣球", "周杰倫")], "純漢字不轉羅馬字", str(gq("告白氣球", "周杰倫")))
q = gq("夜に駆ける", "YOASOBI")
check(q[0] == ("夜に駆ける", "YOASOBI") and any(t.isascii() for t, _ in q), "日文歌名:原名第一,羅馬字在後", str(q[:3]))

check(search_fallback.fits_duration("[03:20.00]a", 200) and not search_fallback.fits_duration("[04:20.00]a", 200)
      and search_fallback.fits_duration("[04:20.00]a", None) and search_fallback.fits_duration("純文字", 200),
      "最後時間戳超過曲長就不是這首")

# 主備援:一次問三個,但採用照順序 (第二種寫法先回來也要等第一種)
def slow(query, provider):
    time.sleep(0.4 if query == "a x" else 0.1)
    return None if query == "c x" else f"[00:10.00]{query}"


search_fallback.fetch_single_provider = slow
fm = search_fallback.first_match
check(fm([("a", "x"), ("b", "x")], ["M"]) == ("[00:10.00]a x", "M"), "慢的那種寫法排前面就用它")
check(fm([("c", "x"), ("b", "x")], ["M"]) == ("[00:10.00]b x", "M"), "沒有才輪到下一種")
check(fm([("b", "x")], ["M"], 3) == (None, None), "比歌長的不收")
t0 = time.monotonic()
fm([("c", "x")] * 6, ["M"])
check(time.monotonic() - t0 < 0.45, "6 種寫法同時問三個", f"{time.monotonic() - t0:.2f}s")


# iTunes 查不到時照樣回一首熱門歌,要核對
class _Itunes:
    status_code = 200

    def json(self):
        return {"results": [{"trackName": "ドラマツルギー", "artistName": "Eve", "trackTimeMillis": 240000}]}


search_fallback.requests.get = lambda *a, **k: _Itunes()
ij = search_fallback.itunes_jp_name
check(ij("存在しない曲", "だれか") is None, "歌手不合、沒有長度:不收")
check(ij("Dramaturgy", "Eve", 241) is not None and ij("Dramaturgy", "Eve") is not None, "長度或歌手合:收")
check(ij("別の曲", "Eve", 180) is None, "同歌手但長度不合:是別首歌")

print("\n全部通過" if failed == 0 else f"\n{failed} 項失敗")
sys.exit(0 if failed == 0 else 1)
