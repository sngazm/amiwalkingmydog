import type { Env } from "./env";

/**
 * 散歩中の本人への通話の取り次ぎ。同時に1件だけ受ける。
 *
 * 音声はブラウザとiPhoneが直接 (つながらなければTURNの中継で) やり取りし、ここは通らない。
 * ここでは、iPhoneを鳴らす通知 (VoIP通知) と、つなぐための情報の受け渡しだけをする。
 *
 * 1. 友達が /call につなぐと {type:"ready", iceServers} を返す
 * 2. 友達が {type:"call", name, sdp} を送ると、iPhoneへ通知する
 * 3. アプリが /api/owner/call?id=… につなぐと {type:"offer", name, sdp, iceServers} を渡す
 * 4. アプリが {type:"answer", sdp} を返すと通話が始まる。{type:"ice"} は互いにそのまま渡す
 * 5. どちらかの {type:"bye"} で終わり、相手に {type:"end", reason} を送る
 */

const SETUP_MS = 60_000;
const RING_MS = 45_000;
const MAX_CALL_MS = 60 * 60_000;
const MAX_MESSAGE = 32 * 1024;
const MAX_ICE = 100;
const MAX_NAME = 20;

export type EndReason = "closed" | "busy" | "unreachable" | "noanswer" | "declined" | "hangup" | "timeout" | "name";

export interface VoipDevice {
  token: string;
  sandbox: boolean;
}

interface Call {
  id: string;
  caller: WebSocket;
  owner: WebSocket | null;
  name: string;
  sdp: string | null;
  answered: boolean;
  iceServers: unknown[];
  /** アプリがつながるまで預かる、友達側の経路の候補。 */
  pendingIce: unknown[];
  timer: ReturnType<typeof setTimeout>;
}

function send(ws: WebSocket | null, message: object): void {
  try {
    ws?.send(JSON.stringify(message));
  } catch {
    // 切れた相手には送れなくてよい。
  }
}

function parse(data: unknown): any {
  if (typeof data !== "string" || data.length > MAX_MESSAGE) return null;
  try {
    return JSON.parse(data);
  } catch {
    return null;
  }
}

/** 知らない人が入れた名前がiPhoneの着信画面に出るので、改行や制御文字を除いて短くする。 */
export function cleanName(raw: unknown): string {
  if (typeof raw !== "string") return "";
  const name = raw.replace(/[\p{C}\p{Zl}\p{Zp}]/gu, "").trim();
  return [...name].slice(0, MAX_NAME).join("");
}

export class CallDesk {
  private call: Call | null = null;

  constructor(
    private env: Env,
    private device: () => VoipDevice | null,
    private forgetDevice: () => void,
  ) {}

  get busy(): boolean {
    return this.call !== null;
  }

  /** 友達のブラウザをつなぐ。 */
  async connectCaller(ws: WebSocket, open: boolean): Promise<void> {
    if (!open) return this.refuse(ws, "closed");
    if (this.call) return this.refuse(ws, "busy");
    const call: Call = {
      id: crypto.randomUUID(),
      caller: ws,
      owner: null,
      name: "",
      sdp: null,
      answered: false,
      iceServers: [],
      pendingIce: [],
      timer: setTimeout(() => this.end(call, "timeout"), SETUP_MS),
    };
    this.call = call;
    ws.addEventListener("message", (e) => this.fromCaller(call, parse(e.data)));
    ws.addEventListener("close", () => this.lost(call));
    call.iceServers = await this.iceServers();
    if (this.call === call) send(ws, { type: "ready", iceServers: call.iceServers });
  }

  /** 通知で起きたアプリをつなぐ。 */
  connectOwner(ws: WebSocket, id: string): void {
    const call = this.call;
    // 鳴る前に友達が切っていた。
    if (!call || call.id !== id || call.owner) return this.refuse(ws, "hangup");
    call.owner = ws;
    ws.addEventListener("message", (e) => this.fromOwner(call, parse(e.data)));
    ws.addEventListener("close", () => this.lost(call));
    send(ws, { type: "offer", name: call.name, sdp: call.sdp, iceServers: call.iceServers });
    for (const candidate of call.pendingIce) send(ws, { type: "ice", candidate });
    call.pendingIce = [];
  }

  private fromCaller(call: Call, m: any): void {
    if (this.call !== call) return;
    if (m?.type === "call" && call.sdp === null && typeof m.sdp === "string") {
      call.name = cleanName(m.name);
      if (!call.name) return this.end(call, "name");
      call.sdp = m.sdp;
      this.restartTimer(call, "noanswer", RING_MS);
      void this.ring(call);
    } else if (m?.type === "ice") {
      if (call.owner) send(call.owner, { type: "ice", candidate: m.candidate });
      else if (call.pendingIce.length < MAX_ICE) call.pendingIce.push(m.candidate);
    } else if (m?.type === "bye") {
      this.end(call, "hangup");
    }
  }

  private fromOwner(call: Call, m: any): void {
    if (this.call !== call) return;
    if (m?.type === "answer" && !call.answered && typeof m.sdp === "string") {
      call.answered = true;
      this.restartTimer(call, "timeout", MAX_CALL_MS);
      send(call.caller, { type: "answer", sdp: m.sdp });
    } else if (m?.type === "ice") {
      send(call.caller, { type: "ice", candidate: m.candidate });
    } else if (m?.type === "bye") {
      this.end(call, call.answered ? "hangup" : "declined");
    }
  }

  private restartTimer(call: Call, reason: EndReason, ms: number): void {
    clearTimeout(call.timer);
    call.timer = setTimeout(() => this.end(call, reason), ms);
  }

  private async ring(call: Call): Promise<void> {
    const device = this.device();
    const ok = device !== null && (await this.push(device, call));
    if (!ok) this.end(call, "unreachable");
  }

  private refuse(ws: WebSocket, reason: EndReason): void {
    send(ws, { type: "end", reason });
    ws.close(1000, reason);
  }

  /**
   * 合図なしに接続が切れた。鳴っている間なら終わりにする。
   * 話している間は音声が別の道で続いているかもしれないので、相手には知らせず、次の着信だけ受けられるようにする。
   */
  private lost(call: Call): void {
    if (this.call !== call) return;
    if (!call.answered) return this.end(call, "hangup");
    clearTimeout(call.timer);
    this.call = null;
  }

  private end(call: Call, reason: EndReason): void {
    if (this.call !== call) return;
    clearTimeout(call.timer);
    this.call = null;
    for (const ws of [call.caller, call.owner]) if (ws) this.refuse(ws, reason);
  }

  /** 直接つながらない回線のための中継 (TURN)。用意できなくても、直接つながる回線なら話せる。 */
  private async iceServers(): Promise<unknown[]> {
    const fallback = [{ urls: ["stun:stun.cloudflare.com:3478"] }];
    if (!this.env.TURN_KEY_ID || !this.env.TURN_KEY_TOKEN) return fallback;
    try {
      const res = await fetch(
        `https://rtc.live.cloudflare.com/v1/turn/keys/${this.env.TURN_KEY_ID}/credentials/generate-ice-servers`,
        {
          method: "POST",
          headers: { authorization: `Bearer ${this.env.TURN_KEY_TOKEN}`, "content-type": "application/json" },
          body: JSON.stringify({ ttl: (MAX_CALL_MS + SETUP_MS + RING_MS) / 1000 }),
          signal: AbortSignal.timeout(5000),
        },
      );
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      return (await res.json<{ iceServers: unknown[] }>()).iceServers;
    } catch (e) {
      console.error("turn failed", e);
      return fallback;
    }
  }

  private async push(device: VoipDevice, call: Call): Promise<boolean> {
    const origin =
      this.env.APNS_ORIGIN ?? (device.sandbox ? "https://api.sandbox.push.apple.com" : "https://api.push.apple.com");
    try {
      const res = await fetch(`${origin}/3/device/${device.token}`, {
        method: "POST",
        headers: {
          authorization: `bearer ${await apnsToken(this.env)}`,
          "apns-topic": `${this.env.APP_BUNDLE_ID}.voip`,
          "apns-push-type": "voip",
          "apns-priority": "10",
          // すぐ届かないなら鳴らさない。後から鳴っても相手はもういない。
          "apns-expiration": "0",
        },
        body: JSON.stringify({ aps: {}, callId: call.id, name: call.name }),
        signal: AbortSignal.timeout(10_000),
      });
      if (res.ok) return true;
      const { reason } = await res.json<{ reason?: string }>().catch(() => ({ reason: "" }));
      console.error("apns failed", res.status, reason);
      if (res.status === 410 || reason === "BadDeviceToken") this.forgetDevice();
    } catch (e) {
      console.error("apns error", e);
    }
    return false;
  }
}

let cached: { token: string; at: number } | null = null;

/** Appleへの身分証明。20分より短い間隔で作り直すと拒否され、1時間で切れる。 */
async function apnsToken(env: Env): Promise<string> {
  const now = Date.now();
  if (cached && now - cached.at < 40 * 60_000) return cached.token;
  const b64 = (s: string | ArrayBuffer) =>
    Buffer.from(typeof s === "string" ? new TextEncoder().encode(s) : new Uint8Array(s)).toString("base64url");
  const pem = (env.APNS_KEY ?? "").replace(/-----[^-]+-----|\s/g, "");
  const algorithm = { name: "ECDSA", namedCurve: "P-256" };
  const key = await crypto.subtle.importKey("pkcs8", Buffer.from(pem, "base64"), algorithm, false, ["sign"]);
  const head = b64(JSON.stringify({ alg: "ES256", kid: env.APNS_KEY_ID }));
  const claims = b64(JSON.stringify({ iss: env.APNS_TEAM_ID, iat: Math.floor(now / 1000) }));
  const signature = await crypto.subtle.sign(
    { name: "ECDSA", hash: "SHA-256" },
    key,
    new TextEncoder().encode(`${head}.${claims}`),
  );
  cached = { token: `${head}.${claims}.${b64(signature)}`, at: now };
  return cached.token;
}
