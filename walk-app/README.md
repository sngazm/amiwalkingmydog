# 散歩アプリ (iPhone)

本人のiPhoneで動かす。自宅を出たら位置の記録を始め、登録したルートのどれに向かっているかと残り時間を推定して、散歩サーバー (`../walk-server`) へ送る。位置そのものは送らない。

- `Sanpo/Core`: ルート判定。画面にもiPhoneにも依存しない。`swift test -c release -Xswiftc -enable-testing --parallel` でテストする
- `Sanpo/WalkTracker.swift`: 外出検知、位置の記録、送信
- `Sanpo/PhotoDesk.swift`: 犬の写真のおねだりを受け、選んだ人に写真を送る。既読とリアクションも読む
- `Sanpo/PhotoAlbum.swift`: 送った写真と撮った場所をiPhoneの中に残し、地図に出す。場所はサーバーに送らない
- `Sanpo/WordDesk.swift`: 出発の通知とサイトに添える意気込み
- `Sanpo/TileFinder.swift`: iPhoneのそばのTileを探す。家のWi-Fiが切れて1分後もそばにあれば、サーバーに知らせて出発の判定を早める
- `Sanpo/Log.swift`: 原因調べのための詳しい記録 (`log.txt`、`log-old.txt`)。iPhoneの中だけに置き、座標や名前は書かない
- `Sanpo/Views`: 画面

散歩の開始はサーバーが決める。アプリが自宅を出たことを知らせ、Tileもほぼ同時に出ていれば散歩とみなす。Atomのボタンは予備。家を出て10分たっても散歩中にならなければ、ただの外出とみなして記録を捨てる。

## 接続コード
`https://<サーバー>/#<OWNER_TOKEN>`。設定画面に貼り付ける。

## シミュレータでの確認
Debugビルドだけ、環境変数 `SANPO_CONNECTION` で接続コードを渡せる。

## 自分のiPhoneに入れる
Xcodeの Signing & Capabilities で、自分のTeamとBundle Identifierを設定する。Bundle Identifierは、サーバーの `APP_BUNDLE_ID` と同じにする。通話の着信にはプッシュ通知の権限が要るので、有料のApple Developer Programが必要。
