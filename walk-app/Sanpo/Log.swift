import Foundation

/// うまく動かなかったときに、あとから原因を調べるための詳しい記録。
///
/// このiPhoneの中だけに置き、サーバーには送らない。座標、名前、意気込みの文、合言葉は書かない。
enum Log {
    enum Kind: String {
        case app = "アプリ", event = "出来事", walk = "記録", place = "位置", net = "通信"
        case tile = "Tile", call = "通話", notice = "通知", photo = "写真"
    }

    /// 1つのファイルの上限。超えたら古いほうと入れ替えるので、合わせてこの2倍まで残る。
    private static let maxBytes: UInt64 = 2_000_000
    /// 書く順番を守り、画面を待たせないための列。formatterもこの中だけで使う。
    private static let queue = DispatchQueue(label: "log")
    private static let current = URL.applicationSupportDirectory.appending(path: "log.txt")
    private static let old = URL.applicationSupportDirectory.appending(path: "log-old.txt")
    private static let formatter: DateFormatter = {
        let f = DateFormatter()
        f.locale = Locale(identifier: "en_US_POSIX")
        f.dateFormat = "yyyy-MM-dd HH:mm:ss.SSS"
        return f
    }()

    static func add(_ kind: Kind, _ text: String) {
        let at = Date.now
        queue.async {
            let line = "\(formatter.string(from: at)) [\(kind.rawValue)] \(text.replacingOccurrences(of: "\n", with: " "))\n"
            do { try append(Data(line.utf8)) } catch { print("log failed", error) }
        }
    }

    /// エラーを、種類と番号が分かる形にする。
    static func describe(_ error: Error) -> String {
        let e = error as NSError
        return "\(e.localizedDescription) [\(e.domain) \(e.code)]"
    }

    /// 新しい順。
    static func recent(_ count: Int) async -> [String] {
        await withCheckedContinuation { done in
            queue.async { done.resume(returning: Array(all().split(separator: "\n").suffix(count).reversed().map(String.init))) }
        }
    }

    /// 共有するために、古い順の1つのファイルにまとめる。
    static func export() async -> URL? {
        await withCheckedContinuation { done in
            queue.async {
                let url = URL.temporaryDirectory.appending(path: "sanpo-log.txt")
                do {
                    try Data(all().utf8).write(to: url, options: .atomic)
                    done.resume(returning: url)
                } catch { done.resume(returning: nil) }
            }
        }
    }

    private static func all() -> String {
        [old, current].compactMap { try? Data(contentsOf: $0) }.map { String(decoding: $0, as: UTF8.self) }.joined()
    }

    private static func append(_ data: Data) throws {
        let files = FileManager.default
        if !files.fileExists(atPath: current.path) {
            try files.createDirectory(at: .applicationSupportDirectory, withIntermediateDirectories: true)
            // 画面ロック中にも書けるようにする。
            files.createFile(atPath: current.path, contents: nil,
                             attributes: [.protectionKey: FileProtectionType.completeUntilFirstUserAuthentication])
        }
        let file = try FileHandle(forWritingTo: current)
        let size = try file.seekToEnd()
        try file.write(contentsOf: data)
        try file.close()
        if size > maxBytes {
            try? files.removeItem(at: old)
            try files.moveItem(at: current, to: old)
        }
    }
}
