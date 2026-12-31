import SwiftUI

/// 原因を調べるための詳しい記録。
struct LogView: View {
    @State private var lines: [String] = []
    @State private var file: URL?

    var body: some View {
        List {
            Section {
                if lines.isEmpty { Text("まだありません").foregroundStyle(.secondary) }
                ForEach(Array(lines.enumerated()), id: \.offset) { line in Text(line.element).font(.caption).monospacedDigit() }
            } footer: {
                Text("新しい順に500件まで表示します。共有すると、残っている記録を全部渡せます。記録はこのiPhoneの中だけにあり、座標は書いていませんが、自宅からの距離と時刻は入っています。")
            }
        }
        .navigationTitle("詳しい記録")
        .navigationBarTitleDisplayMode(.inline)
        .toolbar { if let file { ShareLink(item: file) } }
        .refreshable { await load() }
        .task { await load() }
    }

    private func load() async {
        lines = await Log.recent(500)
        file = await Log.export()
    }
}
