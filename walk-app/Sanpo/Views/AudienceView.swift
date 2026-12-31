import SwiftUI

struct AudienceView: View {
    @Environment(Store.self) private var store
    @State private var audience: Audience?
    @State private var error: String?

    var body: some View {
        Form {
            if let error { Section { Text(error).foregroundStyle(.red) } }
            if let a = audience {
                Section {
                    Text("\(a.devices)台").font(.largeTitle.bold()).monospacedDigit()
                    LabeledContent("iPhone・iPad・Mac", value: "\(a.services.apple)台")
                    LabeledContent("AndroidやChrome", value: "\(a.services.google)台")
                    if a.services.other > 0 { LabeledContent("そのほか", value: "\(a.services.other)台") }
                    LabeledContent("この7日間", value: "\(a.week.added)台増、\(a.week.removed)台減")
                } header: {
                    Text("登録している端末")
                } footer: {
                    Text("登録は匿名なので、人数ではなく端末の数です。1人が2台で登録すれば2台と数え、あなたの端末も含みます。")
                }

                Section {
                    if a.notices.isEmpty { Text("まだ記録がありません").foregroundStyle(.secondary) }
                    ForEach(a.notices) { n in
                        LabeledContent {
                            VStack(alignment: .trailing) {
                                Text("\(n.target)台中\(n.accepted)台に送信")
                                if n.failed > 0 { Text("\(n.failed)台は失敗").font(.footnote) }
                            }
                        } label: {
                            Text(n.at.formatted(.dateTime.month().day().hour().minute()))
                            Text(n.hint == true ? "散歩の気配" : "散歩の始まり")
                        }
                    }
                } header: {
                    Text("これまでのお知らせ")
                } footer: {
                    Text("AppleやGoogleの配信サービスに渡せた数です。相手の画面に出たか、読まれたかは分かりません。登録をやめた端末は失敗になり、自動で外れます。")
                }
            } else if store.connection == nil {
                Text("「設定」でサーバーにつなぐと見られます。")
            } else if error == nil {
                ProgressView()
            }
        }
        .monospacedDigit()
        .navigationTitle("通知の登録")
        .navigationBarTitleDisplayMode(.inline)
        .task { await load() }
        .refreshable { await load() }
    }

    private func load() async {
        guard let connection = store.connection else { return }
        do {
            audience = try await connection.audience()
            error = nil
        } catch {
            if !Task.isCancelled { self.error = "読み込めませんでした。\(error.localizedDescription)" }
        }
    }
}
