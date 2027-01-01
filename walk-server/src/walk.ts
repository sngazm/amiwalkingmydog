import { DurableObject } from "cloudflare:workers";
import * as webpush from "web-push";
import { CallDesk, type VoipDevice } from "./call";
import type { Env } from "./env";
import { PhotoDesk, type MyPhotos, type PhotoRequest, type SentPhoto } from "./photo";
import { OWNER_EARLIER_MS, OWNER_LATER_MS, leftTogether, leftWithTile } from "./judge";

/** Atomからの連絡がこの時間途絶えたら、状態を「不明」と表示する。 */
const DEVICE_STALE_MS = 30 * 60 * 1000;
/** Atomの途中経過 (普段は10秒ごと) がこれより古ければ、早めの判定には使わない。 */
const LIVE_STALE_MS = 30 * 1000;
/** 誤検知で通知が連続しないよう、前回の通知からこの時間は送らない。 */
const NOTIFY_COOLDOWN_MS = 10 * 60 * 1000;
/** 「散歩の気配」を続けて送れない時間。この間はサイトにも気配があると出す。 */
const HINT_MS = 30 * 60 * 1000;
/** スマホが圏外でも、これより古くなった通知は届けない。 */
const PUSH_TTL_SEC = 30 * 60;
/** 写真は散歩が終わっても見られるので、圏外のスマホにもあとから届ける。 */
const PHOTO_TTL_SEC = 24 * 60 * 60;
/** iPhoneからの見込みがこれより古くなったら表示しない。 */
const ROUTE_STALE_MS = 10 * 60 * 1000;
/** アプリの画面が最後に読んでからこの時間は、Atomに短い間隔で送ってもらう。 */
const WATCH_MS = 30 * 1000;
/** 電波の強さの履歴を持つ長さ。 */
const SEEN_KEEP_MS = 2 * 60 * 1000;
/** サイトに出す、過去の散歩の件数。 */
const SHOWN_WALKS = 3;
/** 間違いを消しても件数が足りるよう、出すより少し多く残す。 */
const KEPT_WALKS = 10;
/** これより短いものは、ボタンの押し間違いなどとみなして過去の散歩に入れない。 */
const MIN_WALK_MS = 5 * 60 * 1000;
/** ルートの見込みがこの時間続けて立たなければ、そのルートではなかったとみなす。 */
const ROUTE_LOST_MS = 2 * 60 * 1000;
const MAX_SUBSCRIPTIONS = 1000;
/** 「お試し」にしてから、始まった散歩を友達に見せない時間。 */
const TRIAL_MS = 30 * 60 * 1000;
/** 試しの通知を送るまでの間。画面をロックして待てるようにする。 */
const TEST_DELAY_MS = 5000;
/** 本人のアプリに見せる、過去のお知らせの件数。 */
const MAX_NOTICES = 10;
const CHANGES_KEEP_MS = 7 * 24 * 60 * 60 * 1000;
/** 無料プランでは1回の処理から外部へ送れるのが50件までなので、分けて送る。 */
const PUSH_BATCH = 40;
const LOG_KEEP_MS = 14 * 24 * 60 * 60 * 1000;
/** SQLiteの1行は2MBまでなので、プログラムは分割して保存する。 */
const CHUNK_BYTES = 1024 * 1024;

export interface Subscription {
  endpoint: string;
  keys: { p256dh: string; auth: string };
}

/** Atomからの連絡。 */
export interface DeviceReport {
  /** Tileが家にないか。 */
  away: boolean;
  /** 本体のボタンで切り替えたか。ボタンでの出発は本人の散歩とみなす。 */
  manual: boolean;
  /** 最後にTileを受信してからの秒数。 */
  lastSeenSec: number;
}

/** Atomの置き場所の調整用に、判定の途中経過と電波の強さを送る連絡。 */
export interface LiveReport {
  version: number;
  state: "unknown" | "home" | "away";
  /** Tileを登録済みか。 */
  learned: boolean;
  manual: boolean;
  lastSeenMs: number;
  /** 帰宅の判定に使う、数え途中の受信回数。 */
  hits: number;
  wifiRssi: number;
  rule: { awaySec: number; returnHits: number; returnWindowSec: number };
  /** 前回の連絡からの受信。[何ミリ秒前か, 強さ]。 */
  seen: [number, number][];
}

/** 意気込みの長さの上限。通知に収まる長さにする。 */
export const MAX_WORD = 100;

/** iPhoneから届く、向かっているルートの見込み。位置は送られてこない。 */
export interface RouteReport {
  /** 1つに絞れていないときはnull。 */
  name: string | null;
  /** 残り時間の見込み。絞れていないときは候補の最短と最長。 */
  minSec: number;
  maxSec: number;
}

/** 終わった散歩。誰でも見られるので、位置に当たるものは持たない。 */
export interface PastWalk {
  startedAt: number;
  endedAt: number;
  /** 登録したルートの名前。分からなければnull。 */
  route: string | null;
}

interface Row extends Record<string, SqlStorageValue> {
  tile_away: number;
  tile_left_at: number;
  owner_left_at: number;
  walking: number;
  since: number;
  device_seen_at: number;
  notified_at: number;
}

export interface Status {
  state: "walking" | "idle" | "unknown";
  since: number | null;
  /** 前回の本人の散歩が終わった時刻。記録がなければnull。 */
  lastWalkAt: number | null;
  /** 本人が「散歩の気配」を送ったばかりで、まだ出発していないか。 */
  soon: boolean;
  /** 過去の散歩。新しい順。 */
  walks: PastWalk[];
  /** この散歩への本人の意気込み。散歩中だけ見せる。 */
  word: string | null;
  /** 帰宅の見込み時刻はミリ秒の実時刻。 */
  route: { name: string | null; minAt: number; maxAt: number } | null;
  /** いま通話できるか。 */
  callable: boolean;
  /** 散歩中だが、本人が通話の受付をオフにしているか。 */
  callOff: boolean;
  /** 誰かが本人と通話中か、呼び出し中か。 */
  callBusy: boolean;
}

/** 本人のアプリにだけ見せる状態。 */
export interface OwnerStatus extends Status {
  /** お試しが終わる時刻。お試し中でなければnull。 */
  trialUntil: number | null;
  /** 写真を待っている人。古い順。 */
  photoRequests: PhotoRequest[];
  /** 送った写真の既読とリアクション。新しい順。 */
  sentPhotos: SentPhoto[];
  /** いまの散歩、散歩中でなければ次の散歩への意気込み。 */
  word: string | null;
}

/** 「散歩の気配」を送った結果。送らなかったときは、その理由。 */
export interface HintResult {
  result: "sent" | "trial" | "walking" | "recent";
  /** 送る端末の数。 */
  devices: number;
  /** 次に送れる時刻。いま送れるならnull。 */
  nextAt: number | null;
}

/** 散歩の状態と通知の登録を1か所で持つ。 */
export class Walk extends DurableObject<Env> {
  private sql: SqlStorage;
  /** 眺めるための値なので保存しない。連絡が続く間はメモリに残る。 */
  private liveDevice: (Omit<LiveReport, "seen" | "lastSeenMs"> & { at: number; lastSeenAt: number | null }) | null = null;
  private seen: { at: number; rssi: number }[] = [];
  private watchedAt = 0;
  private photos: PhotoDesk;
  private calls = new CallDesk(this.env, () => this.device(), () => this.sql.exec("DELETE FROM voip_device"));

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    this.sql = ctx.storage.sql;
    this.photos = new PhotoDesk(this.sql);
    this.sql.exec(`
      CREATE TABLE IF NOT EXISTS walk (
        id INTEGER PRIMARY KEY CHECK (id = 1),
        tile_away INTEGER NOT NULL DEFAULT 0,
        tile_left_at INTEGER NOT NULL DEFAULT 0,
        owner_left_at INTEGER NOT NULL DEFAULT 0,
        walking INTEGER NOT NULL DEFAULT 0,
        since INTEGER NOT NULL DEFAULT 0,
        device_seen_at INTEGER NOT NULL DEFAULT 0,
        notified_at INTEGER NOT NULL DEFAULT 0
      );
      INSERT OR IGNORE INTO walk (id) VALUES (1);
      CREATE TABLE IF NOT EXISTS subscriptions (
        endpoint TEXT PRIMARY KEY,
        p256dh TEXT NOT NULL,
        auth TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS last_walk (id INTEGER PRIMARY KEY CHECK (id = 1), ended_at INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS past_walks (started_at INTEGER PRIMARY KEY, ended_at INTEGER NOT NULL, route TEXT);
      CREATE TABLE IF NOT EXISTS walk_route (id INTEGER PRIMARY KEY CHECK (id = 1), name TEXT, at INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS subscription_changes (at INTEGER NOT NULL, delta INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS notices (
        at INTEGER PRIMARY KEY,
        target INTEGER NOT NULL,
        accepted INTEGER NOT NULL DEFAULT 0,
        failed INTEGER NOT NULL DEFAULT 0
      );
      CREATE TABLE IF NOT EXISTS hints (at INTEGER PRIMARY KEY);
      CREATE TABLE IF NOT EXISTS queued_hint (id INTEGER PRIMARY KEY CHECK (id = 1));
      CREATE TABLE IF NOT EXISTS word (id INTEGER PRIMARY KEY CHECK (id = 1), text TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS tile_near (id INTEGER PRIMARY KEY CHECK (id = 1), wifi_lost_at INTEGER NOT NULL, at INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS early_start (id INTEGER PRIMARY KEY CHECK (id = 1), at INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS trial (id INTEGER PRIMARY KEY CHECK (id = 1), until INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS trial_walk (id INTEGER PRIMARY KEY CHECK (id = 1));
      CREATE TABLE IF NOT EXISTS cancelled (id INTEGER PRIMARY KEY CHECK (id = 1));
      CREATE TABLE IF NOT EXISTS push_queue (endpoint TEXT PRIMARY KEY);
      CREATE TABLE IF NOT EXISTS route_guess (
        id INTEGER PRIMARY KEY CHECK (id = 1),
        name TEXT,
        min_at INTEGER NOT NULL,
        max_at INTEGER NOT NULL,
        at INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS voip_device (
        id INTEGER PRIMARY KEY CHECK (id = 1),
        token TEXT NOT NULL,
        sandbox INTEGER NOT NULL,
        accepting INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS logs (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        at INTEGER NOT NULL,
        version INTEGER NOT NULL,
        line TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS logs_at ON logs (at);
      CREATE TABLE IF NOT EXISTS firmware (
        part INTEGER PRIMARY KEY,
        version INTEGER NOT NULL,
        md5 TEXT NOT NULL,
        data BLOB NOT NULL
      );
    `);
  }

  private row(): Row {
    return this.sql.exec<Row>("SELECT * FROM walk WHERE id = 1").one();
  }

  private trialWalk(): boolean {
    return this.sql.exec("SELECT 1 FROM trial_walk").toArray().length > 0;
  }

  /** 誰でも見られる状態。お試しの散歩は、終わるまで散歩中と見せない。 */
  status(): Status {
    return this.statusOf(this.trialWalk());
  }

  ownerStatus(): OwnerStatus {
    const until = this.sql.exec<{ until: number }>("SELECT until FROM trial").toArray()[0]?.until ?? 0;
    return { ...this.statusOf(false), trialUntil: until > Date.now() ? until : null, photoRequests: this.photos.waiting(), sentPhotos: this.photos.sent(), word: this.word() };
  }

  private word(): string | null {
    return this.sql.exec<{ text: string }>("SELECT text FROM word").toArray()[0]?.text ?? null;
  }

  /** 出発の通知に添える意気込み。通知のあとに届いた分はサイトにだけ出る。空なら消す。 */
  setWord(text: string): OwnerStatus {
    this.sql.exec("DELETE FROM word");
    if (text) this.sql.exec("INSERT INTO word VALUES (1, ?)", text);
    return this.ownerStatus();
  }

  /** 始まっている散歩は変えず、これから始まる散歩を友達に見せないようにする。 */
  setTrial(on: boolean): OwnerStatus {
    this.sql.exec("DELETE FROM trial");
    if (on) this.sql.exec("INSERT INTO trial VALUES (1, ?)", Date.now() + TRIAL_MS);
    return this.ownerStatus();
  }

  private statusOf(hideWalk: boolean): Status {
    const row = this.row();
    const lastWalkAt =
      this.sql.exec<{ ended_at: number }>("SELECT ended_at FROM last_walk").toArray()[0]?.ended_at ?? null;
    const walks = this.pastWalks();
    const off = { since: null, lastWalkAt, soon: false, walks, word: null, route: null, callable: false, callOff: false, callBusy: false };
    if (Date.now() - row.device_seen_at > DEVICE_STALE_MS) return { state: "unknown", ...off };
    if (!row.walking || hideWalk) return { state: "idle", ...off, soon: this.lastHint() > Math.max(Date.now() - HINT_MS, lastWalkAt ?? 0) };
    const accepting = this.accepting();
    return {
      state: "walking",
      since: row.since,
      lastWalkAt,
      soon: false,
      walks,
      word: this.word(),
      route: this.route(),
      callable: accepting && !this.calls.busy,
      callOff: !accepting && !!this.env.APNS_KEY && this.device() !== null,
      callBusy: this.calls.busy,
    };
  }

  private lastHint(): number {
    return this.sql.exec<{ at: number | null }>("SELECT max(at) AS at FROM hints").one().at ?? 0;
  }

  /** 本人がアプリから、これから散歩に出そうだと知らせる。出発の通知の間隔には影響しない。 */
  hint(): HintResult {
    const now = Date.now();
    const next = this.lastHint() + HINT_MS;
    const { devices } = this.sql.exec<{ devices: number }>("SELECT count(*) AS devices FROM subscriptions").one();
    if (this.row().walking) return { result: "walking", devices, nextAt: null };
    if (this.ownerStatus().trialUntil !== null) return { result: "trial", devices, nextAt: null };
    if (now < next) return { result: "recent", devices, nextAt: next };
    this.sql.exec("INSERT INTO hints VALUES (?)", now);
    this.notifyAll(now, true);
    return { result: "sent", devices, nextAt: now + HINT_MS };
  }

  private notifyAll(now: number, hint: boolean): void {
    this.sql.exec("DELETE FROM queued_hint");
    if (hint) this.sql.exec("INSERT INTO queued_hint VALUES (1)");
    this.sql.exec("INSERT OR IGNORE INTO push_queue SELECT endpoint FROM subscriptions");
    this.sql.exec("INSERT OR REPLACE INTO notices (at, target) SELECT ?, count(*) FROM push_queue", now);
    this.sql.exec("DELETE FROM notices WHERE at NOT IN (SELECT at FROM notices ORDER BY at DESC LIMIT ?)", MAX_NOTICES);
    this.sql.exec("DELETE FROM hints WHERE at < (SELECT min(at) FROM notices)");
    this.ctx.waitUntil(this.ctx.storage.setAlarm(now));
  }

  private pastWalks(): PastWalk[] {
    return this.sql
      .exec<{ startedAt: number; endedAt: number; route: string | null }>(
        "SELECT started_at AS startedAt, ended_at AS endedAt, route FROM past_walks ORDER BY started_at DESC LIMIT ?",
        SHOWN_WALKS,
      )
      .toArray();
  }

  addPastWalk(w: PastWalk): void {
    this.sql.exec("INSERT OR REPLACE INTO past_walks VALUES (?, ?, ?)", w.startedAt, w.endedAt, w.route);
    this.sql.exec(
      "DELETE FROM past_walks WHERE started_at NOT IN (SELECT started_at FROM past_walks ORDER BY started_at DESC LIMIT ?)",
      KEPT_WALKS,
    );
  }

  removePastWalk(startedAt: number): boolean {
    return this.sql.exec("DELETE FROM past_walks WHERE started_at = ?", startedAt).rowsWritten > 0;
  }

  private device(): (VoipDevice & { accepting: boolean }) | null {
    const d = this.sql
      .exec<{ token: string; sandbox: number; accepting: number }>("SELECT * FROM voip_device")
      .toArray()[0];
    return d ? { token: d.token, sandbox: !!d.sandbox, accepting: !!d.accepting } : null;
  }

  private accepting(): boolean {
    return !!this.env.APNS_KEY && !!this.device()?.accepting;
  }

  /** 着信を受けるiPhoneを登録する。acceptingは本人がアプリで切り替える。 */
  setDevice(d: VoipDevice & { accepting: boolean }): void {
    this.sql.exec(
      "INSERT OR REPLACE INTO voip_device (id, token, sandbox, accepting) VALUES (1, ?, ?, ?)",
      d.token,
      d.sandbox ? 1 : 0,
      d.accepting ? 1 : 0,
    );
  }

  /** 通話の取り次ぎ。WebSocketはRPCでは渡せないのでfetchで受ける。認証はindex.tsで済ませる。 */
  async fetch(request: Request): Promise<Response> {
    const url = new URL(request.url);
    const [client, server] = Object.values(new WebSocketPair());
    server.accept();
    if (url.pathname === "/owner") this.calls.connectOwner(server, url.searchParams.get("id") ?? "");
    else this.ctx.waitUntil(this.calls.connectCaller(server, this.status().state === "walking" && this.accepting()));
    return new Response(null, { status: 101, webSocket: client });
  }

  private route(): Status["route"] {
    const r = this.sql
      .exec<{ name: string | null; min_at: number; max_at: number; at: number }>(
        "SELECT name, min_at, max_at, at FROM route_guess",
      )
      .toArray()[0];
    if (!r || Date.now() - r.at > ROUTE_STALE_MS) return null;
    return { name: r.name, minAt: r.min_at, maxAt: r.max_at };
  }

  /** 見込みが立たないときはnullを受け、前の見込みを消す。 */
  setRoute(r: RouteReport | null): OwnerStatus {
    const now = Date.now();
    this.sql.exec("DELETE FROM route_guess");
    if (this.row().walking) {
      // アプリで散歩を終えたときにも一度nullが届くので、すぐには忘れない。
      if (r) this.sql.exec("INSERT OR REPLACE INTO walk_route VALUES (1, ?, ?)", r.name, now);
      else this.sql.exec("DELETE FROM walk_route WHERE at < ?", now - ROUTE_LOST_MS);
    }
    if (r) {
      this.sql.exec(
        "INSERT INTO route_guess (id, name, min_at, max_at, at) VALUES (1, ?, ?, ?, ?)",
        r.name,
        now + r.minSec * 1000,
        now + r.maxSec * 1000,
        now,
      );
    }
    return this.ownerStatus();
  }

  /** 散歩中だけせびれる。宛先は、このサイトで通知を登録した端末に限る。 */
  askPhoto(client: string, name: unknown, endpoint: string | null) {
    const known = endpoint !== null && this.sql.exec("SELECT 1 FROM subscriptions WHERE endpoint = ?", endpoint).toArray().length > 0;
    return this.photos.ask(client, name, known ? endpoint : null, this.status().state === "walking");
  }

  myPhotos(client: string, request: string): MyPhotos {
    return this.photos.mine(client, request);
  }

  seePhoto(request: string): boolean {
    return this.photos.see(request);
  }

  reactPhoto(request: string, emoji: string | null): boolean {
    return this.photos.react(request, emoji);
  }

  photo(id: string): ArrayBuffer | null {
    return this.photos.photo(id);
  }

  sendPhoto(to: string[], data: ArrayBuffer, comment: string): { sent: number; status: OwnerStatus } {
    const sent = this.photos.send(to, data, comment);
    this.ctx.waitUntil(this.notifyPhotos());
    return { sent, status: this.ownerStatus() };
  }

  /** 写真が届いたことを知らせる。断られた分は、Atomの定期連絡のときに送り直す。 */
  private async notifyPhotos(): Promise<void> {
    const origin = this.env.PUBLIC_ORIGIN;
    await Promise.all(
      this.photos.takeUnnotified().map(async ({ request, endpoint, photo, comment }) => {
        const ok = await this.push(
          endpoint,
          { title: `${this.env.OWNER_NAME}から犬の写真が届きました`, body: comment ? `「${comment}」` : "タップして写真を見る" },
          // 写真ごとに届けたいので、まとめるための名前 (Topic) は付けない。Appleは "photo" を不正な名前として断った。
          { topic: null, ttl: PHOTO_TTL_SEC, navigate: `${origin}/?photo=${photo}&for=${request}`, image: `${origin}/photo/${photo}` },
        );
        if (ok) this.photos.notified(request);
        else if (ok === null) this.photos.unreachable(request);
      }),
    );
  }

  /** Atomは変化したときと定期的に今の状態を送る。同じ内容を何度受けても結果は変わらない。 */
  deviceReport(r: DeviceReport): Status {
    const now = Date.now();
    const prev = this.row();
    const firstContact = prev.device_seen_at === 0;
    if (r.away || r.manual) this.sql.exec("DELETE FROM early_start");
    if (this.earlyStart() !== null) {
      // 早めに出発とした直後は、Atomはまだ「家にある」と言う。戻ったかどうかは、受信の様子で決める (liveReport)。
    } else if (r.away && !prev.tile_away) {
      // 初めての連絡で既に不在なら、いつ出発したか分からないので突き合わせの対象にしない。
      const leftAt = firstContact ? 0 : now - r.lastSeenSec * 1000;
      this.sql.exec("UPDATE walk SET tile_away = 1, tile_left_at = ?", leftAt);
    } else if (!r.away) {
      if (prev.walking && !this.trialWalk()) {
        this.sql.exec("INSERT OR REPLACE INTO last_walk VALUES (1, ?)", now);
        this.sql.exec("DELETE FROM word"); // 1回の散歩にだけ使う
        if (now - prev.since >= MIN_WALK_MS) {
          const route = this.sql.exec<{ name: string | null }>("SELECT name FROM walk_route").toArray()[0]?.name ?? null;
          this.addPastWalk({ startedAt: prev.since, endedAt: now, route });
        }
      }
      this.sql.exec("UPDATE walk SET tile_away = 0, walking = 0");
      this.sql.exec("DELETE FROM cancelled");
      this.sql.exec("DELETE FROM trial_walk");
      this.sql.exec("DELETE FROM route_guess");
    }
    this.sql.exec("UPDATE walk SET device_seen_at = ?", now);
    this.photos.clean();
    this.ctx.waitUntil(this.notifyPhotos());
    this.startIfOwnersWalk(r.manual);
    return this.status();
  }

  /** アプリの画面が開いていて、短い間隔で送ってほしいときにtrueを返す。 */
  liveReport({ seen, lastSeenMs, ...rest }: LiveReport): boolean {
    const now = Date.now();
    this.liveDevice = { ...rest, at: now, lastSeenAt: rest.learned ? now - lastSeenMs : null };
    const early = this.earlyStart();
    if (early !== null && rest.state === "home" && rest.hits >= rest.rule.returnHits && now - lastSeenMs > early) this.undoEarlyStart();
    this.startEarly();
    this.seen = [...this.seen, ...seen.map(([ago, rssi]) => ({ at: now - ago, rssi }))].filter(
      (s) => s.at > now - SEEN_KEEP_MS,
    );
    return now - this.watchedAt < WATCH_MS;
  }

  live() {
    const now = Date.now();
    this.watchedAt = now;
    const row = this.row();
    return {
      now,
      device: this.liveDevice,
      seen: this.seen.filter((s) => s.at > now - SEEN_KEEP_MS),
      tileAway: !!row.tile_away,
      tileLeftAt: row.tile_left_at || null,
      ownerLeftAt: row.owner_left_at || null,
      walking: !!row.walking,
      match: { ownerEarlierSec: OWNER_EARLIER_MS / 1000, ownerLaterSec: OWNER_LATER_MS / 1000 },
    };
  }

  /** iPhoneのそばにTileがあると分かったときに受ける。leftSecは家のWi-Fiが切れてからの秒数。nullなら、家のWi-Fiに戻ったので取り消す。 */
  tileNear(leftSec: number | null): OwnerStatus {
    const now = Date.now();
    this.sql.exec("DELETE FROM tile_near");
    if (leftSec !== null) {
      this.sql.exec("INSERT INTO tile_near VALUES (1, ?, ?)", now - leftSec * 1000, now);
      this.startEarly();
    }
    return this.ownerStatus();
  }

  /** Atomが5分待って出発とする前に、早めに出発とした時刻。Atomも出発としたらnullに戻る。 */
  private earlyStart(): number | null {
    return this.sql.exec<{ at: number }>("SELECT at FROM early_start").toArray()[0]?.at ?? null;
  }

  private startEarly(): void {
    const now = Date.now();
    const near = this.sql.exec<{ wifi_lost_at: number; at: number }>("SELECT wifi_lost_at, at FROM tile_near").toArray()[0];
    const d = this.liveDevice;
    if (!near || !d || d.lastSeenAt === null || d.state !== "home" || now - d.at > LIVE_STALE_MS || this.row().tile_away) return;
    if (!leftWithTile(now, d.lastSeenAt, near.wifi_lost_at, near.at)) return;
    this.sql.exec("DELETE FROM tile_near");
    this.sql.exec("INSERT OR REPLACE INTO early_start VALUES (1, ?)", now);
    this.sql.exec("UPDATE walk SET tile_away = 1, tile_left_at = ?", d.lastSeenAt);
    this.note(`early start gap=${Math.round((now - d.lastSeenAt) / 1000)}s`);
    this.startIfOwnersWalk(true);
  }

  /** 早めに出発としたあとも家でTileを受信し続けたら、なかったことにする。本当に出れば、いつもの判定で始め直す。 */
  private undoEarlyStart(): void {
    this.sql.exec("DELETE FROM early_start");
    this.sql.exec("UPDATE walk SET tile_away = 0, walking = 0");
    for (const t of ["cancelled", "trial_walk", "route_guess"]) this.sql.exec(`DELETE FROM ${t}`);
    this.note("early start undone");
  }

  /** Atomのログに混ぜて、サーバーの判断を残す。 */
  private note(line: string): void {
    this.sql.exec("INSERT INTO logs (at, version, line) VALUES (?, 0, ?)", Date.now(), line);
  }

  /** 本人のiPhoneが家を出たときに受ける。 */
  ownerLeft(): OwnerStatus {
    this.sql.exec("UPDATE walk SET owner_left_at = ?", Date.now());
    this.startIfOwnersWalk(false);
    return this.ownerStatus();
  }

  /** 本人が「散歩ではない」と知らせたときに受ける。Tileが家に戻るまで、散歩を始め直さない。 */
  cancel(): OwnerStatus {
    if (this.row().walking) {
      if (!this.trialWalk()) this.sql.exec("DELETE FROM word");
      this.sql.exec("UPDATE walk SET walking = 0");
      this.sql.exec("INSERT OR IGNORE INTO cancelled VALUES (1)");
      this.sql.exec("DELETE FROM route_guess");
      this.sql.exec("DELETE FROM push_queue");
      this.sql.exec("DELETE FROM trial_walk");
    }
    return this.ownerStatus();
  }

  private startIfOwnersWalk(manual: boolean): void {
    const now = Date.now();
    const row = this.row();
    if (!row.tile_away || row.walking) return;
    if (this.sql.exec("SELECT 1 FROM cancelled").toArray().length) return;
    if (!manual && !leftTogether(row.tile_left_at, row.owner_left_at)) return;
    this.sql.exec("DELETE FROM walk_route");
    const trial = this.ownerStatus().trialUntil !== null;
    if (trial) this.sql.exec("INSERT OR IGNORE INTO trial_walk VALUES (1)");
    const notify = !trial && now - row.notified_at > NOTIFY_COOLDOWN_MS;
    this.sql.exec(
      "UPDATE walk SET walking = 1, since = ?, notified_at = ?",
      row.tile_left_at || now,
      notify ? now : row.notified_at,
    );
    if (notify) this.notifyAll(now, false);
  }

  subscribe(s: Subscription): boolean {
    const exists = this.sql
      .exec("SELECT 1 FROM subscriptions WHERE endpoint = ?", s.endpoint)
      .toArray().length;
    const { n } = this.sql.exec<{ n: number }>("SELECT count(*) AS n FROM subscriptions").one();
    if (!exists && n >= MAX_SUBSCRIPTIONS) return false;
    this.sql.exec(
      "INSERT OR REPLACE INTO subscriptions (endpoint, p256dh, auth) VALUES (?, ?, ?)",
      s.endpoint,
      s.keys.p256dh,
      s.keys.auth,
    );
    if (!exists) this.countChange(1);
    return true;
  }

  unsubscribe(endpoint: string): void {
    const { rowsWritten } = this.sql.exec("DELETE FROM subscriptions WHERE endpoint = ?", endpoint);
    if (rowsWritten) this.countChange(-1);
  }

  private countChange(delta: 1 | -1): void {
    const now = Date.now();
    this.sql.exec("INSERT INTO subscription_changes VALUES (?, ?)", now, delta);
    this.sql.exec("DELETE FROM subscription_changes WHERE at < ?", now - CHANGES_KEEP_MS);
  }

  /** 通知を登録している端末の数と、過去のお知らせの結果。宛先そのものは返さない。 */
  audience() {
    const services = { apple: 0, google: 0, other: 0 };
    for (const { endpoint } of this.sql.exec<{ endpoint: string }>("SELECT endpoint FROM subscriptions")) {
      const host = new URL(endpoint).hostname;
      services[host.endsWith(".apple.com") ? "apple" : host.endsWith(".googleapis.com") ? "google" : "other"]++;
    }
    const week = this.sql
      .exec<{ added: number; removed: number }>(
        "SELECT count(CASE WHEN delta > 0 THEN 1 END) AS added, count(CASE WHEN delta < 0 THEN 1 END) AS removed FROM subscription_changes WHERE at > ?",
        Date.now() - CHANGES_KEEP_MS,
      )
      .one();
    const notices = this.sql
      .exec<{ at: number; target: number; accepted: number; failed: number; hint: number }>(
        "SELECT *, at IN (SELECT at FROM hints) AS hint FROM notices ORDER BY at DESC",
      )
      .toArray()
      .map((n) => ({ ...n, hint: !!n.hint }));
    return { devices: services.apple + services.google + services.other, services, week, notices };
  }

  /** Atomは時計を持たないので、起動からの経過時間で送られた時刻をここで実時刻に直す。 */
  addLogs(version: number, uptimeMs: number, lines: { ms: number; text: string }[]): void {
    const now = Date.now();
    for (const { ms, text } of lines) {
      const at = now - Math.max(0, uptimeMs - ms);
      this.sql.exec("INSERT INTO logs (at, version, line) VALUES (?, ?, ?)", at, version, text);
    }
    this.sql.exec("DELETE FROM logs WHERE at < ?", now - LOG_KEEP_MS);
  }

  logs(afterId: number, limit: number) {
    return this.sql
      .exec<{ id: number; at: number; version: number; line: string }>(
        "SELECT id, at, version, line FROM logs WHERE id > ? ORDER BY id LIMIT ?",
        afterId,
        limit,
      )
      .toArray();
  }

  /** 監視用に、突き合わせの材料も含めた内部の状態を返す。 */
  debugState() {
    const { n } = this.sql.exec<{ n: number }>("SELECT count(*) AS n FROM subscriptions").one();
    return { ...this.row(), subscriptions: n, firmware: this.firmwareVersion(), now: Date.now() };
  }

  setFirmware(version: number, md5: string, data: ArrayBuffer): void {
    this.ctx.storage.transactionSync(() => {
      this.sql.exec("DELETE FROM firmware");
      for (let i = 0; i * CHUNK_BYTES < data.byteLength; i++) {
        const part = data.slice(i * CHUNK_BYTES, (i + 1) * CHUNK_BYTES);
        this.sql.exec("INSERT INTO firmware VALUES (?, ?, ?, ?)", i, version, md5, part);
      }
    });
  }

  clearFirmware(): void {
    this.sql.exec("DELETE FROM firmware");
  }

  firmwareVersion(): number {
    const row = this.sql.exec<{ version: number }>("SELECT version FROM firmware LIMIT 1").toArray()[0];
    return row?.version ?? 0;
  }

  firmware(): { md5: string; data: Uint8Array } | null {
    const rows = this.sql
      .exec<{ md5: string; data: ArrayBuffer }>("SELECT md5, data FROM firmware ORDER BY part")
      .toArray();
    if (!rows.length) return null;
    const data = new Uint8Array(rows.reduce((n, r) => n + r.data.byteLength, 0));
    let offset = 0;
    for (const r of rows) {
      data.set(new Uint8Array(r.data), offset);
      offset += r.data.byteLength;
    }
    return { md5: rows[0].md5, data };
  }

  /** 送信待ちの通知を少しずつ送る。 */
  async alarm(): Promise<void> {
    const batch = this.sql
      .exec<{ endpoint: string }>("SELECT endpoint FROM push_queue LIMIT ?", PUSH_BATCH)
      .toArray();
    if (!batch.length) return;
    // 途中で失敗して再実行されても二重に届かないよう、送る前に消す。
    for (const { endpoint } of batch) this.sql.exec("DELETE FROM push_queue WHERE endpoint = ?", endpoint);
    const hint = this.sql.exec("SELECT 1 FROM queued_hint").toArray().length > 0;
    const word = hint ? null : this.word();
    const notification = {
      title: `${this.env.OWNER_NAME}が犬の散歩${hint ? "をする気配が出ています" : "に出ました"}`,
      body: word ? `「${word}」` : "タップして様子を見る",
    };
    await Promise.all(
      batch.map(async ({ endpoint }) => {
        const ok = await this.push(endpoint, notification);
        if (ok !== null) this.countNotice(ok);
      }),
    );
    const { n } = this.sql.exec<{ n: number }>("SELECT count(*) AS n FROM push_queue").one();
    if (n) await this.ctx.storage.setAlarm(Date.now());
  }

  /** 登録済みの1台だけに、少し待ってから試しの通知を送る。 */
  test(endpoint: string): boolean {
    if (!this.sql.exec("SELECT 1 FROM subscriptions WHERE endpoint = ?", endpoint).toArray().length) return false;
    this.ctx.waitUntil(
      new Promise((r) => setTimeout(r, TEST_DELAY_MS)).then(() =>
        this.push(endpoint, { title: "お試しの通知です", body: "散歩が始まると、このように届きます。" }),
      ),
    );
    return true;
  }

  /** 配信サービスが受け取ったかを返す。登録がなくなっていればnull。 */
  private async push(
    endpoint: string,
    notification: { title: string; body: string },
    { topic = "walk", ttl = PUSH_TTL_SEC, navigate = `${this.env.PUBLIC_ORIGIN}/`, image }: { topic?: string | null; ttl?: number; navigate?: string; image?: string } = {},
  ): Promise<boolean | null> {
    const sub = this.sql
      .exec<{ p256dh: string; auth: string }>(
        "SELECT p256dh, auth FROM subscriptions WHERE endpoint = ?",
        endpoint,
      )
      .toArray()[0];
    if (!sub) return null;
    // Declarative Web Push の形式。対応していないブラウザでは sw.js が同じ内容を表示する。
    const payload = JSON.stringify({
      web_push: 8030,
      notification: {
        ...notification,
        lang: "ja",
        navigate,
        tag: topic ?? "photo",
      },
      image, // sw.js だけが使う
    });
    let req;
    try {
      req = await webpush.generateRequestDetails({ endpoint, keys: sub }, payload, {
        TTL: ttl,
        urgency: "high",
        topic: topic ?? undefined,
        vapidDetails: {
          subject: this.env.PUBLIC_ORIGIN,
          publicKey: this.env.VAPID_PUBLIC_KEY,
          privateKey: this.env.VAPID_PRIVATE_KEY,
        },
      });
    } catch (e) {
      this.logPush(endpoint, `build error ${e}`);
      return false;
    }
    try {
      const res = await fetch(req.endpoint, {
        method: req.method,
        headers: req.headers as Record<string, string>,
        body: req.body,
      });
      this.logPush(endpoint, res.ok ? `status=${res.status}` : `failed status=${res.status} ${await res.text()}`);
      if (res.status === 404 || res.status === 410) this.unsubscribe(endpoint);
      return res.ok;
    } catch (e) {
      this.logPush(endpoint, `failed ${e}`);
      return false;
    }
  }

  private countNotice(ok: boolean): void {
    const column = ok ? "accepted" : "failed";
    this.sql.exec(`UPDATE notices SET ${column} = ${column} + 1 WHERE at = (SELECT max(at) FROM notices)`);
  }

  /** 通知の送信結果もAtomのログと並べて残す。サーバーの行は版を0とする。個人の宛先は書かない。 */
  private logPush(endpoint: string, result: string): void {
    this.sql.exec(
      "INSERT INTO logs (at, version, line) VALUES (?, 0, ?)",
      Date.now(),
      `push ${new URL(endpoint).hostname} ${result}`.slice(0, 200),
    );
  }
}
