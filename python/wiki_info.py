"""
ja.wikipedia 的歌曲/歌手背景爬蟲 —— 探索頁的 AI 分析只能根據這裡爬到的文字。
找不到 -> {};網路錯誤/逾時/5xx -> None (呼叫端要分得出「沒有」與「沒查到」)。
"""
import re
import sys
import time
import unicodedata
from urllib.parse import quote, urljoin

import requests
from bs4 import BeautifulSoup

BASE = 'https://ja.wikipedia.org'
_HEADERS = {'User-Agent': 'Kanaric/1.x (desktop lyrics app)'}
TIMEOUT = 10
MAX_TEXT = 2000
MAX_ARTIST_TEXT = 6000
ARTIST_V = 2   # 歌手介紹抓的範圍改了就加一,explore.js 看到舊版的快取會重抓 (WIKI_ARTIST_V)
_pages = {}  # url -> html,find_page 驗證時抓過的頁,fetch 不必再打一次


def _get(url):
    time.sleep(0.5)
    r = requests.get(url, headers=_HEADERS, timeout=TIMEOUT)
    if r.status_code >= 400 and r.status_code != 404:  # 429/403 不能當成「沒有」
        raise requests.RequestException(f'HTTP {r.status_code}')
    return r


def _norm(s):
    return unicodedata.normalize('NFKC', s).lower()


def _text(el):
    for s in el.find_all('sup'):
        s.decompose()
    return re.sub(r'\s+', ' ', el.get_text('', strip=True)).strip()


def _infobox(soup):
    """th→td;合併欄 (作詞・作曲) 拆開,每個名字都指到同一個值。"""
    out = {}
    box = soup.select_one('table.infobox')
    for tr in (box.find_all('tr') if box else []):
        th, td = tr.find('th'), tr.find('td')
        if not (th and td):
            continue
        for sup in td.find_all('sup'):
            sup.decompose()
        for br in td.find_all('br'):
            br.replace_with('\n')
        for li in td.find_all('li'):
            li.insert_after('\n')
        val = td.get_text().strip()
        label = _text(th)
        for k in [label] + [p for p in re.split(r'[・、/／,\s]+', label) if p]:
            out.setdefault(k, val)
    return out


def _one(box, *names):
    for n in names:
        if box.get(n):
            return re.sub(r'\s*\n\s*', '、', box[n]).strip()
    return ''


def _sections(soup, want):
    """回 (導言文字, 符合 want 的章節文字, 符合的章節列表項)。"""
    # 一頁可能有好幾個 mw-parser-output (zh 版第一個是空殼),取內文最長的那個
    root = max(soup.select('div.mw-parser-output'), key=lambda d: len(d.get_text()), default=soup)
    lede, body, items = [], [], []
    h2 = h3 = ''
    for el in root.find_all(['h2', 'h3', 'p', 'ul']):
        if el.find_parent('table'):
            continue
        if el.name == 'h2':
            if _text(el) in ('目次', '目錄', '目录'):   # 目次標題排在導言前,不能把導言當成章節
                continue
            h2, h3 = _text(el), ''
        elif el.name == 'h3':
            h3 = _text(el)
        elif not h2:
            if el.name == 'p' and _text(el):
                lede.append(_text(el))
        elif re.search(want, h2 + h3):
            if el.name == 'p':
                body.append(_text(el))
            elif not el.find_parent('ul'):
                items += [_text(li) for li in el.find_all('li', recursive=False)]
    return lede, body, items


ZH = 'https://zh.wikipedia.org'
_ZH_WANT = {'song': r'背景|概要|概述|製作|創作|簡介', 'artist': r'經歷|歷史|簡介|生平|概要|概述|來歷|風格|特色|由來|評價|影響'}


def fetch_zh(ja_html, kind):
    """日文頁的跨語言連結有中文版才抓。/zh-tw/ 讓 Wikipedia 自己轉成台灣繁體。
    回 {'text','url'};沒有中文版回 None。中文版通常比日文版短很多,所以基本資料 (infobox) 仍然取日文版,
    這裡只取文字;兩版的落差由前端標示 (見 explore.js 的 zhNote)。"""
    a = BeautifulSoup(ja_html, 'html.parser').select_one('a[hreflang="zh"][data-title]')
    if not a:
        return None
    url = f"{ZH}/zh-tw/{quote(a['data-title'].replace(' ', '_'))}"
    r = _get(url)
    if r.status_code != 200:
        return None
    lede, body, _ = _sections(BeautifulSoup(r.text, 'html.parser'), _ZH_WANT[kind])
    text = ' '.join(lede + body)[:MAX_ARTIST_TEXT if kind == 'artist' else MAX_TEXT]
    return {'text': text, 'url': url} if text else None


def parse_song(html, url):
    soup = BeautifulSoup(html, 'html.parser')
    box = _infobox(soup)
    lede, body, _ = _sections(soup, r'背景|概要|制作|解説')
    _, _, items = _sections(soup, r'タイアップ')
    tie = items or [t for t in re.split(r'\n', box.get('タイアップ', '')) if t.strip()]
    return {
        'lyricist': _one(box, '作詞'), 'composer': _one(box, '作曲'), 'arranger': _one(box, '編曲'),
        'release': _one(box, 'リリース', '発売日'), 'album': _one(box, '収録アルバム'),
        'label': _one(box, 'レーベル'), 'genre': _one(box, 'ジャンル'),
        'tieins': tie, 'background': ' '.join(lede + body)[:MAX_TEXT], 'url': url,
    }


def _grid(tbl):
    """表格展開成二維文字,rowspan/colspan 的格子往下/往右複製,欄位才對得齊。"""
    carry, rows = {}, []
    for tr in tbl.find_all('tr'):
        row, col = [], 0
        cells = iter(tr.find_all(['th', 'td']))
        while True:
            if col in carry:
                txt, left = carry[col]
                row.append(txt)
                if left <= 1:
                    del carry[col]
                else:
                    carry[col] = (txt, left - 1)
                col += 1
                continue
            c = next(cells, None)
            if c is None:
                break
            txt = _text(c)
            for _ in range(int(c.get('colspan', 1) or 1)):
                row.append(txt)
                if int(c.get('rowspan', 1) or 1) > 1:
                    carry[col] = (txt, int(c['rowspan']) - 1)
                col += 1
        rows.append(row)
    return rows


_JUNK = re.compile(r'^(タイトル|曲名|作品名|楽曲)$|^[\d\s.,]+$|オリコン|Billboard|^\d+位|合算')


def _singles(soup):
    for h in soup.find_all(['h2', 'h3']):
        if 'シングル' not in _text(h):
            continue
        tbl = None
        for el in h.find_all_next(['h2', 'h3', 'table']):
            if el.name != 'table':
                break  # 下一個標題 = 這一節沒有表
            if 'wikitable' in (el.get('class') or []):
                tbl = el
                break
        if not tbl:
            return []
        rows = _grid(tbl)
        col = next((i for i, c in enumerate(rows[0] if rows else []) if re.search(r'タイトル|曲名|作品名|楽曲', c)), None)
        if col is None:
            return []
        out = []
        for r in rows[1:]:
            if len(r) > col and r[col] and not _JUNK.search(r[col]) and r[col] not in out:
                out.append(r[col])
        return out[:10]
    return []


def parse_artist(html, url):
    soup = BeautifulSoup(html, 'html.parser')
    box = _infobox(soup)
    # 標題寫法每個條目不同 (Chevon 是「概要」「略歴」)。經歷有人寫成段落、有人寫成條列,條列排最後:
    # 又長又瑣碎,截斷時先少它 (Vaundy 的来歴條列就有 9000 字,音楽性在它後面)
    lede, body, items = _sections(soup, r'概要|来歴|経歴|略歴|沿革|音楽性|作風|特徴|由来|評価|影響')
    members = [re.sub(r'\s*[(（].*$', '', m).strip() for m in box.get('メンバー', '').split('\n')]
    works = _singles(soup)
    return {
        'origin': _one(box, '出身地', '出身'), 'genre': _one(box, 'ジャンル'),
        'years': _one(box, '活動期間'), 'label': _one(box, 'レーベル'), 'agency': _one(box, '事務所'),
        'members': [m for m in members if m], 'bio': ' '.join(lede + body + items)[:MAX_ARTIST_TEXT],
        'works': works[:10], 'url': url,
    }


def _page_ok(html, must, accept):
    body = _norm(BeautifulSoup(html, 'html.parser').get_text(' '))
    return all(_norm(m) in body for m in must) and (accept is None or accept(html))


def find_page(query, must_contain, accept=None):
    r = _get(f'{BASE}/w/index.php?search={quote(query)}&title=Special:Search&ns0=1')
    if 'search=' not in r.url:  # 直接跳轉到條目
        if r.status_code == 200 and _page_ok(r.text, must_contain, accept):
            _pages[r.url] = r.text
            return r.url
        return None
    soup = BeautifulSoup(r.text, 'html.parser')
    links = [urljoin(BASE, a['href']) for a in soup.select('.mw-search-result-heading a[href]')][:5]
    for u in links:
        pr = _get(u)
        if pr.status_code == 200 and _page_ok(pr.text, must_contain, accept):
            _pages[u] = pr.text
            return u
    return None


def fetch(kind, artist, title=''):
    try:
        if kind == 'song':
            # 條目標題要含歌名,否則會抓到只是提到這首歌的歌手頁
            url = find_page(f'{title} {artist}', [title, artist], lambda h: _norm(title) in _norm(
                (BeautifulSoup(h, 'html.parser').select_one('#firstHeading, h1') or BeautifulSoup('', 'html.parser')).get_text()))
        else:
            url = find_page(artist, [artist], lambda h: bool(re.search(
                r'メンバー|ジャンル|活動期間', ' '.join(_infobox(BeautifulSoup(h, 'html.parser')).keys()))))
        if not url:
            return {}
        data = (parse_song if kind == 'song' else parse_artist)(_pages[url], url)
        data['zh'] = fetch_zh(_pages[url], kind)   # 鍵一定在 (None = 查過、沒有中文版),舊快取靠這個判斷要不要補抓
        if kind == 'artist':
            data['v'] = ARTIST_V
        return data
    except requests.RequestException:
        return None


if __name__ == '__main__':
    if sys.stdout.encoding and sys.stdout.encoding.lower() != 'utf-8':
        sys.stdout.reconfigure(encoding='utf-8')
    for args in (('song', 'ヨルシカ', '春泥棒'), ('artist', 'ヨルシカ')):
        d = fetch(*args)
        print(args, '->', d if not d else {k: (v[:80] if isinstance(v, str) else v) for k, v in d.items()})
