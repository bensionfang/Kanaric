"""
把舊版留下的「瀏覽器 (YouTube) 歌名」收斂回正規鍵 (一次性,預設 dry-run,`--apply` 才寫入並備份)。

`handleMediaUpdate` 現在進場就會跑 `cleanBrowserQuery`,新的不會再產生;但改版前寫進去的
`ヨルシカ / n-buna | ヨルシカ - 春泥棒`、`Chevon-シェボン | ダンス・デカダンス／Chevon 【Lyric Video】`
還留著,同一首歌在排行榜與探索頁的播放次數因此被拆成兩筆。

- 去噪規則**直接呼叫 web-app/lib/browser-query.js**,不在 Python 再寫一份 (兩份會漂)。
- 規則只剝「確定是噪音」的部分 (歌手前綴、`／歌手` 尾綴、【MV】這類括號),
  `クズリ念 - Live in Studio`、`怪獣の花唄 - replica -` 這種版本資訊原樣留著。
- 歌手欄是複合寫法 (`ヨルシカ / n-buna`、`Chevon-シェボン`) 時,拆開後挑**庫裡已經存在**的那個名字;
  一個都對不上就不改歌手。
- 搬資料用 `restore_jp_titles.merge_one` (同一套撞鍵規則:留長的那份、負快取丟掉)。

用法: venv\\Scripts\\python.exe scripts/merge_browser_titles.py [--apply]
"""
import json
import os
import re
import shutil
import sqlite3
import subprocess
import sys
import time

sys.stdout.reconfigure(encoding='utf-8')
ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, os.path.join(ROOT, 'scripts'))
from restore_jp_titles import merge_one, existing_tables  # noqa: E402

DB = os.environ.get('DB_PATH') or os.path.join(ROOT, 'lyrics_data.db')
KEY_TABLES = ['cache', 'listening_history', 'utaten_hints', 'lyrics_translations', 'word_times', 'sync_offsets', 'word_corrections', 'translation_edits']

CLEAN_JS = r"""
const { cleanBrowserQuery } = require(process.argv[1]);
const rows = JSON.parse(require('fs').readFileSync(0, 'utf8'));
process.stdout.write(JSON.stringify(rows.map(([a, t]) => cleanBrowserQuery(t, a))));
"""


def clean_all(keys):
    out = subprocess.run(['node', '-e', CLEAN_JS, os.path.join(ROOT, 'web-app', 'lib', 'browser-query.js')],
                         input=json.dumps(keys, ensure_ascii=False), capture_output=True, text=True, encoding='utf-8', check=True)
    return json.loads(out.stdout)


# cleanBrowserQuery 平常只套在瀏覽器來源 (isMusicAppSource 閘門),它會剝 `(feat. …)`、`(Live …)` ——
# 那對 Spotify 的歌名是真的版本資訊。資料庫裡分不出哪一列來自哪個 app,所以只收「看得出是 YouTube 標題」的:
# 歌手前綴 (`ヨルシカ - 春泥棒`)、`／歌手` 尾綴、帶 MV/Lyric/Official 的【】。
_VIDEO_TAG = re.compile(r'official\s*(music\s*)?video|official\s*mv|lyric\s*video|【[^】]*(mv|歌詞|lyric|official)[^】]*】', re.I)


def looks_like_video_title(old, new):
    if ' - ' in old and old.split(' - ', 1)[1].strip() == new:
        return True
    return bool(_VIDEO_TAG.search(old)) or ('／' in old and len(new) < len(old.split('／')[0]) + 1)


def pick_artist(artist, known):
    if artist in known:
        return artist
    parts = [p.strip() for p in re.split(r'\s+/\s+|\s*-\s*|、|,', artist) if p.strip()]
    hits = [p for p in parts if p in known]
    return hits[0] if hits else artist


def plan(conn):
    tables = existing_tables(conn)
    keys = set()
    for t in KEY_TABLES:
        if t in tables:
            keys |= set(conn.execute(f'SELECT DISTINCT artist, title FROM {t}').fetchall())
    keys = sorted(keys)
    known = {a for a, _ in keys}
    out = []
    for (artist, title), c in zip(keys, clean_all([list(k) for k in keys])):
        new = (pick_artist(c['artist'], known - {artist}), c['title'])
        if new != (artist, title) and looks_like_video_title(title, new[1]):
            out.append(((artist, title), new))
    return out, tables


def main():
    apply = '--apply' in sys.argv
    conn = sqlite3.connect(DB)
    moves, tables = plan(conn)
    if not moves:
        print('沒有要收斂的歌')
        return
    if apply:
        bak = os.path.join(os.path.dirname(DB), 'backups', f'lyrics_data.db.bak-before-browser-titles-{int(time.time())}')
        os.makedirs(os.path.dirname(bak), exist_ok=True)
        conn.close()
        shutil.copy2(DB, bak)
        print(f'已備份到 {bak}')
        conn = sqlite3.connect(DB)
    for old, new in moves:
        u, d = merge_one(conn, old, new, tables, apply)
        print(f'{old[0]} / {old[1]}  →  {new[0]} / {new[1]}   (改名 {u} 列、合併 {d} 列)')
    if apply:
        conn.commit()
        print(f'完成,共 {len(moves)} 首')
    else:
        print(f'\n(dry-run) 共 {len(moves)} 首,確認無誤加 --apply')
    conn.close()


if __name__ == '__main__':
    main()
