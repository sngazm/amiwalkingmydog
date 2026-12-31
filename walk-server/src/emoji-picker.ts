/** すべての絵文字から1つを選ぶ画面。page.ts に埋め込む。一覧は、はじめて開いたときに public/emoji.json から読む。 */

export const pickerStyle = `
.picker { width: 100%; max-width: 520px; height: min(80dvh, 640px); max-height: none; margin: auto auto 0; padding: 0; border: 0;
  border-radius: 20px 20px 0 0; background: #fff; color: #20302a; }
.picker[open] { display: flex; flex-direction: column; }
.picker::backdrop { background: rgba(0, 0, 0, .45); }
.picker .top { padding: 16px 16px 10px; border-bottom: 1px solid #cdd6cf; }
.picker .title { display: flex; align-items: center; justify-content: space-between; gap: 12px; }
.picker .title p { margin: 0; font-weight: 700; }
.picker .title button { width: auto; min-height: 44px; padding: 0 4px; background: none; color: #20302a; }
.picker input { font: inherit; width: 100%; min-height: 48px; margin: 4px 0 0; padding: 0 14px; border: 1px solid #20302a; border-radius: 12px; background: #fff; color: #20302a; }
.picker input:focus-visible, .picker button:focus-visible { outline: 3px solid #20302a; outline-offset: -3px; }
.picker .tones { display: flex; align-items: center; gap: 4px; margin-top: 8px; font-size: 14px; }
.picker .tones span { margin-right: auto; }
.picker .tones button { width: 40px; min-height: 40px; padding: 0; border-radius: 10px; background: none; font-size: 22px; line-height: 1; }
.picker .tones button[aria-pressed="true"] { background: #dfe6e0; }
.picker .list { flex: 1; overflow-y: auto; overscroll-behavior: contain; padding: 0 12px max(24px, env(safe-area-inset-bottom)); }
.picker .list section { content-visibility: auto; contain-intrinsic-size: auto 1200px; }
.picker h3 { margin: 18px 4px 6px; font-size: 14px; color: #56675f; }
.picker .grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(44px, 1fr)); }
.picker .grid button { width: auto; min-height: 46px; padding: 0; border-radius: 10px; background: none; font-size: 28px; line-height: 1; }
.picker .grid button[aria-pressed="true"] { background: #ffe3a1; }
.picker .msg { margin: 20px 4px; }
`;

export const pickerHtml = `<dialog class="picker" id="picker" aria-labelledby="pickerTitle">
<div class="top">
<div class="title"><p id="pickerTitle">絵文字を選ぶ</p><button type="button" id="pickerClose">閉じる</button></div>
<input id="pickerFind" aria-label="絵文字を探す" placeholder="言葉で探すか、絵文字を入力" autocomplete="off" autocapitalize="off" enterkeyhint="done">
<div class="tones" id="pickerTones" role="group" aria-label="肌の色"><span>肌の色</span></div>
</div>
<div class="list" id="pickerList"></div>
</dialog>`;

export const pickerScript = `
let emojiData = null, tone = 0, pickDone = null, pickNow = null;
try { tone = Number(localStorage.getItem("emojiTone")) || 0; } catch {}
const toneHands = ["✋", "✋🏻", "✋🏼", "✋🏽", "✋🏾", "✋🏿"];
$("pickerTones").append(...toneHands.map((h, i) => {
  const b = button(h, "", () => { tone = i; try { localStorage.setItem("emojiTone", String(i)); } catch {} showEmoji(); });
  b.setAttribute("aria-label", ["色を付けない", "薄い", "やや薄い", "中間", "やや濃い", "濃い"][i]);
  return b;
}));
const withTone = (e) => (tone && e[3] ? e[3][tone - 1] : e[0]);
// 端末が古くて出せない新しい絵文字は、四角になってしまうので一覧から外す。
// 色の付いた絵として描ければ、黒で描いても白で描いても同じ見た目になる。
function canDraw(emoji) {
  const c = document.createElement("canvas");
  c.width = c.height = 40;
  const x = c.getContext("2d", { willReadFrequently: true });
  const draw = (color) => { x.clearRect(0, 0, 40, 40); x.textBaseline = "top"; x.font = "28px sans-serif"; x.fillStyle = color; x.fillText(emoji, 0, 4); return x.getImageData(0, 0, 40, 40).data; };
  const a = draw("#000"), b = draw("#fff");
  return a.some((v) => v) && a.every((v, i) => v === b[i]);
}
async function loadEmoji() {
  if (emojiData) return;
  const res = await fetch("/emoji.json");
  if (!res.ok) throw new Error(res.status);
  const data = await res.json(), ok = new Map();
  // 版ごとに、組み合わせでない絵文字を1つ試せば足りる。
  const works = (v) => {
    if (v < 13) return true;
    if (!ok.has(v)) {
      const sample = data.flatMap((g) => g.list).find((e) => e[2] === v && !e[0].includes("\\u200d"));
      ok.set(v, !sample || canDraw(sample[0]));
    }
    return ok.get(v);
  };
  emojiData = data.map((g) => ({ ...g, list: g.list.filter((e) => works(e[2])) }));
}
const kana = (s) => s.normalize("NFKC").toLowerCase().replace(/[ぁ-ゖ]/g, (c) => String.fromCharCode(c.charCodeAt(0) + 96));
// 入力欄に入った絵文字を取り出す。一覧にない組み合わせも、キーボードからなら入れられる。
function typedEmoji(text) {
  if (!window.Intl || !Intl.Segmenter) return null;
  const hit = [...new Intl.Segmenter("ja", { granularity: "grapheme" }).segment(text)].map((s) => s.segment)
    .filter((s) => /[\\p{Extended_Pictographic}\\p{Regional_Indicator}\\u20e3]/u.test(s));
  return hit.length ? hit[hit.length - 1] : null;
}
function showEmoji() {
  [...$("pickerTones").querySelectorAll("button")].forEach((b, i) => b.setAttribute("aria-pressed", String(i === tone)));
  if (!emojiData) return;
  const text = $("pickerFind").value.trim(), typed = typedEmoji(text), words = kana(text).split(/\\s+/).filter(Boolean);
  const section = (title, emojis) => {
    const s = document.createElement("section"), g = document.createElement("div");
    g.className = "grid";
    for (const [e, label] of emojis) {
      const b = document.createElement("button");
      b.type = "button";
      b.textContent = e;
      if (label) b.setAttribute("aria-label", label);
      b.setAttribute("aria-pressed", String(e === pickNow));
      g.append(b);
    }
    s.append(el("h3", title), g);
    return s;
  };
  const entry = (e) => [withTone(e), e[1].split(" ")[0]];
  let out;
  if (typed) out = [section("入力した絵文字", [[typed, ""]])];
  else if (words.length) {
    const found = emojiData.flatMap((g) => g.list).filter((e) => { e.key = e.key || kana(e[1]); return words.every((w) => e.key.includes(w)); });
    out = found.length ? [section("見つかった絵文字", found.map(entry))] : [el("p", "見つかりませんでした。別の言葉か、キーボードの絵文字を試してください。", "msg")];
  } else out = emojiData.map((g) => section(g.name, g.list.map(entry)));
  $("pickerList").replaceChildren(...out);
  $("pickerList").scrollTop = 0;
}
// nowはいま付いている絵文字。選ぶとdoneに渡す。
async function pickEmoji(now, done) {
  pickNow = now;
  pickDone = done;
  $("pickerFind").value = "";
  if (!emojiData) $("pickerList").replaceChildren(el("p", "読み込んでいます", "msg"));
  $("picker").showModal();
  // 入力欄に合わせると、いきなりキーボードが出て一覧が隠れる。
  $("pickerClose").focus();
  try { await loadEmoji(); showEmoji(); }
  catch { $("pickerList").replaceChildren(el("p", "一覧を読み込めませんでした。上の欄に、キーボードから絵文字を入力してください。", "msg")); emojiData = null; }
}
function picked(e) { const done = pickDone; $("picker").close(); if (done) done(e); }
$("pickerClose").onclick = () => $("picker").close();
$("picker").onclick = (e) => { if (e.target === $("picker")) $("picker").close(); };
$("pickerList").onclick = (e) => { const b = e.target.closest(".grid button"); if (b) picked(b.textContent); };
$("pickerFind").oninput = (e) => { if (emojiData) { if (!e.isComposing || typedEmoji($("pickerFind").value)) showEmoji(); } };
$("pickerFind").addEventListener("compositionend", showEmoji);
$("pickerFind").onkeydown = (e) => {
  if (e.key !== "Enter" || e.isComposing) return;
  e.preventDefault(); // 閉じて元のボタンに戻った瞬間に、同じEnterでまた開くのを防ぐ
  const typed = typedEmoji($("pickerFind").value);
  if (typed) picked(typed); else $("pickerFind").blur();
};
`;
