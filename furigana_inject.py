"""
日文假名注音 (Furigana) 注入模組
負責將純文字的日文歌詞轉換為帶有 HTML <ruby> 標籤的格式。
以 fugashi (unidic-lite) 分詞取讀音,再依序用 utaten 的人工注音與資料庫中
使用者自訂的發音修正覆蓋 (使用者修正優先權最高)。
"""
import sys
import json
import re
import unicodedata
import os
import html
import difflib

# 確保可以匯入同目錄下的模組
sys.path.append(os.path.dirname(os.path.abspath(__file__)))
import fugashi
from db import db
from cn_music import normalize_line
import utaten
from reading_table import LEARNED

tagger = fugashi.Tagger()

# 這次沒連上 utaten。回給 server,它才知道這份注音只能先頂著用、過一陣子要重做
hints_failed = False

# 長度不變的等價正規化,只用於「比較」,不影響輸出:兩邊只差在這幾個字時當作同一個讀音,
# 不要拿 hint 去蓋掉字典。(留著的原因是 utaten 的標注也會出現 は/わ 這種書寫差異。)
_KANA_EQ = str.maketrans({'づ': 'ず', 'ぢ': 'じ', 'を': 'お', 'へ': 'え', 'は': 'わ'})
_KANJI = re.compile(r'[一-龯々]')
_KANA_ONLY = re.compile(r'^[ぁ-ゟァ-ヿー]+$')

# 自動來源常錯的字:unidic-lite 挑錯,而 utaten 不見得標到那一行。這張表套在 apply_hint
# 之後,只有使用者的 word_corrections 蓋得過它 —— 真的唱 わたくし 的歌手動改一次即可。
# 只在「整個斷詞完全等於 key」時才套用,所以 私的 (してき) 之類的複合詞不受影響。
_COMMON_READING = {
    '私': 'わたし',   # unidic-lite 預設是 わたくし
    # 三個寫法的 lemma 都是 良い,unidic 一律給 ヨイ。歌裡唱的幾乎都是 いい。
    # 只比對整個斷詞,所以活用形 (良く=よく) 與複合詞 (仲良く=なかよく) 都不受影響;
    # 格好良い/気持ち良い 會斷成 格好+良い,套下去正好得到 かっこいい/きもちいい。
    '良い': 'いい',
    '好い': 'いい',
    '善い': 'いい',
}

# 親族呼稱 + 敬稱:兄/姉/父/母 後面接 さん/ちゃん/さま 時讀 にい/ねえ/とう/かあ。
# unidic-lite 這裡固定給字典音 あに/あね/ちち/はは —— 只有「接敬稱」這個語境要改,
# 單獨或別的複合 (兄弟=きょうだい) 不動,所以是有界規則而非通用跨詞比對。
_KINSHIP_READING = {'兄': 'にい', '姉': 'ねえ', '父': 'とう', '母': 'かあ'}
_HONORIFIC = {'さん', 'ちゃん', 'さま'}

# unidic 把「名詞 + 君」黏成一個罕見詞條,害兩個字**同時**標錯:
#   新しい道君と進むだけ → 道君 ドウクン   (正解 みち + きみ)
#   光の中君を愛すよ     → 中君 ナカノキミ (正解 なか + きみ)
# 詞性完全分不出來 —— 道君/中君 與 諸君/暴君/主君/若君 全都是「名詞 普通名詞 一般」——
# 所以只能列表,**不可以寫成「名詞尾巴是君就拆」的通則**,那會把 諸君(しょくん) 拆成 諸+君。
# 這層套在 apply_hint 之後:先拆的話 hint 會按原本的黏詞邊界把錯讀音貼回來。
# 實測 429 首日文歌只黏出這兩個詞,增長率低,手動加即可。
_SPLIT_WORD = {
    '道君': (('道', 'みち'), ('君', 'きみ')),
    '中君': (('中', 'なか'), ('君', 'きみ')),
}

# 阿拉伯數字 + 量詞。fugashi 對數字不給讀音 (數字本身不標注音,出版品也不標),量詞則照字典音
# 單獨讀 —— 數字與量詞合起來讀音會變的那幾種就標錯了 (2人 的 人 標成 にん、1分 的 分 標成 ぶん)。
# 兩張表都只收「量詞的 rt 會錯」的情況;4時(よじ)/9月(くがつ) 這種只有數字念法特殊的,
# 量詞的 rt 本來就對,不動。全庫實測 100 首日文歌 172 處數字+漢字。
# (1) 整組換讀音:念法拆不回數字 + 量詞 (ひとり 不是 1 + り),合成一個詞標在「2人」整組上。
_NUM_WORD = {
    ('1', '人'): 'ひとり', ('2', '人'): 'ふたり', ('20', '歳'): 'はたち',
    ('2', '日'): 'ふつか', ('3', '日'): 'みっか', ('4', '日'): 'よっか', ('5', '日'): 'いつか',
    ('6', '日'): 'むいか', ('7', '日'): 'なのか', ('8', '日'): 'ようか', ('9', '日'): 'ここのか',
    ('10', '日'): 'とおか', ('14', '日'): 'じゅうよっか', ('20', '日'): 'はつか',
    ('24', '日'): 'にじゅうよっか',
}
# (2) 只改量詞的音便,依數字的**最後一位**決定 (20分 = にじゅっ + ぷん,所以不必會念整個數字)。
#     沒列到的末位照字典音。
_COUNTER_SOUND = {
    '分': ({'1', '3', '4', '6', '8', '0'}, 'ぷん'),
    '匹': ({'1', '6', '8', '0'}, 'ぴき'), '本': ({'1', '6', '8', '0'}, 'ぽん'),
    '杯': ({'1', '6', '8', '0'}, 'ぱい'), '発': ({'1', '3', '6', '8', '0'}, 'ぱつ'),
    '歩': ({'1', '3', '6', '8', '0'}, 'ぽ'),
}
_COUNTER_SOUND_B = {'匹': 'びき', '本': 'ぼん', '杯': 'ばい'}   # 末位 3 濁音
_DIGITS = re.compile(r'^[0-9０-９]+$')

def apply_numbers(words):
    """數字 + 量詞的讀音 (見 _NUM_WORD / _COUNTER_SOUND)。words 會被就地改寫,回傳新的 list。"""
    out = []
    i = 0
    while i < len(words):
        w = words[i]
        nxt = words[i + 1] if i + 1 < len(words) else None
        if (nxt and not w.get('is_space') and not nxt.get('is_space')
                and _DIGITS.match(w['orig'])):
            n = unicodedata.normalize('NFKC', w['orig']).lstrip('0') or '0'
            c = nxt['orig']
            prev = next((x['orig'] for x in reversed(out) if not x.get('is_space')), '')
            if (n, c) == ('1', '日'):
                # いちにち (1日中、1日だけ) 還是 ついたち (4月1日)? 前面是「月」才是日期
                word = 'ついたち' if prev.endswith('月') else 'いちにち'
            else:
                word = _NUM_WORD.get((n, c))
            if word:
                out.append({'orig': w['orig'] + c, 'hira': word, 'is_space': False})
                i += 2
                continue
            if c in _COUNTER_SOUND:
                lasts, sound = _COUNTER_SOUND[c]
                if n[-1] in lasts:
                    nxt['hira'] = sound
                elif n[-1] == '3' and c in _COUNTER_SOUND_B:
                    nxt['hira'] = _COUNTER_SOUND_B[c]
        out.append(w)
        i += 1
    return out

def _token_units(words):
    """相鄰的漢字詞 (中間沒有假名、空白) 算一個單位,回 [(起, 迄)]。讀音表以它為鍵"""
    out = []
    i = 0
    while i < len(words):
        j = i
        while j < len(words) and not words[j].get('is_space') and _KANJI.search(words[j]['orig']):
            j += 1
        if j > i:
            out.append((i, j))
        i = max(j, i + 1)
    return out


def _unit_keys(words, i, j):
    """
    讀音表的查詢鍵,由細到粗:前兩個詞 + 後一個 → 前後各一個 → 只看後面 → 只看前面 → 只看詞本身。
    最細那層是給慣用語的:いつの間に 念 ま,ビルの間に 念 あいだ,只看「の」分不出來。
    """
    unit = ''.join(w['orig'] for w in words[i:j])
    near = [w['orig'] for w in words[:i] if not w.get('is_space')]
    after = [w['orig'] for w in words[j:] if not w.get('is_space')]
    prev, nxt = near[-1] if near else '^', after[0] if after else '$'
    prev2 = near[-2] if len(near) > 1 else '^'
    return (f'{prev2} {prev}|{unit}|{nxt}', f'{prev}|{unit}|{nxt}', f'|{unit}|{nxt}', f'{prev}|{unit}|', f'|{unit}|')


def apply_learned(words, table, skip=lambda orig: False):
    """
    字典挑錯的讀音,用「歌詞裡通常怎麼念」校正 (reading_table.py,由 scripts/build_reading_table.py
    從 utaten 的人工注音統計出來)。給沒有人工注音的歌用。words 就地改寫,回傳新的 list。

    只改真的不同的那幾個詞 (全部君 只動 君):整個單位合成一個詞的話,編輯假名的單位
    (word_corrections 的鍵) 會跟著變。拆不開的才合 (一|歩 いち|ほ → 一歩 いっぽ)。
    skip(orig) = 這個詞已經有更可靠的讀音 (人工注音、使用者手改),整個單位不動。
    """
    out = []
    last = 0
    for i, j in _token_units(words):
        out += words[last:i]
        last = j
        unit = words[i:j]
        want = next((table[k] for k in _unit_keys(words, i, j) if k in table), None)
        now = ''.join(w['hira'] for w in unit)
        if want is None or want.translate(_KANA_EQ) == now.translate(_KANA_EQ) or any(skip(w['orig']) for w in unit):
            out += unit
            continue
        head, tail = [], []
        while len(unit) > 1 and want.startswith(unit[0]['hira']) and len(want) > len(unit[0]['hira']):
            want = want[len(unit[0]['hira']):]
            head.append(unit.pop(0))
        while len(unit) > 1 and want.endswith(unit[-1]['hira']) and len(want) > len(unit[-1]['hira']):
            want = want[:-len(unit[-1]['hira'])]
            tail.insert(0, unit.pop())
        out += head + [{'orig': ''.join(w['orig'] for w in unit), 'hira': want, 'is_space': False}] + tail
    return out + words[last:]


def kata2hira(text):
    if not text: return ""
    return "".join(chr(ord(c) - 0x60) if 0x30a1 <= ord(c) <= 0x30f6 else c for c in text)

_KANA_HEAD = re.compile(r'^[ぁ-ゟァ-ヿー]+')
_KANA_TAIL = re.compile(r'[ぁ-ゟァ-ヿー]+$')

def _keeps_okurigana(orig, candidate):
    """
    候選讀音必須含有原詞外露的送り仮名,否則就是對齊歪掉了,不能信。

    hint 是整行羅馬字轉回來的假名,跟 fugashi 的預測做 difflib 對齊。來源只要有一個字
    不一樣 (例如 そんな 被機器寫成 そんあ),切出來的區間就會偏移一格 ——
    疑う 的 うたがう 會被切成 うたが。少了尾巴的 う 之後,送り仮名剝不掉,
    split_internal_kana 反而拿詞內的 う 去切,產生空的 <rt>,漢字就完全沒有假名。
    """
    for pat in (_KANA_HEAD, _KANA_TAIL):
        m = pat.search(orig)
        if not m:
            continue
        okuri = kata2hira(m.group()).translate(_KANA_EQ)
        cand = candidate.translate(_KANA_EQ)
        ok = cand.startswith(okuri) if pat is _KANA_HEAD else cand.endswith(okuri)
        if not ok:
            return False
    return True

def apply_hint(words, hint):
    """
    用外部來源的整行假名 (hint,現在只有 utaten) 校正 fugashi 的分詞讀音。

    做法:把 fugashi 預測的整行假名跟 hint 做序列對齊,再依每個 token 在預測字串
    裡的區間,切出 hint 對應的片段。只有在「正規化後仍然不同」時才覆蓋 ——
    例如 君: くん vs きみ 會被修正,而 続: つづけ vs つずけ 只是書寫差異,保留 fugashi。
    """
    if not hint:
        return

    pred = ''.join(w['hira'] for w in words)
    if not pred:
        return

    matcher = difflib.SequenceMatcher(None, pred.translate(_KANA_EQ), hint.translate(_KANA_EQ), autojunk=False)
    blocks = matcher.get_matching_blocks()

    def map_index(i):
        """把預測字串的位置映射到 hint 的位置"""
        for b in blocks:
            if i < b.a:
                return b.b - (b.a - i)  # 落在兩個相符區塊之間,用左側區塊外推
            if i < b.a + b.size:
                return b.b + (i - b.a)
        return len(hint)

    pos = 0
    spans = []
    for w in words:
        spans.append((pos, pos + len(w['hira'])))
        pos += len(w['hira'])

    def aligned(i):
        """
        純假名的 token 對到的 hint 片段應該**原樣等於它自己** —— 不等於就代表這一帶對歪了。

        這是唯一測得出「hint 比預測多字」的訊號:切片是按長度切的,長度相同就通過不了其他
        檢查。實例 `その他`:fugashi 給 その(その) + 他(た),hint 是 そのほか,`他` 切到的是
        1 個字的「か」(長度一樣、是假名、沒有送り仮名可比),三道現有的關卡全部放行,結果
        標成 他=か。而它左邊的 その 這時對到的是「そのほ」,對不上自己 —— 那才是破綻。
        (相鄰的是空白 token 時視同通過;真正的假名鄰居隔著空白的情況實測沒遇過。)
        """
        if i < 0 or i >= len(words):
            return True
        w = words[i]
        if w.get('is_space') or re.search(r'[一-龯々]', w['orig']):
            return True
        s, e = spans[i]
        hs, he = map_index(s), map_index(e)
        if hs < 0 or he > len(hint) or hs > he:
            return False
        return hint[hs:he].translate(_KANA_EQ) == w['hira'].translate(_KANA_EQ)

    for i, w in enumerate(words):
        start, end = spans[i]
        if w.get('is_space') or not re.search(r'[一-龯々]', w['orig']):
            continue
        if not aligned(i - 1) or not aligned(i + 1):
            continue   # 左右的假名鄰居對不上自己 = 這一帶的對齊不可信,寧可留 fugashi 的讀音

        h_start, h_end = map_index(start), map_index(end)
        if h_start < 0 or h_end > len(hint) or h_start >= h_end:
            continue

        candidate = hint[h_start:h_end]
        if not _KANA_ONLY.match(candidate):
            continue
        if candidate.translate(_KANA_EQ) == w['hira'].translate(_KANA_EQ):
            continue  # 只是羅馬字轉換的等價差異,不動
        if not _keeps_okurigana(w['orig'], candidate):
            continue  # 對齊歪掉了,見 _keeps_okurigana

        w['hira'] = candidate

_KANA_SEG = re.compile(r'[぀-ヿ]+|[^぀-ヿ]+')
_IS_KANA_SEG = re.compile(r'^[぀-ヿ]+$')

def _norm_kana(s):
    """等長正規化,只用於對齊比較 (づ/ず、は/わ 等羅馬字損失視為相同)。"""
    return kata2hira(s).translate(_KANA_EQ)

def _ruby(orig_chunk, hira_chunk, full_orig, full_hira, h_off):
    return (f"<ruby class='editable-ruby' data-orig='{full_orig}' data-hira='{full_hira}' "
            f"data-hs='{h_off}' data-hlen='{len(hira_chunk)}'>{orig_chunk}<rt>{hira_chunk}</rt></ruby>")

def split_internal_kana(orig_chunk, hira_chunk, full_orig, full_hira, h_off=0):
    """
    處理漢字與平假名混合的詞彙 (如 送り仮名),把讀音正確分配到每個漢字段。
    例如「食べて」→ 食(た) + べて。一個斷詞可能被拆成多個 ruby
    (如 噛み締め → 噛(か) + 締(し)),前端得靠 data-hs/data-hlen 知道自己編輯的是
    整詞讀音的哪一段,存回資料庫時才拼得回整詞。

    做法:把 orig 切成 假名段/漢字段 交錯序列,組一條 regex —— 假名段是字面文字,
    漢字段是非貪婪的 (.+?) —— 用 fullmatch 去對整詞讀音,每個漢字段吃到的區間就是它的
    讀音。這樣「言い訳(いいわけ)」的詞內「い」會對到讀音第二個い (言=い、訳=わけ),
    不會像逐字 split 那樣切在第一個い上、害「言」拿到空讀音。
    對不上時整詞包成一個 ruby,寧可整詞標音也不要出現空 <rt>。
    _norm_kana 等長,regex 的 span 位置可直接切回未正規化的 hira_chunk。
    """
    segs = _KANA_SEG.findall(orig_chunk)

    pattern = ''
    for seg in segs:
        pattern += re.escape(_norm_kana(seg)) if _IS_KANA_SEG.match(seg) else '(.+?)'

    m = re.fullmatch(pattern, _norm_kana(hira_chunk)) if '(' in pattern else None
    if m is None:
        # 純漢字 (無詞內假名) 或對不上:整段一個 ruby
        return _ruby(orig_chunk, hira_chunk, full_orig, full_hira, h_off)

    out = []
    gi = 0
    for seg in segs:
        if _IS_KANA_SEG.match(seg):
            out.append(seg)
        else:
            gi += 1
            s, e = m.span(gi)
            out.append(_ruby(seg, hira_chunk[s:e], full_orig, full_hira, h_off + s))
    return ''.join(out)

def _core(orig):
    """去掉前後的假名 (送り仮名),剩下的漢字核心 = 人工注音與使用者修正的鍵"""
    return _KANA_TAIL.sub('', _KANA_HEAD.sub('', orig))


def tokenize(text):
    """分詞並取字典讀音,回 [{orig, hira, is_space}]。空白也留著,接回去要跟原文一字不差"""
    # 使用 fugashi 進行上下文感知的形態素分析
    # 注意：fugashi 會吃掉 token 之間的空白，需要手動還原
    words = []
    pos = 0  # 追蹤在原始文字中的位置
    for w in tagger(text):
        surface = w.surface
        # 找到此 token 在原始文字中的位置
        idx = text.find(surface, pos)
        if idx > pos:
            # 在此 token 之前有被 fugashi 吃掉的空白/字元，需要保留
            words.append({'orig': text[pos:idx], 'hira': text[pos:idx], 'is_space': True})
        kana = getattr(w.feature, 'kana', None)
        if not kana:
            kana = surface
        words.append({'orig': surface, 'hira': kata2hira(kana), 'is_space': False})
        pos = idx + len(surface) if idx >= 0 else pos + len(surface)
    # 處理尾部可能殘留的空白
    if pos < len(text):
        words.append({'orig': text[pos:], 'hira': text[pos:], 'is_space': True})
    return words


def apply_rules(words, learned=None, skip=lambda orig: False):
    """分詞後的固定規則:拆黏詞 → 讀音表 (learned) → 數字 → 常錯的字 → 親族稱呼。回傳新的 list"""
    # 黏成一個詞條的「X君」拆回兩個詞,兩個字才各自標對 (見 _SPLIT_WORD)。
    # 要在 apply_hint 之後:hint 是整行對齊的,先拆會讓它把錯讀音貼回來。
    expanded = []
    for w in words:
        parts = None if w.get('is_space') else _SPLIT_WORD.get(w['orig'])
        if parts:
            expanded.extend({'orig': o, 'hira': h, 'is_space': False} for o, h in parts)
        else:
            expanded.append(w)
    words = expanded

    # 用歌詞裡通常的念法校正字典。排在下面幾條規則之前,規則說了算
    if learned:
        words = apply_learned(words, learned, skip)

    # 數字 + 量詞 (2人 = ふたり、1分 = いっぷん),同樣要在 apply_hint 之後
    words = apply_numbers(words)

    # 連羅馬字來源也一起錯的字,用預設表壓過去 (見 _COMMON_READING)
    for w in words:
        if not w.get('is_space') and w['orig'] in _COMMON_READING:
            w['hira'] = _COMMON_READING[w['orig']]

    # 親族呼稱接敬稱時改用暱稱讀音 (兄さん = にいさん,而非字典的 あにさん)
    non_space = [w for w in words if not w.get('is_space')]
    for a, b in zip(non_space, non_space[1:]):
        if a['orig'] in _KINSHIP_READING and b['orig'] in _HONORIFIC:
            a['hira'] = _KINSHIP_READING[a['orig']]
    return words


def build_ruby_html(text, artist, title, hints=(), kata_ruby=False, uta_words=None):
    """
    將單行純文字歌詞轉換為包含 <ruby> 標籤的 HTML。
    hints 為該行的正解假名候選,依序套用 (utaten 的整行注音,後者蓋前者)。
    uta_words 是 utaten 的**逐詞**讀音表,補行對齊救不回來的詞 (見下面套用處)。
    kata_ruby 開啟時,純片假名的詞也標上平假名讀音 (給讀不了片假名的使用者)。
    """
    if not text.strip():
        return text

    # 歌詞是外部來源的字串,而前端是 innerHTML 畫出來的 —— 不逃逸的話,網易/QQ/酷狗上
    # 任何人上傳一份帶 <img onerror=…> 的歌詞就能在同源執行腳本 (跨站改設定再觸發需要它的
    # 端點)。逃逸放在分詞「之前」是刻意的:之後才逃逸會把
    # 自己產生的 <ruby> 標籤一起吃掉。實體字串 (&lt; 這種) 對 fugashi 只是符號,原樣通過;
    # data-orig 帶實體字串也沒差,前端讀 dataset 時瀏覽器會自動解碼回原字。
    # hints 是呼叫端用「未逃逸」的原文算好的,所以要放在函式參數之後、分詞之前。
    text = html.escape(text)

    words = tokenize(text)

    # 用外部來源的假名校正字典挑錯的讀音。現在只剩 utaten 一層,但仍收一個 list ——
    # 呼叫端 (line_hints) 可能給 0 或 1 筆,而 apply_hint 本來就會各自過一次 guard
    for hint in hints:
        apply_hint(words, hint)

    # 這一行有人工注音就不看讀音表
    words = apply_rules(words, None if hints else LEARNED,
                        lambda o: bool(uta_words and _core(o) in uta_words)
                        or db.get_word_correction(artist, title, _core(o)) is not None)

    html_parts = []
    
    for item in words:
        # 空白/分隔符號直接保留
        if item.get('is_space'):
            html_parts.append(item['orig'])
            continue
            
        orig = item['orig'] # 原始文字 (包含漢字)
        hira = item['hira'] # 轉換後的平假名

        # 檢查該詞彙是否含有漢字
        has_kanji = re.search(r'[\u4e00-\u9faf\u3005]', orig)
        
        if not has_kanji:
            # 片假名標平假名:純字形轉換,不查字典 (unidic 的讀音欄位反而有機會出錯)。
            # 讀音相同 (ー、・、英數字) 就不必包 ruby。class 刻意不是 editable-ruby ——
            # 這不是可修正的讀音,不進 word_corrections,編輯模式不該碰它。
            # ponytail: 只處理不含漢字的詞;含漢字的詞前後綴夾片假名不管,實務上罕見。
            kana = kata2hira(orig)
            if kata_ruby and kana != orig:
                html_parts.append(f"<ruby class='kata-ruby'>{orig}<rt>{kana}</rt></ruby>")
            else:
                html_parts.append(orig)
            continue

        # 去除前後相同綴詞 (處理送り仮名)
        i = len(orig) - 1
        j = len(hira) - 1
        while i >= 0 and j >= 0 and orig[i] == hira[j]:
            i -= 1
            j -= 1
        suffix = orig[i+1:] if i + 1 < len(orig) else ""
        
        k = 0
        m = 0
        while k <= i and m <= j and orig[k] == hira[m]:
            k += 1
            m += 1
        prefix = orig[:k]
        
        # 取出純漢字的核心部分
        root_orig = orig[k:i+1]
        root_hira = hira[m:j+1]

        # utaten 的逐詞讀音。**套用點在這裡而不是上面的 token 迴圈**:utaten 的 <rb> 只有漢字
        # 核心 (静寂、覚),而 fugashi 的 token 常常連著送り仮名 (覚束ぬ),比 token 就對不上;
        # root_orig 正是削掉前後綴之後的漢字核心,也就是 word_corrections 的同一把鍵。
        #
        # 這一層補的是 apply_hint 的先天限制:它按「fugashi 預測的讀音長度」去切整行 hint,
        # 兩邊長度差太多時 (静寂:せいじゃく 5 字 vs しじま 3 字) 守門會整個放棄 —— 而那正是
        # 最需要修的那種詞。實測這一層讓命中從 29/39 再往上走。
        #
        # **`_COMMON_READING` 仍然在它之上**:那四筆是使用者驗證過的,而 utaten 是爬回來的,
        # 沒有理由讓爬蟲蓋掉手工結論 (而且那四個詞 utaten 給的多半一樣,蓋不蓋沒有差)。
        if uta_words and item['orig'] not in _COMMON_READING:
            uta_hira = uta_words.get(root_orig)
            if uta_hira:
                root_hira = uta_hira

        # 查詢資料庫，檢查是否有使用者自訂的修正發音 (使用者永遠最上層)
        db_hira = db.get_word_correction(artist, title, root_orig)
        if db_hira is not None:
            root_hira = db_hira

        if not root_orig:
            # 讀音 = 原文 (unidic 查不到的字,中文歌整行都是這種),前後綴一削就沒東西剩。
            # 這裡不補回去的話該詞會整個從畫面上消失 —— 中文歌「缺字」就是這個。
            html_parts.append(orig)
        elif root_orig == root_hira:
            part_html = f"{prefix}{root_orig}{suffix}"
            html_parts.append(part_html)
        elif not root_hira:
            part_html = f"{prefix}<ruby class='editable-ruby' data-orig='{root_orig}' data-hira=''>{root_orig}</ruby>{suffix}"
            html_parts.append(part_html)
        else:
            # 處理可能還有內部假名的複雜組合
            part_html = f"{prefix}{split_internal_kana(root_orig, root_hira, root_orig, root_hira)}{suffix}"
            html_parts.append(part_html)
            
    return "".join(html_parts)

def get_hints(artist, title, lrc_text):
    """
    取得整首歌的讀音提示 (utaten 的人工注音)。
    只有含漢字的歌詞才值得抓,英文歌直接跳過以免多打一次網路請求。

    **曾經還有一層「中國平台的逐音節羅馬字」,2026-08-05 移除。** 拿 utaten 當獨立裁判
    量了 161 首:那一層動過的詞裡變對 95 / **變錯 193**,2:1 淨負。用 word_corrections
    當標準答案量不出這件事 —— 那是「使用者看到錯了才手改」的詞,羅馬字層修對的永遠不會
    變成一筆 correction,功勞在那份樣本裡是隱形的。**不要重新提案把它加回來。**
    """
    global hints_failed
    hints_failed = False
    if not re.search(r'[一-龯々]', lrc_text):
        return {}
    try:
        uta = db.get_utaten_hints(artist, title)
        if uta is None:  # None = 沒抓過; {} = 抓過但 utaten 沒這首 (負快取)
            uta = utaten.fetch_hints(artist, title, lrc_text)
            if uta is None:   # 連不上,不是沒有這首:不存,下次再查
                hints_failed = True
                return {}
            db.save_utaten_hints(artist, title, uta)
        return uta
    except Exception as e:
        print(f"[furigana] utaten hints unavailable: {e}", file=sys.stderr)
        hints_failed = True
        return {}

def process_lrc(artist, title, lrc_text, kata_ruby=False):
    """
    處理整份 LRC 格式的歌詞檔案，逐行轉換為 ruby HTML 格式
    並保留原始的時間標籤。
    """
    # 整首找不到假名 = 中文歌 (或英文歌),漢字全交給 fugashi 只會得到亂七八糟的音讀。
    # 提早退出也順便省掉 get_hints 的網路請求。
    # ponytail: 只看有沒有假名。夾雜一行日文的中文歌會整首被注音,真遇到再改成看比例。
    if not re.search(r'[぀-ヿ]', lrc_text):
        # 沒經過 build_ruby_html 就直接回去,逃逸要自己做一次 (見那邊的說明)
        return html.escape(lrc_text)
    uta_lines, uta_words = utaten.split_hints(get_hints(artist, title, lrc_text))
    def line_hints(text):
        h = uta_lines.get(normalize_line(text))
        return [h] if h else []
    lines = lrc_text.split('\n')
    new_lines = []
    for line in lines:
        line = line.strip()
        if not line:
            new_lines.append(line)
            continue
            
        # 提取時間標籤與文字 (支援多個標籤合併，如 [00:12.34][00:15.67]歌詞)
        # 外層那組不能省:`(…)+` 只留最後一次重複,前面的時間戳會掉
        match = re.match(r'^((?:\[\d+:\d+(?:\.\d+)?\])+)(.+)$', line)
        if match:
            tags = match.group(1)
            text = match.group(2).strip()
            # 避開已標記為 #TITLE# 的製作人員列 (不注音,但一樣要逃逸)
            if text.startswith("#TITLE#"):
                ruby_text = "#TITLE#" + html.escape(text[len("#TITLE#"):])
            else:
                ruby_text = build_ruby_html(text, artist, title, line_hints(text), kata_ruby, uta_words)
            new_lines.append(f"{tags}{ruby_text}")
        elif re.match(r'^\[[a-zA-Z]+:.*\]$', line):
            # 保留 LRC 檔案頭部的 Meta 標籤 (如 [ar:Artist])
            new_lines.append(html.escape(line))
        else:
            # 無時間標籤的純歌詞文字
            if line.startswith("#TITLE#"):
                ruby_text = "#TITLE#" + html.escape(line[len("#TITLE#"):])
            else:
                ruby_text = build_ruby_html(line, artist, title, line_hints(line), kata_ruby, uta_words)
            new_lines.append(ruby_text)
            
    return '\n'.join(new_lines)

def main():
    # 從 stdin 接收 JSON 輸入 (由 Node.js 或 pytools.py 呼叫)
    try:
        input_data = sys.stdin.read()
        data = json.loads(input_data)
        artist = data.get("artist", "")
        title = data.get("title", "")
        lyrics = data.get("lyrics", "")
        
        if lyrics:
            injected_lyrics = process_lrc(artist, title, lyrics,
                                          kata_ruby=data.get("katakana_ruby", False))
            print(json.dumps({"success": True, "lyrics": injected_lyrics, "hintsFailed": hints_failed}, ensure_ascii=False))
        else:
            print(json.dumps({"success": False, "error": "No lyrics provided"}))
    except Exception as e:
        print(json.dumps({"success": False, "error": str(e)}))


if __name__ == "__main__":
    main()
