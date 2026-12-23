// 製作人員/版權列標記 (#TITLE#) 的回歸測試。
// 案例全部取自實際快取 (lyrics_data.db,393 首) 撈出來的真實歌詞行 ——
// 該標的那批是舊版漏標的,不該標的那批是「有冒號但其實是歌詞」的誤殺候選。
const assert = require('assert');
const { autoMarkTitleLines } = require('../web-app/lib/title-lines');

let pass = 0, fail = 0;
function check(name, got, want) {
  if (got === want) { pass++; console.log(`PASS  ${name}`); }
  else { fail++; console.log(`FAIL  ${name}\n      預期 ${want} / 實際 ${got}`); }
}

// 包成一行 LRC 再丟進去,回來看有沒有 #TITLE#
function marked(text) {
  const out = autoMarkTitleLines(`[00:01.00]${text}`);
  return out.includes('#TITLE#');
}

// --- 該標成 #TITLE# 的 ---
const SHOULD_MARK = [
  // 值很長的製作人員列:舊版的 text.length < 40 把整批擋掉了 (實測 97/109 字)
  ['長列表-作词', '作词 : 杨一/Z./晚秋/柒柒/燯二/天真/大彬子/小7/不吃菜包子/沉寂/猫鱼ai/bangbangaa/爱唱歌的蜗牛/辣条/Bella02/美味汉堡包/一根辣条/李娇/玛丽莲左手/萧斯卡尔'],
  ['長列表-编曲', '编曲 : 芝芝香/Mike/晚安/alma/96分，差4你就满分了/小蛋挞/某不知名高达驾驶员/石马勇次郎/山崎小水/心/白白白白白Maple/特别/曹航/一虎/乱步出真理/迪迦./鼬/aaa暴躁老妈/隋小轩/elma'],
  ['短標籤-作曲', '作曲 : ツミキ/みきまりあ'],
  // 單字標籤:舊版關鍵字表只有雙字詞,裸的 词/曲/鼓 完全沒收
  ['單字-词', '词：周杰伦'],
  ['單字-曲', '曲：周杰伦'],
  ['單字-鼓', '鼓：陈柏州'],
  ['單字-词多人', '词：古小力/黄淩嘉'],
  // 異體字:表裡只有「和声」,周杰倫那批用的是「合声」
  ['異體-合声', '合声：周杰伦'],
  ['異體-合声编写', '合声编写：周杰伦'],
  // 無冒號式 (規則 2) 不能因為這次改動壞掉
  ['無冒號-Vocal', 'Vocal 初音ミク'],
  // 英文的職位名是多字詞組,標籤長度上限曾經是 8 字 (照中文標籤配的),整批漏標。
  // 實測 ずっと真夜中でいいのに。/ 消えてしまいそうです 一首就漏了下面這 5 行。
  ['英文樂器-Trumpet', 'Trumpet：Tatsuhiko Yoshizawa'],
  ['英文樂器-Trombone', 'Trombone：Nobuhide Handa'],
  ['英文長標籤-Rec & Mix Engineer', 'Rec & Mix Engineer：Toru Matake'],
  ['英文長標籤-Sound Direction', 'Sound Direction：Kohei Matsumoto'],
  ['英文長標籤-三個職位併一行', 'Lyrics，Composition，Arrangement：ツミキ'],
  // 版權聲明 (獨立計分,命中 3 個宣告用詞)
  ['版權聲明', '未經著作權人許可不得使用或翻唱'],
];

// --- 不該標的:全是真歌詞,只是剛好有冒號 ---
const SHOULD_NOT_MARK = [
  ['對白-Q', 'Q:本日の出来栄えはどうでしたか'],
  ['對白-A', 'A:まずまずでした'],
  ['對白-Q長', 'Q:果たして私に意義はあるのですか'],
  ['對白-A長', 'A:まずまずですが、明日も私と生きてくれるのなら'],
  ['時刻-引號', 'Give me "5:00上がり"'],
  ['時刻-25:00', '25:00 さらに'],
  ['比例-16:9', '16:9の端を切り取った理由は'],
  ['時刻-句中', '目が開いてく4:30 A.M.'],
  // 一般歌詞,含單字關鍵字但不在標籤位置 —— LABEL_ONLY_KEYWORDS 最容易誤殺的地方
  ['正文含曲', 'この曲が終わる前に'],
  ['正文含詞', '言葉にできない詞を'],
  ['正文含鼓', '鼓動が聞こえる'],
];

for (const [name, text] of SHOULD_MARK) check(`該標 / ${name}`, marked(text), true);
for (const [name, text] of SHOULD_NOT_MARK) check(`不該標 / ${name}`, marked(text), false);

// 結構本身不能被破壞:時間標籤要原樣保留,空行要留著
const src = '[00:01.00]作词 : 甲\n\n[00:02.00]普通歌詞';
const out = autoMarkTitleLines(src);
check('保留時間標籤', out.includes('[00:01.00]#TITLE#作词 : 甲'), true);
check('保留空行', out.split('\n').length === 3, true);
check('不重複加前綴', autoMarkTitleLines(out) === out, true);

// --- 規則 4:歌名行。案例全部是實際快取裡的真實排版 ---
// 判準是「前面每一行都已經是製作人員列」。行號與時間戳都試過、都錯,理由見 title-lines.js。
const nameCase = (name, lrc, songTitle, wantMarkedLine) => {
  const out = autoMarkTitleLines(lrc, songTitle).split('\n');
  check(name, out[wantMarkedLine.idx].includes('#TITLE#'), wantMarkedLine.want);
};

// 該標:歌名夾在製作人員列中間 (Chevon「薄明光線」的真實排版)
nameCase('歌名 / 夾在製作人員列中間',
  '[00:00.00]作词 : 谷絹 茉優\n[00:00.30]作曲 : Chevon\n[00:00.60]薄明光線\n[00:26.30]酷い孤独の中',
  '薄明光線', { idx: 2, want: true });

// 該標:時間戳晚到 11.6s 也算 —— muque「TIME」,證明時間戳門檻是錯的訊號
nameCase('歌名 / t=11.6s 仍在標頭區塊',
  '[00:00.00]作词 : ASAKURA\n[00:01.00]作曲 : takachi\n[00:11.60]TIME\n[00:11.70]Music ： takachi\n[00:12.20]君を写す',
  'TIME', { idx: 2, want: true });

// 不該標:前面是真歌詞 —— ヨルシカ「あぶく」第 4 行是唱出來的
nameCase('歌名 / 前面是真歌詞就不標',
  '[00:11.80]あぁどうしようもないほどに\n[00:14.40]私に蠢く獣\n[00:18.30]水面浮かんでは消える\n[00:23.60]あぶく',
  'あぶく', { idx: 3, want: false });

// 不該標:第 1 行就是歌名,前面沒有製作人員列 —— WurtS「分かってないよ」開口就唱歌名
nameCase('歌名 / 第一行無從判斷就不標',
  '[00:03.20]分かってないよ\n[00:09.60]分かってないよ\n[00:25.40]随分前にさ',
  '分かってないよ', { idx: 0, want: false });
nameCase('歌名 / 第二行同樣不標(不連鎖)',
  '[00:03.20]分かってないよ\n[00:09.60]分かってないよ\n[00:25.40]随分前にさ',
  '分かってないよ', { idx: 1, want: false });

// 版本尾綴要剝掉再比 (「… (Live)」的歌詞裡寫的是本名)
nameCase('歌名 / 剝掉 (Live) 尾綴',
  '[00:00.00]作词 : 甲\n[00:00.50]グラスとラムレーズン\n[00:20.00]歌詞',
  'グラスとラムレーズン (Live)', { idx: 1, want: true });

// 沒給歌名時規則 4 整條跳過,不能誤傷
nameCase('歌名 / 未提供歌名則跳過',
  '[00:00.00]作词 : 甲\n[00:00.50]某某\n[00:20.00]歌詞',
  undefined, { idx: 1, want: false });

// --- 規則 5:「歌名 - 歌手」標頭。QQ/酷狗放在第 1 行,規則 4 接不到 (全庫 19 首漏標) ---
// 該標:QQ 的形狀,歌名在前
nameCase('標頭 / 第1行 歌名-歌手 (QQ)',
  '[00:00.58]AIZO - King Gnu\n[00:01.25]詞：常田大希\n[00:10.10]歌詞',
  'AIZO', { idx: 0, want: true });
// 該標:酷狗的形狀,歌手在前
nameCase('標頭 / 第1行 歌手-歌名 (酷狗)',
  '[00:00.00]Official髭男dism - バッドフォーミー\n[00:00.92]作词：藤原聡\n[00:03.89]歌詞',
  'バッドフォーミー', { idx: 0, want: true });
// 該標:歌名帶括號附註、歌手帶讀音,都要能剝
nameCase('標頭 / 歌名帶括號附註',
  '[00:00.00]バッドフォーミー (《Good Bye》日劇主題曲) - Official髭男dism\n[00:03.89]歌詞',
  'バッドフォーミー', { idx: 0, want: true });
nameCase('標頭 / 切成三段也算 (- Anime Edit -)',
  '[00:00.00]たりない - Anime Edit - muque\n[00:03.89]歌詞',
  'たりない', { idx: 0, want: true });
// 不該標:破折號沒有前後空白 —— 那多半是名字本身 (n-buna、go!go!vanillas)
nameCase('標頭 / 無空白連字號不算',
  '[00:00.00]go!go!vanillas\n[00:03.89]歌詞',
  'go!go!vanillas', { idx: 0, want: false });
// 不該標:比的是整段相等,不是互相包含 —— 單字母歌名不能把任何一行都吃掉
nameCase('標頭 / 短歌名不可用包含法',
  '[00:00.00]Fix You - Coldplay\n[00:03.89]歌詞',
  'x', { idx: 0, want: false });
// 不該標:標頭區塊關閉之後 (前面出現過真歌詞) 不再認
nameCase('標頭 / 真歌詞之後不再認',
  '[00:00.00]歌詞一\n[00:03.89]AIZO - King Gnu',
  'AIZO', { idx: 1, want: false });

// --- 歌名本身帶版本尾綴,而兩邊用不同寫法 (播放器給破折號、QQ 標頭給括號) ---
nameCase('標頭 / 歌名的版本尾綴兩邊形狀不同',
  '[00:00.00]クズリ念 (Live in Studio_温蔵庫) - ずっと真夜中でいいのに。 (永遠是深夜有多好｡)\n[00:24.50]詞：ACAね\n[00:42.31]歌詞',
  'クズリ念 - Live in Studio_温蔵庫', { idx: 0, want: true });
nameCase('標頭 / 歌名帶破折號尾綴,標頭只寫原曲名',
  '[00:00.00]怪獣の花唄 - Vaundy\n[00:03.89]歌詞',
  '怪獣の花唄 - replica -', { idx: 0, want: true });
// 不該標:無空白連字號是名字本身,不可以當成版本尾綴剝掉
nameCase('標頭 / 歌名的無空白連字號不剝',
  '[00:00.00]go!go! - vanillas\n[00:03.89]歌詞',
  'go!go!vanillas', { idx: 0, want: false });

// --- 引號包起來的歌名標頭 (網易/QQ 的 `「歌名」`,全庫漏標 2 首) ---
nameCase('歌名 / 「」包起來的標頭',
  '[00:00.00]作词 : 山口一郎\n[00:00.95]「夜の踊り子」\n[00:05.00]跳ねた跳ねた',
  '夜の踊り子', { idx: 1, want: true });
nameCase('歌名 / 《》包起來的標頭',
  '[00:00.00]作词 : 甲\n[00:00.95]《告白氣球》\n[00:05.00]歌詞',
  '告白氣球', { idx: 1, want: true });
// 但仍要壓著「前面每一行都是製作人員列」那道閘門:唱出來的引號句不能被吃掉
nameCase('歌名 / 真歌詞之後的「歌名」不算',
  '[00:00.00]歌詞一\n[00:03.89]「夜の踊り子」',
  '夜の踊り子', { idx: 1, want: false });

// --- 無冒號式只在標頭區塊內才算 (全庫誤殺 11 行正文,全是英文歌詞裡的 music/bass/lyric) ---
nameCase('無冒號 / 正文裡的 music 不算製作人員列',
  '[00:00.00]作词 : 甲\n[00:20.00]We live in this way\n[00:22.00]Greatest music saves the day',
  'Live in This Way', { idx: 2, want: false });
nameCase('無冒號 / 標頭區塊內照舊要標',
  '[00:00.00]作词 : 甲\n[00:01.00]Vocal 初音ミク\n[00:20.00]歌詞',
  '某某', { idx: 1, want: true });

// --- 網易放在歌尾的職稱 (STRANGER THAN HEAVEN / Subtitle LIVE / 心海 的真實快取) ---
for (const l of ['音頻工程師 : Pete Nappi', '母帯工程師 : Colin Leonard', '人声 : Ado/Snoop Dogg/Tori Kelly', '音频工程师 : 甲',
  '合成器：楢﨑誠', '管風琴：甲', '打撃楽：Numasho', '音頻編輯 : 彭涵軒', 'Assisted by：Miyuki Nakamura', '唄：初音ミク'])
  nameCase(`歌尾職稱 / ${l}`, `[00:06.00]歌詞一\n[03:47.00]${l}`, '某某', { idx: 1, want: true });
nameCase('沒有冒號的「人声」是歌詞', '[00:06.00]歌詞一\n[00:09.00]人声が遠く響く', '某某', { idx: 1, want: false });

// --- 一行多個時間戳:全部都要留著 (曾經只留最後一個,副歌的第一次就從畫面消失) ---
{
  const out = autoMarkTitleLines('[00:10.00][00:50.00]副歌\n[00:12.00][01:00.00]作词 : 甲', '某某');
  const ok = out === '[00:10.00][00:50.00]副歌\n[00:12.00][01:00.00]#TITLE#作词 : 甲';
  if (ok) pass++; else fail++;
  console.log(`${ok ? 'PASS' : 'FAIL'}  多時間戳不掉句: ${JSON.stringify(out)}`);
}

console.log(`\n${fail === 0 ? '全部通過' : `${fail} 項失敗`} (${pass}/${pass + fail})`);
process.exit(fail === 0 ? 0 : 1);
