// 絵文字の一覧 public/emoji.json を作り直す。新しい絵文字が増えたときだけ、次のように動かす。
//   npm install --no-save emojibase-data && node scripts/make-emoji.mjs
// 元のデータは emojibase-data (MIT、日本語の名前はUnicode CLDR)。
import { createRequire } from "node:module";
import { writeFileSync } from "node:fs";
const require = createRequire(import.meta.url);
const names = ["顔と気持ち", "人と体", null, "動物と自然", "食べ物と飲み物", "旅行と場所", "遊びとスポーツ", "物", "記号", "旗"];
const groups = names.map((name) => ({ name, list: [] }));
for (const e of require("emojibase-data/ja/data.json").sort((a, b) => a.order - b.order)) {
  if (e.group === undefined || !names[e.group]) continue;
  // [絵文字, 探すための言葉, 追加された版, 肌の色を変えたもの (薄い順に5つ)]
  const tones = (e.skins ?? []).filter((s) => typeof s.tone === "number").sort((a, b) => a.tone - b.tone).map((s) => s.emoji);
  groups[e.group].list.push([e.emoji, [e.label, ...(e.tags ?? [])].join(" "), e.version, ...(tones.length === 5 ? [tones] : [])]);
}
writeFileSync(new URL("../public/emoji.json", import.meta.url), JSON.stringify(groups.filter((g) => g.name)));
