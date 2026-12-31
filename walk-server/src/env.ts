import type { Walk } from "./walk";

export interface Env {
  WALK: DurableObjectNamespace<Walk>;
  ASSETS: Fetcher;
  OWNER_NAME: string;
  /** 使い方の名前から開く、本人のプロフィール。空ならリンクにしない。 */
  OWNER_URL: string;
  /** 友達に見せるサイトの住所。通知を押すとここを開く。 */
  PUBLIC_ORIGIN: string;
  /** 住所を変えたときの、前のホスト名。トップだけ新しい住所へ転送する。 */
  OLD_HOST?: string;
  SUBSCRIBE_LIMIT: RateLimit;
  INVITE_CODE: string;
  /** Atomが使う合言葉。 */
  DEVICE_TOKEN: string;
  /** 本人のiPhoneが使う合言葉。 */
  OWNER_TOKEN: string;
  /** ログの閲覧と、Atomのプログラムの配布に使う合言葉。 */
  ADMIN_TOKEN: string;
  /** ログと内部状態の閲覧だけができる合言葉。自動分析に渡す。 */
  READ_TOKEN: string;
  VAPID_PUBLIC_KEY: string;
  VAPID_PRIVATE_KEY: string;
  /** 着信の通知を送るアプリのID。 */
  APP_BUNDLE_ID: string;
  /** 1つの接続元からの発信の回数制限。 */
  CALL_LIMIT: RateLimit;
  /** 1つの接続元からの写真のおねだりの回数制限。 */
  PHOTO_LIMIT: RateLimit;
  /** AppleのVoIP通知の鍵。なければ通話のボタンを出さない。 */
  APNS_KEY?: string;
  APNS_KEY_ID?: string;
  APNS_TEAM_ID?: string;
  /** 音声の中継 (Cloudflare Realtime TURN) の鍵。 */
  TURN_KEY_ID?: string;
  TURN_KEY_TOKEN?: string;
  /** テスト用。Appleの代わりにつなぐ先。 */
  APNS_ORIGIN?: string;
  /** テスト用。通知の送り先として追加で許可するオリジン。 */
  EXTRA_PUSH_ORIGIN?: string;
}
