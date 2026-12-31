import Foundation
import Observation

/// 終わった散歩の記録。
struct Walk: Codable, Identifiable, Hashable {
    var id = UUID()
    var track: [TrackPoint]
    var end: Date
    var routeName: String?

    var start: Date { track.first?.time ?? end }
    var distance: Double { length(of: track.map(\.coordinate)) }
}

/// 外出や帰宅に気づいた記録。うまく動かないときの手がかりにする。
struct Event: Codable, Identifiable {
    var id = UUID()
    var at = Date.now
    var text: String
}

/// ルート、散歩の記録、設定。位置の情報はすべてこのiPhoneの中だけに置く。
@MainActor
@Observable
final class Store {
    private static let maxWalks = 30
    private static let maxEvents = 200

    var routes: [Route] { didSet { Self.save(routes, "routes") } }
    var walks: [Walk] { didSet { Self.save(walks, "walks") } }
    private(set) var events: [Event] { didSet { Self.save(events, "events") } }
    var home: Coordinate? { didSet { Self.save(home, "home") } }
    var connection: Connection? { didSet { Connection.store(connection) } }

    init() {
        routes = Self.load("routes") ?? []
        walks = Self.load("walks") ?? []
        events = Self.load("events") ?? []
        home = Self.load("home")
        connection = .stored()
    }

    func add(_ walk: Walk) {
        walks = Array(([walk] + walks).prefix(Self.maxWalks))
    }

    func note(_ text: String) {
        Log.add(.event, text)
        events = Array(([Event(text: text)] + events).prefix(Self.maxEvents))
    }

    private static func url(_ name: String) -> URL {
        URL.applicationSupportDirectory.appending(path: name + ".json")
    }

    static func load<T: Decodable>(_ name: String) -> T? {
        guard let data = try? Data(contentsOf: url(name)) else { return nil }
        do {
            return try JSONDecoder().decode(T.self, from: data)
        } catch {
            Log.add(.app, "\(name)を読めない: \(Log.describe(error))")
            // 読めないファイルを次の保存で上書きして失わないよう、別名で残す。
            let aside = url("\(name)-broken-\(Int(Date.now.timeIntervalSince1970))")
            try? FileManager.default.moveItem(at: url(name), to: aside)
            return nil
        }
    }

    static func save<T: Encodable>(_ value: T, _ name: String) {
        do {
            try FileManager.default.createDirectory(at: .applicationSupportDirectory, withIntermediateDirectories: true)
            // 画面ロック中に記録するので、再起動後に一度解除されていれば書ける保護にする。
            try JSONEncoder().encode(value)
                .write(to: url(name), options: [.atomic, .completeFileProtectionUntilFirstUserAuthentication])
        } catch {
            Log.add(.app, "\(name)を保存できない: \(Log.describe(error))")
        }
    }

    static func remove(_ name: String) {
        try? FileManager.default.removeItem(at: url(name))
    }
}
