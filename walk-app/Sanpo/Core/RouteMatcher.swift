import Foundation

/// 今の時点での見込み。
struct Guess: Equatable, Sendable {
    /// 1つに絞れていないときはnil。
    var routeID: UUID?
    var name: String?
    /// 残り秒数。絞れていないときは、候補の中の最短から最長まで。
    var remaining: ClosedRange<TimeInterval>
}

/// 歩いた軌跡を登録ルートと比べ、どのルートのどこにいるかを推定する。
///
/// ルートを10mごとの点に分け、「今その点にいるとしたら、これまでの軌跡とどれだけ食い違うか」を
/// 全部の点について持ち、位置が届くたびに更新する (ビタビ法)。
/// 最寄りの点を探すだけだと、同じ道を往復するルートで行きと帰りを区別できない。
struct RouteMatcher: Sendable {
    private static let step = 10.0
    /// これより動いていなければ、位置のぶれとみなして更新しない。
    private static let minMove = 10.0
    /// GPSの誤差と、道の反対側を歩く程度のずれ。
    private static let sigma = 25.0
    /// これ以上離れたら食い違いを同じとみなす。少しの寄り道でルートを見限らないため。
    private static let maxOff = 120.0
    /// 昔の食い違いを忘れる速さ。途中でコースを変えたときに追従するため。
    private static let decay = 0.98
    /// 食い違いの差を確からしさに直すときのなだらかさ。位置の誤差は続けて同じ向きにずれるので大きめにする。
    private static let temperature = 4.0
    private static let certain = 0.7
    private static let plausible = 0.15
    /// 平均してこれ以上食い違えば、どのルートでもないとみなす。約55mのずれに当たる。
    private static let offRoute = 2.4
    /// 家の近くではどのルートも同じに見えるので、これだけ歩くまで見込みを出さない。
    private static let minWalked = 100.0

    /// 向きを決めた1本のルート。逆回りも別の1本として比べる。
    private struct Line: Sendable {
        let route: Int
        let coords: [Coordinate]
        let elapsed: [TimeInterval]
        /// 各点にいるとした場合の食い違い。
        var cost: [Double]
        /// 各点にいるとした場合に、どの点から歩き始めたことになるか。
        var origin: [Int]

        var best: Int { cost.indices.min { cost[$0] < cost[$1] }! }
    }

    private struct Fit {
        let line: Int
        let index: Int
        let cost: Double
    }

    private let routes: [Route]
    private var lines: [Line] = []
    private var last: Coordinate?
    private var startedAt: Date?
    private var walked = 0.0
    private var weight = 0.0

    init(routes: [Route]) {
        self.routes = routes.filter { $0.points.count >= 2 && $0.distance > 50 }
        for (i, route) in self.routes.enumerated() {
            let (coords, elapsed) = Self.resample(route.points)
            let total = elapsed.last!
            for (c, e) in [(coords, elapsed), (coords.reversed(), elapsed.reversed().map { total - $0 })] {
                // 外出に気づくまでの分、歩き始めは少し先でもよい。
                let cost = c.indices.map { max(0, Double($0) * Self.step - 500) / 50 }
                lines.append(Line(route: i, coords: c, elapsed: e, cost: cost, origin: Array(c.indices)))
            }
        }
    }

    private static func resample(_ points: [Route.Point]) -> ([Coordinate], [TimeInterval]) {
        var coords = [points[0].coordinate]
        var elapsed = [points[0].elapsed]
        var carried = 0.0
        for (a, b) in zip(points, points.dropFirst()) {
            let d = a.coordinate.distance(to: b.coordinate)
            var at = step - carried
            while at <= d {
                let t = at / d
                coords.append(a.coordinate.toward(b.coordinate, t))
                elapsed.append(a.elapsed + (b.elapsed - a.elapsed) * t)
                at += step
            }
            carried = d - (at - step)
        }
        // 端数を足して、必ず終点で終わるようにする。
        coords.append(points.last!.coordinate)
        elapsed.append(points.last!.elapsed)
        return (coords, elapsed)
    }

    mutating func add(_ point: TrackPoint) {
        if startedAt == nil { startedAt = point.time }
        let moved = last.map { $0.distance(to: point.coordinate) } ?? 0
        if last != nil && moved < Self.minMove { return }
        last = point.coordinate
        walked += moved
        weight = weight * Self.decay + 1

        for l in lines.indices { update(&lines[l], point.coordinate, moved) }
    }

    private func update(_ line: inout Line, _ at: Coordinate, _ moved: Double) {
        // 直線で測った移動は道のりより短く出るので、前へは多めに許す。後ろへは位置のぶれの分だけ。
        let ahead = Int((moved * 2 + 50) / Self.step), behind = 2
        let expected = moved / Self.step
        var cost = line.cost
        var origin = line.origin
        for i in line.coords.indices {
            var best = Double.infinity, from = i
            for j in max(0, i - ahead)...min(line.coords.count - 1, i + behind) {
                let c = line.cost[j] + abs(Double(i - j) - expected) * 0.1
                if c < best { (best, from) = (c, j) }
            }
            let off = min(line.coords[i].distance(to: at), Self.maxOff) / Self.sigma
            cost[i] = best * Self.decay + off * off / 2
            origin[i] = line.origin[from]
        }
        line.cost = cost
        line.origin = origin
    }

    /// ルートごとに、よく合う向きと位置を1つ選ぶ。どれとも合わないルートは除く。
    private func fits() -> [Fit] {
        routes.indices.compactMap { r in
            lines.indices.filter { lines[$0].route == r }
                .map { Fit(line: $0, index: lines[$0].best, cost: lines[$0].cost[lines[$0].best]) }
                .min { $0.cost < $1.cost }
        }
        .filter { $0.cost / weight < Self.offRoute }
    }

    /// 普段に対する今日の時間の比。歩き始めは当てにならないので、普段どおり10分歩いた分を混ぜてならす。
    private func pace(_ fit: Fit, _ now: Date) -> Double {
        let line = lines[fit.line]
        let usual = line.elapsed[fit.index] - line.elapsed[line.origin[fit.index]]
        let today = now.timeIntervalSince(startedAt!)
        return min(2, max(0.5, (600 + today) / (600 + max(0, usual))))
    }

    func guess(at now: Date) -> Guess? {
        guard walked >= Self.minWalked else { return nil }
        let fits = fits()
        guard let lowest = fits.map(\.cost).min() else { return nil }
        let odds = fits.map { exp(-($0.cost - lowest) / Self.temperature) }
        let total = odds.reduce(0, +)
        let ranked = zip(fits, odds).map { (fit: $0, p: $1 / total) }.sorted { $0.p > $1.p }

        func remaining(_ fit: Fit) -> TimeInterval {
            let line = lines[fit.line]
            return (line.elapsed.last! - line.elapsed[fit.index]) * pace(fit, now)
        }
        if ranked[0].p >= Self.certain {
            let route = routes[lines[ranked[0].fit.line].route]
            let left = remaining(ranked[0].fit)
            return Guess(routeID: route.id, name: route.name, remaining: left...left)
        }
        let times = ranked.filter { $0.p >= Self.plausible }.map { remaining($0.fit) }
        return Guess(routeID: nil, name: nil, remaining: times.min()!...times.max()!)
    }

    /// ルートの大半を歩き終えていれば、普段に対する今回の時間の比を返す。
    func completed(at end: Date) -> (routeID: UUID, ratio: Double)? {
        guard let id = guess(at: end)?.routeID,
              let fit = fits().first(where: { routes[lines[$0.line].route].id == id })
        else { return nil }
        let line = lines[fit.line]
        let usual = line.elapsed[fit.index] - line.elapsed[line.origin[fit.index]]
        guard usual > line.elapsed.last! * 0.7 else { return nil }
        return (id, min(2, max(0.5, end.timeIntervalSince(startedAt!) / usual)))
    }
}
