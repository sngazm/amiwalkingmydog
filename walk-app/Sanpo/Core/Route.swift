import Foundation

/// 登録した散歩ルート。
struct Route: Codable, Identifiable, Hashable, Sendable {
    struct Point: Codable, Hashable, Sendable {
        var coordinate: Coordinate
        /// 出発からここまでに普段かかる秒数。
        var elapsed: TimeInterval
    }

    var id = UUID()
    var name: String
    var points: [Point]
    /// 実際に歩いた時間を持っているか。地図に描いただけのルートは標準の速さで見積もる。
    var timed: Bool

    var distance: Double { length(of: points.map(\.coordinate)) }
    var duration: TimeInterval { points.last?.elapsed ?? 0 }

    /// 犬が立ち止まる時間も含めた、普段の歩く速さ (m/秒)。約3.6km/h。
    static let defaultSpeed = 1.0

    /// 地図に描いた線から作る。
    init(name: String, drawn path: [Coordinate]) {
        var total = 0.0
        var previous = path.first
        self.name = name
        timed = false
        points = path.map { c in
            total += previous!.distance(to: c)
            previous = c
            return Point(coordinate: c, elapsed: total / Self.defaultSpeed)
        }
    }

    /// 実際に歩いた記録から作る。iPhoneは家から100m以上離れて初めて外出に気づくので、
    /// 記録の前後が欠けていれば自宅までの区間を補う。
    init(name: String, walked track: [TrackPoint], home: Coordinate?) {
        self.name = name
        timed = true
        var points: [Point] = []
        guard let first = track.first, let last = track.last else {
            self.points = []
            return
        }
        var offset = 0.0
        if let home, home.distance(to: first.coordinate) < Self.maxGapToHome {
            offset = home.distance(to: first.coordinate) / Self.defaultSpeed
            points.append(Point(coordinate: home, elapsed: 0))
        }
        points += track.map {
            Point(coordinate: $0.coordinate, elapsed: offset + $0.time.timeIntervalSince(first.time))
        }
        if let home, home.distance(to: last.coordinate) < Self.maxGapToHome {
            let gap = home.distance(to: last.coordinate) / Self.defaultSpeed
            points.append(Point(coordinate: home, elapsed: points.last!.elapsed + gap))
        }
        self.points = points
    }

    private static let maxGapToHome = 500.0

    /// 歩いた結果に合わせて普段の所要時間を直す。ratioは普段に対する今回の時間の比。
    mutating func learn(ratio: Double) {
        let scale = timed ? 1 + 0.3 * (ratio - 1) : ratio
        for i in points.indices { points[i].elapsed *= scale }
        timed = true
    }
}
