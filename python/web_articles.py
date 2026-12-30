"""
探索頁「網路上的解讀」的爬蟲:收一串網址 (Gemini 搜尋給的),逐篇抓正文、驗證是同一首歌。
AI 只能根據這裡回傳的文字整理,所以把關全在這一層:

- 歌詞轉貼站/串流/影片/社群直接丟 —— 有歌名有歌手、驗證會過,但沒有任何解讀。
- 正文要同時出現歌名與歌手 (正規化後),同 utaten 的守門;同名的別首歌會在這裡被擋掉。
- 不碰本機與內網位址:網址是外部給的,轉址可能指回 127.0.0.1 (那是 Kanaric 自己的 API)。

回傳 {"articles": [{url, site, title, text}]};全部失敗就是空陣列,由呼叫端決定要不要快取。
"""
import ipaddress
import re
import socket
import sys
import time
import unicodedata
from urllib.parse import urljoin, urlparse

import requests
from bs4 import BeautifulSoup

_HEADERS = {'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131 Safari/537.36',
            'Accept-Language': 'ja,zh-TW;q=0.8,en;q=0.5'}
TIMEOUT = 12
MAX_ARTICLES = 5
MAX_TEXT = 5000
MIN_TEXT = 300          # 比這短的多半是 JS 才畫得出內文的外殼 (巴哈姆特就是這樣)

JUNK = ('utaten.com/lyric', 'uta-net.com', 'j-lyric.net', 'petitlyrics.com', 'kkbox.com', 'mojim.com', 'genius.com',
        'musixmatch.com', 'lyrical-nonsense.com', 'kxlyrics.com', 'ikuina.com', 'uta5.com', 'lyricsbull.com',
        'spotify.com', 'music.apple.com', 'music.163.com', 'y.qq.com', 'youtube.com', 'youtu.be', 'bilibili.com',
        'tiktok.com', 'x.com', 'twitter.com', 'instagram.com', 'facebook.com', 'amazon.', 'wikipedia.org')


def _norm(s):
    return re.sub(r'[\s・･\-‐_/／「」『』]', '', unicodedata.normalize('NFKC', s or '')).lower()


def _public_host(host):
    """主機名解析出來的每個位址都要是公網,才准連 (擋 localhost、內網、link-local)。"""
    try:
        infos = socket.getaddrinfo(host, None)
    except OSError:
        return False
    for info in infos:
        ip = ipaddress.ip_address(info[4][0].split('%')[0])
        if not ip.is_global:
            return False
    return True


def _get(url):
    """手動跟轉址,每一跳都檢查。回傳 (最終網址, response) 或 None。"""
    for _ in range(6):
        u = urlparse(url)
        if u.scheme not in ('http', 'https') or not u.hostname or not _public_host(u.hostname):
            return None
        r = requests.get(url, headers=_HEADERS, timeout=TIMEOUT, allow_redirects=False)
        if r.is_redirect or r.status_code in (301, 302, 303, 307, 308):
            url = urljoin(url, r.headers.get('Location', ''))
            continue
        return url, r
    return None


def _extract(html):
    soup = BeautifulSoup(html, 'html.parser')
    title = soup.title.get_text(strip=True) if soup.title else ''
    for t in soup(['script', 'style', 'noscript', 'nav', 'header', 'footer', 'aside', 'form', 'iframe']):
        t.decompose()
    main = soup.find('article') or soup.find('main') or soup.body or soup
    blocks = [re.sub(r'\s+', ' ', el.get_text(' ', strip=True)) for el in main.find_all(['h2', 'h3', 'p', 'li', 'blockquote'])]
    text = '\n'.join(b for b in blocks if len(b) >= 8)
    if len(text) < MIN_TEXT:                     # 沒有段落標籤的頁面,退回整塊文字
        text = re.sub(r'\s+', ' ', main.get_text(' ', strip=True))
    return title, text


def fetch(urls, artist, title):
    nt, na = _norm(title), _norm(artist)
    out, seen = [], set()
    for url in urls:
        if len(out) >= MAX_ARTICLES:
            break
        try:
            got = _get(url)
            if not got:
                continue
            final, r = got
            if r.status_code != 200 or 'html' not in r.headers.get('Content-Type', 'html'):
                continue
            if any(j in final for j in JUNK) or final in seen:
                continue
            seen.add(final)
            r.encoding = r.apparent_encoding if r.encoding in (None, 'ISO-8859-1') else r.encoding
            page_title, text = _extract(r.text)
            n = _norm(text + page_title)
            if len(text) < MIN_TEXT or nt not in n or na not in n:
                continue
            if len(text) > MAX_TEXT:             # 長訪談常常後半才談到這首歌,只留開頭會整段切掉
                at = text.find(title)
                text = text[max(0, min(at - 1000, len(text) - MAX_TEXT)):] if at > 1000 else text
            out.append({'url': final, 'site': urlparse(final).hostname, 'title': page_title[:120], 'text': text[:MAX_TEXT]})
        except Exception as e:
            print(f'[articles] {type(e).__name__}: {url[:80]}', file=sys.stderr)
        time.sleep(0.5)
    return {'articles': out}


if __name__ == '__main__':
    # 不打網路的自我檢查
    assert _norm('ヨルシカ「春泥棒」') == _norm('ヨルシカ 春泥棒')
    assert not _public_host('127.0.0.1') and not _public_host('192.168.1.10') and not _public_host('localhost')
    t, x = _extract('<html><title>T</title><body><nav>menu</nav><article><p>' + 'あ' * 400 + '</p></article></body></html>')
    assert t == 'T' and 'menu' not in x and len(x) == 400
    print('ok')
