import Foundation
import XCTest
@testable import SanpoCore

final class ClusterTests: XCTestCase {
    /// 南北に何メートル進んだ所か。
    private func north(_ m: Double) -> Coordinate { Coordinate(lat: 35 + m / 111_195, lon: 135) }
    private let t0 = Date(timeIntervalSince1970: 1_800_000_000)

    func testGroupsNearbyOnly() {
        let out = clusters([0.0, 10, 100, 105, 300], within: 20) { self.north($0) }
        XCTAssertEqual(out, [[0, 10], [100, 105], [300]])
        XCTAssertEqual(clusters([0.0, 10, 100, 105, 300], within: 1000) { self.north($0) }.count, 1)
        XCTAssertTrue(clusters([Double](), within: 20) { self.north($0) }.isEmpty)
    }

    func testPlaceFollowsTrack() {
        let track = [0.0, 10, 400].enumerated().map { i, t in TrackPoint(coordinate: north(Double(i) * 50), time: t0 + t) }
        let end = t0 + 500
        XCTAssertEqual(place(in: track, until: end, at: t0 + 9), north(50))
        XCTAssertEqual(place(in: track, until: end, at: t0 + 100), north(50))  // 立ち止まっている間
        XCTAssertEqual(place(in: track, until: end, at: t0 + 530), north(100))
        XCTAssertNil(place(in: track, until: end, at: t0 + 600))
        XCTAssertNil(place(in: track, until: end, at: t0 - 100))
        XCTAssertNil(place(in: [], until: end, at: t0))
    }
}
