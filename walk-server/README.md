# 散歩サーバー

Cloudflare Workersで動く。状態、通知の登録、Atomのログ、配布用プログラムを1つのDurable Objectに保存する。

## 公開
1. `npm install`
2. `npx wrangler login`
3. `npm run keys` (初回だけ。`secrets.json` ができる。人に見せない)
4. `wrangler.jsonc` の `vars` を自分の値に書き換える。書き換えたものをGitHubに上げたくなければ `wrangler.local.jsonc` に写して書き換え、公開のときに `-c wrangler.local.jsonc` を付ける
5. `npx wrangler deploy --secrets-file secrets.json`

- 友達に見せるサイト: `PUBLIC_ORIGIN` に書いた住所。誰でも見られる
- ログを見る `logs.mjs` は、環境変数 `SANPO_URL` にサーバーの住所を渡す
- 招待制だった頃の `/j/<INVITE_CODE>` も同じページを返す
- Atomに入れる接続コード: `https://<サーバー>/#<DEVICE_TOKEN>`

## 散歩の判定
Tileが家を出た時刻と、本人のiPhoneが家を出た時刻がほぼ同じなら本人の散歩とする (`src/judge.ts`)。
Atomのボタンで出発にした場合は、iPhoneの連絡がなくても本人の散歩とする。

Atomは5分受信が途切れるまで待つので、iPhoneから「Tileがそばにある」と届いているときは、2分で出発とする。家のWi-Fiが切れた時刻と、Tileの最後の受信が90秒以内で揃うことも条件にする。そのあと家でTileを受信し続けたら取り消す。ログには版0の `early start` / `early start undone` として残る。

## 過去の散歩
公開の `/status` とサイトに、直近3回の開始と終了の時刻、ルート名を出す。Tileが戻ったときに記録する。家族の散歩、お試し、「散歩ではない」、5分未満のものは入れない。

## API
認証は `Authorization: Bearer <合言葉>`。

| 呼び出し | 合言葉 | 用途 |
|---|---|---|
| `POST /api/owner/left` | OWNER_TOKEN | iPhoneが家を出た |
| `POST /api/owner/near` | OWNER_TOKEN | `{"leftSec": 家のWi-Fiが切れてからの秒数}`。iPhoneのそばにTileがある。`null` で取り消す |
| `GET /api/owner/status` | OWNER_TOKEN | 散歩中かどうかをアプリが確認 |
| `GET /api/owner/audience` | OWNER_TOKEN | 通知を登録している端末の数、7日間の増減、過去のお知らせの送信結果 |
| `POST /api/owner/trial` | OWNER_TOKEN | `{"on": true}` から30分の間に始まった散歩を「お試し」にする。友達に通知せず、公開の状態にも出さない |
| `POST /api/owner/word` | OWNER_TOKEN | `{"text": 意気込み}` (100文字まで、空で消す)。出発の通知の本文とサイトに出す。通知のあとに届いた分はサイトだけ。その散歩が終わると消え、お試しでは使わない |
| `POST /api/owner/hint` | OWNER_TOKEN | 「散歩をする気配が出ています」を全員に送る。30分に1回まで。散歩中とお試し中は送らず、結果で理由を返す |
| `POST /api/owner/cancel` | OWNER_TOKEN | 「散歩ではない」。散歩中をやめ、Tileが家に戻るまで始め直さない |
| `POST /api/owner/route` | OWNER_TOKEN | 向かっているルートと残り時間の見込み (`null` で消す)。位置は受け取らない |
| `GET /api/owner/live` | OWNER_TOKEN | Tileの電波の強さと判定の途中経過。読まれている間だけAtomが2秒ごとに送る |
| `POST /api/device/state` | DEVICE_TOKEN | Atomからの状態 |
| `POST /api/device/live` | DEVICE_TOKEN | 電波の強さと判定の途中経過 (普段は10秒ごと)。保存しない |
| `POST /api/device/logs` | DEVICE_TOKEN | Atomからのログ |
| `GET /api/device/firmware` | DEVICE_TOKEN | Atomが新しい版を取得 |
| `GET /api/admin/logs?after=<id>` | ADMIN_TOKEN | ログの閲覧 (14日分)。READ_TOKENでも可 |
| `GET /api/admin/state` | ADMIN_TOKEN | 内部状態の閲覧。READ_TOKENでも可 |
| `POST /api/admin/walks` | ADMIN_TOKEN | 過去の散歩を足す。`{"startedAt": ミリ秒, "endedAt": ミリ秒, "route": "ルート名"またはnull}` |
| `DELETE /api/admin/walks?startedAt=<ミリ秒>` | ADMIN_TOKEN | 過去の散歩を1件消す |
| `PUT /api/admin/firmware?version=<n>` | ADMIN_TOKEN | 新しい版の配布。約1分以内にAtomが書き換えを始める |
| `DELETE /api/admin/firmware` | ADMIN_TOKEN | 配布をやめる |

配布は本人の確認後に行う。Atomは更新後5分以内にサーバーと通信できなければ前の版に戻る。

## 通話
友達のブラウザとiPhoneアプリをつなぐ (`src/call.ts` の冒頭に手順)。散歩中だけ、同時に1件。次の秘密の値がなければ、通話のボタンを出さない。
- `APNS_KEY` (.p8の中身)、`APNS_KEY_ID`、`APNS_TEAM_ID`: 着信の通知
- `TURN_KEY_ID`、`TURN_KEY_TOKEN`: 音声の中継。なくても、直接つながる回線なら話せる

| 呼び出し | 合言葉 | 用途 |
|---|---|---|
| `GET /call` (WebSocket) | なし | 友達の発信 |
| `GET /api/owner/call?id=<id>` (WebSocket) | OWNER_TOKEN | アプリの応答 |
| `POST /api/owner/device` | OWNER_TOKEN | 着信の宛先と、受け付けるかどうか |

## 犬の写真のおねだり
散歩中だけ、友達がサイトからせびれる (`src/photo.ts` の冒頭に手順)。名前は必須。待てるのは1人1枚、全体で30人まで。おねだりは12時間、写真は3日で消える。写真は推測できない番号のURLで、知っている人だけが見られる。

| 呼び出し | 合言葉 | 用途 |
|---|---|---|
| `POST /photos` | なし | せびる。`{"client": 端末の番号, "name": 名前 (空なら400), "endpoint": 通知の宛先またはnull}` |
| `GET /photos` | `x-client: 端末の番号` か `x-request: おねだりの番号` | 待っているかと、届いた写真、付けた絵文字 |
| `POST /photos/seen` | なし | 写真を見た。`{"request": おねだりの番号}` |
| `POST /photos/react` | なし | 絵文字を1つ付ける。`{"request": おねだりの番号, "emoji": 絵文字ちょうど1つ、またはnull}` |
| `GET /photo/<番号>` | なし | 写真 (JPEG) |
| `POST /api/owner/photo?to=<番号,番号>` | OWNER_TOKEN | 選んだ人に写真を渡し、通知する。本文はJPEG (1.9MBまで)。添える一言 (100文字まで) は、URLの形に符号化して `x-comment` に入れる |

選べる絵文字の一覧は `public/emoji.json`。`scripts/make-emoji.mjs` で作り直せる。

待っている人は `GET /api/owner/status` などの `photoRequests` に、送った写真の既読とリアクションは `sentPhotos` に載る。

## テスト
`npm test`
