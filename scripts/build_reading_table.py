"""
從 utaten 的人工注音統計「這個詞在歌詞裡通常怎麼念」,產生 reading_table.py。

  venv\\Scripts\\python.exe scripts/build_reading_table.py           # 只量準確度,不寫檔
  venv\\Scripts\\python.exe scripts/build_reading_table.py --write   # 量完寫出 reading_table.py

只讀 DB、不打網路。表裡只有詞與讀音,沒有歌詞。人工注音的歌變多之後可以重跑。

量法:把歌分成 5 份,輪流拿 4 份產生表、考剩下那份 (同一首歌的不同版本放同一份),
所以印出來的是「沒看過的歌」的準確度。答案由整行假名對出來,有少量雜訊,看相對差距就好。
"""
import collections
import html
import json
import os
import re
import sqlite3
import sys

sys.stdout.reconfigure(encoding='utf-8')
ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, os.path.join(ROOT, 'python'))

import furigana_inject as F
import utaten
from cn_music import normalize_line

DB = os.environ.get('DB_PATH') or os.path.join(ROOT, 'lyrics_data.db')
MIN_SONGS, MIN_PHRASES, MIN_SHARE = 2, 2, 0.85   # 至少幾首歌、幾種前後文出現過,其中幾成念法相同
KANA = re.compile(r'[ぁ-ゟァ-ヿ]')
TAG = re.compile(r'\[[^\]]*\]')


def kana_only(s):
    return re.sub(r'[^ぁ-ゟー]', '', F.kata2hira(s))


def eq(s):
    return kana_only(s).translate(F._KANA_EQ)


def answers(text, truth):
    """一行 → [(原文, words, i, j, 正確讀音)]。對不齊的整行丟掉"""
    words = F.apply_rules(F.tokenize(html.escape(text)))
    units = F._token_units(words)
    pattern, i = '', 0
    vague = set()   # 兩個單位只隔著空白或標點:中間沒有假名可以定位,切在哪都對得上,不能當答案
    starts = dict(units)
    while i < len(words):
        if i in starts:
            if pattern.endswith('(.+?)'):
                vague |= {i, last}
            last = i
            pattern, i = pattern + '(.+?)', starts[i]
        else:
            w = words[i]
            pattern, i = pattern + re.escape(eq(w['orig'] if KANA.search(w['orig']) else w['hira'])), i + 1
    truth = kana_only(truth)
    m = re.fullmatch(pattern, truth.translate(F._KANA_EQ))   # 等長轉換,位置可以切回原字串
    if not m:
        return []
    out = []
    for g, (i, j) in enumerate(units, 1):
        want, now = truth[slice(*m.span(g))], ''.join(w['hira'] for w in words[i:j])
        tail = F._KANA_TAIL.search(words[j - 1]['orig'])
        if i in vague or tail and not eq(want).endswith(eq(tail.group())):
            continue
        # 只是字典讀音的開頭 (顔=か) = 下一個假名剛好相同而切錯,不是答案
        if eq(want) != eq(now) and eq(now).startswith(eq(want)) and len(want) <= 1 + len(now) // 3:
            continue
        out.append((text, words, i, j, want))
    return out


def load():
    """[(歌手, 歌名, 歌詞行集合, 答案)]"""
    con = sqlite3.connect(f'file:{DB}?mode=ro', uri=True)
    songs = []
    for artist, title, data, lyrics in con.execute(
            '''SELECT u.artist, u.title, u.data, c.lyrics FROM utaten_hints u
               JOIN cache c ON c.artist = u.artist AND c.title = u.title ORDER BY u.artist, u.title'''):
        hints, _ = utaten.split_hints(json.loads(data or '{}'))
        seen, got = set(), []
        for raw in (lyrics or '').split('\n'):
            text = TAG.sub('', raw).strip()
            key = normalize_line(text)
            if text.startswith('#TITLE#') or key in seen or key not in hints or re.search('[A-Za-z0-9]', text):
                continue
            seen.add(key)
            got += answers(text, hints[key])
        if got:
            songs.append((artist, title, seen, got))
    return songs


def groups(songs):
    """有 4 行以上相同歌詞的當成同一首 (Live、remix),回每首歌的組別"""
    parent = list(range(len(songs)))

    def find(i):
        while parent[i] != i:
            i = parent[i]
        return i
    by_line, shared = collections.defaultdict(list), collections.Counter()
    for i, s in enumerate(songs):
        for line in s[2]:
            for j in by_line[line]:
                shared[j, i] += 1
            by_line[line].append(i)
    for (i, j), n in shared.items():
        if n >= 4:
            parent[find(i)] = find(j)
    return [find(i) for i in range(len(songs))]


def build(songs, group, use=lambda g: True):
    votes = collections.defaultdict(lambda: collections.defaultdict(set))
    songs_of, now = collections.defaultdict(set), collections.defaultdict(set)
    for (_, _, _, got), g in zip(songs, group):
        if not use(g):
            continue
        for _, words, i, j, want in got:
            unit = ''.join(w['orig'] for w in words[i:j])
            now[unit].add(eq(''.join(w['hira'] for w in words[i:j])))
            keys = F._unit_keys(words, i, j)
            for n, k in enumerate(keys):
                # 同樣的前後文只算一票:九首歌都唱 いつの間に,不代表 間 到處都念 ま。
                # 最細那層本來就是同一句,看的是幾首歌這樣唱
                votes[k][want].add(keys[0] if n else g)
                songs_of[k].add(g)
    table = {}
    for k, reads in votes.items():
        same = collections.defaultdict(set)
        for r, gs in reads.items():
            same[eq(r)] |= gs
        best = max(sorted(same), key=lambda r: len(same[r]))
        total = sum(len(gs) for gs in same.values())
        if len(songs_of[k]) >= MIN_SONGS and total >= (MIN_SONGS if ' ' in k.split('|')[0] else MIN_PHRASES) and len(same[best]) / total >= MIN_SHARE:
            table[k] = max(sorted(r for r in reads if eq(r) == best), key=lambda r: len(reads[r]))
    # 整個詞的念法都跟字典一樣,就沒有東西要改,不必佔位置
    differs = {k.split('|')[1] for k, r in table.items() if now[k.split('|')[1]] != {eq(r)}}
    return {k: r for k, r in sorted(table.items()) if k.split('|')[1] in differs}


def measure(songs, group):
    total = before = after = fixed = broke = 0
    order = {g: n % 5 for n, g in enumerate(sorted(set(group)))}
    for fold in range(5):
        table = build(songs, group, lambda g: order[g] != fold)
        for (_, _, _, got), g in zip(songs, group):
            if order[g] != fold:
                continue
            for text, words, i, j, want in got:
                # 走跟實際注音一樣的順序。合併過的詞會讓索引位移,用字元位置對回來
                a = sum(len(w['orig']) for w in words[:i])
                b = a + sum(len(w['orig']) for w in words[i:j])
                pos, new = 0, ''
                for w in F.apply_rules(F.tokenize(html.escape(text)), table):
                    if a <= pos < b:
                        new += w['hira']
                    pos += len(w['orig'])
                old = eq(''.join(w['hira'] for w in words[i:j])) == eq(want)
                ok = eq(new) == eq(want)
                total, before, after = total + 1, before + old, after + ok
                fixed, broke = fixed + (ok and not old), broke + (old and not ok)
    print(f'沒看過的歌 {total} 處:字典 {before / total:.2%} → 套表 {after / total:.2%}  (改對 {fixed} / 改錯 {broke})')


def main():
    songs = load()
    group = groups(songs)
    print(f'{len(songs)} 首有人工注音 (不同的歌 {len(set(group))} 首)')
    measure(songs, group)
    table = build(songs, group)
    print(f'讀音表 {len(table)} 條')
    if '--write' in sys.argv:
        body = ''.join(f'    {k!r}: {v!r},\n' for k, v in table.items())
        with open(os.path.join(ROOT, 'python', 'reading_table.py'), 'w', encoding='utf-8', newline='\n') as f:
            f.write('# 由 scripts/build_reading_table.py 產生,不要手改。鍵 = 前一個詞|這個詞|後一個詞,空的 = 不看\n'
                    f'LEARNED = {{\n{body}}}\n')
        print('已寫入 python/reading_table.py')


if __name__ == '__main__':
    main()
