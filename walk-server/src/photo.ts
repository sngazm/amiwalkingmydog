import { cleanName } from "./call";

/**
 * 散歩中の、犬の写真のおねだり。
 *
 * 1. 友達が散歩中にせびる。ブラウザは自分で作った番号 (client) だけを名乗る
 * 2. アプリが散歩中に30秒ごとに読む状態に、待っている人が載る
 * 3. 本人が写真を送ると、選んだ人だけに写真のありかを渡し、登録があれば通知もする
 *
 * 4. 友達が写真を見ると既読になり、絵文字を1つ付けられる。本人のアプリは、どちらも状態と一緒に読む
 *
 * 写真の番号は推測できない長さにし、番号を知っている人だけが見られる。
 * 誰が見たかは、おねだりの番号 (request) で見分ける。これも、せびった人の端末と通知のリンクだけに渡す。
 */

/** 写真を残す時間。 */
export const PHOTO_KEEP_MS = 3 * 24 * 60 * 60 * 1000;
/** 帰ってからも送れるよう、おねだりを残す時間。 */
const REQUEST_KEEP_MS = 12 * 60 * 60 * 1000;
/** 1枚の通知は1回の処理で送るので、無料プランの上限 (50件) より少なくする。 */
const MAX_WAITING = 30;
/** SQLiteの1行 (2MB) に収まる大きさ。 */
export const MAX_PHOTO_BYTES = 1_900_000;
const MAX_SHOWN = 5;
/** 通知を試す回数と、送り直すまでの間。 */
const MAX_TRIES = 3;
const RETRY_MS = 60 * 1000;
/** 本人のアプリに見せる、送った写真の枚数。 */
const MAX_SENT = 20;
/** 写真に添える一言の文字数。 */
export const MAX_COMMENT = 100;

export interface PhotoRequest {
  id: string;
  name: string;
  at: number;
}

export interface MyPhotos {
  /** 送られるのを待っているか。 */
  waiting: boolean;
  /** 届いた写真。新しい順。 */
  photos: { id: string; at: number; comment: string | null; request: string; seen: boolean; emoji: string | null }[];
}

/** 送った写真と、受け取った人の様子。 */
export interface SentPhoto {
  id: string;
  at: number;
  comment: string | null;
  to: {
    id: string;
    name: string;
    /** 通知の結果。noneは通知を登録していない人。 */
    push: "ok" | "trying" | "failed" | "none";
    seenAt: number | null;
    emoji: string | null;
  }[];
}

export class PhotoDesk {
  constructor(private sql: SqlStorage) {
    sql.exec(`
      CREATE TABLE IF NOT EXISTS photos (id TEXT PRIMARY KEY, at INTEGER NOT NULL, data BLOB NOT NULL);
      CREATE TABLE IF NOT EXISTS photo_requests (
        id TEXT PRIMARY KEY,
        client TEXT NOT NULL,
        name TEXT NOT NULL,
        endpoint TEXT,
        at INTEGER NOT NULL,
        photo TEXT
      );
      CREATE TABLE IF NOT EXISTS photo_pushes (request TEXT PRIMARY KEY, tries INTEGER NOT NULL, at INTEGER NOT NULL, done INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS photo_marks (request TEXT PRIMARY KEY, seen_at INTEGER NOT NULL, emoji TEXT);
      CREATE TABLE IF NOT EXISTS photo_comments (photo TEXT PRIMARY KEY, text TEXT NOT NULL);
      CREATE INDEX IF NOT EXISTS photo_requests_client ON photo_requests (client);
    `);
  }

  /** 古いものを消す。Atomの定期連絡のたびにも呼ぶので、誰も見なくても消える。 */
  clean(): void {
    const now = Date.now();
    this.sql.exec("DELETE FROM photos WHERE at < ?", now - PHOTO_KEEP_MS);
    this.sql.exec("DELETE FROM photo_comments WHERE photo NOT IN (SELECT id FROM photos)");
    this.sql.exec("DELETE FROM photo_requests WHERE photo IS NULL AND at < ?", now - REQUEST_KEEP_MS);
    this.sql.exec("DELETE FROM photo_requests WHERE photo IS NOT NULL AND photo NOT IN (SELECT id FROM photos)");
    this.sql.exec("DELETE FROM photo_pushes WHERE request NOT IN (SELECT id FROM photo_requests)");
    this.sql.exec("DELETE FROM photo_marks WHERE request NOT IN (SELECT id FROM photo_requests)");
  }

  waiting(): PhotoRequest[] {
    return this.sql
      .exec<{ id: string; name: string; at: number }>(
        "SELECT id, name, at FROM photo_requests WHERE photo IS NULL AND at > ? ORDER BY at",
        Date.now() - REQUEST_KEEP_MS,
      )
      .toArray();
  }

  /** 1人が同時に待てるのは1枚。待っている間にもう一度呼ぶと、名前と通知の宛先だけを直す。名前は必須。 */
  ask(client: string, name: unknown, endpoint: string | null, open: boolean): "ok" | "nameless" | "closed" | "full" {
    this.clean();
    const as = cleanName(name);
    const mine = this.sql
      .exec<{ id: string }>("SELECT id FROM photo_requests WHERE client = ? AND photo IS NULL", client)
      .toArray()[0];
    if (mine) {
      this.sql.exec("UPDATE photo_requests SET name = coalesce(nullif(?, ''), name), endpoint = ? WHERE id = ?", as, endpoint, mine.id);
      return "ok";
    }
    if (!as) return "nameless";
    if (!open) return "closed";
    if (this.waiting().length >= MAX_WAITING) return "full";
    this.sql.exec(
      "INSERT INTO photo_requests (id, client, name, endpoint, at) VALUES (?, ?, ?, ?, ?)",
      crypto.randomUUID(),
      client,
      as,
      endpoint,
      Date.now(),
    );
    return "ok";
  }

  /** requestは通知のリンクに入っている番号。せびったのとは別のブラウザで開いても、その写真を見られる。 */
  mine(client: string, request: string): MyPhotos {
    this.clean();
    const rows = this.sql
      .exec<{ request: string; photo: string | null; at: number | null; comment: string | null; seen: number | null; emoji: string | null }>(
        `SELECT r.id AS request, r.photo, p.at, c.text AS comment, m.seen_at AS seen, m.emoji FROM photo_requests r
         LEFT JOIN photos p ON p.id = r.photo LEFT JOIN photo_comments c ON c.photo = p.id LEFT JOIN photo_marks m ON m.request = r.id
         WHERE r.client = ? OR r.id = ? ORDER BY p.at DESC`,
        client,
        request,
      )
      .toArray();
    return {
      waiting: rows.some((r) => !r.photo),
      photos: rows
        .flatMap((r) => (r.photo && r.at ? [{ id: r.photo, at: r.at, comment: r.comment, request: r.request, seen: r.seen !== null, emoji: r.emoji }] : []))
        .slice(0, MAX_SHOWN),
    };
  }

  /** 写真が届いた人だけが付けられる。 */
  private received(request: string): boolean {
    this.clean();
    return this.sql.exec("SELECT 1 FROM photo_requests WHERE id = ? AND photo IS NOT NULL", request).toArray().length > 0;
  }

  /** 既読の時刻は、最初に見たときのまま変えない。 */
  see(request: string): boolean {
    if (!this.received(request)) return false;
    this.sql.exec("INSERT OR IGNORE INTO photo_marks VALUES (?, ?, NULL)", request, Date.now());
    return true;
  }

  /** nullで取り消す。 */
  react(request: string, emoji: string | null): boolean {
    if (!this.see(request)) return false;
    this.sql.exec("UPDATE photo_marks SET emoji = ? WHERE request = ?", emoji, request);
    return true;
  }

  /** 送った写真。新しい順。 */
  sent(): SentPhoto[] {
    const rows = this.sql
      .exec<{ photo: string; sent: number; comment: string | null; id: string; name: string; endpoint: string | null; tries: number | null; done: number | null; seenAt: number | null; emoji: string | null }>(
        `SELECT p.id AS photo, p.at AS sent, c.text AS comment, r.id, r.name, r.endpoint, u.tries, u.done, m.seen_at AS seenAt, m.emoji
         FROM (SELECT id, at FROM photos WHERE at > ? ORDER BY at DESC LIMIT ?) p
         JOIN photo_requests r ON r.photo = p.id
         LEFT JOIN photo_comments c ON c.photo = p.id
         LEFT JOIN photo_pushes u ON u.request = r.id
         LEFT JOIN photo_marks m ON m.request = r.id
         ORDER BY p.at DESC, r.at`,
        Date.now() - PHOTO_KEEP_MS,
        MAX_SENT,
      )
      .toArray();
    const out = new Map<string, SentPhoto>();
    for (const { photo, sent, comment, id, name, endpoint, tries, done, seenAt, emoji } of rows) {
      const push = !endpoint ? "none" : done ? "ok" : (tries ?? 0) >= MAX_TRIES ? "failed" : "trying";
      if (!out.has(photo)) out.set(photo, { id: photo, at: sent, comment, to: [] });
      out.get(photo)!.to.push({ id, name, push, seenAt, emoji });
    }
    return [...out.values()];
  }

  /** 選んだ人に写真を渡す。もう渡した人は数えないので、送り直しても二重に届かない。 */
  send(to: string[], data: ArrayBuffer, comment: string): number {
    this.clean();
    const photo = crypto.randomUUID();
    let sent = 0;
    for (const id of to) {
      sent += this.sql
        .exec("UPDATE photo_requests SET photo = ? WHERE id = ? AND photo IS NULL RETURNING id", photo, id)
        .toArray().length;
    }
    if (sent) {
      this.sql.exec("INSERT INTO photos VALUES (?, ?, ?)", photo, Date.now(), data);
      if (comment) this.sql.exec("INSERT INTO photo_comments VALUES (?, ?)", photo, comment);
    }
    return sent;
  }

  /** 写真を渡したのに、まだ通知が受け取られていない相手。返した分は、1回試したと数える。 */
  takeUnnotified(): { request: string; endpoint: string; photo: string; comment: string | null }[] {
    const now = Date.now();
    const due = this.sql
      .exec<{ request: string; endpoint: string; photo: string; comment: string | null }>(
        `SELECT r.id AS request, r.endpoint, r.photo, c.text AS comment FROM photo_requests r
         JOIN photos ON photos.id = r.photo
         LEFT JOIN photo_comments c ON c.photo = r.photo
         LEFT JOIN photo_pushes p ON p.request = r.id
         WHERE r.endpoint IS NOT NULL AND (p.request IS NULL OR (p.done = 0 AND p.tries < ? AND p.at < ?))
         LIMIT ?`,
        MAX_TRIES,
        now - RETRY_MS,
        MAX_WAITING,
      )
      .toArray();
    for (const { request } of due) {
      this.sql.exec(
        "INSERT INTO photo_pushes VALUES (?, 1, ?, 0) ON CONFLICT (request) DO UPDATE SET tries = tries + 1, at = excluded.at",
        request,
        now,
      );
    }
    return due;
  }

  notified(request: string): void {
    this.sql.exec("UPDATE photo_pushes SET done = 1 WHERE request = ?", request);
  }

  /** 通知の登録がなくなっていた。サイトを開けば写真は見られる。 */
  unreachable(request: string): void {
    this.sql.exec("UPDATE photo_requests SET endpoint = NULL WHERE id = ?", request);
  }

  photo(id: string): ArrayBuffer | null {
    this.clean();
    return this.sql.exec<{ data: ArrayBuffer }>("SELECT data FROM photos WHERE id = ?", id).toArray()[0]?.data ?? null;
  }
}
