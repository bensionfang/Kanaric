"""
cn_music.fetch 的詢問順序。不打網路。
  venv\\Scripts\\python.exe tests/test_cn_fetch.py
"""
import os
import sys
import time

sys.stdout.reconfigure(encoding='utf-8')
sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', 'python'))
import cn_music

asked = []


def src(name, delay, lyrics, weak=False):
    def f(artist, title, duration):
        asked.append(name)
        time.sleep(delay)
        if lyrics == 'boom':
            raise OSError('offline')
        return {'lyrics': lyrics, 'source': name, 'matched': {'weak': weak}} if lyrics else {}
    return f


def run(qq, net, kugou, source='QQMusic'):
    asked.clear()
    cn_music._SOURCES = {'NetEase': src('NetEase', *net), 'QQMusic': src('QQMusic', *qq), 'Kugou': src('Kugou', *kugou)}
    failed = []
    t = time.monotonic()
    return cn_music.fetch('a', 't', source, None, failed), time.monotonic() - t, failed


r, t, _ = run((0.3, ''), (0.3, 'n'), (0, 'k'))
assert r['source'] == 'NetEase' and r['none'] == ['QQMusic'] and t < 0.5, (r, t)     # 同時問
r, t, _ = run((0.3, 'q'), (0, 'n'), (0, 'k'))
assert r['source'] == 'QQMusic', r                                                  # 先回來的不搶
r, t, _ = run((0, 'q'), (0.6, 'n'), (0, 'k'))
assert r['source'] == 'QQMusic' and t < 0.4, (r, t)                                 # QQ 有就不等
r, _, f = run((0, 'boom'), (0, ''), (0, 'k'))
assert r['source'] == 'Kugou' and r['none'] == ['NetEase'] and f == ['QQMusic'], r  # 沒問到不算沒有
r, _, _ = run((0, 'q', True), (0, ''), (0, ''))
assert r['source'] == 'QQMusic' and r['none'] == ['NetEase', 'Kugou'], r            # 時長差太多的墊底
assert run((0, ''), (0, ''), (0, ''))[0] == {}
run((0, 'q'), (0, 'n'), (0, 'k'), 'NetEase')
assert asked == ['NetEase'], asked                                                  # 不是先問 QQ 就照舊一家一家
print('PASS')
