"""歌詞編輯器的對照區:兩份歌詞逐行比,回差異的行索引。

比的是**文字**,讀音只拿來標示「唸起來一樣,只是寫法不同」(聞く / 聴く)。以前只比讀音 ——
那兩種寫法被當成一致,而 unidic 查不到的漢字 (我愛你 的 你) 會被整個濾掉,也變成「完全一致」。
"""
import difflib
import re
import unicodedata

_tagger = None


def text_key(line):
    """標點、空白、全半形、大小寫不算差異。"""
    return re.sub(r'[\W_]', '', unicodedata.normalize('NFKC', str(line or ''))).lower()


def reading_key(line):
    """整行的讀音。查不到讀音的字留原字,不可以丟掉 (丟掉就變成「一樣」)。"""
    global _tagger
    import jaconv
    if _tagger is None:
        import fugashi
        _tagger = fugashi.Tagger()
    text = unicodedata.normalize('NFKC', str(line or ''))
    kana = ''.join(getattr(w.feature, 'kana', None) or w.surface for w in _tagger(text))
    return re.sub(r'[\W_]', '', jaconv.kata2hira(kana)).lower()


def same_reading(a, b):
    # 沒假名 = 不是日文,漢字的音讀沒有意義 (你們 / 她們 不能靠讀音說一樣)
    if not re.search('[\u3040-\u30ff]', f'{a}{b}'):
        return False
    return reading_key(a) == reading_key(b)


def diff_lines(current, reference):
    """[{curr:[行號], ref:[行號], reading:bool}]。行數相同的差異逐行拆開,才對得到是哪一句。"""
    ci = [i for i, l in enumerate(current) if text_key(l)]
    ri = [i for i, l in enumerate(reference) if text_key(l)]
    sm = difflib.SequenceMatcher(None, [text_key(current[i]) for i in ci],
                                 [text_key(reference[i]) for i in ri], autojunk=False)
    out = []
    for tag, i1, i2, j1, j2 in sm.get_opcodes():
        if tag == 'equal':
            continue
        c, r = ci[i1:i2], ri[j1:j2]
        if len(c) == len(r):
            out += [{'curr': [x], 'ref': [y], 'reading': same_reading(current[x], reference[y])} for x, y in zip(c, r)]
        else:
            out.append({'curr': c, 'ref': r, 'reading': False})
    return out
