/** 犬の写真をせびり、届いた写真を見る部分。page.ts に埋め込む。 */

export const photoStyle = `
.beg p { margin: 0; }
.beg p + p { margin-top: 12px; }
.beg .wait { font-size: 20px; font-weight: 700; line-height: 1.5; }
.photos { display: grid; gap: 32px; margin-top: 16px; }
.photos figure { margin: 0; }
.photos img { display: block; width: 100%; height: auto; border-radius: 12px; background: var(--line); }
.photos .comment { margin: 10px 0 0; font-weight: 700; overflow-wrap: anywhere; }
.photos figcaption { margin-top: 8px; color: var(--sub); font-size: 15px; }
.react { display: flex; align-items: center; gap: 16px; margin-top: 12px; }
.react .pick { width: auto; min-height: 48px; padding: 0 18px; border: 1px solid var(--ink); background: none; color: var(--ink); }
.react .pick.on { padding: 0 14px; border-color: var(--line); background: #fff; font-size: 28px; line-height: 1; }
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
      const fig = { f, p, loaded: false, inView: false, told: false };
      img.onload = () => { fig.loaded = true; if (p.id === target) toSection("photos"); tellSeen(); };
      img.onerror = () => { img.remove(); delete cap.dataset.at; cap.textContent = "写真を表示できません。送られてから3日たつと消えます。"; };
      img.src = "/photo/" + p.id;
      if (p.at) cap.dataset.at = p.at;
      f.append(img, ...(p.comment ? [el("p", "「" + p.comment + "」", "comment")] : []), cap);
      if (p.request) {
        const row = document.createElement("div");
        row.className = "react";
        row.setAttribute("role", "group");
        row.setAttribute("aria-label", "写真へのリアクション");
        fig.pick = button("", "pick", () => pickEmoji(fig.p.emoji, (e) => { if (e !== fig.p.emoji) react(fig, e); }));
        fig.clear = button("取り消す", "quiet", () => react(fig, null));
        row.append(fig.pick, fig.clear);
        f.append(row, el("p", "見たことと、選んだ絵文字は" + name + "に伝わります。", "told"));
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
  for (const cap of document.querySelectorAll("#photoList [data-at]")) cap.textContent = ago(Number(cap.dataset.at)).replace("分前", "分前に").replace("時間前", "時間前に").replace("日前", "日前に") + "届きました";
  $("photos").hidden = !list.length;
}
function renderReaction(x) {
  if (!x.pick) return;
  x.pick.textContent = x.p.emoji || "絵文字を選ぶ";
  x.pick.classList.toggle("on", !!x.p.emoji);
  if (x.p.emoji) x.pick.setAttribute("aria-label", x.p.emoji + "を変える"); else x.pick.removeAttribute("aria-label");
  x.clear.hidden = !x.p.emoji;
}
// nullで取り消す。
async function react(x, next) {
  const before = x.p;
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
