"""
Wikipedia(ja) 爬蟲的解析與 fetch 錯誤分流。  venv\\Scripts\\python.exe tests/test_wiki_info.py
不打網路:HTML 是手寫小樣本,requests.get 換成假的。
"""
import os
import sys

if sys.stdout.encoding and sys.stdout.encoding.lower() != 'utf-8':
    sys.stdout.reconfigure(encoding='utf-8')
sys.path.insert(0, os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), 'python'))

import requests
import wiki_info

failed = 0


def check(ok, label, detail=''):
    global failed
    if not ok:
        failed += 1
    print(f"{'PASS' if ok else 'FAIL'}  {label}{': ' + detail if detail else ''}")


SONG = '''<div class="mw-parser-output">
<table class="infobox"><tr><th colspan="2">春泥棒</th></tr>
<tr><th>作詞・作曲</th><td>n-buna<sup>[1]</sup></td></tr>
<tr><th>編曲</th><td>n-buna、Vocaloid</td></tr>
<tr><th>リリース</th><td>2021年1月9日</td></tr>
<tr><th>収録アルバム</th><td>創作</td></tr>
<tr><th>レーベル</th><td>Universal</td></tr>
<tr><th>ジャンル</th><td>ロック</td></tr></table>
<p>「春泥棒」は、ヨルシカの楽曲。</p>
<div class="mw-heading"><h2>背景</h2></div><p>制作の経緯について。</p>
<div class="mw-heading"><h2>タイアップ</h2></div><ul><li>大成建設 CM</li></ul>
<div class="mw-heading"><h2>脚注</h2></div><p>無関係な脚注。</p></div>'''
s = wiki_info.parse_song(SONG, 'http://x')
check(s['lyricist'] == 'n-buna' and s['composer'] == 'n-buna', '作詞・作曲 合併欄兩邊都填', f"{s['lyricist']}/{s['composer']}")
check(s['arranger'] == 'n-buna、Vocaloid', 'arranger')
check(s['release'] == '2021年1月9日' and s['album'] == '創作', 'release/album')
check(s['label'] == 'Universal' and s['genre'] == 'ロック', 'label/genre')
check(s['tieins'] == ['大成建設 CM'], 'tieins', str(s['tieins']))
check('ヨルシカの楽曲' in s['background'] and '制作の経緯' in s['background'], 'background 含導言+背景章節')
check('無関係' not in s['background'], 'background 不含脚注章節')
long = SONG.replace('制作の経緯について。', 'あ' * 5000)
check(len(wiki_info.parse_song(long, '')['background']) <= 2000, 'background <= 2000')
check(wiki_info.parse_song('<p>x</p>', '')['tieins'] == [], '空頁不炸')

ART = '''<table class="infobox"><tr><th>メンバー</th><td>n-buna<br>suis</td></tr>
<tr><th>ジャンル</th><td>ロック</td></tr><tr><th>活動期間</th><td>2017年 -</td></tr></table>
<p>ヨルシカは日本のバンド。</p><h2>来歴</h2><p>結成の経緯。</p>
<h2>シングル</h2><table class="wikitable"><tr><th>#</th><th>発売日</th><th>タイトル</th></tr>
<tr><td>1</td><td>2018年</td><td>春泥棒</td></tr><tr><td>2</td><td>2019年</td><td>だから僕は音楽を辞めた</td></tr></table>'''
a = wiki_info.parse_artist(ART, 'http://y')
check(a['members'] == ['n-buna', 'suis'], 'members', str(a['members']))
check(a['works'] == ['春泥棒', 'だから僕は音楽を辞めた'], 'works', str(a['works']))
check('結成の経緯' in a['bio'] and a['years'] == '2017年 -', 'bio/years')

# 標題不叫「来歴」的條目 (Chevon:概要 + 略歴),條列的經歷排在段落後面
b = wiki_info.parse_artist('<p>導言。</p><h2>略歴</h2><h3>結成</h3><p>段落の経歴。</p><ul><li>2021年 結成</li></ul><h2>音楽性</h2><p>作風の話。</p><h2>ライブ</h2><p>無関係。</p>', '')['bio']
check(b == '導言。 段落の経歴。 作風の話。 2021年 結成', 'bio 認得概要/略歴/音楽性,條列在最後', b)

wiki_info.time.sleep = lambda s: None


class R:
    def __init__(self, text='', status=200, url='https://ja.wikipedia.org/w/index.php?search=x'):
        self.text, self.status_code, self.url = text, status, url




JA_LINK = '<a href="https://zh.wikipedia.org/wiki/Yorushika" hreflang="zh" data-title="Yorushika">中文</a>'
ZH_PAGE = ('<div class="mw-parser-output"></div><div class="mw-parser-output"><div class="mw-heading"><h2>目次</h2></div>'
           '<p>Yorushika是日本搖滾樂團。</p><div class="mw-heading"><h2>經歷</h2></div><p>2017年組成。</p>'
           '<div class="mw-heading"><h2>參考資料</h2></div><p>無關。</p></div>')
_seen = []
wiki_info.requests.get = lambda url, **k: (_seen.append(url), R(ZH_PAGE))[1]
z = wiki_info.fetch_zh(JA_LINK, 'artist')
check(z and z['text'] == 'Yorushika是日本搖滾樂團。 2017年組成。', 'zh:導言+經歷,跳過目次與空殼', str(z))
check(_seen == ['https://zh.wikipedia.org/zh-tw/Yorushika'], 'zh:走 /zh-tw/ 繁體', str(_seen))
check(wiki_info.fetch_zh('<p>沒有中文版</p>', 'artist') is None, 'zh:沒有跨語言連結 -> None')


def run(get):
    wiki_info.requests.get = get
    wiki_info._pages.clear()
    return wiki_info.fetch('artist', 'ヨルシカ')


def boom(*a, **k):
    raise requests.Timeout()


check(run(boom) is None, 'Timeout -> None')
check(run(lambda *a, **k: R(status=503)) is None, '503 -> None')
SEARCH = '<ul><li class="mw-search-result"><div class="mw-search-result-heading"><a href="/wiki/Foo">Foo</a></div></li></ul>'
pages = {'Foo': R('<p>無関係な記事</p>', url='https://ja.wikipedia.org/wiki/Foo')}
check(run(lambda u, **k: pages['Foo'] if '/wiki/Foo' in u else R(SEARCH)) == {}, '都不含歌手名 -> {}')
ok_art = R('<table class="infobox"><tr><th>メンバー</th><td>n-buna<br>suis</td></tr></table><p>ヨルシカ</p>',
           url='https://ja.wikipedia.org/wiki/ヨルシカ')
res = run(lambda *a, **k: ok_art)  # 搜尋直接跳轉到條目
check(res and res['members'] == ['n-buna', 'suis'], '直接跳轉 -> parse_artist', str(res))

RS = '<h2>シングル</h2><table class="wikitable"><tr><th>#</th><th>発売日</th><th>タイトル</th></tr>' \
     '<tr><td>1</td><td rowspan="2">2018年</td><td>A曲</td></tr><tr><td>2</td><td>B曲</td></tr>' \
     '<tr><td>3</td><td>2019年</td><td>オリコン 合算</td></tr><tr><td>4</td><td>x</td><td>12</td></tr></table>'
check(wiki_info.parse_artist(RS, '')['works'] == ['A曲', 'B曲'], 'rowspan 對齊 + 去榜單/數字', str(wiki_info.parse_artist(RS, '')['works']))
NT = '<h2>シングル</h2><p>なし</p><h2>アルバム</h2><table class="wikitable"><tr><th>タイトル</th></tr><tr><td>アルバムX</td></tr></table>'
check(wiki_info.parse_artist(NT, '')['works'] == [], '該節無表 -> 不抓後面別節的表')
NH = '<h2>シングル</h2><table class="wikitable"><tr><th>#</th><th>備考</th></tr><tr><td>1</td><td>z</td></tr></table>'
check(wiki_info.parse_artist(NH, '')['works'] == [], '無標題欄 -> 空')

for code in (429, 403):
    check(run(lambda *a, **k: R(status=code)) is None, f'{code} on search -> None')
SEARCH2 = '<ul><li class="mw-search-result"><div class="mw-search-result-heading"><a href="/wiki/Foo">Foo</a></div></li></ul>'
check(run(lambda u, **k: R(status=429) if '/wiki/Foo' in u else R(SEARCH2)) is None, '429 on result page -> None')
check(run(lambda u, **k: R(status=404) if '/wiki/Foo' in u else R(SEARCH2)) == {}, '404 result page -> {}')
check(run(lambda u, **k: R(status=404)) == {}, '404 search -> {}')

print('FAILED' if failed else 'ALL PASS')
sys.exit(1 if failed else 0)
