import { askHtml, callButton, callHtml, callScript, callStyle } from "./call-page";
import { focusNote, androidGuide, iosGuide } from "./guide";
import { pickerHtml, pickerScript, pickerStyle } from "./emoji-picker";
import { begButton, photoHtml, photoScript, photoStyle, photosHtml } from "./photo-page";

const esc = (s: string) =>
  s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

export function page(o: { base: string; ownerName: string; ownerUrl: string; host: string; vapidKey: string; callEnabled: boolean }): Response {
  const nonce = crypto.randomUUID();
  const name = esc(o.ownerName);
  const config = JSON.stringify({ base: o.base, vapidKey: o.vapidKey, name: o.ownerName, focusNote: focusNote(`${o.ownerName}の犬の散歩`) }).replace(
    /</g,
    "\\u003c",
  );
  const html = `<!DOCTYPE html>
<html lang="ja">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<meta name="robots" content="noindex">
<meta name="theme-color" content="#eef1ec">
<title>${name}の犬の散歩</title>
<meta name="apple-mobile-web-app-title" content="${name}の犬の散歩">
<link rel="manifest" href="${o.base}/manifest.webmanifest">
<link rel="icon" href="/icon-192.png">
<link rel="apple-touch-icon" href="/icon-180.png">
<style nonce="${nonce}">
:root { --bg: #eef1ec; --ink: #20302a; --sub: #56675f; --line: #cdd6cf; --btn: #20302a; --btn-ink: #fff; }
body[data-state="walking"] { --bg: #ffc94d; --ink: #33230a; --sub: #6a4d17; --line: #dfa92c; --btn: #33230a; }
* { box-sizing: border-box; }
body { margin: 0; padding: max(24px, env(safe-area-inset-top)) 24px max(48px, env(safe-area-inset-bottom));
  background: var(--bg); color: var(--ink); transition: background .4s;
  font-family: "Hiragino Sans", "Noto Sans JP", system-ui, sans-serif; line-height: 1.7; }
main { max-width: 480px; margin: 0 auto; }
/* 最初の画面は状態と通知だけにし、下に続きがあることが少し見える高さにする。 */
.now { min-height: calc(100svh - 120px); display: flex; flex-direction: column; }
.status { flex: 1; display: flex; flex-direction: column; justify-content: center; padding: 24px 0; }
.who { margin: 0; color: var(--sub); }
.how a { color: var(--ink); text-underline-offset: 4px; }
.how a:focus-visible { outline: 3px solid var(--ink); outline-offset: 3px; }
.how .quiet { margin: -10px 0; }
h1 { margin: 0; font-size: clamp(32px, 11.4vw, 64px); line-height: 1.2; text-wrap: balance; word-break: auto-phrase; }
.detail { margin: 12px 0 0; color: var(--sub); min-height: 1.7em; font-variant-numeric: tabular-nums; }
.word { margin: 20px 0 0; font-size: 20px; font-weight: 700; line-height: 1.6; overflow-wrap: anywhere; }
.route { margin-top: 28px; border-top: 1px solid var(--line); padding-top: 20px; }
.route p { margin: 0; }
.route .left { font-size: 28px; font-weight: 700; line-height: 1.4; font-variant-numeric: tabular-nums; }
.route .name { color: var(--sub); overflow-wrap: anywhere; }
.notify { border-top: 1px solid var(--line); padding-top: 20px; }
.notify p { margin: 0 0 12px; font-size: 15px; }
.notify .focus { margin-top: 12px; color: var(--sub); font-size: 14px; }
h2 { margin: 64px 0 0; font-size: 24px; line-height: 1.4; }
.how { margin: 16px 0 0; padding: 0; list-style: none; }
.how li { padding: 14px 0 14px 28px; border-bottom: 1px solid var(--line); position: relative; }
.how li::before { content: ""; position: absolute; left: 4px; top: 24px; width: 10px; height: 10px; border-radius: 50%; background: #e0a21a; }
body[data-state="walking"] .how li::before { background: var(--ink); }
.walks { margin: 16px 0 0; padding: 0; list-style: none; }
.walks li { padding: 14px 0; border-bottom: 1px solid var(--line); display: grid; grid-template-columns: 6.5em 1fr; gap: 0 12px; }
.walks p { margin: 0; font-variant-numeric: tabular-nums; }
.walks .day { color: var(--sub); }
.walks .name { grid-column: 2; color: var(--sub); overflow-wrap: anywhere; }
.big { min-height: 64px; font-size: clamp(15px, 4.7vw, 18px); }
.enable:not(:empty) { margin-top: 20px; }
.enable p { margin: 0 0 12px; }
.inapp { margin-top: 20px; }
.inapp p { margin: 0 0 16px; }
.inapp button + p { margin-top: 16px; }
.inapp .url { margin: 0; font-size: 15px; color: var(--sub); overflow-wrap: anywhere; -webkit-user-select: all; user-select: all; }
h3 { margin: 56px 0 0; font-size: 18px; line-height: 1.5; }
.lead { margin: 8px 0 0; color: var(--sub); }
.tabs { display: flex; margin-top: 20px; border: 1px solid var(--ink); border-radius: 12px; overflow: hidden; }
.tabs button { flex: 1; min-height: 46px; border-radius: 0; background: none; color: var(--ink); }
.tabs button[aria-pressed="true"] { background: var(--btn); color: var(--btn-ink); }
.steps { margin: 28px 0 0; padding: 0; list-style: none; display: grid; gap: 40px; }
.steps p { margin: 0; }
.steps li > p:first-child { display: flex; gap: 12px; margin-bottom: 14px; }
.steps .n { flex: none; width: 28px; height: 28px; border-radius: 50%; background: var(--btn); color: var(--btn-ink); font-size: 15px; font-weight: 700; line-height: 28px; text-align: center; }
.steps .hint { margin-top: 10px; font-size: 14px; color: var(--sub); }
.steps svg { display: block; width: 100%; max-width: 360px; margin: 0 auto; }
[hidden], [data-ios] { display: none !important; }
body[data-ios-version="27"] [data-ios="27"], body[data-ios-version="26"] [data-ios="26"], body[data-ios-version="18"] [data-ios="18"] { display: block !important; }
button { font: inherit; font-weight: 600; width: 100%; min-height: 52px; border: 0; border-radius: 12px;
  background: var(--btn); color: var(--btn-ink); cursor: pointer; }
button:disabled { opacity: .5; }
button.quiet { width: auto; min-height: 44px; padding: 0; background: none; color: var(--sub); font-weight: 400; font-size: 15px; text-decoration: underline; }
button:focus-visible { outline: 3px solid var(--ink); outline-offset: 3px; }
${callStyle}${photoStyle}${pickerStyle}@media (prefers-reduced-motion: reduce) { body { transition: none; } }
</style>
</head>
<body data-ios-version="27">
<main>
<section class="now">
<div class="status">
<p class="who">${name}は今、犬の</p>
<h1 id="state" aria-live="polite">散歩中か確認中</h1>
<p class="detail" id="detail"></p>
<p class="word" id="word" hidden></p>
<div class="route" id="route" hidden><p class="left" id="left"></p><p class="name" id="routeName"></p></div>
</div>
<div class="acts" id="acts" hidden>
<div class="row" id="actRow">${callButton}${begButton}</div>
${callHtml}
${photoHtml}
</div>
<div class="notify" id="notify"></div>
</section>
${photosHtml}
<section id="past" hidden>
<h2>これまでの散歩</h2>
<ul class="walks" id="walks"></ul>
</section>
<section>
<h2>使い方</h2>
<ul class="how">
<li>${o.ownerUrl ? `<a href="${esc(o.ownerUrl)}" target="_blank" rel="noopener">${name}</a>` : name}が犬の散歩に出ると「散歩中」と表示されます。</li>
<li>通知をオンにすると、散歩が始まったときにお知らせが届きます。</li>${o.callEnabled ? `
<li>${name}の散歩中に、通話を試みることができます。</li>` : ""}
<li>散歩中は、犬の写真をせびることもできます。</li>
<li id="nameItem" hidden><span id="myName"></span> <button type="button" class="quiet" id="nameEdit">変える</button></li>
</ul>
</section>
<section id="receive">
<h2>通知の受け取り方</h2>
<div class="enable" id="enable"></div>
<div class="inapp" id="inapp" hidden>
<p>いまは、ほかのアプリの中でこのページを開いています。ここからはホーム画面に追加できないので、先にSafariで開いてください。</p>
<button type="button" id="openSafari">Safariで開く</button>
<p id="openHint"></p>
<button type="button" class="quiet" id="copyUrl">リンクをコピーする</button>
<p class="url" id="pageUrl"></p>
</div>
<div class="tabs" id="tabs"><button type="button" id="tab-ios">iPhone</button><button type="button" id="tab-android">Android</button></div>
${iosGuide(`${name}の犬の散歩`, esc(o.host))}
${androidGuide(`${name}の犬の散歩`, esc(o.host))}
</section>
</main>
${askHtml}
${pickerHtml}
<script nonce="${nonce}">
const { base, vapidKey, name, focusNote } = ${config};
const $ = (id) => document.getElementById(id);

let status = null;
function render() {
  if (!status) return;
  const labels = { walking: "散歩中", idle: "散歩中ではない", unknown: "散歩中か不明" };
  document.body.dataset.state = status.state;
  document.querySelector('meta[name="theme-color"]').content = status.state === "walking" ? "#ffc94d" : "#eef1ec";
  if ($("state").textContent !== labels[status.state]) $("state").textContent = labels[status.state];
  let detail = "";
  if (status.state === "unknown") detail = "玄関の装置と連絡が取れていません。";
  if (status.state === "walking") {
    const min = Math.max(0, Math.floor((Date.now() - status.since) / 60000));
    detail = min < 1 ? "いま出発しました" : min < 60 ? min + "分前に出発" : Math.floor(min / 60) + "時間" + (min % 60) + "分前に出発";
  }
  if (status.state === "idle" && status.lastWalkAt) detail = ago(status.lastWalkAt) + (Date.now() - status.lastWalkAt < 60000 ? "帰宅" : "に散歩");
  if (status.soon) detail = "散歩をする気配が出ています";
  $("detail").textContent = detail;
  $("word").hidden = !status.word;
  $("word").textContent = status.word ? "「" + status.word + "」" : "";
  renderRoute(status.route);
  renderWalks(status.walks);
  renderCall();
  renderBeg();
}
function ago(at) {
  const min = Math.floor((Date.now() - at) / 60000);
  if (min < 1) return "たった今";
  if (min < 60) return min + "分前";
  if (min < 24 * 60) return Math.floor(min / 60) + "時間前";
  return Math.floor(min / (24 * 60)) + "日前";
}
// どこで見ても、散歩した場所 (日本) の時刻で出す。
const jst = (o) => { const f = new Intl.DateTimeFormat("ja-JP", { timeZone: "Asia/Tokyo", ...o }); return (at) => f.format(at); };
const clock = jst({ hour: "numeric", minute: "2-digit" }), date = jst({ month: "long", day: "numeric", weekday: "short" });
function day(at) {
  const now = Date.now();
  return date(at) === date(now) ? "今日" : date(at) === date(now - 86400000) ? "昨日" : date(at);
}
function renderWalks(walks) {
  $("past").hidden = !walks.length;
  $("walks").replaceChildren(...walks.map((w) => {
    const li = document.createElement("li");
    li.append(el("p", day(w.startedAt), "day"), el("p", clock(w.startedAt) + "〜" + clock(w.endedAt)));
    if (w.route) li.append(el("p", w.route, "name"));
    return li;
  }));
}
// 見込みなので、10分以上は5分刻みに丸める。
const roundMin = (ms) => { const m = Math.max(0, ms / 60000); return m >= 10 ? Math.round(m / 5) * 5 : Math.round(m); };
function renderRoute(route) {
  $("route").hidden = !route;
  if (!route) return;
  const lo = roundMin(route.minAt - Date.now()), hi = roundMin(route.maxAt - Date.now());
  $("left").textContent = hi < 1 ? "まもなく帰宅しそう" : lo === hi ? "残り約" + hi + "分" : "残り約" + Math.max(1, lo) + "〜" + hi + "分";
  $("routeName").textContent = route.name ? "「" + route.name + "」に向かっていそうです" : "どのルートか判定中です";
}
async function refresh() {
  if (document.hidden) return;
  try {
    const res = await fetch(base + "/status");
    if (!res.ok) throw new Error(res.status);
    status = await res.json();
    render();
  } catch {
    $("detail").textContent = "最新の状態を取得できません。電波を確認してください。";
  }
}
${callScript}
${pickerScript}
${photoScript}
const refreshAll = () => { if (!document.hidden) { refresh(); refreshPhotos(); } };
refreshAll();
setInterval(refreshAll, 30000);
document.addEventListener("visibilitychange", refreshAll);

const ua = navigator.userAgent;
const ios = /iPhone|iPad/.test(ua) || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
const installed = navigator.standalone || matchMedia("(display-mode: standalone)").matches;
// 共有ボタンの場所はSafariの版で違うので、開いている版の図を出す。
const safari = Number((ua.match(/Version\\/(\\d+)/) || [])[1]);
if (ios && safari) document.body.dataset.iosVersion = safari >= 27 ? "27" : safari === 26 ? "26" : "18";
function guide(os) {
  for (const o of ["ios", "android"]) {
    $("guide-" + o).hidden = o !== os;
    $("tab-" + o).setAttribute("aria-pressed", String(o === os));
  }
}
$("tab-ios").onclick = () => guide("ios");
$("tab-android").onclick = () => guide("android");
guide(/Android/.test(ua) ? "android" : "ios");

// LINEなどのアプリの中の画面からは、ホーム画面に追加できない。本物のSafariだけが版を名乗り、Chromeなどは自分の名前を名乗る。
const meta = /FBAN|FBAV|IABMV|Instagram|Barcelona/.test(ua), line = / Line\\//.test(ua);
const inApp = ios && !installed && (meta || line || !(safari || /CriOS|FxiOS|EdgiOS|OPT\\/|DuckDuckGo|Brave/.test(ua)));
if (inApp) {
  for (const id of ["tabs", "guide-ios", "guide-android"]) $(id).hidden = true;
  $("inapp").hidden = false;
  // InstagramやFacebookは、ページからSafariを開くことを止めている。
  $("openSafari").hidden = meta;
  $("openHint").textContent = (meta ? "" : "開かないときは、") + "画面の端の「…」や共有のメニューから、「Safariで開く」「ブラウザで開く」などを選んでください。見つからなければ、リンクをコピーしてSafariに貼り付けてください。";
  $("pageUrl").textContent = location.origin + location.pathname;
  $("openSafari").onclick = () => {
    location.href = line ? location.origin + location.pathname + "?openExternalBrowser=1" : "x-safari-" + location.origin + location.pathname;
  };
  $("copyUrl").onclick = async () => {
    let done = true;
    try { await navigator.clipboard.writeText($("pageUrl").textContent); } catch { done = false; }
    $("copyUrl").textContent = done ? "コピーしました" : "下のリンクを長押ししてコピーしてください";
  };
}

// 最初の画面のボタンは、その場で登録できるときはそのまま登録し、できないときは説明へ送る。
$("receive").hidden = !!installed;
const box = $("notify"), enable = $("enable");
const CTA = "散歩が始まったら通知を受け取る";
function el(tag, text, cls) {
  const e = document.createElement(tag);
  e.textContent = text;
  if (cls) e.className = cls;
  return e;
}
function button(text, cls, onclick) {
  const b = el("button", text, cls);
  b.type = "button";
  b.onclick = () => onclick(b);
  return b;
}
function post(path, data) {
  return fetch(base + path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(data) })
    .then((r) => { if (!r.ok) throw new Error(r.status); });
}
const toGuide = () => toSection("receive");
function toSection(id) {
  $(id).scrollIntoView({ behavior: matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth" });
}
const guideButton = () => button(CTA, "big", toGuide);

async function subscribe(b) {
  b.disabled = true;
  try {
    if ((await Notification.requestPermission()) !== "granted") return await setup();
    const reg = await navigator.serviceWorker.ready;
    const sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: vapidKey });
    await post("/subscribe", sub.toJSON());
    showOn(sub);
  } catch { showOff("登録できませんでした。もう一度押してください。"); }
}
function showOff(message) {
  photoSub(null);
  const note = message ? [el("p", message)] : [];
  if (installed) return box.replaceChildren(...note, button(CTA, "big", subscribe));
  box.replaceChildren(guideButton());
  enable.replaceChildren(...note, button("通知をオンにする", "big", subscribe));
}
function showOn(sub) {
  photoSub(sub);
  const tested = el("p", "");
  tested.hidden = true;
  tested.setAttribute("role", "status");
  enable.replaceChildren(el("p", "この端末の通知はオンになっています。"));
  box.replaceChildren(
    el("p", name + "の散歩が始まったら、この端末に通知します。"),
    button("試しに送る", "quiet", async (b) => {
      b.disabled = true;
      try {
        await post("/test", { endpoint: sub.endpoint });
        tested.textContent = "5秒後に、この端末だけに送ります。画面をロックして待ってください。届かないときは、端末の設定で、このサイトの通知がオンか確かめてください。";
      } catch { tested.textContent = "送れませんでした。1分ほど待って、もう一度押してください。"; }
      tested.hidden = false;
      setTimeout(() => (b.disabled = false), 10000);
    }),
    tested,
    ...(ios ? [el("p", focusNote, "focus")] : []),
    button("通知を止める", "quiet", async (b) => {
      b.disabled = true;
      try {
        await post("/unsubscribe", { endpoint: sub.endpoint });
        await sub.unsubscribe();
        showOff();
      } catch { b.disabled = false; }
    }),
  );
}
function showBlocked(message) {
  if (installed) return box.replaceChildren(el("p", message));
  box.replaceChildren(guideButton());
  enable.replaceChildren(el("p", message));
}
async function setup() {
  if (ios && !installed) return box.replaceChildren(guideButton());
  if (!("serviceWorker" in navigator && "PushManager" in window && "Notification" in window)) {
    return showBlocked("このブラウザは通知に対応していません。AndroidならChrome、iPhoneならSafariで開いてください。");
  }
  await navigator.serviceWorker.register("/sw.js");
  if (Notification.permission === "denied") {
    return showBlocked("通知がブロックされています。端末の設定でこのサイトの通知を許可してください。");
  }
  const reg = await navigator.serviceWorker.ready;
  const sub = await reg.pushManager.getSubscription();
  if (!sub) return showOff();
  // サーバー側で登録が消えていても復旧できるよう、開くたびに送り直す。
  await post("/subscribe", sub.toJSON());
  showOn(sub);
}
setup().catch(() => showOff());
</script>
</body>
</html>`;
  return new Response(html, {
    headers: {
      "content-type": "text/html; charset=utf-8",
      "cache-control": "no-store",
      "referrer-policy": "no-referrer",
      "x-content-type-options": "nosniff",
      "content-security-policy": `default-src 'none'; script-src 'nonce-${nonce}'; style-src 'nonce-${nonce}'; connect-src 'self'; img-src 'self'; manifest-src 'self'; worker-src 'self'; base-uri 'none'; frame-ancestors 'none'`,
    },
  });
}
