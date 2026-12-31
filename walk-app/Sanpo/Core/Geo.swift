import Foundation

struct Coordinate: Codable, Hashable, Sendable {
    var lat: Double
    var lon: Double

    /// 散歩の範囲では地球を平面とみなしても誤差は無視できる。
    func distance(to o: Coordinate) -> Double {
        let metersPerDegree = 111_195.0
        let dy = (o.lat - lat) * metersPerDegree
        let dx = (o.lon - lon) * metersPerDegree * cos((lat + o.lat) / 2 * .pi / 180)
        return (dx * dx + dy * dy).squareRoot()
    }

    func toward(_ o: Coordinate, _ t: Double) -> Coordinate {
        Coordinate(lat: lat + (o.lat - lat) * t, lon: lon + (o.lon - lon) * t)
    }
}

/// 時刻つきの位置。
struct TrackPoint: Codable, Hashable, Sendable {
    var coordinate: Coordinate
    var time: Date
}

func length(of path: [Coordinate]) -> Double {
    zip(path, path.dropFirst()).reduce(0) { $0 + $1.0.distance(to: $1.1) }
}
