import Foundation

/// 電波と判定の画面に出す、サーバーとAtomの状態。
struct SignalReport: Decodable {
    struct Device: Decodable {
        enum State: String, Decodable { case unknown, home, away }
        /// Atomから最後に連絡があった時刻。
        let at: Date
        let state: State
        /// Tileを登録してあるか。
        let learned: Bool
        let manual: Bool?
        let lastSeenAt: Date?
        let wifiRssi: Int?
        /// 帰宅と判定するまでの、数え途中の受信回数。
        let hits: Int
        let rule: Rule
    }

    struct Rule: Decodable {
        let awaySec: TimeInterval
        let returnHits: Int
        let returnWindowSec: TimeInterval
    }

    /// AtomがTileの電波を1回受けた記録。
    struct Sample: Decodable, Hashable {
        let at: Date
        let rssi: Int
    }

    struct Match: Decodable {
        let ownerEarlierSec: TimeInterval
        let ownerLaterSec: TimeInterval
    }

    let now: Date
    let device: Device?
    let seen: [Sample]
    let tileLeftAt: Date?
    let ownerLeftAt: Date?
    let walking: Bool
    let match: Match?

    static func decode(_ data: Data) throws -> SignalReport {
        let decoder = JSONDecoder()
        decoder.dateDecodingStrategy = .millisecondsSince1970
        return try decoder.decode(SignalReport.self, from: data)
    }
}
