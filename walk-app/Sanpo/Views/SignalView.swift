import Charts
import SwiftUI

/// Atomに届いているTileの電波と、散歩かどうかの判定に使っている状態。
/// Atomの置き場所を決めるとき、動かしながら見る。
struct SignalView: View {
    @Environment(Store.self) private var store
    @Environment(WalkTracker.self) private var tracker
    @Environment(TileFinder.self) private var finder
    @State private var report: SignalReport?
    /// サーバーが返すのは直近2分だけなので、画面を開いている間はためておく。
    @State private var samples: [SignalReport.Sample] = []
    /// サーバーの時計との差。経過時間を正しく出すために足す。
    @State private var clockOffset: TimeInterval = 0
    @State private var error: String?

    private static let every: Duration = .seconds(2)
    private static let window: TimeInterval = 300
    /// Atomからの連絡がこれだけ途絶えたら、値を信用しない。
    private static let silent: TimeInterval = 30

    var body: some View {
        TimelineView(.periodic(from: .now, by: 1)) { context in
            let now = context.date.addingTimeInterval(clockOffset)
            List {
                if let error { Text(error).font(.subheadline).foregroundStyle(.red) }
                if let report {
                    if let device = report.device {
                        if error == nil, now.timeIntervalSince(device.at) > Self.silent {
                            Label("Atomと連絡が取れません。最後の連絡は\(ago(device.at, now))です。電源とWi-Fiを確かめてください。",
                                  systemImage: "wifi.exclamationmark")
                        }
                        if !device.learned {
                            Label("AtomにTileが登録されていません。TileをAtomに近づけ、正面のボタンを3秒長押ししてください。",
                                  systemImage: "exclamationmark.triangle")
                        }
                        // 連絡が切れている間は、Tileの電波が届いているかどうかは分からない。
                        let unsure = error != nil || now.timeIntervalSince(device.at) > Self.silent
                        signal(device, now, unsure: unsure)
                        atom(device, now, unsure: unsure)
                    } else {
                        Text("Atomからの連絡がまだありません。電源とWi-Fiを確かめてください。")
                    }
                    walk(report, now)
                } else if store.connection == nil {
                    Text("「設定」でサーバーにつなぐと、Atomの状態を見られます。")
                } else if error == nil {
                    ProgressView().frame(maxWidth: .infinity)
                }
                phone(context.date)
                tile
                events
            }
        }
        .navigationTitle("電波と判定")
        .navigationBarTitleDisplayMode(.inline)
        .task { await poll() }
        // Atomを動かしながら見るので、画面が消えないようにする。
        .onAppear {
            UIApplication.shared.isIdleTimerDisabled = true
            tracker.locate()
        }
        .onDisappear { UIApplication.shared.isIdleTimerDisabled = false }
    }

    private func poll() async {
        while !Task.isCancelled {
            if let connection = store.connection {
                do {
                    let r = try await connection.signal()
                    clockOffset = r.now.timeIntervalSinceNow
                    report = r
                    let known = Set(samples)
                    samples = (samples + r.seen.filter { !known.contains($0) })
                        .filter { r.now.timeIntervalSince($0.at) <= Self.window }
                        .sorted { $0.at < $1.at }
                    error = nil
                } catch {
                    if Task.isCancelled { return }
                    self.error = error.localizedDescription
                }
            }
            try? await Task.sleep(for: Self.every)
        }
    }

    // MARK: 電波

    @ViewBuilder
    private func signal(_ device: SignalReport.Device, _ now: Date, unsure: Bool) -> some View {
        let recent = samples.filter { now.timeIntervalSince($0.at) <= Self.window }
        let current = strength(recent, now)
        Section {
            VStack(alignment: .leading, spacing: 4) {
                HStack(alignment: .firstTextBaseline) {
                    Text(current.map(level) ?? (unsure ? "わかりません" : "届いていません")).font(.largeTitle.bold())
                    Spacer()
                    if let current { Text("\(current) dBm").font(.title3).monospacedDigit().foregroundStyle(.secondary) }
                }
                Text(device.lastSeenAt.map { "最後に届いたのは\(ago($0, now))" } ?? "まだ一度も届いていません")
                    .font(.subheadline).monospacedDigit().foregroundStyle(.secondary)
            }
            Chart(recent, id: \.self) {
                PointMark(x: .value("時刻", $0.at), y: .value("強さ", max(-100, min(-30, $0.rssi))))
                    .symbolSize(28)
                    .foregroundStyle(Color.accentColor)
            }
            .chartXScale(domain: now.addingTimeInterval(-Self.window)...now)
            .chartYScale(domain: -100 ... -30)
            .chartXAxis {
                AxisMarks(values: [now.addingTimeInterval(-240), now.addingTimeInterval(-120), now]) { v in
                    AxisGridLine()
                    AxisValueLabel(anchor: v.index == 2 ? .topTrailing : .top) {
                        Text(["4分前", "2分前", "いま"][v.index])
                    }
                }
            }
            .chartYAxis { AxisMarks(values: [-90, -70, -50]) }
            .frame(height: 170)
            .accessibilityLabel("直近5分間にAtomへ届いたTileの電波の強さ")
            LabeledContent("直近1分に届いた回数", value: "\(recent.filter { now.timeIntervalSince($0.at) <= 60 }.count)回")
            if let gap = longestGap(recent, now) { LabeledContent("この画面で最も長い途切れ", value: seconds(gap)) }
        } header: {
            Text("Tileの電波")
        } footer: {
            Text("数字は0に近いほど強い電波です。Tileの電波は数十秒に1回しか届かないこともあるので、場所を変えたら1〜2分待って見比べてください。リードのいつもの置き場所から、途切れが\(seconds(device.rule.awaySec))よりずっと短くなる場所にAtomを置いてください。強すぎると、家を出ても届き続けて、出発に気づくのが遅れます。")
        }
    }

    /// 1回ごとの値は大きくぶれるので、直近1分に届いた最後の5回の、中央の値を使う。
    private func strength(_ samples: [SignalReport.Sample], _ now: Date) -> Int? {
        let values = samples.filter { now.timeIntervalSince($0.at) <= 60 }.suffix(5).map(\.rssi).sorted()
        return values.isEmpty ? nil : values[values.count / 2]
    }

    private func level(_ rssi: Int) -> String {
        switch rssi {
        case (-65)...: "強い"
        case (-82)...: "ふつう"
        default: "弱い"
        }
    }

    private func longestGap(_ samples: [SignalReport.Sample], _ now: Date) -> TimeInterval? {
        let times = samples.map(\.at) + [now]
        return zip(times, times.dropFirst()).map { $1.timeIntervalSince($0) }.max()
    }

    // MARK: 判定

    private func atom(_ device: SignalReport.Device, _ now: Date, unsure: Bool) -> some View {
        Section {
            LabeledContent("Tile", value: tileText(device))
            if !unsure, device.state == .home, let seen = device.lastSeenAt {
                LabeledContent("届かなければ「外」になるまで", value: seconds(max(0, device.rule.awaySec - now.timeIntervalSince(seen))))
            }
            if device.state == .away { LabeledContent("「家にある」に戻るまで", value: "\(device.hits) / \(device.rule.returnHits)回") }
            if let rssi = device.wifiRssi { LabeledContent("AtomのWi-Fi", value: "\(level(rssi)) (\(rssi) dBm)") }
            LabeledContent("Atomからの連絡", value: ago(device.at, now))
        } header: {
            Text("Atomの判定")
        } footer: {
            Text("\(seconds(device.rule.awaySec))届かなければ「外」、\(seconds(device.rule.returnWindowSec))以内に\(device.rule.returnHits)回届けば「家にある」と判定します。")
        }
        .monospacedDigit()
    }

    private func tileText(_ device: SignalReport.Device) -> String {
        switch device.state {
        case .home: "家にある"
        case .away: device.manual == true ? "外 (ボタンで出発)" : "外"
        case .unknown: "判定中"
        }
    }

    private func walk(_ report: SignalReport, _ now: Date) -> some View {
        Section {
            LabeledContent("いま", value: report.walking ? "散歩中" : "散歩中ではない")
            LabeledContent("Tileが家を出た", value: clock(report.tileLeftAt))
            LabeledContent("iPhoneが家を出た", value: clock(report.ownerLeftAt))
            if let tile = report.tileLeftAt, let owner = report.ownerLeftAt, let match = report.match {
                let lag = owner.timeIntervalSince(tile)
                let together = lag >= -match.ownerEarlierSec && lag <= match.ownerLaterSec
                LabeledContent("2つの差", value: "\(seconds(abs(lag))) (\(together ? "一緒に出た" : "別々"))")
            }
        } header: {
            Text("散歩の判定")
        } footer: {
            if let match = report.match {
                Text("Tileが出た\(seconds(match.ownerEarlierSec))前から\(seconds(match.ownerLaterSec))後までにiPhoneも家を出ていれば、あなたの散歩とみなします。")
            }
        }
        .monospacedDigit()
    }

    // MARK: iPhone

    private func phone(_ now: Date) -> some View {
        Section("このiPhone") {
            if let home = store.home, let here = tracker.here {
                LabeledContent("自宅からの距離", value: distanceText(home.distance(to: here)))
            } else {
                LabeledContent("自宅からの距離", value: store.home == nil ? "自宅が未登録" : "測定中")
            }
            LabeledContent("位置情報", value: tracker.authorization == .authorizedAlways && tracker.precise ? "常に許可" : "設定が必要")
            LabeledContent("散歩の記録", value: tracker.current.map { $0.unverified ? "家を離れるか確認中" : tracker.walk == nil ? "外出中 (散歩か確認中)" : "記録中 (\(minutesText(now.timeIntervalSince($0.startedAt))))" } ?? "していない")
        }
    }

    /// 出発の判定を早めるための探索。
    private var tile: some View {
        Section {
            if finder.authorization == .denied || finder.authorization == .restricted {
                Text("iPhoneの「設定」→「アプリ」→「散歩」で、Bluetoothを許可してください。")
            } else {
                Button(finder.searchingByHand ? "やめる" : "Tileを探してみる") {
                    if finder.searchingByHand { finder.stop() } else { finder.searchByHand() }
                }
            }
            ForEach(finder.searches.prefix(20)) { s in
                VStack(alignment: .leading, spacing: 2) {
                    LabeledContent(result(s), value: clock(s.at))
                    Text(detail(s)).foregroundStyle(.secondary)
                }
                .font(.subheadline).monospacedDigit()
            }
        } header: {
            Text("iPhoneからTileを探した結果")
        } footer: {
            Text("家のWi-Fiが切れたときと、家から離れたと分かったときに自動で探し、見つかるまでの時間と電波の強さを記録します。Wi-Fiが切れて1分たってもTileがそばにあり、Atomに2分届いていなければ、5分を待たずに出発と判定します。")
        }
    }

    private func result(_ s: TileFinder.Search) -> String {
        if let first = s.sightings.first {
            // 手で探したときは、動かしながら見られるよう最新の強さを出す。
            let rssi = s.trigger == .manual ? s.sightings.last!.rssi : first.rssi
            return "\(seconds(first.after))で発見 (\(rssi) dBm)"
        }
        guard let end = s.end else { return "探しています" }
        return s.scanned ? "\(seconds(end.timeIntervalSince(s.at)))探して見つからず" : "Bluetoothを使えず"
    }

    private func detail(_ s: TileFinder.Search) -> String {
        let trigger = switch s.trigger {
        case .wifiLost: "Wi-Fiが切れたとき"
        case .leftHome: "家から離れたとき"
        case .manual: "手で探した"
        }
        let tiles = Set(s.sightings.map(\.tile)).count
        return [trigger, s.locked ? "ロック中" : "ロック解除中", tiles > 1 ? "Tile \(tiles)個" : nil,
                s.connected > 0 ? "ほかのアプリと接続中" : nil].compactMap { $0 }.joined(separator: "・")
    }

    private var events: some View {
        Section {
            NavigationLink("詳しい記録") { LogView() }
            if store.events.isEmpty { Text("まだありません").foregroundStyle(.secondary) }
            ForEach(store.events) { e in
                LabeledContent(e.text, value: e.at.formatted(.dateTime.month(.defaultDigits).day().hour().minute().second()))
                    .font(.subheadline).monospacedDigit()
            }
        } header: {
            Text("iPhoneが気づいたこと")
        } footer: {
            Text("家のWi-Fiが切れたことに気づかない場合は、ショートカットのオートメーションを確かめてください。")
        }
    }

    // MARK: 書き方

    private func seconds(_ s: TimeInterval) -> String {
        let n = Int(s.rounded())
        return n < 60 ? "\(n)秒" : n % 60 == 0 ? "\(n / 60)分" : n < 3600 ? "\(n / 60)分\(n % 60)秒" : "\(n / 3600)時間\(n % 3600 / 60)分"
    }

    private func ago(_ at: Date, _ now: Date) -> String {
        let s = now.timeIntervalSince(at)
        return s < 1 ? "たった今" : "\(seconds(s))前"
    }

    private func clock(_ at: Date?) -> String {
        at?.formatted(.dateTime.month(.defaultDigits).day().hour().minute().second()) ?? "記録なし"
    }
}
