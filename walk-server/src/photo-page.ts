/** 犬の写真をせびり、届いた写真を見る部分。page.ts に埋め込む。 */

export const photoStyle = `
.beg p { margin: 0; }
.beg p + p { margin-top: 12px; }
.beg .wait { font-size: 20px; font-weight: 700; line-height: 1.5; }
.photos { display: grid; gap: 32px; margin-top: 16px; }
.photos figure { margin: 0; }
.photos img { display: block; width: 100%; height: auto; border-radius: 12px; background: var(--line); }
.photos figcaption { margin-top: 8px; color: var(--sub); font-size: 15px; }
.react { display: flex; gap: 6px; margin-top: 12px; }
.react button { flex: 1; min-width: 0; width: auto; min-height: 48px; padding: 0; border: 1px solid var(--line); background: none; font-size: 24px; line-height: 1; }
.react button[aria-pressed="true"] { border: 2px solid var(--ink); background: #fff; }
.photos .told { margin: 8px 0 0; color: var(--sub); font-size: 14px; }
#photos { scroll-margin-top: 16px; }
`;

export const begButton = `<button type="button" id="begStart" hidden><svg viewBox="0 0 24 24" aria-hidden="true"><path fill-rule="evenodd" d="M8.5 4h7l1.6 2.5H20a2 2 0 0 1 2 2V18a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V8.5a2 2 0 0 1 2-2h2.9zM12 8.5a4.5 4.5 0 1 0 0 9 4.5 4.5 0 0 0 0-9zm0 2a2.5 2.5 0 1 1 0 5 2.5 2.5 0 0 1 0-5z"/></svg>犬の写真をせびる</button>`;

export const photoHtml = `<div class="beg" id="beg" hidden>
<p class="wait" id="begWait" hidden></p>
<p id="begNote" role="status" hidden></p>
</div>`;

export const photosHtml = `<section id="photos" hidden>
<h2>届いた犬の写真</h2>
<div class="photos" id="photoList"></div>
</section>`;

export const photoScript = `
// 誰がせびったかは、この端末で作った番号だけで見分ける。
let client = null;
try { client = localStorage.getItem("photoClient"); } catch {}
// 通知から開いたときは、別のブラウザで開いても見られるよう、写真の番号がURLに入っている。
const linked = (new URLSearchParams(location.search).get("photo") || "").replace(/[^\\w-]/g, "");
// 誰に送った写真かの番号。これがあると、別のブラウザで開いても既読とリアクションを伝えられる。
const linkedFor = (new URLSearchParams(location.search).get("for") || "").replace(/[^\\w-]/g, "");
// すぐ押せる絵文字。ほかは「＋」から、すべての絵文字の中から選ぶ。
const emojis = ["❤️", "😍", "😂", "🥺", "🐶"];
let figures = [], reacting = 0;
let mine = { waiting: false, photos: [] }, shown = null, mySub = null;

function renderBeg() {
  const walking = !!status && status.state === "walking";
  $("beg").hidden = !mine.waiting && !$("begNote").textContent;
  $("begStart").hidden = mine.waiting || !walking;
  $("begWait").hidden = !mine.waiting;
  $("begWait").textContent = name + "に写真をせびっています";
  if (mine.waiting) begNote(mySub ? "届いたら、この端末に通知します。" : "届くと、このページに表示されます。通知をオンにすると、届いたときにお知らせします。");
  renderActs();
}
function begNote(text) {
  $("begNote").textContent = text;
  $("begNote").hidden = !text;
}
function renderPhotos() {
  const list = [...mine.photos];
  if (linked && !list.some((p) => p.id === linked)) list.unshift({ id: linked, at: null });
  const key = list.map((p) => p.id).join();
  if (key !== shown) {
    // 通知から開いた写真か、見ている間に届いた写真まで送る。
    const target = shown === null ? linked : (list.find((p) => !shown.includes(p.id)) || {}).id;
    shown = key;
    watcher.disconnect();
    figures = list.map((p) => {
      const f = document.createElement("figure"), img = new Image(), cap = el("figcaption", "");
      img.alt = name + "から届いた犬の写真";
      const fig = { f, p, loaded: false, inView: false, told: false, buttons: [] };
      img.onload = () => { fig.loaded = true; if (p.id === target) toSection("photos"); tellSeen(); };
      img.onerror = () => { img.remove(); cap.textContent = "写真を表示できません。送られてから3日たつと消えます。"; };
      img.src = "/photo/" + p.id;
      if (p.at) cap.dataset.at = p.at;
      f.append(img, cap);
      if (p.request) {
        const row = document.createElement("div");
        row.className = "react";
        row.setAttribute("role", "group");
        row.setAttribute("aria-label", "写真へのリアクション");
        fig.buttons = emojis.map((e) => button(e, "", () => react(fig, e)));
        fig.more = button("＋", "more", () => pickEmoji(fig.p.emoji, (e) => { if (e !== fig.p.emoji) react(fig, e); }));
        row.append(...fig.buttons, fig.more);
        fig.clear = button("絵文字を取り消す", "quiet", () => react(fig, fig.p.emoji));
        f.append(row, el("p", "見たことと、選んだ絵文字は" + name + "に伝わります。", "told"), fig.clear);
        watcher.observe(img);
      }
      return fig;
    });
    $("photoList").replaceChildren(...figures.map((x) => x.f));
  }
  // 絵文字を送っている間は、古い状態で上書きしない。
  if (!reacting) for (const x of figures) x.p = list.find((p) => p.id === x.p.id) || x.p;
  for (const x of figures) renderReaction(x);
  tellSeen();
  for (const cap of document.querySelectorAll("#photoList [data-at]")) if (cap.previousSibling) cap.textContent = ago(Number(cap.dataset.at)).replace("分前", "分前に").replace("時間前", "時間前に").replace("日前", "日前に") + "届きました";
  $("photos").hidden = !list.length;
}
function renderReaction(x) {
  if (!x.more) return;
  x.buttons.forEach((b, i) => b.setAttribute("aria-pressed", String(emojis[i] === x.p.emoji)));
  // 一覧から選んだ絵文字は、最後のボタンに出す。
  const other = !!x.p.emoji && !emojis.includes(x.p.emoji);
  x.more.textContent = other ? x.p.emoji : "＋";
  x.more.setAttribute("aria-pressed", String(other));
  x.more.setAttribute("aria-label", other ? x.p.emoji + "を変える" : "ほかの絵文字を選ぶ");
  x.clear.hidden = !x.p.emoji;
}
// もう一度押すと取り消す。
async function react(x, emoji) {
  const before = x.p, next = x.p.emoji === emoji ? null : emoji;
  x.p = { ...x.p, emoji: next };
  renderReaction(x);
  reacting++;
  try { await post("/photos/react", { request: x.p.request, emoji: next }); }
  catch { if (x.p.emoji === next) x.p = before; }
  reacting--;
  renderReaction(x);
}
// 写真が画面に出て、はじめて既読にする。ページを開いただけや、通知に画像が出ただけでは付けない。
const watcher = new IntersectionObserver((list) => {
  for (const e of list) { const x = figures.find((y) => y.f.contains(e.target)); if (x) x.inView = e.isIntersecting; }
  tellSeen();
}, { threshold: 0.3 });
function tellSeen() {
  if (document.hidden) return;
  for (const x of figures) {
    if (!x.p.request || x.p.seen || x.told || !x.loaded || !x.inView) continue;
    x.told = true;
    // 伝えられなければ、次に状態を読むときにもう一度試す。
    post("/photos/seen", { request: x.p.request }).catch(() => (x.told = false));
  }
}
async function refreshPhotos() {
  if (client || linkedFor) {
    try {
      const res = await fetch(base + "/photos", { headers: { ...(client && { "x-client": client }), ...(linkedFor && { "x-request": linkedFor }) } });
      if (res.ok) {
        const was = mine.waiting;
        mine = await res.json();
        if (was && !mine.waiting) begNote(mine.photos.length ? "写真が届きました。" : "");
      }
    } catch {}
  }
  renderBeg();
  renderPhotos();
}
const beg = () => post("/photos", { client, name: myName, endpoint: mySub && mySub.endpoint });
async function startBeg() {
  $("begStart").disabled = true;
  begNote("");
  if (!client) client = crypto.randomUUID();
  try { localStorage.setItem("photoClient", client); } catch {}
  try {
    await beg();
    mine = { ...mine, waiting: true };
  } catch (e) {
    begNote({ 400: "名前がないとせびれません。", 409: "散歩が終わったので、せびれませんでした。", 429: "少し待ってから、もう一度押してください。", 503: "いまはせびっている人が多すぎます。あとで試してください。" }[e.message] || "せびれませんでした。電波を確認して、もう一度押してください。");
  }
  $("begStart").disabled = false;
  renderBeg();
}
$("begStart").onclick = () => withName("せびる", startBeg);
// せびったあとで通知をオンやオフにしたら、届け先も直す。
function photoSub(sub) {
  if ((mySub && mySub.endpoint) === (sub && sub.endpoint)) return;
  mySub = sub;
  renderBeg();
  if (mine.waiting) beg().catch(() => {});
}
`;
