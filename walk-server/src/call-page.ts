/** 散歩中に本人と通話する部分。page.ts に埋め込む。 */

export const callStyle = `
.acts { border-top: 1px solid var(--line); margin-bottom: 20px; padding-top: 20px; display: grid; gap: 12px; }
.acts .row { display: flex; gap: 12px; }
.acts .row button { flex: 1; min-width: 0; padding: 14px 4px 12px; font-size: clamp(14px, 4.1vw, 16px); line-height: 1.5; }
.acts .row svg { display: block; width: 28px; height: 28px; margin: 0 auto 4px; fill: currentColor; }
#callStart { background: #1c7a3e; color: #fff; }
#begStart { background: #fff; color: #33230a; }
.call p { margin: 0 0 12px; }
.call > p:last-of-type { margin: 0; }
.ask { width: calc(100% - 48px); max-width: 360px; padding: 24px; border: 0; border-radius: 16px; background: #fff; color: #20302a; }
.ask::backdrop { background: rgba(0, 0, 0, .45); }
.ask label { display: block; font-weight: 700; }
.ask input { font: inherit; width: 100%; min-height: 48px; margin: 12px 0; padding: 0 14px; border: 1px solid #20302a; border-radius: 12px; background: #fff; color: #20302a; }
.ask button { background: #20302a; color: #fff; }
.ask .quiet { display: block; margin: 8px auto 0; background: none; color: #56675f; }
.ask input:focus-visible, .ask button:focus-visible { outline: 3px solid #20302a; outline-offset: 2px; }
.call .state { font-size: 20px; font-weight: 700; font-variant-numeric: tabular-nums; }
.call .buttons { display: flex; gap: 12px; }
.call .mute { background: none; color: var(--ink); border: 1px solid var(--ink); }
.call .hangup { background: #b3261e; color: #fff; }
`;

/** 名前を聞く画面。通話と写真のおねだりの両方で使い、一度入れた名前は端末に残す。 */
export const askHtml = `<dialog class="ask" id="ask" aria-labelledby="askLabel">
<form id="askForm" method="dialog">
<label for="askName" id="askLabel">名前を入れてください</label>
<input id="askName" maxlength="20" autocomplete="nickname" required enterkeyhint="done">
<button id="askOk"></button>
<button type="button" class="quiet" id="askCancel">やめる</button>
</form>
</dialog>`;

export const callButton = `<button type="button" id="callStart" hidden><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6.6 10.8c1.5 2.8 3.8 5.1 6.6 6.6l2.2-2.2c.3-.3.7-.4 1-.2 1.1.4 2.3.6 3.6.6.6 0 1 .4 1 1V20c0 .6-.4 1-1 1C10.6 21 3 13.4 3 4c0-.6.4-1 1-1h3.5c.6 0 1 .4 1 1 0 1.2.2 2.4.6 3.6.1.3 0 .7-.3 1z"/></svg>通話する</button>`;

export const callHtml = `<div class="call" id="call" hidden>
<p id="callOff" role="status" hidden></p>
<p id="callNote" hidden></p>
<div id="callLive" hidden>
<p class="state" id="callState" role="status"></p>
<p>話している間は、この画面を開いたままにしてください。</p>
<div class="buttons"><button type="button" class="mute" id="callMute" aria-pressed="false">ミュート</button><button type="button" class="hangup" id="callEnd">切る</button></div>
</div>
</div>`;

export const callScript = `
const callEnds = {
  closed: "いまは通話を受け付けていません。", busy: "ほかの人と通話中です。少し待ってから試してください。",
  unreachable: "呼び出せませんでした。時間をおいて試してください。", noanswer: "出られないようです。", declined: "いまは出られないようです。",
  hangup: "通話が終わりました。", timeout: "通話が終わりました。", lost: "接続が切れました。電波を確認して、もう一度試してください。",
  name: "名前がないと通話できません。",
  mic: "マイクを使えません。端末かブラウザの設定で、このサイトのマイクを許可してください。",
};
const supportsCall = "RTCPeerConnection" in window && navigator.mediaDevices;
let current = null;

// サーバーと同じ決まりで、見えない文字を除く。
const cleanName = (s) => s.replace(/[\\p{C}\\p{Zl}\\p{Zp}]/gu, "").trim();
let myName = "", named = null;
try { myName = cleanName(localStorage.getItem("callName") || ""); } catch {}
function showName() {
  $("myName").textContent = "名前は「" + myName + "」で覚えています。";
  $("nameItem").hidden = !myName;
}
// 名前を聞いてからdoneを呼ぶ。もう分かっていれば聞かない。
function withName(label, done) {
  if (myName) return done();
  openAsk(label, done);
}
function openAsk(label, done) {
  named = done;
  $("askOk").textContent = label;
  $("askName").value = myName;
  $("askName").setCustomValidity("");
  $("ask").showModal();
}
$("askName").oninput = () => $("askName").setCustomValidity("");
$("askForm").onsubmit = (e) => {
  e.preventDefault();
  const typed = cleanName($("askName").value);
  if (!typed) {
    $("askName").setCustomValidity("名前を入れてください。");
    $("askName").reportValidity();
    return;
  }
  myName = typed;
  try { localStorage.setItem("callName", myName); } catch {}
  showName();
  $("ask").close();
  named();
};
$("askCancel").onclick = () => $("ask").close();
$("nameEdit").onclick = () => openAsk("変える", () => {});
showName();

function renderActs() {
  $("actRow").hidden = $("callStart").hidden && $("begStart").hidden;
  $("acts").hidden = $("actRow").hidden && $("call").hidden && $("beg").hidden;
}
function renderCall() {
  // 話し終えた理由が出ているときは、重ねて出さない。
  const why = !status ? "" : status.callBusy && supportsCall ? "いまほかの人と通話中です。" : status.callOff ? callEnds.closed : "";
  const off = !current && !$("callNote").textContent && !!why;
  $("callOff").textContent = why;
  $("callOff").hidden = !off;
  $("call").hidden = !off && !current && !$("callNote").textContent;
  $("callLive").hidden = !current;
  // 話し終えたあとに受付が閉じていたら、理由だけ見せる。
  const can = !!(supportsCall && status && status.callable);
  $("callStart").hidden = !!current || off || !can;
  renderActs();
}
function endCall(reason, tell) {
  const c = current;
  if (!c) return;
  current = null;
  clearInterval(c.clock);
  if (tell && c.ws && c.ws.readyState === 1) c.ws.send(JSON.stringify({ type: "bye" }));
  if (c.ws) c.ws.close();
  if (c.pc) c.pc.close();
  if (c.mic) c.mic.getTracks().forEach((t) => t.stop());
  c.audio.srcObject = null;
  $("callNote").textContent = callEnds[reason] || callEnds.lost;
  $("callNote").hidden = false;
  renderCall();
  // 話し中の表示が残らないよう、かけられるかを確かめ直す。
  setTimeout(refresh, 1000);
}
async function startCall() {
  if (current) return;
  const c = { audio: new Audio(), queue: [], since: 0 };
  c.audio.autoplay = true;
  current = c;
  $("callNote").hidden = true;
  $("callNote").textContent = "";
  $("callState").textContent = "マイクの許可を待っています";
  $("callMute").setAttribute("aria-pressed", "false");
  $("callMute").textContent = "ミュート";
  renderCall();
  let mic;
  try {
    mic = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true } });
  } catch { if (current === c) endCall("mic"); return; }
  if (current !== c) return mic.getTracks().forEach((t) => t.stop());
  c.mic = mic;
  $("callState").textContent = "呼び出しています";
  const ws = (c.ws = new WebSocket(location.origin.replace(/^http/, "ws") + base + "/call"));
  const send = (m) => { if (ws.readyState === 1) ws.send(JSON.stringify(m)); };
  // 音声がつながっていれば、取り次ぎの接続だけが切れても続ける。
  ws.onclose = () => { if (current === c && !c.since) endCall("lost"); };
  // メッセージは届いた順に、1つずつ処理する。
  let chain = Promise.resolve();
  ws.onmessage = (e) => {
    const m = JSON.parse(e.data);
    if (m.type === "end") { if (current === c) endCall(m.reason); return; }
    chain = chain.then(() => current === c && receive(m)).catch(() => { if (current === c) endCall("lost", true); });
  };
  async function receive(m) {
    if (m.type === "ready") {
      const pc = (c.pc = new RTCPeerConnection({ iceServers: m.iceServers }));
      mic.getTracks().forEach((t) => pc.addTrack(t, mic));
      pc.ontrack = (e) => { c.audio.srcObject = e.streams[0] || new MediaStream([e.track]); c.audio.play().catch(() => {}); };
      pc.onicecandidate = (e) => { if (e.candidate) send({ type: "ice", candidate: e.candidate.toJSON() }); };
      pc.onconnectionstatechange = () => {
        if (current !== c) return;
        if (pc.connectionState === "failed") endCall("lost", true);
        if (pc.connectionState === "connected" && !c.since) {
          c.since = Date.now();
          const tick = () => {
            const s = Math.floor((Date.now() - c.since) / 1000);
            $("callState").textContent = "通話中 " + Math.floor(s / 60) + ":" + String(s % 60).padStart(2, "0");
          };
          tick();
          c.clock = setInterval(tick, 1000);
        }
      };
      await pc.setLocalDescription(await pc.createOffer());
      send({ type: "call", name: myName, sdp: pc.localDescription.sdp });
    } else if (m.type === "answer") {
      await c.pc.setRemoteDescription({ type: "answer", sdp: m.sdp });
      $("callState").textContent = "つないでいます";
      for (const x of c.queue.splice(0)) await c.pc.addIceCandidate(x);
    } else if (m.type === "ice" && m.candidate) {
      if (c.pc.remoteDescription) await c.pc.addIceCandidate(m.candidate);
      else c.queue.push(m.candidate);
    }
  }
}
$("callStart").onclick = () => withName("通話する", startCall);
$("callEnd").onclick = () => endCall("hangup", true);
$("callMute").onclick = () => {
  if (!current || !current.mic) return;
  const muted = $("callMute").getAttribute("aria-pressed") !== "true";
  current.mic.getTracks().forEach((t) => (t.enabled = !muted));
  $("callMute").setAttribute("aria-pressed", String(muted));
  $("callMute").textContent = muted ? "ミュート中" : "ミュート";
};
addEventListener("pagehide", () => endCall("hangup", true));
`;
