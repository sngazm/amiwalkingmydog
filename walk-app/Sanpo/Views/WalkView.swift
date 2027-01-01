import MapKit
import SwiftUI

struct WalkView: View {
    @Environment(Store.self) private var store
    @Environment(WalkTracker.self) private var tracker
    @Environment(PhotoAlbum.self) private var album
    @State private var camera: MapCameraPosition = .userLocation(fallback: .automatic)
    @State private var reach = 100.0
    @State private var opened: ShotGroup?

    private var guessed: Route? { tracker.walk == nil ? nil : store.routes.first { $0.id == tracker.guess?.routeID } }

    var body: some View {
        MapReader { proxy in
            Map(position: $camera) {
                UserAnnotation()
                if let route = guessed {
                    MapPolyline(coordinates: route.points.map(\.coordinate.cl))
                        .stroke(.secondary, style: StrokeStyle(lineWidth: 5, lineCap: .round, dash: [2, 9]))
                }
                if let walk = tracker.walk {
                    MapPolyline(coordinates: walk.track.map(\.coordinate.cl)).stroke(Color.orange, lineWidth: 6)
                }
                // 家の印が写真に隠れないよう、先に置く。
                ShotMarks(groups: ShotGroup.make(album.shots, reach: reach), album: album) { opened = $0 }
                if let home = store.home { Marker("自宅", systemImage: "house.fill", coordinate: home.cl) }
            }
            .onMapCameraChange { _ in reach = ShotGroup.reach(proxy) ?? reach }
            .sheet(item: $opened) { ShotsView(shots: $0.shots) }
        }
        .mapControls { MapUserLocationButton() }
        .safeAreaInset(edge: .bottom) {
            card
                .padding(20)
                .frame(maxWidth: .infinity, alignment: .leading)
                .background(tracker.walk == nil ? AnyShapeStyle(.regularMaterial) : AnyShapeStyle(Color.walking),
                            in: .rect(cornerRadius: 24))
                .foregroundStyle(tracker.walk == nil ? Color.primary : Color.walkingInk)
                .padding(12)
        }
    }

    @ViewBuilder private var card: some View {
        if let walk = tracker.walk {
            WalkingCard(walk: walk)
        } else {
            IdleCard()
        }
    }
}

/// 普段は通話を受ける人が、1回の散歩だけ断るための切り替え。
private struct QuietToggle: View {
    @Environment(CallManager.self) private var calls
    let title: String

    var body: some View {
        if calls.ready, calls.accepting {
            Toggle(title, isOn: Binding { calls.quiet } set: { on in Task { await calls.setQuiet(on) } })
            if let e = calls.error { Text("サイトに反映できていません。\(e)").font(.footnote) }
        }
    }
}

private struct WalkingCard: View {
    @Environment(Store.self) private var store
    @Environment(WalkTracker.self) private var tracker
    @State private var asking = false
    let walk: WalkTracker.Current

    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            VStack(alignment: .leading, spacing: 2) {
                Text(title).font(.largeTitle.bold()).monospacedDigit().minimumScaleFactor(0.7).lineLimit(1)
                Text(detail)
            }
            TimelineView(.periodic(from: .now, by: 30)) { context in
                Text("\(minutesText(context.date.timeIntervalSince(walk.startedAt)))・\(distanceText(walk.distance))")
                    .font(.subheadline).monospacedDigit()
            }
            Text(shared).font(.footnote)
            WordButton(tint: .walkingInk)
            PhotoButton()
            SentPhotosButton()
            QuietToggle(title: "この散歩は通話を受けない")
            Button { Task { await tracker.finishByHand() } } label: {
                Text("記録を終える").bold().foregroundStyle(.white).frame(maxWidth: .infinity, minHeight: 36)
            }
            .buttonStyle(.borderedProminent)
            .tint(.walkingInk)
            if walk.confirmed {
                Button { asking = true } label: {
                    Text("散歩ではない").underline().frame(maxWidth: .infinity, minHeight: 32)
                }
                .buttonStyle(.plain)
                .confirmationDialog("散歩を取り消しますか？", isPresented: $asking, titleVisibility: .visible) {
                    Button("取り消す", role: .destructive) { Task { _ = await tracker.notWalk() } }
                } message: {
                    Text("サイトの「散歩中」をやめ、この記録を消します。Tileが家に戻るまで、散歩とは判定しません。")
                }
            }
        }
    }

    private var title: String {
        if let g = tracker.guess { return remainingText(g.remaining) }
        return "散歩を記録中"
    }

    private var detail: String {
        if store.routes.isEmpty { return "終わったら、この散歩をルートに登録できます。" }
        guard let g = tracker.guess else {
            return walk.distance < 100 ? "歩き始めると、ルートを判定します。" : "登録したどのルートとも違うようです。"
        }
        return g.name.map { "「\($0)」に向かっていそうです" } ?? "どのルートか判定中です"
    }

    private var shared: String {
        if store.connection == nil { return "サーバーに未接続のため、散歩サイトには出ません。" }
        if let e = tracker.syncError { return "サーバーに送れていません。\(e)" }
        if tracker.trialUntil != nil { return "お試し中です。友達には知らせず、散歩サイトにも出しません。" }
        return walk.confirmed ? "散歩サイトに表示しています。" : "まだ散歩と判定されていないので、散歩サイトには出していません。"
    }
}

/// 散歩への意気込みを書く。キーボードでカードが隠れないよう、小さな窓で入力する。
private struct WordButton: View {
    @Environment(Store.self) private var store
    @Environment(WalkTracker.self) private var tracker
    @Environment(WordDesk.self) private var desk
    var tint = Color.accentColor
    @State private var writing = false
    @State private var saving = false
    @State private var draft = ""
    /// 送れなかった下書きは、次に開いたときも残す。
    @State private var unsent = false
    @State private var note: String?

    var body: some View {
        if store.connection != nil {
            Button {
                if !unsent { draft = desk.word ?? "" }
                writing = true
            } label: {
                Label(desk.word.map { "意気込み「\($0)」" } ?? "意気込みを書く", systemImage: "quote.bubble")
                    .lineLimit(2).frame(maxWidth: .infinity, minHeight: 36)
            }
            .buttonStyle(.bordered)
            .tint(tint)
            .disabled(saving)
            .alert("散歩への意気込み", isPresented: $writing) {
                TextField("一言", text: $draft)
                Button("保存") { Task { await save(draft) } }
                if desk.word != nil { Button("消す", role: .destructive) { Task { await save("") } } }
                Button("キャンセル", role: .cancel) { unsent = false }
            } message: {
                Text(message)
            }
            if let note { Text(note).font(.footnote) }
        }
    }

    private var message: String {
        if tracker.trialUntil != nil { return "お試しでは使わず、次の散歩の通知に添えます。" }
        return tracker.current?.confirmed == true
            ? "出発の通知は送ったあとなので、散歩サイトにだけ出します。サイトは誰でも見られます。"
            : "出発の通知と散歩サイトに出します。サイトは誰でも見られます。"
    }

    private func save(_ text: String) async {
        saving = true
        defer { saving = false }
        do {
            let status = try await desk.save(text)
            unsent = false
            note = if status.word == nil { nil }
                else if status.state == .walking, status.trialUntil == nil { "散歩サイトに出しました。" }
                else { "次の出発の通知に添えます。" }
        } catch {
            unsent = true
            note = "保存できませんでした。\(error.localizedDescription)"
        }
    }
}

/// これから散歩に出そうなことを、友達に前もって知らせる。
/// 全員に届いて取り消せないので、確かめてから送る。
private struct HintButton: View {
    @Environment(Store.self) private var store
    @Environment(WalkTracker.self) private var tracker
    @State private var asking = false
    @State private var sending = false
    @State private var note: String?

    var body: some View {
        if let connection = store.connection {
            Button { asking = true } label: {
                Text("散歩の気配を知らせる").bold().foregroundStyle(Color(.systemBackground)).frame(maxWidth: .infinity, minHeight: 36)
            }
            .buttonStyle(.borderedProminent)
            .disabled(sending)
            .confirmationDialog("友達に通知を送りますか？", isPresented: $asking, titleVisibility: .visible) {
                Button("送る") { Task { await send(connection) } }
            } message: {
                Text(tracker.trialUntil == nil
                    ? "「犬の散歩をする気配が出ています」と、通知をオンにしている全員に届きます。取り消せません。"
                    : "お試し中なので、友達には送りません。")
            }
            if let note { Text(note).font(.footnote) }
        }
    }

    private func send(_ connection: Connection) async {
        sending = true
        defer { sending = false }
        do {
            let hint = try await connection.hint()
            note = switch hint.result {
            case .sent: "\(hint.devices)台に送りました。"
            case .trial: "お試し中なので、友達には送っていません。"
            case .walking: "もう散歩中なので、送っていません。"
            case .recent: "少し前に送ったので、送っていません。次は\(time(hint.nextAt))から送れます。"
            }
        } catch {
            note = "送れたか確かめられませんでした。\(error.localizedDescription)"
        }
    }

    private func time(_ ms: Double?) -> String {
        Date(timeIntervalSince1970: (ms ?? 0) / 1000).formatted(date: .omitted, time: .shortened)
    }
}

private struct IdleCard: View {
    @Environment(Store.self) private var store
    @Environment(WalkTracker.self) private var tracker
    @Environment(WalkNotifier.self) private var notifier
    @State private var confirming = false

    private var missing: [String] {
        var out: [String] = []
        if tracker.authorization != .authorizedAlways { out.append("位置情報を「常に」許可する") }
        if !tracker.precise { out.append("位置情報の「正確な位置情報」をオンにする") }
        if notifier.permission == .notDetermined || notifier.permission == .denied { out.append("通知を許可する") }
        if store.home == nil { out.append("自宅の場所を登録する") }
        if store.connection == nil { out.append("サーバーにつなぐ") }
        return out
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            if let out = tracker.current {
                Text(out.unverified ? "家を離れたか確認中" : "外出中").font(.title3.bold())
                Text("散歩と判定されたら、ここに残り時間を出します。判定されなければ、約10分で位置の記録をやめて消します。").font(.subheadline)
            } else if missing.isEmpty {
                Text("散歩の準備ができています").font(.title3.bold())
                Text("Tileの付いたリードとこのiPhoneを持って家を出ると、自動で始まります。").font(.subheadline)
            } else {
                Text("「設定」で準備をしてください").font(.title3.bold())
                ForEach(missing, id: \.self) { Label($0, systemImage: "circle").font(.subheadline) }
            }
            PhotoButton()
            SentPhotosButton()
            WordButton()
            HintButton()
            QuietToggle(title: "次の散歩は通話を受けない")
            if let e = tracker.syncError { Text(e).font(.footnote).foregroundStyle(.red) }
            Button { confirming = true } label: {
                Text("いま記録を始める").frame(maxWidth: .infinity, minHeight: 36)
            }
            .buttonStyle(.bordered)
            .disabled(tracker.authorization != .authorizedAlways && tracker.authorization != .authorizedWhenInUse)
            .confirmationDialog("記録を始めますか？", isPresented: $confirming, titleVisibility: .visible) {
                Button("記録を始める") { tracker.start(manual: true, reason: "いま記録を始める") }
                Button("やめる", role: .cancel) {}
            } message: {
                Text("ふだんは押さなくても、家を出ると自動で始まります。")
            }
        }
    }
}
