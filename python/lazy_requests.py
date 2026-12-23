"""
要連網時才載入 requests:光 import 它就要 0.3 秒,而注音 (每首歌開一支 python) 的提示多半
早就在 DB 裡,根本用不到網路。用法同 requests:`import lazy_requests as requests`。

get / post 走同一個 Session:搜尋與取歌詞打的是同一台主機,重用連線省下第二次交握
(網易一首 0.9 秒 → 0.6 秒)。
"""
_session = None


def __getattr__(name):
    global _session
    import requests
    if name in ('get', 'post'):
        # 兩條執行緒同時第一次用到,頂多多建一個 Session,無妨
        _session = _session or requests.Session()
        return getattr(_session, name)
    return getattr(requests, name)
