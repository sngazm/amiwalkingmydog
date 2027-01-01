import MapKit
import SwiftUI

extension Color {
    /// 散歩サイトの「散歩中」と同じ色。
    static let walking = Color(red: 1, green: 0.788, blue: 0.302)
    static let walkingInk = Color(red: 0.2, green: 0.137, blue: 0.039)
}

func distanceText(_ meters: Double) -> String {
    meters < 1000 ? "\(Int((meters / 10).rounded()) * 10)m" : String(format: "%.1fkm", meters / 1000)
}

func minutesText(_ seconds: TimeInterval) -> String {
    "\(max(1, Int((seconds / 60).rounded())))分"
}

/// 散歩サイトと同じ書き方。見込みなので、10分以上は5分刻みに丸める。
func remainingText(_ r: ClosedRange<TimeInterval>) -> String {
    func round(_ s: TimeInterval) -> Int {
        let m = max(0, s / 60)
        return m >= 10 ? Int((m / 5).rounded()) * 5 : Int(m.rounded())
    }
    let (lo, hi) = (round(r.lowerBound), round(r.upperBound))
    if hi < 1 { return "まもなく帰宅" }
    return lo == hi ? "残り約\(hi)分" : "残り約\(max(1, lo))〜\(hi)分"
}

/// 線全体が入る地図の範囲。
func region(for path: [Coordinate]) -> MapCameraPosition {
    guard !path.isEmpty else { return .automatic }
    let rect = path.map { MKMapRect(origin: MKMapPoint($0.cl), size: MKMapSize()) }.reduce(MKMapRect.null) { $0.union($1) }
    let margin = max(rect.width, rect.height) * 0.2 + 500
    return .rect(rect.insetBy(dx: -margin, dy: -margin))
}

struct PathMap: View {
    @Environment(PhotoAlbum.self) private var album
    let path: [Coordinate]
    var shots: [Shot] = []
    @State private var reach = 100.0
    @State private var opened: ShotGroup?

    var body: some View {
        MapReader { proxy in
            Map(initialPosition: region(for: path)) {
                MapPolyline(coordinates: path.map(\.cl)).stroke(.tint, lineWidth: 5)
                if let start = path.first {
                    Marker("出発", systemImage: "house.fill", coordinate: start.cl)
                }
                ShotMarks(groups: ShotGroup.make(shots, reach: reach), album: album) { opened = $0 }
            }
            .onMapCameraChange { _ in reach = ShotGroup.reach(proxy) ?? reach }
            .sheet(item: $opened) { ShotsView(shots: $0.shots) }
            .mapStyle(.standard(pointsOfInterest: .excludingAll))
        }
    }
}
