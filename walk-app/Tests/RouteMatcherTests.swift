import Foundation
import XCTest
@testable import SanpoCore

/// 原点からの東西・南北のメートルで道を書く。
private let origin = Coordinate(lat: 35.0, lon: 135.0)
private func at(_ x: Double, _ y: Double) -> Coordinate {
    Coordinate(lat: origin.lat + y / 111_195, lon: origin.lon + x / (111_195 * cos(origin.lat * .pi / 180)))
}
private let t0 = Date(timeIntervalSince1970: 1_800_000_000)

/// 再現できる乱数。
private struct Seeded: RandomNumberGenerator {
    var state: UInt64
    mutating func next() -> UInt64 {
        state &+= 0x9E37_79B9_7F4A_7C15
        var z = state
        z = (z ^ (z >> 30)) &* 0xBF58_476D_1CE4_E5B9
        z = (z ^ (z >> 27)) &* 0x94D0_49BB_1331_11EB
        return z ^ (z >> 31)
    }
}

/// 道に沿って歩いた位置を5秒ごとに作る。誤差は、続けて同じ向きにずれる分と毎回ばらつく分を足す。
private func walk(_ path: [Coordinate], speed: Double = 1.0, noise: Double = 8, skip: Double = 0,
                  seed: UInt64 = 1) -> [TrackPoint] {
    var rng = Seeded(state: seed)
    var bias = (0.0, 0.0)
    var out: [TrackPoint] = []
    let total = length(of: path)
    var d = skip
    while d <= total {
        var rest = d, c = path.last!
        for (a, b) in zip(path, path.dropFirst()) {
            let l = a.distance(to: b)
            if rest <= l { c = a.toward(b, rest / l); break }
            rest -= l
        }
        func r() -> Double { Double.random(in: -1...1, using: &rng) }
        bias = (bias.0 * 0.95 + r() * noise * 0.3, bias.1 * 0.95 + r() * noise * 0.3)
        let e = at(bias.0 + r() * noise / 3, bias.1 + r() * noise / 3)
        c = Coordinate(lat: c.lat + e.lat - origin.lat, lon: c.lon + e.lon - origin.lon)
        out.append(TrackPoint(coordinate: c, time: t0.addingTimeInterval((d - skip) / speed)))
        d += speed * 5
    }
    return out
}

final class RouteMatcherTests: XCTestCase {
    // 最初の300mは共通で、その先で分かれる3本。
    let river = [at(0, 0), at(0, 300), at(400, 300), at(400, 1100), at(0, 1100), at(0, 300), at(0, 0)]
    let park = [at(0, 0), at(0, 300), at(-300, 300), at(-300, 600), at(0, 600), at(0, 300), at(0, 0)]
    let shrine = [at(0, 0), at(0, -700), at(0, 0)]  // 同じ道を往復

    var routes: [Route] {
        [Route(name: "川", drawn: river), Route(name: "公園", drawn: park), Route(name: "神社", drawn: shrine)]
    }

    private func run(_ track: [TrackPoint], _ routes: [Route]) -> [(meters: Double, guess: Guess?)] {
        var m = RouteMatcher(routes: routes)
        var meters = 0.0
        return track.enumerated().map { i, p in
            if i > 0 { meters += 5 }
            m.add(p)
            return (meters, m.guess(at: p.time))
        }
    }

    func testSharedStartIsUndecidedThenResolves() {
        for seed in 1...20 {
            let g = run(walk(river, seed: UInt64(seed)), routes)
            let shared = g.first { $0.meters == 200 }!.guess!
            XCTAssertNil(shared.name, "seed \(seed)")
            XCTAssertEqual(shared.remaining.lowerBound, 1600, accuracy: 150)
            XCTAssertEqual(shared.remaining.upperBound, 2800, accuracy: 150)
            for x in g where x.meters >= 450 { XCTAssertEqual(x.guess?.name, "川", "seed \(seed) \(x.meters)m") }
        }
    }

    func testRemainingTimeIsClose() {
        for seed in 1...20 {
            for (path, name) in [(river, "川"), (park, "公園"), (shrine, "神社")] {
                let total = length(of: path)
                for x in run(walk(path, seed: UInt64(seed)), routes) where x.meters >= 500 {
                    XCTAssertEqual(x.guess?.name, name)
                    XCTAssertEqual(x.guess!.remaining.lowerBound, total - x.meters, accuracy: 90,
                                   "\(name) seed \(seed) \(x.meters)m")
                }
            }
        }
    }

    func testReverseDirection() {
        // 逆回りは600mまで公園の逆回りと同じ道
        for x in run(walk(river.reversed()), routes) where x.meters >= 750 && x.meters < 2900 {
            XCTAssertEqual(x.guess?.name, "川")
            XCTAssertEqual(x.guess!.remaining.lowerBound, 3000 - x.meters, accuracy: 120)
        }
    }

    func testLateStartOfTracking() {
        // iPhoneが外出に気づくのが200m先だった場合
        let g = run(walk(shrine, skip: 200), routes)
        XCTAssertEqual(g.last { $0.meters == 300 }!.guess!.remaining.lowerBound, 900, accuracy: 90)
    }

    func testUnknownRouteGivesNoGuess() {
        let other = [at(0, 0), at(900, -100), at(900, -1000)]
        for x in run(walk(other), routes) where x.meters >= 800 { XCTAssertNil(x.guess, "\(x.meters)m") }
    }

    func testChangingRouteMidway() {
        // 神社へ向かいかけて引き返し、川へ行く
        let path = [at(0, 0), at(0, -200)] + river
        let g = run(walk(path), routes)
        XCTAssertEqual(g.last!.guess?.name, "川")
        XCTAssertEqual(g.first { $0.meters == 1600 }!.guess?.name, "川")
    }

    func testSlowDayStretchesRemaining() {
        let g = run(walk(river, speed: 0.6), routes)
        let half = g[g.count / 2]
        // 残り1500mを0.6m/秒なら2500秒。普段どおりなら1500秒。
        XCTAssertGreaterThan(half.guess!.remaining.lowerBound, 2000)
        XCTAssertLessThan(half.guess!.remaining.lowerBound, 2800)
    }

    func testPauseKeepsPosition() {
        var track = walk(river)
        let stop = track[200]
        track = Array(track[...200]) + (1...60).map {
            TrackPoint(coordinate: stop.coordinate, time: stop.time.addingTimeInterval(Double($0) * 5))
        }
        let g = run(track, routes).last!.guess!
        XCTAssertEqual(g.name, "川")
        XCTAssertGreaterThan(g.remaining.lowerBound, 2050)
    }

    func testLearnsFromCompletedWalk() {
        var m = RouteMatcher(routes: routes)
        let track = walk(river, speed: 0.8)
        for p in track { m.add(p) }
        let done = m.completed(at: track.last!.time)!
        XCTAssertEqual(done.ratio, 1.25, accuracy: 0.05)
        var r = routes[0]
        r.learn(ratio: done.ratio)
        XCTAssertEqual(r.duration, 3750, accuracy: 200)
        r.learn(ratio: 2)
        XCTAssertEqual(r.duration, 3750 * 1.3, accuracy: 300)
    }

    func testIncompleteWalkIsNotLearned() {
        var m = RouteMatcher(routes: routes)
        for p in walk(river).prefix(300) { m.add(p) }
        XCTAssertNil(m.completed(at: t0.addingTimeInterval(1500)))
    }

    func testWalkedRouteFillsGapToHome() {
        let r = Route(name: "x", walked: walk(shrine, noise: 0, skip: 150), home: at(0, 0))
        XCTAssertEqual(r.distance, 1400, accuracy: 10)
        XCTAssertEqual(r.duration, 1400, accuracy: 10)
    }

    func testNoRoutes() {
        XCTAssertNil(run(walk(river), []).last!.guess)
    }
}
