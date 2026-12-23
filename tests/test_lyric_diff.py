"""歌詞編輯器的對照比對:python tests/test_lyric_diff.py (不打網路)"""
import os
import sys

sys.path.insert(0, os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), 'python'))
from lyric_diff import diff_lines

# 一樣的不列;標點、空白、全半形不算差異
assert diff_lines(['君の声', 'Hello, World'], ['君の声。', 'ｈｅｌｌｏ world']) == []
# 讀音一樣、字不同:要列出來並標示
assert diff_lines(['音を聞く'], ['音を聴く']) == [{'curr': [0], 'ref': [0], 'reading': True}]
# 中文歌:查不到讀音的字不可以被濾掉而變成「一致」
assert diff_lines(['我愛你'], ['我愛']) == [{'curr': [0], 'ref': [0], 'reading': False}]
assert diff_lines(['她們哭了'], ['你們哭了'])[0]['reading'] is False
# 空白行跳過,但索引仍是原本陣列的位置
assert diff_lines(['あ', '', 'い'], ['あ', 'う']) == [{'curr': [2], 'ref': [1], 'reading': False}]
# 行數不同整塊回
assert diff_lines(['あ', 'い'], ['あ', 'い', 'う']) == [{'curr': [], 'ref': [2], 'reading': False}]
print('OK')
