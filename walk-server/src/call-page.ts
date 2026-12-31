/** 散歩中に本人と通話する部分。page.ts に埋め込む。 */

export const callStyle = `
.call { border-top: 1px solid var(--line); margin-bottom: 20px; padding-top: 20px; }
.call p { margin: 0 0 12px; }
.who-name { border-top: 1px solid var(--line); padding-top: 20px; }
.who-name + .call, .who-name + .call[hidden] + .beg { border-top: 0; padding-top: 0; }
.call:not([hidden]) + .beg { border-top: 0; padding-top: 0; }
.who-name label { display: block; font-size: 15px; }
.who-name input { font: inherit; width: 100%; min-height: 48px; margin: 4px 0 12px; padding: 0 14px; border: 1px solid var(--ink);
  border-radius: 12px; background: #fff; color: #20302a; }
.who-name input:focus-visible { outline: 3px solid var(--ink); outline-offset: 2px; }
.call .state { font-size: 20px; font-weight: 700; font-variant-numeric: tabular-nums; }
.call .buttons { display: flex; gap: 12px; }
.call .mute { background: none; color: var(--ink); border: 1px solid var(--ink); }
.call .hangup { background: #b3261e; color: #fff; }
`;

/** 通話と写真のおねだりの両方で使う名前。 */
export const nameHtml = `<div class="who-name" id="whoName" hidden>
<label for="callName">名前（なくても大丈夫です）</label>
<input id="callName" maxlength="20" autocomplete="nickname">
</div>`;

export const callHtml = `<div class="call" id="call" hidden>
<p id="callOff" role="status" hidden></p>
<form id="callForm">
<p id="callNote" hidden></p>
<button class="big" id="callStart">通話する</button>
</form>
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
  mic: "マイクを使えません。端末かブラウザの設定で、このサイトのマイクを許可してください。",
};
const supportsCall = "RTCPeerConnection" in window && navigator.mediaDevices;
let current = null;
try { $("callName").value = localStorage.getItem("callName") || ""; } catch {}

// 名前の欄は、通話か写真のボタンがあるときだけ出す。
function renderName() {
  const shown = (...ids) => ids.every((id) => !$(id).hidden);
  $("whoName").hidden = !!current || !(shown("call", "callForm", "callStart") || shown("beg", "begStart"));
}
function renderCall() {
  // 話し終えた理由が出ているときは、重ねて出さない。
  const why = !status ? "" : status.callBusy && supportsCall ? "いまほかの人と通話中です。" : status.callOff ? callEnds.closed : "";
  const off = !current && !$("callNote").textContent && !!why;
  $("callOff").textContent = why;
  $("callOff").hidden = !off;
  $("call").hidden = !off && !current && !$("callNote").textContent && !(supportsCall && status && status.callable);
  $("callForm").hidden = !!current || off;
  $("callLive").hidden = !current;
  // 話し終えたあとに受付が閉じていたら、理由だけ見せる。
  const can = !!(supportsCall && status && status.callable);
  $("callStart").hidden = !can;
  renderName();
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
  const callName = $("callName").value.trim();
  try { localStorage.setItem("callName", callName); } catch {}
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
      send({ type: "call", name: callName, sdp: pc.localDescription.sdp });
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
$("callForm").onsubmit = (e) => { e.preventDefault(); startCall(); };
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
