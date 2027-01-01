// 実際のWorkers実行環境で、判定から通知の復号までを通して確かめる。
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import crypto from "node:crypto";
import http from "node:http";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import ece from "http_ece";
import * as webpush from "web-push";

const PORT = 8799, PUSH_PORT = 8798;
const vapid = webpush.generateVAPIDKeys();
const received = [];
let pushStatus = 201;
const pushServer = http.createServer((req, res) => {
  const chunks = [];
  req.on("data", (c) => chunks.push(c));
  req.on("end", () => {
    received.push({ url: req.url, headers: req.headers, body: Buffer.concat(chunks) });
    res.writeHead(pushStatus).end();
  });
}).listen(PUSH_PORT);

const vars = {
  INVITE_CODE: "invite", DEVICE_TOKEN: "device", OWNER_TOKEN: "owner", ADMIN_TOKEN: "admin", READ_TOKEN: "read",
  VAPID_PUBLIC_KEY: vapid.publicKey, VAPID_PRIVATE_KEY: vapid.privateKey,
  EXTRA_PUSH_ORIGIN: `http://localhost:${PUSH_PORT}`,
};
const env = { ...process.env, CI: "1", WRANGLER_SEND_METRICS: "false" };
for (const k of Object.keys(env)) if (/^(https?|all|no)_proxy$/i.test(k)) delete env[k];
const servers = [];
async function boot(port) {
  const child = spawn("npx", ["wrangler", "dev", "--port", port, "--inspector-port", port + 1000,
    "--persist-to", mkdtempSync(join(tmpdir(), "walk-")),
    ...Object.entries(vars).flatMap(([k, v]) => ["--var", `${k}:${v}`])], { env, detached: true });
  servers.push(child);
  let log = "";
  child.stdout.on("data", (d) => (log += d));
  child.stderr.on("data", (d) => (log += d));
  for (let i = 0; i < 120; i++) {
    if (log.includes("Ready on")) return { base: `http://localhost:${port}`, log: () => log };
    await new Promise((r) => setTimeout(r, 250));
  }
  throw new Error(log);
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function browser() {
  const ecdh = crypto.createECDH("prime256v1");
  ecdh.generateKeys();
  const auth = crypto.randomBytes(16);
  const id = crypto.randomUUID();
  return {
    sub: { endpoint: `http://localhost:${PUSH_PORT}/${id}`,
      keys: { p256dh: ecdh.getPublicKey("base64url"), auth: auth.toString("base64url") } },
    decrypt: (body) => JSON.parse(ece.decrypt(body, { version: "aes128gcm", privateKey: ecdh, authSecret: auth.toString("base64url") })),
  };
}
function client(base) {
  const call = (path, token, body) => fetch(base + path, { method: "POST",
    headers: { authorization: `Bearer ${token}`, "content-type": "application/json" }, body: JSON.stringify(body ?? {}) });
  const j = async (r) => { assert.equal(r.status, 200); return (await r.json()).state; };
  return {
    call,
    tile: async (away, manual = false, lastSeenSec = 0) => j(await call("/api/device/state", "device", { away, manual, lastSeenSec })),
    owner: async () => j(await call("/api/owner/left", "owner")),
    status: async () => (await fetch(base + "/j/invite/status")).json(),
    subscribe: (s) => call("/j/invite/subscribe", "", s),
  };
}

try {
  const [a, b, c, d, e, f] = await Promise.all([0, 1, 2, 3, 4, 5].map((i) => boot(PORT + i)));

  { // 電波と判定の途中経過
    const k = client(d.base);
    const report = { version: 4, state: "home", learned: true, manual: false, lastSeenMs: 1000, hits: 2, wifiRssi: -60,
      rule: { awaySec: 180, returnHits: 3, returnWindowSec: 30 }, seen: [[5000, -80], [1000, -71]] };
    const live = async () => (await fetch(d.base + "/api/owner/live", { headers: { authorization: "Bearer owner" } })).json();
    const send = async (body) => { const r = await k.call("/api/device/live", "device", body); return [r.status, r.headers.get("x-watch")]; };
    assert.equal((await fetch(d.base + "/api/owner/live")).status, 401);
    assert.deepEqual(await send(report), [204, "0"]);
    const l = await live();
    assert.equal(l.device.state, "home");
    assert.ok(Math.abs(l.now - l.device.lastSeenAt - 1000) < 2000);
    assert.deepEqual(l.seen.map((s) => s.rssi), [-80, -71]);
    assert.equal(l.seen[1].at - l.seen[0].at, 4000);
    assert.equal(l.tileLeftAt, null);
    assert.deepEqual(l.match, { ownerEarlierSec: 180, ownerLaterSec: 600 });
    assert.deepEqual(await send({ ...report, learned: false, seen: [[200000, -90]] }), [204, "1"]);
    const m = await live();
    assert.equal(m.device.lastSeenAt, null);
    assert.equal(m.seen.length, 2); // 古い受信は残さない
    assert.equal((await send({ ...report, seen: "x" }))[0], 400);
    assert.equal((await send({ ...report, state: "?" }))[0], 400);
  }

  { // 認証と入力チェック
    const k = client(a.base);
    assert.equal((await fetch(a.base + "/j/wrong")).status, 404);
    assert.equal((await fetch(a.base + "/j/wrong/status")).status, 404);
    assert.equal((await fetch(a.base + "/")).status, 200);
    assert.equal((await (await fetch(a.base + "/status")).json()).state, "unknown");
    assert.equal((await (await fetch(a.base + "/manifest.webmanifest")).json()).start_url, "/");
    assert.equal((await fetch(a.base + "/secrets.json")).status, 404);
    assert.equal((await fetch(a.base + "/api/admin/logs")).status, 401);
    assert.equal((await k.call("/api/device/state", "owner", { away: true, manual: true, lastSeenSec: 0 })).status, 401);
    assert.equal((await k.call("/api/owner/left", "")).status, 401);
    assert.equal((await k.call("/api/device/state", "device", { away: "yes" })).status, 400);
    assert.equal((await k.subscribe({ endpoint: "https://example.com/x", keys: browser().sub.keys })).status, 400);
    assert.equal((await fetch(a.base + "/j/invite")).status, 200);
    const m = await (await fetch(a.base + "/j/invite/manifest.webmanifest")).json();
    assert.equal(m.start_url, "/j/invite");
    assert.equal((await k.status()).state, "unknown");
  }
  { // 本人の散歩: Tileが先に消え、iPhoneの外出があとから届く
    const k = client(a.base), me = browser();
    assert.equal((await k.subscribe(me.sub)).status, 204);
    assert.equal(await k.tile(false), "idle");
    assert.equal(await k.tile(true, false, 180), "idle");
    assert.equal(received.length, 0);
    assert.equal(await k.owner(), "walking");
    await sleep(800);
    assert.equal(received.length, 1, a.log());
    const msg = me.decrypt(received[0].body);
    assert.equal(msg.web_push, 8030);
    assert.match(msg.notification.title, /散歩に出ました/);
    assert.equal(msg.notification.body, "タップして様子を見る");
    assert.equal(msg.notification.navigate, "https://sanpo.example.workers.dev/");
    assert.equal(received[0].headers.topic, "walk");
    assert.match(received[0].headers.authorization, /^vapid t=/);
    const { since } = await k.status();
    assert.ok(Math.abs(Date.now() - since - 180000) < 10000);
    assert.equal(await k.tile(true, false, 400), "walking"); // 定期連絡では再通知しない
    assert.equal((await k.status()).lastWalkAt, null);
    assert.equal(await k.tile(false), "idle");
    assert.ok(Math.abs((await k.status()).lastWalkAt - Date.now()) < 5000);
    assert.equal(await k.tile(true, true), "walking"); // 直後の再出発は通知を控える
    await sleep(500);
    assert.equal(received.length, 1);
    assert.equal((await fetch(a.base + "/api/owner/audience")).status, 401);
    await k.subscribe(me.sub); // 同じ端末の再登録は数えない
    const { notices, ...rest } = await (await fetch(a.base + "/api/owner/audience", { headers: { authorization: "Bearer owner" } })).json();
    assert.deepEqual(rest, { devices: 1, services: { apple: 0, google: 0, other: 1 }, week: { added: 1, removed: 0 } });
    assert.deepEqual(notices.map((n) => [n.target, n.accepted, n.failed]), [[1, 1, 0]]);
  }
  { // 家族の散歩: 本人はずっと前に外出済み、または家にいる
    const k = client(b.base);
    assert.equal((await k.subscribe(browser().sub)).status, 204);
    await k.tile(false);
    assert.equal(await k.tile(true, false, 180), "idle");
    assert.equal(await k.tile(false), "idle");
    assert.equal((await k.status()).lastWalkAt, null); // 家族の散歩は数えない
    assert.equal(await k.owner(), "idle"); // 本人だけ外出
    assert.equal(await k.tile(true, false, 3600), "idle"); // 時刻が離れている
    await sleep(500);
    assert.equal(received.length, 1);
  }
  { // 初回の連絡で既に不在なら通知しない。ボタンなら本人の散歩。無効な登録は消す
    const k = client(c.base);
    await k.subscribe(browser().sub);
    assert.equal(await k.owner(), "unknown");
    assert.equal(await k.tile(true), "idle");
    pushStatus = 410;
    assert.equal(await k.tile(true, true), "walking");
    await sleep(800);
    assert.equal(received.length, 2);
    const { devices, week, notices } = await (await fetch(c.base + "/api/owner/audience", { headers: { authorization: "Bearer owner" } })).json();
    assert.deepEqual([devices, week, notices[0].failed], [0, { added: 1, removed: 1 }, 1]);
  }
  { // 登録が50件を超えても全員に届き、連続した登録は止める
    const k = client(d.base);
    pushStatus = 201;
    await k.tile(false);
    const from = (i) => fetch(d.base + "/subscribe", { method: "POST",
      headers: { "content-type": "application/json", "cf-connecting-ip": `10.0.0.${i}` }, body: JSON.stringify(browser().sub) });
    const joined = (await Promise.all(Array.from({ length: 95 }, (_, i) => from(i)))).filter((r) => r.status === 204).length;
    const before = received.length;
    await k.tile(true, true);
    await sleep(2500);
    assert.equal(new Set(received.slice(before).map((r) => r.url)).size, joined);
    assert.equal(received.length - before, joined);
    console.log("joined", joined);
    let limited = 0;
    for (let i = 0; i < 30; i++) if ((await from(200)).status === 429) limited++;
    assert.ok(limited > 0);
  }
  { // iPhoneからのルートの見込みは、散歩中だけ見える
    const k = client(b.base);
    const route = (body, token = "owner") => k.call("/api/owner/route", token, body);
    const guess = { name: "川沿い", minSec: 600, maxSec: 900 };
    assert.equal((await route(guess, "device")).status, 401);
    assert.equal((await route({ ...guess, minSec: 901 })).status, 400);
    assert.equal((await route({ ...guess, name: "" })).status, 400);
    assert.equal((await k.call("/api/owner/none", "owner")).status, 404);
    await k.tile(false);
    assert.equal((await (await route(guess)).json()).route, null);
    await k.tile(true, true);
    const s = await (await route(guess)).json();
    assert.equal(s.route.name, "川沿い");
    assert.ok(Math.abs(s.route.minAt - Date.now() - 600000) < 5000);
    assert.ok(Math.abs(s.route.maxAt - Date.now() - 900000) < 5000);
    assert.deepEqual((await k.status()).route, s.route);
    const own = await fetch(b.base + "/api/owner/status", { headers: { authorization: "Bearer owner" } });
    assert.equal((await own.json()).state, "walking");
    // 絞れていないときは名前なし、見込みが立たなくなったら消える
    assert.equal((await (await route({ ...guess, name: null })).json()).route.name, null);
    assert.equal((await fetch(b.base + "/api/owner/route", { method: "POST",
      headers: { authorization: "Bearer owner" }, body: "null" })).status, 200);
    assert.equal((await k.status()).route, null);
    await route(guess);
    await k.tile(false);
    await k.tile(true, true);
    assert.equal((await k.status()).route, null); // 前の散歩の見込みは残らない
  }
  { // ログとプログラムの配布
    const dev = { authorization: "Bearer device" }, adm = { authorization: "Bearer admin" };
    const up = (body, q = "version=3&uptime=10000") => fetch(`${c.base}/api/device/logs?${q}`, { method: "POST", headers: dev, body });
    let r = await up("4000\tscan hits=3\nbroken\n9000\tstate walking \"x\"");
    assert.equal(r.status, 204);
    assert.equal(r.headers.get("x-firmware"), "0");
    assert.equal((await up("1\tx", "version=a&uptime=1")).status, 400);
    assert.equal((await fetch(c.base + "/api/admin/logs", { headers: dev })).status, 401);
    const all = await (await fetch(c.base + "/api/admin/logs", { headers: adm })).json();
    assert.ok(all.some((l) => l.version === 0 && l.line.startsWith("push localhost failed status=410")));
    const logs = all.filter((l) => l.version === 3);
    assert.deepEqual(logs.map((l) => l.line), ["scan hits=3", 'state walking "x"']);
    assert.ok(Math.abs(logs[1].at - logs[0].at - 5000) < 5);
    assert.equal((await (await fetch(`${c.base}/api/admin/logs?after=${logs[0].id}`, { headers: adm })).json()).length, 1);

    const rd = { authorization: "Bearer read" };
    assert.equal((await fetch(c.base + "/api/admin/logs", { headers: rd })).status, 200);
    assert.equal((await fetch(c.base + "/api/admin/firmware?version=9", { method: "PUT", headers: rd, body: Buffer.from([0xe9]) })).status, 401);
    assert.equal((await fetch(c.base + "/api/admin/firmware", { method: "DELETE", headers: rd })).status, 401);

    const bin = crypto.randomBytes(2_600_000); bin[0] = 0xe9;
    const put = (body) => fetch(c.base + "/api/admin/firmware?version=4", { method: "PUT", headers: adm, body });
    assert.equal((await put(Buffer.from("no"))).status, 400);
    assert.equal((await fetch(c.base + "/api/device/firmware", { headers: dev })).status, 404);
    assert.equal((await put(bin)).status, 200);
    assert.equal((await up("1\tx")).headers.get("x-firmware"), "4");
    r = await fetch(c.base + "/api/device/firmware", { headers: dev });
    const got = Buffer.from(await r.arrayBuffer());
    assert.ok(got.equals(bin));
    assert.equal(r.headers.get("x-md5"), crypto.createHash("md5").update(bin).digest("hex"));
    assert.equal((await (await fetch(c.base + "/api/admin/state", { headers: adm })).json()).firmware, 4);
  }
  { // 「散歩ではない」と取り消すと、Tileが戻るまで始め直さない
    const k = client(d.base);
    const cancel = async () => (await (await k.call("/api/owner/cancel", "owner")).json()).state;
    assert.equal((await k.call("/api/owner/cancel", "device")).status, 401);
    await k.tile(false);
    const { lastWalkAt } = await k.status();
    assert.equal(await cancel(), "idle");
    assert.equal(await k.tile(true, true), "walking");
    assert.equal(await cancel(), "idle");
    assert.equal(await k.tile(true, true), "idle");
    assert.equal(await k.owner(), "idle");
    assert.equal(await k.tile(false), "idle");
    assert.equal((await k.status()).lastWalkAt, lastWalkAt);
    assert.equal(await k.tile(true, true), "walking");
    await k.tile(false);
  }
  { // お試し: 本人には散歩中、ほかの人には出さず、通知も送らない
    const k = client(d.base), before = received.length;
    const owner = async (path, body) => (await k.call(path, "owner", body)).json();
    assert.equal((await k.call("/api/owner/trial", "owner", {})).status, 400);
    const { lastWalkAt } = await k.status();
    assert.ok((await owner("/api/owner/trial", { on: true })).trialUntil > Date.now() + 29 * 60000);
    await k.tile(true, true);
    assert.equal((await owner("/api/owner/route", { name: null, minSec: 60, maxSec: 120 })).state, "walking");
    assert.equal((await owner("/api/owner/trial", { on: false })).trialUntil, null);
    const pub = await k.status();
    assert.deepEqual([pub.state, pub.trialUntil], ["idle", undefined]); // 切っても、始まったお試しは見せない
    await k.tile(false);
    assert.equal((await k.status()).lastWalkAt, lastWalkAt);
    await sleep(500);
    assert.equal(received.length, before);
    await k.tile(true, true);
    assert.equal((await k.status()).state, "walking");
    await k.tile(false);
  }
  { // 早めの出発: iPhoneのそばにTileがあれば、Atomの5分を待たない
    const k = client(f.base), me = browser();
    pushStatus = 201;
    await k.subscribe(me.sub);
    const mine = () => received.filter((r) => me.sub.endpoint.endsWith(r.url)).length;
    const live = async (sec, hits = 0, state = "home") => assert.equal((await k.call("/api/device/live", "device", { version: 8, state, learned: true, manual: false,
      lastSeenMs: sec * 1000, hits, wifiRssi: -60, rule: { awaySec: 300, returnHits: 3, returnWindowSec: 30 }, seen: [] })).status, 204);
    const near = async (leftSec) => (await (await k.call("/api/owner/near", "owner", { leftSec })).json()).state;
    assert.equal((await k.call("/api/owner/near", "device", { leftSec: 1 })).status, 401);
    assert.equal((await k.call("/api/owner/near", "owner", {})).status, 400);
    assert.equal((await k.call("/api/owner/near", "owner", { leftSec: -1 })).status, 400);
    await k.tile(false);
    await live(150);
    assert.equal(await near(300), "idle"); // 出た時刻が合わない
    await live(60);
    assert.equal(await near(60), "idle"); // まだ2分たっていない
    await near(null); // 家のWi-Fiに戻った
    await live(125);
    assert.equal((await k.status()).state, "idle");
    await near(60);
    await live(125);
    assert.equal((await k.status()).state, "walking");
    assert.ok(Math.abs(Date.now() - (await k.status()).since - 125000) < 3000);
    await sleep(800);
    assert.equal(mine(), 1);
    assert.equal(await k.tile(false, false, 200), "walking"); // Atomはまだ「家にある」
    assert.equal(await k.owner(), "walking");
    assert.equal((await (await k.call("/api/owner/cancel", "owner")).json()).state, "idle");
    assert.equal(await k.tile(false, false, 250), "idle");
    assert.equal(await k.tile(true, false, 300), "idle"); // 「散歩ではない」は、Atomも出発としたあとまで効く
    assert.equal(await k.tile(false), "idle");
    await live(130);
    assert.equal(await near(120), "walking");
    const { lastWalkAt, walks } = await k.status();
    await live(1, 1);
    assert.equal((await k.status()).state, "walking"); // 1回届いただけでは戻さない
    await live(0, 3);
    assert.deepEqual([(await k.status()).state, (await k.status()).lastWalkAt, (await k.status()).walks], ["idle", lastWalkAt, walks]);
    assert.equal(await k.tile(false), "idle");
    await k.owner();
    assert.equal(await k.tile(true, false, 300), "walking"); // 本当に出れば、いつもの判定で始まる
    await sleep(500);
    assert.equal(mine(), 1); // 続けては知らせない
    assert.equal(await k.tile(false), "idle");
    await live(130);
    assert.equal(await near(120), "walking");
    assert.equal(await k.tile(true, false, 300), "walking"); // Atomも出発とした
    await live(0, 3);
    assert.equal((await k.status()).state, "walking"); // ここからは、いつもの帰宅の判定に任せる
    assert.equal(await k.tile(false), "idle");
    const logs = await (await fetch(f.base + "/api/admin/logs", { headers: { authorization: "Bearer read" } })).json();
    assert.deepEqual(logs.map((l) => l.line).filter((l) => l.startsWith("early")),
      ["early start gap=125s", "early start gap=130s", "early start undone", "early start gap=130s"]);
    await k.call("/unsubscribe", "", { endpoint: me.sub.endpoint });
  }
  { // 試しの通知は、登録済みのその端末だけに届く
    const k = client(b.base), me = browser();
    await k.subscribe(me.sub);
    const before = received.length;
    assert.equal((await k.call("/test", "", { endpoint: "http://localhost/none" })).status, 404);
    assert.equal((await k.call("/test", "", { endpoint: me.sub.endpoint })).status, 202);
    await sleep(6000);
    assert.equal(received.length, before + 1);
    assert.match(me.decrypt(received.at(-1).body).notification.title, /お試し/);
  }
  { // 散歩の気配: 1回だけ送り、直後の出発の通知は止めない
    const k = client(e.base), me = browser();
    const hint = async () => (await k.call("/api/owner/hint", "owner")).json();
    const titles = (from) => received.slice(from).filter((r) => me.sub.endpoint.endsWith(r.url)).map((r) => me.decrypt(r.body).notification.title);
    pushStatus = 201;
    await k.subscribe(me.sub);
    await k.tile(false);
    const before = received.length;
    assert.equal((await k.call("/api/owner/hint", "device")).status, 401);
    await k.call("/api/owner/trial", "owner", { on: true });
    assert.equal((await hint()).result, "trial");
    await k.call("/api/owner/trial", "owner", { on: false });
    assert.equal((await k.status()).soon, false);
    const [x, y] = await Promise.all([hint(), hint()]); // 二度押し
    assert.deepEqual([x.result, y.result].sort(), ["recent", "sent"]);
    assert.equal(x.nextAt, y.nextAt);
    assert.equal((await k.status()).soon, true);
    await sleep(800);
    assert.deepEqual(titles(before).map((t) => t.replace(/^.*?が/, "")), ["犬の散歩をする気配が出ています"]);
    assert.equal(await k.tile(true, true), "walking");
    assert.equal((await k.status()).soon, false);
    assert.equal((await hint()).result, "walking");
    await sleep(800);
    assert.match(titles(before)[1], /散歩に出ました/);
    assert.equal(titles(before).length, 2);
    const { notices } = await (await fetch(e.base + "/api/owner/audience", { headers: { authorization: "Bearer owner" } })).json();
    assert.deepEqual(notices.slice(0, 2).map((n) => [n.hint, n.accepted]), [[false, 1], [true, 1]]);
    await k.tile(false);
    assert.equal((await k.status()).soon, false); // 帰ったあとに残さない
    await k.call("/unsubscribe", "", { endpoint: me.sub.endpoint });
  }
  { // 意気込み: 出発の通知とサイトに1回だけ使い、お試しでは使わない
    const k = client(e.base), me = browser();
    const say = async (text) => (await k.call("/api/owner/word", "owner", { text })).json();
    const own = async () => (await (await fetch(e.base + "/api/owner/status", { headers: { authorization: "Bearer owner" } })).json()).word;
    await k.tile(false);
    assert.equal((await k.call("/api/owner/word", "device", { text: "x" })).status, 401);
    assert.equal((await k.call("/api/owner/word", "owner", {})).status, 400);
    assert.equal((await k.call("/api/owner/word", "owner", { text: "あ".repeat(101) })).status, 400);
    assert.equal((await say(" 5km\n歩くぞ ")).word, "5km 歩くぞ");
    assert.equal((await k.status()).word, null); // 出発するまで公開しない
    await k.call("/api/owner/trial", "owner", { on: true });
    await k.tile(true, true);
    assert.equal((await k.status()).word, null);
    await k.call("/api/owner/trial", "owner", { on: false });
    await k.tile(false);
    await k.tile(true, false, 3000); // 家族の散歩
    assert.equal((await k.status()).word, null);
    await k.tile(false);
    assert.equal(await own(), "5km 歩くぞ");

    await k.tile(true, true);
    assert.equal((await k.status()).word, "5km 歩くぞ");
    const before = received.length;
    await say("やっぱり3km"); // 通知のあとの変更はサイトだけ
    assert.equal((await k.status()).word, "やっぱり3km");
    await sleep(500);
    assert.equal(received.length, before);
    await k.tile(false);
    assert.deepEqual([await own(), (await k.status()).word], [null, null]);
    await say("取り消す散歩");
    await k.tile(true, true);
    await k.call("/api/owner/cancel", "owner");
    assert.equal(await own(), null);
    await say("消す");
    assert.equal((await say("")).word, null);

    // 通知の本文。10分の間隔に当たらない、まだ通知していないサーバーで確かめる
    const f = await boot(PORT + 6), n = client(f.base);
    await n.subscribe(me.sub);
    await n.tile(false);
    await n.call("/api/owner/word", "owner", { text: "全力で行く" });
    await n.call("/api/owner/hint", "owner");
    await sleep(800);
    assert.equal(me.decrypt(received.at(-1).body).notification.body, "タップして様子を見る"); // 気配には添えない
    await n.tile(true, true);
    await sleep(800);
    const { title, body } = me.decrypt(received.at(-1).body).notification;
    assert.match(title, /散歩に出ました/);
    assert.equal(body, "「全力で行く」");
  }
  { // 過去の散歩: 時刻とルート名だけを、新しい順に3回分出す
    const k = client(c.base);
    const walks = async () => (await k.status()).walks;
    const route = (name) => k.call("/api/owner/route", "owner", { name, minSec: 60, maxSec: 60 });
    const lost = () => fetch(c.base + "/api/owner/route", { method: "POST", headers: { authorization: "Bearer owner" }, body: "null" });
    await k.tile(false);
    assert.deepEqual(await walks(), []);
    await k.tile(true, true, 60);
    await k.tile(false);
    await k.tile(true, false, 3000); // 家族の散歩
    await k.tile(false);
    await k.tile(true, true, 3000);
    await k.call("/api/owner/cancel", "owner");
    await k.tile(false);
    await k.call("/api/owner/trial", "owner", { on: true });
    await k.tile(true, true, 3000);
    await k.call("/api/owner/trial", "owner", { on: false });
    await k.tile(false);
    assert.deepEqual(await walks(), []); // 短すぎるもの、家族、取り消し、お試しは入れない

    await k.tile(true, true, 3000);
    await route("川沿い");
    await lost(); // アプリで終えたときの1回だけのnullでは忘れない
    assert.deepEqual(await walks(), []); // 散歩中はまだ入れない
    await k.tile(false);
    const [w] = await walks();
    assert.equal(w.route, "川沿い");
    assert.ok(Math.abs(w.endedAt - Date.now()) < 5000 && Math.abs(w.endedAt - w.startedAt - 3000000) < 5000);
    await k.tile(true, true, 1000);
    await k.tile(false);
    assert.equal((await walks())[0].route, null); // 前の散歩のルートは引き継がない

    const add = (body, token = "admin") => k.call("/api/admin/walks", token, body);
    const old = { startedAt: Date.now() - 9e6, endedAt: Date.now() - 6e6, route: null };
    assert.equal((await add(old, "owner")).status, 401);
    assert.equal((await add({ ...old, endedAt: old.startedAt })).status, 400);
    assert.equal((await add(old)).status, 204);
    assert.equal((await add({ ...old, startedAt: old.startedAt - 1 })).status, 204);
    assert.equal((await walks()).length, 3);
    assert.deepEqual((await walks())[2], old);
    const del = () => fetch(c.base + "/api/admin/walks?startedAt=" + old.startedAt, { method: "DELETE", headers: { authorization: "Bearer admin" } });
    assert.equal((await del()).status, 204);
    assert.equal((await del()).status, 404);
    assert.equal((await walks())[2].startedAt, old.startedAt - 1);
  }
  { // 犬の写真のおねだり: せびった人だけに渡り、通知もその人だけに届く
    const k = client(b.base), me = browser(), other = browser();
    const ids = [1, 2, 3].map(() => crypto.randomUUID());
    let ip = 0;
    const ask = (i, extra, addr) => fetch(b.base + "/photos", { method: "POST",
      headers: { "content-type": "application/json", "cf-connecting-ip": addr ?? `10.1.0.${ip++}` }, body: JSON.stringify({ client: ids[i], ...extra }) });
    const mine = async (i) => (await fetch(b.base + "/photos", { headers: { "x-client": ids[i] } })).json();
    const own = async () => (await (await fetch(b.base + "/api/owner/status", { headers: { authorization: "Bearer owner" } })).json()).photoRequests;
    const jpeg = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff]), crypto.randomBytes(1_800_000)]);
    const give = (to, body = jpeg, token = "owner", comment) => fetch(`${b.base}/api/owner/photo?to=${to.join()}`, { method: "POST", headers: { authorization: `Bearer ${token}`, ...(comment !== undefined && { "x-comment": comment }) }, body });
    pushStatus = 201;
    await k.subscribe(me.sub);
    await k.subscribe(other.sub);
    await k.tile(false);
    assert.equal((await ask(0, { name: "a" })).status, 409); // 散歩中だけ
    await k.call("/api/owner/trial", "owner", { on: true });
    await k.tile(true, true);
    assert.equal((await ask(0, { name: "a" })).status, 409); // お試しの散歩は友達には見えない
    await k.call("/api/owner/trial", "owner", { on: false });
    await k.tile(false);
    await k.tile(true, true);
    await sleep(800);
    assert.equal((await fetch(b.base + "/photos", { headers: { "x-client": "short" } })).status, 400);
    assert.equal((await ask(0, { name: " い\nぬ ", endpoint: me.sub.endpoint })).status, 204);
    assert.equal((await ask(1, { name: "はな", endpoint: "http://localhost:1/unknown" })).status, 204);
    for (const name of [undefined, 5, "", " \u3000\n\u200b"]) assert.equal((await ask(2, { name })).status, 400); // 名前は必須
    assert.equal((await ask(2, { name: "さき" })).status, 204);
    assert.equal((await ask(2, { name: "あとで" })).status, 204); // 押し直しても1件のまま
    assert.equal((await ask(2, {})).status, 204); // 待っている間は、名前がなくても宛先だけ直せる
    const waiting = await own();
    assert.deepEqual(waiting.map((w) => w.name), ["いぬ", "はな", "あとで"]);
    assert.deepEqual(await mine(0), { waiting: true, photos: [] });
    assert.equal((await k.status()).photoRequests, undefined); // 誰が待っているかは公開しない

    const before = received.length, to = waiting.slice(0, 2).map((w) => w.id);
    assert.equal((await give(to, jpeg, "device")).status, 401);
    assert.equal((await give(to, Buffer.from("<html>"))).status, 400);
    assert.equal((await give(to, Buffer.concat([jpeg, Buffer.alloc(200_000)]))).status, 400);
    assert.equal((await give(to, jpeg, "owner", "%")).status, 400);
    assert.equal((await give(to, jpeg, "owner", encodeURIComponent("あ".repeat(101)))).status, 400);
    const sent = await (await give(to, jpeg, "owner", encodeURIComponent(" 川で\n泳いだ👨‍👩‍👧 "))).json();
    assert.equal(sent.sent, 2);
    assert.deepEqual(sent.status.photoRequests.map((w) => w.name), ["あとで"]);
    assert.equal((await (await give(to)).json()).sent, 0); // 送り直しで二重に届かない
    await sleep(800);
    assert.equal(received.length, before + 1); // 頼んでいない人には届かない
    assert.equal(received.at(-1).headers.topic, undefined); // Appleは "photo" を断る
    await k.tile(true, true);
    await sleep(500);
    assert.equal(received.length, before + 1); // 届いた通知は送り直さない
    const msg = me.decrypt(received.at(-1).body);
    assert.match(msg.notification.title, /犬の写真が届きました/);
    assert.equal(msg.notification.body, "「川で 泳いだ👨‍👩‍👧」");
    const got = await mine(0);
    assert.equal(got.waiting, false);
    assert.equal(got.photos[0].comment, "川で 泳いだ👨‍👩‍👧");
    assert.equal(msg.notification.navigate, `https://sanpo.example.workers.dev/?photo=${got.photos[0].id}&for=${waiting[0].id}`);
    assert.equal((await mine(1)).photos[0].id, got.photos[0].id);
    { // 既読とリアクション: 受け取った本人の番号でだけ付き、アプリにだけ見える
      const [r0, r1] = to;
      const mark = (path, body) => fetch(b.base + path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
      const sentPhotos = async () => (await (await fetch(b.base + "/api/owner/status", { headers: { authorization: "Bearer owner" } })).json()).sentPhotos;
      const [p] = await sentPhotos();
      assert.equal(p.id, got.photos[0].id);
      assert.equal(p.comment, "川で 泳いだ👨‍👩‍👧");
      assert.deepEqual(p.to, [
        { id: r0, name: "いぬ", push: "ok", seenAt: null, emoji: null },
        { id: r1, name: "はな", push: "none", seenAt: null, emoji: null },
      ]);
      assert.deepEqual([got.photos[0].request, got.photos[0].seen, got.photos[0].emoji], [r0, false, null]);
      await fetch(`${b.base}/photo/${p.id}`); // 画像を読んだだけでは既読にならない
      assert.equal((await sentPhotos())[0].to[0].seenAt, null);
      assert.equal((await mark("/photos/seen", { request: r0 })).status, 204);
      const at = (await sentPhotos())[0].to[0].seenAt;
      assert.ok(Math.abs(at - Date.now()) < 5000);
      assert.equal((await mark("/photos/react", { request: r0, emoji: "❤️" })).status, 204);
      for (const emoji of ["👨‍👩‍👧‍👦", "👍🏽", "🇯🇵", "🏴󠁧󠁢󠁥󠁮󠁧󠁿", "1️⃣", "🫪", "❤️"]) {
        assert.equal((await mark("/photos/react", { request: r0, emoji })).status, 204, emoji);
        assert.equal((await sentPhotos())[0].to[0].emoji, emoji);
      }
      for (const emoji of ["<b>", "a", "1", "😀😀", "😀a", "", " ", "あ", "\u200d", "😀".repeat(30), 5]) {
        assert.equal((await mark("/photos/react", { request: r0, emoji })).status, 400, String(emoji));
      }
      { // 選べる絵文字は、どれもサーバーが受け取れる
        const { isEmoji } = await import("../src/emoji.ts");
        const groups = await (await fetch(b.base + "/emoji.json")).json();
        const all = groups.flatMap((g) => g.list.flatMap((e) => [e[0], ...(e[3] ?? [])]));
        assert.ok(all.length > 2500, String(all.length));
        assert.deepEqual(all.filter((e) => !isEmoji(e)), []);
      }
      assert.equal((await mark("/photos/react", { request: r0 })).status, 400);
      assert.deepEqual((await sentPhotos())[0].to.map((x) => [x.seenAt, x.emoji]), [[at, "❤️"], [null, null]]);
      assert.equal((await mark("/photos/react", { request: r1, emoji: "🐶" })).status, 204); // 絵文字を付ければ既読
      assert.ok((await sentPhotos())[0].to[1].seenAt);
      assert.equal((await mark("/photos/react", { request: r0, emoji: null })).status, 204);
      assert.deepEqual((await sentPhotos())[0].to.map((x) => x.emoji), [null, "🐶"]);
      assert.equal((await mark("/photos/seen", { request: waiting[2].id })).status, 404); // まだ届いていない
      assert.equal((await mark("/photos/seen", { request: crypto.randomUUID() })).status, 404);
      const viaLink = await (await fetch(b.base + "/photos", { headers: { "x-request": r1 } })).json(); // 通知のリンクから
      assert.deepEqual([viaLink.waiting, viaLink.photos.length, viaLink.photos[0].emoji], [false, 1, "🐶"]);
      assert.equal((await fetch(b.base + "/photos")).status, 400);
      assert.equal((await k.status()).sentPhotos, undefined);
    }
    assert.deepEqual(await mine(2), { waiting: true, photos: [] });
    const img = await fetch(`${b.base}/photo/${got.photos[0].id}`);
    assert.equal(img.headers.get("content-type"), "image/jpeg");
    assert.ok(jpeg.equals(Buffer.from(await img.arrayBuffer())));
    assert.equal((await fetch(`${b.base}/photo/${crypto.randomUUID()}`)).status, 404);

    await k.tile(false); // 帰ってからでも送れる
    assert.equal((await ask(0, { name: "a" })).status, 409);
    assert.equal((await (await give([waiting[2].id])).json()).sent, 1);
    await k.tile(true, true);
    await ask(0, { name: "a", endpoint: me.sub.endpoint });
    const [last] = await own();
    pushStatus = 400;
    const tried = received.length;
    await give([last.id]);
    await sleep(500);
    assert.equal(received.length, tried + 1);
    await k.tile(true, true);
    await sleep(300);
    assert.equal(received.length, tried + 1); // 断られても、すぐには繰り返さない
    pushStatus = 201;
    await sleep(60_000);
    await k.tile(true, true); // 1分たったあとの定期連絡で送り直す
    await sleep(500);
    assert.equal(received.length, tried + 2);
    const plain = me.decrypt(received.at(-1).body).notification;
    assert.match(plain.navigate, /photo=/);
    assert.equal(plain.body, "タップして写真を見る"); // 一言がなければ、いつもどおり
    assert.equal((await mine(0)).photos[0].comment, null);
    await k.tile(false);
    let limited = 0;
    for (let i = 0; i < 12; i++) if ((await ask(0, {}, "10.2.0.1")).status === 429) limited++;
    assert.ok(limited > 0);
  }
  console.log("ok");
} finally {
  for (const s of servers) try { process.kill(-s.pid); } catch {}
  pushServer.close();
}
