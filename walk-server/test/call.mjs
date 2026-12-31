// 通話の取り次ぎを、Appleの代わりのサーバーと2つの接続で確かめる。
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import crypto from "node:crypto";
import http from "node:http";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const PORT = 8794, APNS_PORT = 8793, base = `http://localhost:${PORT}`;
const { publicKey, privateKey } = crypto.generateKeyPairSync("ec", { namedCurve: "P-256" });
const pushes = [];
let apns = { status: 200, body: "" };
const apnsServer = http.createServer((req, res) => {
  let body = "";
  req.on("data", (c) => (body += c));
  req.on("end", () => {
    pushes.push({ url: req.url, headers: req.headers, body: JSON.parse(body) });
    res.writeHead(apns.status).end(apns.body);
  });
}).listen(APNS_PORT);

const vars = { INVITE_CODE: "invite", DEVICE_TOKEN: "device", OWNER_TOKEN: "owner", ADMIN_TOKEN: "admin", READ_TOKEN: "read",
  APNS_KEY: privateKey.export({ type: "pkcs8", format: "pem" }).replace(/\n/g, " "), APNS_KEY_ID: "KEY1234567",
  APNS_TEAM_ID: "TEAM123456", APNS_ORIGIN: `http://localhost:${APNS_PORT}` };
const env = { ...process.env, CI: "1", WRANGLER_SEND_METRICS: "false" };
for (const k of Object.keys(env)) if (/^(https?|all|no)_proxy$/i.test(k)) delete env[k];
const child = spawn("npx", ["wrangler", "dev", "--port", PORT, "--inspector-port", PORT + 1000,
  "--persist-to", mkdtempSync(join(tmpdir(), "call-")),
  ...Object.entries(vars).flatMap(([k, v]) => ["--var", `${k}:${v}`])], { env, detached: true });
let log = "";
child.stdout.on("data", (d) => (log += d));
child.stderr.on("data", (d) => (log += d));

const post = (path, token, body) => fetch(base + path, { method: "POST",
  headers: { authorization: `Bearer ${token}`, "content-type": "application/json" }, body: JSON.stringify(body) });
const status = async () => (await fetch(base + "/status")).json();

let ip = 1;
/** 届いたメッセージを順に取り出せる接続。 */
async function open(path, headers) {
  const ws = new WebSocket(base.replace("http", "ws") + path, { headers });
  const inbox = [], waiting = [];
  ws.onmessage = (e) => (waiting.shift() ?? ((m) => inbox.push(m)))(JSON.parse(e.data));
  await new Promise((ok, ng) => { ws.onopen = ok; ws.onerror = () => ng(new Error("refused " + path)); });
  return {
    ws, inbox, send: (m) => ws.send(JSON.stringify(m)),
    next: () => inbox.length ? Promise.resolve(inbox.shift()) : new Promise((ok, ng) => {
      const t = setTimeout(() => ng(new Error("no message " + path + "\n" + log)), 8000);
      waiting.push((m) => { clearTimeout(t); ok(m); });
    }),
  };
}
const friend = (from = `10.0.0.${ip++}`) => open("/call", { origin: base, "cf-connecting-ip": from });
const app = (id, token = "owner") => open(`/api/owner/call?id=${id}`, { authorization: `Bearer ${token}` });
async function ring(name = "たろう") {
  const f = await friend(), before = pushes.length;
  assert.equal((await f.next()).type, "ready");
  f.send({ type: "call", name, sdp: "OFFER" });
  for (let i = 0; i < 50 && pushes.length === before; i++) await new Promise((r) => setTimeout(r, 50));
  return { f, push: pushes.at(-1) };
}

try {
  for (let i = 0; !log.includes("Ready on"); i++) {
    if (i > 120) throw new Error(log);
    await new Promise((r) => setTimeout(r, 250));
  }
  const token = "ab".repeat(32), device = { token, sandbox: true, accepting: true };
  const walk = (away) => post("/api/device/state", "device", { away, manual: true, lastSeenSec: 0 });

  // 端末の登録と、かけられる条件
  assert.equal((await status()).callOff, false);
  assert.equal((await post("/api/owner/device", "device", device)).status, 401);
  assert.equal((await post("/api/owner/device", "owner", { ...device, token: "../x" })).status, 400);
  await walk(true);
  assert.equal((await status()).callable, false);
  assert.equal((await post("/api/owner/device", "owner", device)).status, 204);
  assert.equal((await status()).callable, true);
  await walk(false);
  assert.equal((await status()).callable, false);
  assert.deepEqual(await (await friend()).next(), { type: "end", reason: "closed" });
  await walk(true);
  assert.equal((await status()).callOff, false);
  await post("/api/owner/device", "owner", { ...device, accepting: false });
  assert.deepEqual([(await status()).callable, (await status()).callOff], [false, true]);
  assert.deepEqual(await (await friend()).next(), { type: "end", reason: "closed" });
  await post("/api/owner/device", "owner", device);
  await assert.rejects(open("/call", { origin: "https://example.com" }));
  await assert.rejects(app("x", "device"));

  { // 名前がなければ鳴らさない
    const f = await friend(), before = pushes.length;
    assert.equal((await f.next()).type, "ready");
    f.send({ type: "call", name: " \u3000", sdp: "OFFER" });
    assert.deepEqual(await f.next(), { type: "end", reason: "name" });
    assert.equal(pushes.length, before);
    assert.equal((await status()).callBusy, false);
  }

  { // かけて、出て、話して、切る
    const { f, push } = await ring("  たろう\n\u202e" + "あ".repeat(30));
    assert.equal(push.url, `/3/device/${token}`);
    assert.equal(push.headers["apns-topic"], "com.example.sanpo.voip");
    assert.equal(push.headers["apns-push-type"], "voip");
    assert.equal(push.headers["apns-expiration"], "0");
    assert.equal(push.body.name, "たろう" + "あ".repeat(17));
    const [h, c, s] = push.headers.authorization.replace("bearer ", "").split(".");
    assert.ok(crypto.verify("sha256", Buffer.from(`${h}.${c}`), { key: publicKey, dsaEncoding: "ieee-p1363" }, Buffer.from(s, "base64url")));
    assert.equal(JSON.parse(Buffer.from(c, "base64url")).iss, "TEAM123456");
    assert.deepEqual([(await status()).callable, (await status()).callBusy], [false, true]);
    assert.deepEqual(await (await friend()).next(), { type: "end", reason: "busy" });
    f.send({ type: "ice", candidate: { candidate: "early" } });
    await status();
    const o = await app(push.body.callId);
    const offer = await o.next();
    assert.deepEqual([offer.type, offer.sdp, offer.iceServers.length], ["offer", "OFFER", 1]);
    assert.deepEqual(await o.next(), { type: "ice", candidate: { candidate: "early" } });
    o.send({ type: "answer", sdp: "ANSWER" });
    assert.deepEqual(await f.next(), { type: "answer", sdp: "ANSWER" });
    o.send({ type: "ice", candidate: { candidate: "o" } });
    assert.deepEqual(await f.next(), { type: "ice", candidate: { candidate: "o" } });
    f.send({ type: "bye" });
    assert.deepEqual(await o.next(), { type: "end", reason: "hangup" });
    assert.equal((await status()).callBusy, false);
    assert.equal((await status()).callable, true);
  }
  { // 出ない
    const { f, push } = await ring();
    const o = await app(push.body.callId);
    await o.next();
    o.send({ type: "bye" });
    assert.deepEqual(await f.next(), { type: "end", reason: "declined" });
  }
  { // 鳴っている間に友達がページを閉じ、そのあとアプリがつながる
    const { f, push } = await ring();
    f.ws.close();
    await new Promise((r) => setTimeout(r, 300));
    assert.deepEqual(await (await app(push.body.callId)).next(), { type: "end", reason: "hangup" });
  }
  { // 話している間に取り次ぎの接続だけ切れても、相手には知らせず、次を受けられる
    const { f, push } = await ring();
    const o = await app(push.body.callId);
    await o.next();
    o.send({ type: "answer", sdp: "A" });
    await f.next();
    f.ws.close();
    await new Promise((r) => setTimeout(r, 300));
    assert.equal(o.inbox.length, 0);
    assert.equal((await status()).callable, true);
  }
  { // 通知の宛先が無効なら登録を消し、かけられなくする
    apns = { status: 400, body: JSON.stringify({ reason: "BadDeviceToken" }) };
    const { f } = await ring();
    assert.deepEqual(await f.next(), { type: "end", reason: "unreachable" });
    assert.equal((await status()).callable, false);
  }
  { // 同じ相手からの連続発信は止める
    let refused = 0;
    for (let i = 0; i < 8; i++) await friend("10.9.9.9").catch(() => refused++);
    assert.ok(refused > 0);
  }
  console.log("ok");
} finally {
  try { process.kill(-child.pid); } catch {}
  apnsServer.close();
}
