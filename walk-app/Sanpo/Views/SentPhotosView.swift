import SwiftUI

/// 送った写真があるときだけ出し、既読とリアクションの画面を開く。
struct SentPhotosButton: View {
    @Environment(PhotoDesk.self) private var desk

    var body: some View {
        if let latest = desk.sent.first {
            Button { desk.sheet = .sent } label: {
                Text("送った写真・\(latest.summary)").underline().frame(maxWidth: .infinity, minHeight: 32)
            }
            .buttonStyle(.plain)
        }
    }
}

/// 送った写真ごとに、誰が見たかと、付けてくれた絵文字を並べる。
struct SentPhotosView: View {
    @Environment(PhotoDesk.self) private var desk
    @Environment(Store.self) private var store
    @Environment(\.dismiss) private var dismiss

    private static let refreshEvery: Duration = .seconds(15)

    var body: some View {
        NavigationStack {
            List {
                if let e = desk.error { Text("最新の状態を読めませんでした。\(e)").font(.footnote).foregroundStyle(.red) }
                if desk.sent.isEmpty { Text("送った写真はありません。").foregroundStyle(.secondary) }
                ForEach(desk.sent) { photo in
                    Section {
                        AsyncImage(url: store.connection?.photoURL(photo.id)) { phase in
                            if let image = phase.image {
                                image.resizable().scaledToFit()
                            } else if phase.error != nil {
                                Text("写真を読み込めませんでした。").foregroundStyle(.secondary)
                            } else {
                                ProgressView()
                            }
                        }
                        .frame(maxWidth: .infinity, minHeight: 120, maxHeight: 280)
                        .accessibilityLabel("送った写真")
                        if let comment = photo.comment { Text("「\(comment)」") }
                        ForEach(photo.to) { Row(person: $0) }
                    } header: {
                        Text(photo.date, format: .dateTime.month().day().hour().minute())
                    }
                }
                Section {} footer: {
                    Text("写真が相手の画面に出ると「既読」になります。写真は、送ってから3日で消えます。")
                }
            }
            .navigationTitle("送った写真")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar { ToolbarItem(placement: .cancellationAction) { Button("閉じる") { dismiss() } } }
            .refreshable { await desk.refresh() }
        }
        .task {
            // 見ている間に既読が付いたら、そのまま画面に出す。
            while !Task.isCancelled {
                await desk.refresh()
                try? await Task.sleep(for: Self.refreshEvery)
            }
        }
    }

    private struct Row: View {
        let person: SentPhoto.Person

        var body: some View {
            HStack {
                VStack(alignment: .leading) {
                    Text(person.title)
                    Text(person.state).font(.footnote).foregroundStyle(.secondary)
                }
                Spacer()
                if let emoji = person.emoji { Text(emoji).font(.title) }
            }
            .accessibilityElement(children: .combine)
        }
    }
}
