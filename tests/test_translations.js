// 中文譯文合併 (#TRANS#) 的回歸測試。
// 最關鍵的一條是 normalizeLine 必須與 cn_music.normalize_line 產生完全相同的字串 ——
// 對不上的話譯文永遠不會出現,而且是靜默失效 (沒有錯誤、沒有 log)。
const assert = require('assert');
const { mergeTranslations, normalizeLine, stripRuby, lookupTranslation } = require('../web-app/lib/translations');

let pass = 0, fail = 0;
function check(name, got, want) {
  if (got === want) { pass++; console.log(`PASS  ${name}`); }
  else { fail++; console.log(`FAIL  ${name}\n      預期 ${JSON.stringify(want)}\n      實際 ${JSON.stringify(got)}`); }
}

// --- normalizeLine:與 Python 端的對照 ---
// 這幾組的期望值是拿 venv 的 cn_music.normalize_line 實際跑出來的
check('正規化 / 去標點空白', normalizeLine('夢ならば、どれほど よかったでしょう'), '夢ならばどれほどよかったでしょう');
check('正規化 / 保留英數', normalizeLine('Lemon (Unnatural 主題曲)'), 'LemonUnnatural主題曲');
check('正規化 / 全形空白', normalizeLine('沈むように　溶けてゆくように'), '沈むように溶けてゆくように');
check('正規化 / 純標點變空', normalizeLine('//'), '');
check('正規化 / 空輸入', normalizeLine(''), '');

// --- stripRuby:注音後的 HTML 要還原得回原文 ---
check('還原 / rt 內容整塊刪掉',
  stripRuby("<ruby class='editable-ruby'>夢<rt>ゆめ</rt></ruby>ならば"), '夢ならば');
check('還原 / 多顆 ruby',
  stripRuby("<ruby>噛<rt>か</rt></ruby>み<ruby>締<rt>し</rt></ruby>め"), '噛み締め');
check('還原 / 沒有 ruby 就原樣', stripRuby('ただの歌詞'), 'ただの歌詞');
// 歌詞本體是逃逸過的 (furigana_inject),而譯文的 key 是 python 用未逃逸的原文算的 ——
// 不解回來的話含 ' 或 & 的行永遠對不上,而且是靜默失效
check('還原 / 實體字串解回原字', stripRuby('Don&#x27;t stop &amp; go'), "Don't stop & go");

// --- mergeTranslations ---
const TRANS = { '夢ならば': '如果是梦', '未だにあなたのことを夢にみる': '至今仍梦见你' };

const lrc = [
  "[00:00.00]#TITLE#作词 : 米津玄師",
  "[00:20.00]<ruby class='editable-ruby'>夢<rt>ゆめ</rt></ruby>ならば",
  "[00:24.00]どれほどよかったでしょう",
].join('\n');
const merged = mergeTranslations(lrc, TRANS).split('\n');

check('合併 / 插在對應行後面', merged[2], '[00:20.00]#TRANS#如果是夢');
check('合併 / 時間戳與原行相同', merged[2].startsWith('[00:20.00]'), true);
check('合併 / 原歌詞行不動', merged[1], lrc.split('\n')[1]);
check('合併 / 沒有譯文的行不插', merged[3], '[00:24.00]どれほどよかったでしょう');
check('合併 / 總行數 = 原本 + 命中數', merged.length, 4);

// 譯文要走簡轉繁 (三家中國平台給的都是簡體)
check('合併 / 譯文有轉繁體', merged[2].includes('如果是夢'), true);

// #TITLE# 行不能被插譯文 (製作人員列的「譯文」是 // 這種佔位)
check('合併 / #TITLE# 行跳過',
  mergeTranslations('[00:00.00]#TITLE#作词 : 甲', { '作词甲': '词：甲' }), '[00:00.00]#TITLE#作词 : 甲');

// 沒有資料時必須逐字不變 —— 關掉翻譯的使用者不能因為這條路徑而看到任何差異
check('合併 / 空 map 逐字不變', mergeTranslations(lrc, {}), lrc);
check('合併 / null map 逐字不變', mergeTranslations(lrc, null), lrc);
check('合併 / 全部沒命中就逐字不變', mergeTranslations(lrc, { 'まったく別の行': 'x' }), lrc);

// 重複合併不能疊加 (rebroadcast 會再跑一次)
const twice = mergeTranslations(mergeTranslations(lrc, TRANS), TRANS);
check('合併 / 重複呼叫不疊加', twice, mergeTranslations(lrc, TRANS));

// 多個時間標籤合併的行 (LRC 允許 [t1][t2]歌詞)
check('合併 / 多重時間標籤原樣保留',
  mergeTranslations('[00:20.00][01:20.00]夢ならば', TRANS).split('\n')[1],
  '[00:20.00][01:20.00]#TRANS#如果是夢');

// --- lookupTranslation:歌詞來源把短句併成一行,譯文的鍵卻是逐句的 ---
// 案例取自實際快取 (back number / 水平線),舊版這幾行全部靜默缺譯文
const SPLIT = {
  '水平線が光る朝に': '在地平线浮现出光芒的清晨',
  'あなたの希望が崩れ落ちて': '你的希望崩塌了',
  '悲しい声で歌いながら': '用难过的声调吟唱着',
  'いつしか海に流れ着いて光って': '不知不觉便漂进了大海 发着光',
};
check('拆行 / 整行命中優先', lookupTranslation('水平線が光る朝に', SPLIT), '在地平线浮现出光芒的清晨');
check('拆行 / 全形空白併行',
  lookupTranslation('水平線が光る朝に　あなたの希望が崩れ落ちて', SPLIT),
  '在地平线浮现出光芒的清晨 你的希望崩塌了');
// 「光って」自己不是鍵,要跟前一段合起來才是 —— 貪婪由長到短才吃得到
check('拆行 / 段落要合併才是鍵',
  lookupTranslation('悲しい声で歌いながら いつしか海に流れ着いて 光って', SPLIT),
  '用难过的声调吟唱着 不知不觉便漂进了大海 发着光');
check('拆行 / 有一段查不到就整行放棄',
  lookupTranslation('水平線が光る朝に　まったく別の行', SPLIT), null);
check('拆行 / 單段落查不到就是 null', lookupTranslation('まったく別の行', SPLIT), null);
check('拆行 / 併行也走簡轉繁與逃逸',
  mergeTranslations('[00:20.00]水平線が光る朝に　あなたの希望が崩れ落ちて', SPLIT).split('\n')[1],
  '[00:20.00]#TRANS#在地平線浮現出光芒的清晨 你的希望崩塌了');

// 譯文一樣是外部來源,而前端/靈動島都是 innerHTML 畫的
const xss = mergeTranslations('[00:01.00]夢ならば',
  { '夢ならば': '<img src=x onerror=alert(1)>如果是夢' });
check('合併 / 譯文的標籤被逃逸', xss.includes('<img'), false);
check('合併 / 逃逸後譯文本身還在', xss.includes('如果是夢'), true);

// 平台譯文夾著殘留標籤 (Chevon / Banquet 實際資料):剝掉,不要逃逸成字面的 </span>
const junk = mergeTranslations('[00:01.00]夢ならば', { '夢ならば': '如果是梦</span>' });
check('合併 / 殘留標籤剝掉', junk.includes('span'), false);

// 手改的譯文:蓋過自動譯文、沒有自動譯文也插得進去、照樣逃逸
const L2 = '[00:01.00]夢ならば\n[00:02.00]君の声';
check('手改 / 蓋過自動譯文,其他句不動', mergeTranslations(L2, { '夢ならば': '如果是夢', '君の声': '你的聲音' }, { '夢ならば': '但願是夢' }),
  '[00:01.00]夢ならば\n[00:01.00]#TRANS#但願是夢\n[00:02.00]君の声\n[00:02.00]#TRANS#你的聲音');
check('手改 / 沒有自動譯文也插得進去、會逃逸', mergeTranslations('[00:01.00]夢ならば', {}, { '夢ならば': '<b>夢' }), '[00:01.00]夢ならば\n[00:01.00]#TRANS#&lt;b&gt;夢');

console.log(`\n${fail === 0 ? '全部通過' : `${fail} 項失敗`} (${pass}/${pass + fail})`);
process.exit(fail === 0 ? 0 : 1);
