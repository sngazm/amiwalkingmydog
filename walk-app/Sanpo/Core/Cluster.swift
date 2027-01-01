import Foundation

/// 近いものどうしをまとめる。地図を引いたときに、写真が重ならないようにする。
/// 順番どおりに見て、すでにある組の先頭から `meters` 以内なら、いちばん近い組に入れる。
func clusters<T>(_ items: [T], within meters: Double, at place: (T) -> Coordinate) -> [[T]] {
    var out: [[T]] = []
    for item in items {
        let c = place(item)
        let near = out.indices
            .map { (index: $0, distance: place(out[$0][0]).distance(to: c)) }
            .min { $0.distance < $1.distance }
        if let near, near.distance <= meters { out[near.index].append(item) } else { out.append([item]) }
    }
    return out
}

/// 歩いた記録の中で、その時刻にいた場所。立ち止まっている間は点が増えないので、時刻の近い点を返す。
/// 記録の前後 `slack` 秒より外なら、分からないのでnil。
func place(in track: [TrackPoint], until end: Date, at time: Date, slack: TimeInterval = 60) -> Coordinate? {
    guard let first = track.first, time >= first.time.addingTimeInterval(-slack), time <= end.addingTimeInterval(slack)
    else { return nil }
    return track.min { abs($0.time.timeIntervalSince(time)) < abs($1.time.timeIntervalSince(time)) }?.coordinate
}
