import Foundation
import Observation

/// 散歩への意気込み。出発の通知と散歩サイトに添える。1回の散歩に使うと、サーバーが消す。
@MainActor
@Observable
final class WordDesk {
    /// サーバーが受け取れる長さ。
    nonisolated static let maxLength = 100

    /// いまの散歩、散歩中でなければ次の散歩への意気込み。
    private(set) var word: String?
    @ObservationIgnored private let store: Store

    init(store: Store) { self.store = store }

    /// サーバーの状態が分かるたびに呼ぶ。
    func follow(_ status: Connection.Status) {
        if status.word != word { word = status.word }
    }

    /// 空なら消す。どこに出るかを本人に伝えられるよう、送ったあとの状態を返す。
    func save(_ text: String) async throws -> Connection.Status {
        guard let connection = store.connection else { throw Failure.notConnected }
        guard text.unicodeScalars.count <= Self.maxLength else { throw Failure.tooLong }
        let status = try await connection.setWord(text)
        follow(status)
        return status
    }

    enum Failure: LocalizedError {
        case notConnected, tooLong
        var errorDescription: String? {
            switch self {
            case .notConnected: "サーバーに未接続です。"
            case .tooLong: "\(WordDesk.maxLength)文字までにしてください。"
            }
        }
    }
}
