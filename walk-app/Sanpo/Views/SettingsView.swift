import AVFAudio
import MapKit
import SwiftUI

struct SettingsView: View {
    @Environment(Store.self) private var store
    @Environment(WalkTracker.self) private var tracker
    @Environment(CallManager.self) private var calls
    @Environment(WalkNotifier.self) private var notifier
    @Environment(\.openURL) private var openURL
    @State private var code = ""
    @State private var result: String?
    @State private var checking = false

    var body: some View {
        NavigationStack {
            Form {
                NavigationLink { SignalView() } label: {
                    Label("電波と判定の状態", systemImage: "antenna.radiowaves.left.and.right")
                }
                NavigationLink { AudienceView() } label: {
                    Label("通知の登録", systemImage: "person.2")
                }

                Section {
                    permission
                } header: {
                    Text("位置情報")
                } footer: {
                    Text("画面を閉じたまま家を出たことに気づくために「常に」の許可を使います。位置はこのiPhoneの中だけに残り、サーバーに送るのはルート名と残り時間だけです。")
                }

                Section {
                    switch notifier.permission {
                    case .notDetermined:
                        Button("通知を許可する") { Task { await notifier.request() } }
                    case .denied:
                        Text("設定アプリで、通知をオンにしてください。")
                        openSettings
                    default:
                        Label("許可済み", systemImage: "checkmark.circle.fill")
                    }
                } header: {
                    Text("散歩が始まったときの通知")
                } footer: {
                    Text("散歩と判定されると、このiPhoneに知らせます。通知を長押しすると、「散歩ではない」と取り消したり、その散歩だけ通話を受けないようにしたりできます。")
                }

                Section {
                    Toggle("お試し", isOn: Binding { tracker.trialUntil != nil } set: { on in Task { await tracker.setTrial(on) } })
                        .disabled(store.connection == nil)
                    if let until = tracker.trialUntil {
                        Text("\(until.formatted(date: .omitted, time: .shortened))まで。Atomのボタンを短く押すと、30秒ほどでこのiPhoneに通知が出ます。").font(.subheadline)
                    }
                    if let e = tracker.syncError { Text(e).font(.subheadline).foregroundStyle(.red) }
                } header: {
                    Text("友達に知らせずに試す")
                } footer: {
                    Text("オンにしてから30分の間に始まった散歩は、友達に通知せず、サイトにも出しません。試し終わったらAtomのボタンをもう一度押して緑に戻し、お試しもオフにしてください。")
                }

                Section {
                    if let home = store.home {
                        Map(position: .constant(.region(MKCoordinateRegion(center: home.cl, latitudinalMeters: 400, longitudinalMeters: 400)))) {
                            Marker("自宅", systemImage: "house.fill", coordinate: home.cl)
                        }
                        .frame(height: 160).listRowInsets(EdgeInsets()).allowsHitTesting(false)
                    }
                    Button(store.home == nil ? "いまいる場所を自宅にする" : "いまいる場所に変える") {
                        if let here = tracker.here { tracker.setHome(here) }
                    }
                    .disabled(tracker.here == nil)
                } header: {
                    Text("自宅")
                } footer: {
                    Text("自宅から100mほど離れると、散歩の記録を始めます。家にいるときに登録してください。")
                }

                Section {
                    Link("ショートカットを開く", destination: URL(string: "shortcuts://")!)
                } header: {
                    Text("家のWi-Fiで早く気づく")
                } footer: {
                    Text("「オートメーション」で新規作成し、「Wi-Fi」で家のWi-Fiと「切断されたとき」を選び、「すぐに実行」にします。動作には、このアプリの「家のWi-Fiが切れた」を選びます。設定しなくても、家から100mほど離れると気づきます。")
                }

                Section {
                    switch calls.microphone {
                    case .granted:
                        @Bindable var calls = calls
                        Toggle("通話を受ける", isOn: $calls.accepting)
                    case .undetermined:
                        Button("マイクを許可する") { Task { await calls.requestMicrophone() } }
                    default:
                        Text("設定アプリで、マイクをオンにしてください。")
                        openSettings
                    }
                    if calls.microphone == .granted, !calls.ready { Text("着信の準備ができていません。").font(.subheadline) }
                    if let e = calls.error { Text(e).font(.subheadline).foregroundStyle(.red) }
                } header: {
                    Text("通話")
                } footer: {
                    Text("散歩中だけ、散歩サイトを見ている人が通話をかけられます。オフにすると、サイトに「いまは通話を受け付けていません」と出ます。1回の散歩だけ受けないときは、「散歩」の画面で切り替えます。")
                }

                Section {
                    if let c = store.connection {
                        LabeledContent("接続先", value: c.base.host() ?? "")
                        Button("接続をやめる", role: .destructive) { store.connection = nil }
                    } else {
                        SecureField("接続コード", text: $code)
                            .textInputAutocapitalization(.never).autocorrectionDisabled()
                        Button("つなぐ") { connect() }.disabled(code.isEmpty || checking)
                    }
                    if let result { Text(result).font(.subheadline) }
                } header: {
                    Text("散歩サーバー")
                } footer: {
                    Text("Macのlinks.txtにある「iPhoneアプリの接続コード」を貼り付けてください。誰にも送らないでください。")
                }
            }
            .navigationTitle("設定")
        }
        .onAppear { tracker.locate() }
        .task { await tracker.refresh() }
        .onChange(of: tracker.authorization) { tracker.locate() }
    }

    @ViewBuilder private var permission: some View {
        switch tracker.authorization {
        case .authorizedAlways where tracker.precise:
            Label("常に許可", systemImage: "checkmark.circle.fill")
        case .notDetermined:
            Button("位置情報を許可する") { tracker.requestPermission() }
        case .authorizedWhenInUse where tracker.precise:
            // iOSは「常に」への変更を一度しか尋ねないので、設定アプリへの道も置く。
            Button("「常に」に変える") { tracker.requestPermission() }
            openSettings
        default:
            Text("設定アプリで、位置情報を「常に」、「正確な位置情報」をオンにしてください。")
            openSettings
        }
    }

    private var openSettings: some View {
        Button("設定アプリを開く") { openURL(URL(string: UIApplication.openSettingsURLString)!) }
    }

    private func connect() {
        guard let c = Connection(code: code) else {
            result = "接続コードの形が違います。https:// から行末までを貼り付けてください。"
            return
        }
        checking = true
        Task {
            defer { checking = false }
            do {
                _ = try await c.status()
                store.connection = c
                await calls.register()
                code = ""
                result = "つながりました。"
            } catch { result = error.localizedDescription }
        }
    }
}
