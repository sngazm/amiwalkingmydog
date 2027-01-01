import { createHash, timingSafeEqual } from "node:crypto";
import { isEmoji } from "./emoji";
import type { Env } from "./env";
import { page } from "./page";
import { MAX_COMMENT, MAX_PHOTO_BYTES } from "./photo";
import { MAX_WORD } from "./walk";
import type { LiveReport, PastWalk, RouteReport, Subscription, Walk } from "./walk";

export { Walk } from "./walk";

const PUSH_HOSTS = [
  /^web\.push\.apple\.com$/,
  /^fcm\.googleapis\.com$/,
  /^updates\.push\.services\.mozilla\.com$/,
  /\.notify\.windows\.com$/,
];

function same(a: string, b: string): boolean {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return y.length > 0 && x.length === y.length && timingSafeEqual(x, y);
}

function allowedEndpoint(raw: unknown, env: Env): raw is string {
  if (typeof raw !== "string" || raw.length > 2000) return false;
  try {
    const url = new URL(raw);
    if (env.EXTRA_PUSH_ORIGIN && url.origin === env.EXTRA_PUSH_ORIGIN) return true;
    return url.protocol === "https:" && PUSH_HOSTS.some((h) => h.test(url.hostname));
  } catch {
    return false;
  }
}

function isSubscription(v: any, env: Env): v is Subscription {
  const key = (k: unknown) => typeof k === "string" && /^[\w-]{16,200}=*$/.test(k);
  return allowedEndpoint(v?.endpoint, env) && key(v?.keys?.p256dh) && key(v?.keys?.auth);
}

const notFound = () => new Response("Not found", { status: 404 });
const unauthorized = () => new Response("Unauthorized", { status: 401 });
/** 改行や続いた空白を1つの空白にまとめる。 */
const oneLine = (text: string) => text.replace(/[\s\p{Cc}]+/gu, " ").trim();
const badRequest = () => new Response("Bad request", { status: 400 });

/** 推測できない番号。写真やおねだりに付ける。 */
const ID = /^[\w-]{30,64}$/;

const MAX_REMAINING_SEC = 6 * 60 * 60;

const isRouteName = (n: unknown) => n === null || (typeof n === "string" && n.length > 0 && n.length <= 40);

function isPastWalk(v: any): v is PastWalk {
  const { startedAt, endedAt, route } = v ?? {};
  return Number.isInteger(startedAt) && Number.isInteger(endedAt) && 0 < startedAt && startedAt < endedAt && endedAt <= Date.now() && isRouteName(route);
}

function isRoute(v: any): v is RouteReport {
  const sec = (n: unknown) => typeof n === "number" && n >= 0 && n <= MAX_REMAINING_SEC;
  return isRouteName(v?.name) && sec(v.minSec) && sec(v.maxSec) && v.minSec <= v.maxSec;
}

function isDevice(v: any): v is { token: string; sandbox: boolean; accepting: boolean } {
  return (
    typeof v?.token === "string" &&
    /^[0-9a-f]{64,200}$/.test(v.token) &&
    typeof v.sandbox === "boolean" &&
    typeof v.accepting === "boolean"
  );
}

function isLive(v: any): v is LiveReport {
  const num = (n: unknown, lo: number, hi: number) => typeof n === "number" && n >= lo && n <= hi;
  const rssi = (n: unknown) => num(n, -200, 100);
  const day = 24 * 60 * 60;
  return (
    num(v?.version, 1, 1e6) &&
    ["unknown", "home", "away"].includes(v.state) &&
    typeof v.learned === "boolean" &&
    typeof v.manual === "boolean" &&
    num(v.lastSeenMs, 0, 2 ** 32) &&
    num(v.hits, 0, 255) &&
    rssi(v.wifiRssi) &&
    num(v.rule?.awaySec, 0, day) &&
    num(v.rule.returnHits, 0, 255) &&
    num(v.rule.returnWindowSec, 0, day) &&
    Array.isArray(v.seen) &&
    v.seen.length <= 100 &&
    v.seen.every((s: any) => Array.isArray(s) && num(s[0], 0, 2 ** 32) && rssi(s[1]))
  );
}

const isWebSocket = (r: Request) => r.headers.get("upgrade")?.toLowerCase() === "websocket";

type WalkStub = DurableObjectStub<Walk>;

const MAX_LOG_BYTES = 64 * 1024;
const MAX_FIRMWARE_BYTES = 0x330000; // Atomのプログラム領域の大きさ

/** 0以上の整数だけを受け付ける。 */
function count(raw: string | null): number | null {
  return raw !== null && /^\d{1,15}$/.test(raw) ? Number(raw) : null;
}

async function device(request: Request, url: URL, walk: WalkStub): Promise<Response> {
  switch (`${request.method} ${url.pathname}`) {
    case "POST /api/device/state": {
      const data = await request.json<any>().catch(() => null);
      if (
        typeof data?.away !== "boolean" ||
        typeof data.manual !== "boolean" ||
        !Number.isFinite(data.lastSeenSec) ||
        data.lastSeenSec < 0
      ) {
        return badRequest();
      }
      const { away, manual, lastSeenSec } = data;
      return Response.json(await walk.deviceReport({ away, manual, lastSeenSec }));
    }
    case "POST /api/device/live": {
      const data = await request.json<any>().catch(() => null);
      if (!isLive(data)) return badRequest();
      const watched = await walk.liveReport(data);
      return new Response(null, { status: 204, headers: { "x-watch": watched ? "1" : "0" } });
    }
    // 本文は1行ごとに「起動からのミリ秒<TAB>内容」。応答のヘッダーで配布中の版を知らせる。
    case "POST /api/device/logs": {
      const version = count(url.searchParams.get("version"));
      const uptime = count(url.searchParams.get("uptime"));
      const text = await request.text();
      if (version === null || uptime === null || text.length > MAX_LOG_BYTES) return badRequest();
      const lines = text.split("\n").flatMap((l) => {
        const m = l.match(/^(\d{1,15})\t(.+)$/);
        return m ? [{ ms: Number(m[1]), text: m[2] }] : [];
      });
      await walk.addLogs(version, uptime, lines);
      return new Response(null, {
        status: 204,
        headers: { "x-firmware": String(await walk.firmwareVersion()) },
      });
    }
    case "GET /api/device/firmware": {
      const fw = await walk.firmware();
      if (!fw) return notFound();
      return new Response(fw.data, {
        headers: {
          "content-type": "application/octet-stream",
          "content-length": String(fw.data.byteLength),
          "cache-control": "no-store, no-transform",
          "x-md5": fw.md5,
        },
      });
    }
  }
  return notFound();
}

async function admin(request: Request, url: URL, walk: WalkStub): Promise<Response> {
  switch (`${request.method} ${url.pathname}`) {
    case "GET /api/admin/logs": {
      const after = count(url.searchParams.get("after") ?? "0");
      if (after === null) return badRequest();
      return Response.json(await walk.logs(after, 5000));
    }
    case "GET /api/admin/state":
      return Response.json(await walk.debugState());
    case "POST /api/admin/walks": {
      const data = await request.json<any>().catch(() => null);
      if (!isPastWalk(data)) return badRequest();
      await walk.addPastWalk({ startedAt: data.startedAt, endedAt: data.endedAt, route: data.route });
      return new Response(null, { status: 204 });
    }
    case "DELETE /api/admin/walks": {
      const startedAt = count(url.searchParams.get("startedAt"));
      if (startedAt === null) return badRequest();
      return (await walk.removePastWalk(startedAt)) ? new Response(null, { status: 204 }) : notFound();
    }
    case "PUT /api/admin/firmware": {
      const version = count(url.searchParams.get("version"));
      const data = await request.arrayBuffer();
      const magic = new Uint8Array(data)[0] === 0xe9; // ESP32のプログラムの先頭
      if (!version || !magic || data.byteLength > MAX_FIRMWARE_BYTES) return badRequest();
      const md5 = createHash("md5").update(new Uint8Array(data)).digest("hex");
      await walk.setFirmware(version, md5, data);
      return Response.json({ version, md5, bytes: data.byteLength });
    }
    case "DELETE /api/admin/firmware":
      await walk.clearFirmware();
      return new Response(null, { status: 204 });
  }
  return notFound();
}

export default {
  async fetch(request, env): Promise<Response> {
    const url = new URL(request.url);
    const walk = env.WALK.get(env.WALK.idFromName("main"));
    const body = () => request.json<any>().catch(() => null);

    const authorized = (token: string) =>
      same(request.headers.get("authorization")?.replace(/^Bearer /, "") ?? "", token ?? "");

    if (url.pathname.startsWith("/api/device/")) {
      if (!authorized(env.DEVICE_TOKEN)) return unauthorized();
      return device(request, url, walk);
    }
    if (url.pathname.startsWith("/api/admin/")) {
      const readOnly = request.method === "GET" && authorized(env.READ_TOKEN);
      if (!readOnly && !authorized(env.ADMIN_TOKEN)) return unauthorized();
      return admin(request, url, walk);
    }
    if (url.pathname.startsWith("/api/owner/")) {
      if (!authorized(env.OWNER_TOKEN)) return unauthorized();
      switch (`${request.method} ${url.pathname}`) {
        case "POST /api/owner/left":
          return Response.json(await walk.ownerLeft());
        case "POST /api/owner/near": {
          const data = await body();
          const sec = data?.leftSec;
          if (sec !== null && !(typeof sec === "number" && sec >= 0 && sec <= 3600)) return badRequest();
          return Response.json(await walk.tileNear(sec));
        }
        case "GET /api/owner/status":
          return Response.json(await walk.ownerStatus());
        // Atomの置き場所を調整する画面用。読まれている間だけAtomが2秒ごとに送る。
        case "GET /api/owner/live":
          return Response.json(await walk.live());
        case "POST /api/owner/route": {
          const data = await request.json<any>().catch(() => undefined);
          if (data !== null && !isRoute(data)) return badRequest();
          return Response.json(await walk.setRoute(data));
        }
        case "GET /api/owner/audience":
          return Response.json(await walk.audience());
        case "POST /api/owner/trial": {
          const data = await body();
          if (typeof data?.on !== "boolean") return badRequest();
          return Response.json(await walk.setTrial(data.on));
        }
        case "POST /api/owner/word": {
          const data = await body();
          if (typeof data?.text !== "string") return badRequest();
          const text = oneLine(data.text);
          if ([...text].length > MAX_WORD) return badRequest();
          return Response.json(await walk.setWord(text));
        }
        case "POST /api/owner/hint":
          return Response.json(await walk.hint());
        // 本文はJPEG。toは写真を渡すおねだりの番号を、カンマで並べたもの。
        // x-commentは添える一言をURLの形に符号化したもの。住所に入れると記録に残るので、見出しで受け取る。
        case "POST /api/owner/photo": {
          const to = (url.searchParams.get("to") ?? "").split(",").filter((id) => ID.test(id));
          const data = await request.arrayBuffer();
          const head = new Uint8Array(data.slice(0, 3));
          const jpeg = head[0] === 0xff && head[1] === 0xd8 && head[2] === 0xff;
          let comment = "";
          try {
            comment = oneLine(decodeURIComponent(request.headers.get("x-comment") ?? ""));
          } catch {
            return badRequest();
          }
          if ([...comment].length > MAX_COMMENT) return badRequest();
          if (!to.length || to.length > 100 || !jpeg || data.byteLength > MAX_PHOTO_BYTES) return badRequest();
          return Response.json(await walk.sendPhoto(to, data, comment));
        }
        case "POST /api/owner/cancel":
          return Response.json(await walk.cancel());
        case "POST /api/owner/device": {
          const data = await request.json<any>().catch(() => null);
          if (!isDevice(data)) return badRequest();
          await walk.setDevice(data);
          return new Response(null, { status: 204 });
        }
        case "GET /api/owner/call":
          if (!isWebSocket(request)) return badRequest();
          return walk.fetch(new Request(`https://walk/owner${url.search}`, request));
      }
      return notFound();
    }

    // 前の住所。登録済みの端末が使う /sw.js や /status などは、そのまま動かす。
    if (env.OLD_HOST && url.hostname === env.OLD_HOST && url.pathname === "/") {
      return Response.redirect(`${env.PUBLIC_ORIGIN}/`, 302);
    }

    const shot = request.method === "GET" && url.pathname.match(/^\/photo\/([\w-]{30,64})$/);
    if (shot) {
      const data = await walk.photo(shot[1]);
      if (!data) return notFound();
      return new Response(data, {
        headers: { "content-type": "image/jpeg", "cache-control": "private, max-age=3600", "x-content-type-options": "nosniff", "x-robots-tag": "noindex" },
      });
    }

    // ページは誰でも見られる。招待制だった頃の /j/<招待コード> のリンクも同じページとして残す。
    const invited = url.pathname.match(/^\/j\/([\w-]+)(\/.*)?$/);
    if (invited && !same(invited[1], env.INVITE_CODE ?? "")) return notFound();
    const base = invited ? `/j/${invited[1]}` : "";
    const route = `${request.method} ${invited ? (invited[2] ?? "/") : url.pathname}`;

    switch (route) {
      case "GET /":
        return page({ base, ownerName: env.OWNER_NAME, ownerUrl: env.OWNER_URL, host: new URL(env.PUBLIC_ORIGIN).host, vapidKey: env.VAPID_PUBLIC_KEY, callEnabled: !!env.APNS_KEY });
      case "GET /manifest.webmanifest":
        return Response.json(
          {
            name: `${env.OWNER_NAME}の犬の散歩`,
            short_name: `${env.OWNER_NAME}の犬の散歩`,
            lang: "ja",
            start_url: base || "/",
            scope: "/",
            display: "standalone",
            background_color: "#eef1ec",
            theme_color: "#eef1ec",
            icons: [
              { src: "/icon-192.png", sizes: "192x192", type: "image/png" },
              { src: "/icon-512.png", sizes: "512x512", type: "image/png" },
            ],
          },
          { headers: { "content-type": "application/manifest+json", "cache-control": "no-store" } },
        );
      case "GET /status":
        return Response.json(await walk.status(), { headers: { "cache-control": "no-store" } });
      case "GET /photos": {
        const client = request.headers.get("x-client") ?? "";
        const link = request.headers.get("x-request") ?? "";
        if (![client, link].some((v) => v) || ![client, link].every((v) => !v || ID.test(v))) return badRequest();
        return Response.json(await walk.myPhotos(client, link), { headers: { "cache-control": "no-store" } });
      }
      case "POST /photos/seen": {
        const data = await body();
        if (typeof data?.request !== "string" || !ID.test(data.request)) return badRequest();
        return (await walk.seePhoto(data.request)) ? new Response(null, { status: 204 }) : notFound();
      }
      case "POST /photos/react": {
        const data = await body();
        if (typeof data?.request !== "string" || !ID.test(data.request)) return badRequest();
        if (data.emoji !== null && !isEmoji(data.emoji)) return badRequest();
        return (await walk.reactPhoto(data.request, data.emoji)) ? new Response(null, { status: 204 }) : notFound();
      }
      case "POST /photos": {
        const ip = request.headers.get("cf-connecting-ip") ?? "";
        const { success } = await env.PHOTO_LIMIT.limit({ key: ip });
        if (!success) return new Response("Too many requests", { status: 429 });
        const data = await body();
        if (typeof data?.client !== "string" || !ID.test(data.client)) return badRequest();
        const result = await walk.askPhoto(data.client, data.name, typeof data.endpoint === "string" ? data.endpoint : null);
        return new Response(null, { status: { ok: 204, nameless: 400, closed: 409, full: 503 }[result] });
      }
      case "GET /call": {
        // ほかのサイトに埋め込まれて発信されないよう、このサイトのページからだけ受ける。
        if (!isWebSocket(request) || request.headers.get("origin") !== url.origin) return badRequest();
        const ip = request.headers.get("cf-connecting-ip") ?? "";
        const { success } = await env.CALL_LIMIT.limit({ key: ip });
        if (!success) return new Response("Too many requests", { status: 429 });
        return walk.fetch(new Request("https://walk/call", request));
      }
      case "POST /subscribe": {
        const ip = request.headers.get("cf-connecting-ip") ?? "";
        const { success } = await env.SUBSCRIBE_LIMIT.limit({ key: ip });
        if (!success) return new Response("Too many requests", { status: 429 });
        const data = await body();
        if (!isSubscription(data, env)) return badRequest();
        const ok = await walk.subscribe(data);
        return new Response(null, { status: ok ? 204 : 409 });
      }
      case "POST /test": {
        const ip = request.headers.get("cf-connecting-ip") ?? "";
        const { success } = await env.SUBSCRIBE_LIMIT.limit({ key: ip });
        if (!success) return new Response("Too many requests", { status: 429 });
        const data = await body();
        if (typeof data?.endpoint !== "string") return badRequest();
        return (await walk.test(data.endpoint)) ? new Response(null, { status: 202 }) : notFound();
      }
      case "POST /unsubscribe": {
        const data = await body();
        if (typeof data?.endpoint !== "string") return badRequest();
        await walk.unsubscribe(data.endpoint);
        return new Response(null, { status: 204 });
      }
    }
    return notFound();
  },
} satisfies ExportedHandler<Env>;
