/**
 * 靈動島的短句合併:快歌被來源切碎的短句 (Eve「風邪は治んねえ / 金は貯まんねえ」一句一秒)
 * 在島上一閃就換,讀不完。換歌時把相鄰短句併成一行,**時間軸一格都不動** —— 合併後那一行
 * 從第一句的時間戳顯示到下一組開始,逐字填色順著接下去。
 *
 * 不用「每句最短停留」(延後換行):那會讓畫面比歌聲晚,而且晚掉的時間一路往後累積。
 * 全庫實測 (2026-12-17) 短於 1.2 秒的句子佔 3.1%,但集中在 55/580 首快歌 (Eve 一首三成)。
 *
 * 只給島用:歌詞區一次看得到很多行,沒有「讀不完」的問題。獨立成檔讓測試 require 得到,
 * 同 scroll-zone.js 的先例。
 */

const SEP = '　';   // 來源自己併行時也是用全形空白

// 跟 karaokeSplit 數的一樣:rt 不算、標籤不算、實體字算一個字 (DOM 解碼後就是一個字)
function karaokeLen(html) {
  const text = String(html || '').replace(/<rt[^>]*>.*?<\/rt>/g, '').replace(/<[^>]+>/g, '')
    .replace(/&[^;\s]+;/g, '_');
  return [...text].length;
}

/**
 * @param lines  島的 parseLrc 結果 [{t, html}],照時間排好;html 空字串 = 間奏,不跨過去併
 * @param extra  { translations, romajis, words } 以時間戳為鍵的對照表,**就地改寫**
 * @param fits   (主行 html, 第二行候選字串[]) => 放得下才 true。島用「不超過整首原本最寬」,
 *               視窗幾何因此完全不變
 * @param opts   minShow:一組湊到幾秒就不再併;maxLines:一組最多幾句
 */
function mergeShortLines(lines, extra, fits, { minShow = 1.2, maxLines = 3 } = {}) {
  const { translations = {}, romajis = {}, words = {} } = extra || {};
  const join = (group, map, sep) => group.map((l) => map[l.t]).filter(Boolean).join(sep);
  const out = [];
  let i = 0;
  while (i < lines.length) {
    let j = i;
    if (lines[i].html) {
      // 這一組還顯示不到 minShow 秒 (= 下一句的時間戳離組頭太近) 就把下一句吸進來
      while (j + 1 < lines.length && j - i + 1 < maxLines && lines[j + 1].html
             && lines[j + 1].t - lines[i].t < minShow) {
        const g = lines.slice(i, j + 2);
        if (!fits(g.map((l) => l.html).join(SEP), [join(g, translations, ' '), join(g, romajis, ' ')].filter(Boolean))) break;
        j++;
      }
    }
    const group = lines.slice(i, j + 1);
    const head = group[0];
    if (group.length > 1) {
      const t = head.t;
      const tr = join(group, translations, ' ');
      if (tr) translations[t] = tr;
      const rj = join(group, romajis, ' ');
      if (rj) romajis[t] = rj;
      // 逐字折線:每一句的 [字元索引, 相對毫秒] 平移到合併行上。有一句沒有就整組不填色
      // (整行一起亮),跟 server 端「全有或全無」同一個理由:半行逐字看起來像壞掉
      if (group.every((l) => words[l.t])) {
        const pts = [];
        let base = 0;
        for (const l of group) {
          const d = Math.round((l.t - t) * 1000);
          for (const [idx, ms] of words[l.t]) pts.push([base + idx, d + ms]);
          base += karaokeLen(l.html) + SEP.length;
        }
        words[t] = pts;
      } else delete words[t];
      out.push({ t, html: group.map((l) => l.html).join(SEP) });
    } else out.push(head);
    i = j + 1;
  }
  return out;
}

if (typeof module !== 'undefined') module.exports = { mergeShortLines, karaokeLen };
