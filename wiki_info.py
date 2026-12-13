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
_pages = {}  # url -> html,find_page 驗證時抓過的頁,fetch 不必再打一次


def _get(url):
    time.sleep(0.5)
    r = requests.get(url, headers=_HEADERS, timeout=TIMEOUT)
    if r.status_code >= 500:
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
    root = soup.select_one('div.mw-parser-output') or soup
    lede, body, items = [], [], []
    h2 = h3 = ''
    for el in root.find_all(['h2', 'h3', 'p', 'ul']):
        if el.find_parent('table'):
            continue
        if el.name == 'h2':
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


def parse_artist(html, url):
    soup = BeautifulSoup(html, 'html.parser')
    box = _infobox(soup)
    lede, body, _ = _sections(soup, r'来歴')
    members = [re.sub(r'\s*[(（].*$', '', m).strip() for m in box.get('メンバー', '').split('\n')]
    works = []
    for h in soup.find_all(['h2', 'h3']):
        if 'シングル' in _text(h):
            tbl = h.find_next('table', class_='wikitable') or h.parent.find_next('table', class_='wikitable')
            if tbl:
                rows = tbl.find_all('tr')
                col = 0
                for i, c in enumerate(rows[0].find_all(['th', 'td'])):
                    if re.search(r'タイトル|曲名|作品|名', _text(c)):
                        col = i
                        break
                for tr in rows[1:]:
                    cells = tr.find_all(['th', 'td'])
                    if len(cells) > col and _text(cells[col]):
                        works.append(_text(cells[col]))
            break
    return {
        'origin': _one(box, '出身地', '出身'), 'genre': _one(box, 'ジャンル'),
        'years': _one(box, '活動期間'), 'label': _one(box, 'レーベル'), 'agency': _one(box, '事務所'),
        'members': [m for m in members if m], 'bio': ' '.join(lede + body)[:MAX_TEXT],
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
        return (parse_song if kind == 'song' else parse_artist)(_pages[url], url)
    except requests.RequestException:
        return None


if __name__ == '__main__':
    if sys.stdout.encoding and sys.stdout.encoding.lower() != 'utf-8':
        sys.stdout.reconfigure(encoding='utf-8')
    for args in (('song', 'ヨルシカ', '春泥棒'), ('artist', 'ヨルシカ')):
        d = fetch(*args)
        print(args, '->', d if not d else {k: (v[:80] if isinstance(v, str) else v) for k, v in d.items()})
