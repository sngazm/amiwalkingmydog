// 初回だけ実行する。秘密の値を作り、secrets.json に保存する。
// 招待コードを変えると友達のリンクが、VAPID鍵を変えると通知の登録が無効になる。
import { randomBytes } from "node:crypto";
import { existsSync, writeFileSync } from "node:fs";
import * as webpush from "web-push";

if (existsSync("secrets.json")) {
  console.error("secrets.json がすでにあります。上書きしません。");
  process.exit(1);
}
const vapid = webpush.generateVAPIDKeys();
const secrets = {
  INVITE_CODE: randomBytes(12).toString("base64url"),
  DEVICE_TOKEN: randomBytes(24).toString("base64url"),
  OWNER_TOKEN: randomBytes(24).toString("base64url"),
  ADMIN_TOKEN: randomBytes(24).toString("base64url"),
  READ_TOKEN: randomBytes(24).toString("base64url"),
  VAPID_PUBLIC_KEY: vapid.publicKey,
  VAPID_PRIVATE_KEY: vapid.privateKey,
};
writeFileSync("secrets.json", JSON.stringify(secrets, null, 2) + "\n", { mode: 0o600 });
console.log("secrets.json を作りました。");
