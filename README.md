# 犬の散歩の通知

飼い主が犬の散歩に出ると、友達のスマホに通知が届く。散歩中は、友達がサイトから通話をかけたり、犬の写真をリクエストしたりできる。

## 全体の図

```mermaid
flowchart TB
  tile["犬のTile<br/>(Bluetoothトラッカー)"]
  atom["Atom S3 Lite<br/>(自宅のマイコン)"]
  iphone["飼い主のiPhone<br/>アプリ「散歩」"]
  server["サーバー<br/>(Cloudflare Workers)"]
  browser["友達のブラウザ"]

  tile -. "Bluetooth" .-> atom
  tile -. "Bluetooth" .-> iphone
  atom -- "Tileの在宅・外出" --> server
  iphone <-- "外出、残り時間、写真<br/>着信、写真のリクエスト" --> server
  server <-- "通知、散歩の状態、写真<br/>発信、写真のリクエスト" --> browser
  iphone <-. "通話の音声" .-> browser
```

通話の音声はWebRTCでブラウザとiPhoneを直接つなぐ。直接つながらないときはCloudflareのTURNサーバーで中継する。

## 散歩の判定

犬の散歩は家族がすることもある。そこで「犬が出た」と「飼い主が出た」がほぼ同時のときだけ、飼い主の散歩とみなす。

```mermaid
flowchart TD
  A["犬が出た<br/>AtomがTileを<br/>5分受信しない"] --> C{"ほぼ同時?"}
  B["飼い主が出た<br/>iPhoneが家のWi-Fiから<br/>切れて、家を離れた"] --> C
  C -- "はい" --> D["飼い主の散歩<br/>友達に通知する"]
  C -- "いいえ" --> E["家族の散歩か外出<br/>通知しない"]
```

- **ほぼ同時**: 飼い主が出た時刻が、犬が出た時刻の3分前から10分後までに入ること。
- **早めの判定**: iPhoneのそばにもTileがあると分かれば、5分を待たず約2分で散歩とみなす。
- **予備のボタン**: Atomのボタンを短く押しても、散歩を始められる。

## 散歩の流れ

```mermaid
sequenceDiagram
  participant T as 犬のTile
  participant A as Atom (家)
  participant P as 飼い主のiPhone
  participant S as サーバー
  participant F as 友達

  Note over T,P: 犬と飼い主が家を出る
  P->>S: 家を出た
  A->>S: Tileを受信しなくなった
  S->>F: 通知「〇〇が犬の散歩に出ました」
  loop 散歩中
    P->>S: 向かっているルートと残り時間 (位置は送らない)
    F->>S: 通話の発信、写真のリクエスト
    S->>P: 着信、写真のリクエスト
    P->>S: 応答、写真
    S->>F: 通話がつながる、写真が届く
  end
  Note over T,P: 帰宅
  T-->>A: Bluetoothの受信が再開
  A->>S: Tileが戻った
  Note over S,F: サイトの「散歩中」表示を終了
```

## フォルダ

| フォルダ | 動く場所 | 内容 | 言語 |
|---|---|---|---|
| [walk-server](walk-server) | Cloudflare | 散歩の判定、サイト、通知、通話の接続、写真の送受信 | TypeScript |
| [walk-detector](walk-detector) | 自宅のAtom S3 Lite | TileのBluetoothを受信し、出発と帰宅をサーバーに送信 | C++ (PlatformIO) |
| [walk-app](walk-app) | 飼い主のiPhone | 外出の検知、ルートと残り時間の推定、通話、写真 | Swift (SwiftUI) |

使い方と細かい仕様は、サーバーとアプリのフォルダにあるREADMEに書いてある。

## 自分用に使うには

必要なもの: Tile、M5Stack Atom S3 Lite、iPhone、Xcodeの入ったMac、Cloudflareのアカウント、有料のApple Developer Program (通話の着信に使う)

1. [サーバー](walk-server/README.md)の `wrangler.jsonc` に自分の名前やサイトの住所を書き、公開する
2. `walk-detector` をPlatformIOでAtomに書き込み、Wi-Fiとサーバーの接続コードを設定する。ボタンを3秒長押しするとTileを登録する
3. [アプリ](walk-app/README.md)のTeamとBundle Identifierを変えてiPhoneに入れ、自宅、接続コード、散歩ルートを登録する

## GitHubに入れないもの

トークンや鍵 (`secrets.json`、`links.txt`、`*.p8` など) と、iPhoneから取り出したデータ (自宅の位置を含む) は入れない。Wi-Fiの設定はAtomの中、自宅の位置とルートの座標はiPhoneの中に保存し、サーバーには送らない。
