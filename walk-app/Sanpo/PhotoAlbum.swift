import ImageIO
import Observation
import UIKit

/// 友達に送った写真と、撮った場所。
struct Shot: Codable, Identifiable, Hashable {
    /// サーバーが付けた写真の番号。
    let id: String
    let at: Date
    let coordinate: Coordinate
    let comment: String?
}

/// 送った写真を、地図に出すためにiPhoneの中に残す。サーバーの写真は3日で消え、場所は送らない。
@MainActor
@Observable
final class PhotoAlbum {
    /// 新しい順。
    private(set) var shots: [Shot] { didSet { Store.save(shots, "shots") } }

    @ObservationIgnored private let store: Store
    @ObservationIgnored private let tracker: WalkTracker
    @ObservationIgnored private let thumbs = NSCache<NSString, UIImage>()
    /// 取り込みを試した写真。起動し直すまで、同じ写真を何度も取りに行かない。
    @ObservationIgnored private var tried: Set<String> = []
    /// 撮った場所が分からないまま送った写真。送った時刻の場所で取り込まないよう、起動し直しても覚えておく。
    @ObservationIgnored private var unplaced: Set<String> { didSet { Store.save(unplaced, "unplaced-shots") } }

    init(store: Store, tracker: WalkTracker) {
        self.store = store
        self.tracker = tracker
        shots = Store.load("shots") ?? []
        unplaced = Store.load("unplaced-shots") ?? []
    }

    /// 写真を撮った時刻と場所。
    struct Origin {
        var at: Date
        var coordinate: Coordinate?
    }

    /// いま撮った写真の場所。散歩を記録していなければ分からない。
    func now() -> Origin { Origin(at: .now, coordinate: place(at: .now)) }

    /// 選んだ写真に付いている時刻と場所。場所がなければ、その時刻の散歩の記録から探す。
    func origin(of photo: Data) -> Origin? {
        guard let source = CGImageSourceCreateWithData(photo as CFData, nil),
              let info = CGImageSourceCopyPropertiesAtIndex(source, 0, nil) as? [CFString: Any]
        else { return nil }
        let exif = info[kCGImagePropertyExifDictionary] as? [CFString: Any]
        let text = exif?[kCGImagePropertyExifDateTimeOriginal] as? String
        let format = DateFormatter()
        format.locale = Locale(identifier: "en_US_POSIX")
        format.dateFormat = "yyyy:MM:dd HH:mm:ss"
        // 時差が書いてあれば、撮った土地の時刻として読む。
        var at = text.flatMap(format.date)
        if let text, let zone = exif?[kCGImagePropertyExifOffsetTimeOriginal] as? String {
            format.dateFormat = "yyyy:MM:dd HH:mm:ssxxx"
            at = format.date(from: text + zone) ?? at
        }
        let gps = info[kCGImagePropertyGPSDictionary] as? [CFString: Any]
        if let lat = gps?[kCGImagePropertyGPSLatitude] as? Double, let lon = gps?[kCGImagePropertyGPSLongitude] as? Double {
            let south = gps?[kCGImagePropertyGPSLatitudeRef] as? String == "S"
            let west = gps?[kCGImagePropertyGPSLongitudeRef] as? String == "W"
            return Origin(at: at ?? .now, coordinate: Coordinate(lat: south ? -lat : lat, lon: west ? -lon : lon))
        }
        return at.map { Origin(at: $0, coordinate: place(at: $0)) }
    }

    private func place(at time: Date) -> Coordinate? {
        if let walk = tracker.current, let c = Sanpo.place(in: walk.track, until: .now, at: time) { return c }
        return store.walks.lazy.compactMap { Sanpo.place(in: $0.track, until: $0.end, at: time) }.first
    }

    /// 撮った場所が分からない写真を送った。地図には出さない。
    func skip(_ id: String) { unplaced.insert(id) }

    /// 送った写真を残す。
    func add(_ id: String, _ origin: Origin, comment: String?, jpeg: Data) {
        guard let coordinate = origin.coordinate, !shots.contains(where: { $0.id == id }) else { return }
        do {
            try FileManager.default.createDirectory(at: Self.folder, withIntermediateDirectories: true)
            try jpeg.write(to: Self.file(id), options: [.atomic, .completeFileProtectionUntilFirstUserAuthentication])
        } catch {
            return Log.add(.photo, "地図に出す写真を残せない: \(Log.describe(error))")
        }
        shots = (shots + [Shot(id: id, at: origin.at, coordinate: coordinate, comment: comment)]).sorted { $0.at > $1.at }
        Log.add(.photo, "地図に写真を足した (全部で\(shots.count)枚)")
    }

    /// まだ地図にない送った写真を、サーバーに残っている3日の間に取り込む。場所は、送った時刻の散歩の記録から探す。
    func follow(_ sent: [SentPhoto]) {
        guard let connection = store.connection else { return }
        for photo in sent where !tried.contains(photo.id) && !unplaced.contains(photo.id) && !shots.contains(where: { $0.id == photo.id }) {
            guard let c = place(at: photo.date) else { continue }
            tried.insert(photo.id)
            Task {
                do {
                    let (data, response) = try await URLSession.shared.data(from: connection.photoURL(photo.id))
                    guard (response as? HTTPURLResponse)?.statusCode == 200 else { throw URLError(.badServerResponse) }
                    add(photo.id, Origin(at: photo.date, coordinate: c), comment: photo.comment, jpeg: data)
                } catch {
                    tried.remove(photo.id)
                    Log.add(.photo, "送った写真を地図に取り込めない: \(Log.describe(error))")
                }
            }
        }
    }

    func image(_ shot: Shot) -> UIImage? { UIImage(contentsOfFile: Self.file(shot.id).path) }

    func thumb(_ shot: Shot) -> UIImage? {
        if let ready = thumbs.object(forKey: shot.id as NSString) { return ready }
        guard let source = CGImageSourceCreateWithURL(Self.file(shot.id) as CFURL, nil),
              let small = CGImageSourceCreateThumbnailAtIndex(source, 0, [
                kCGImageSourceCreateThumbnailFromImageAlways: true,
                kCGImageSourceCreateThumbnailWithTransform: true,
                kCGImageSourceThumbnailMaxPixelSize: 240,
              ] as CFDictionary)
        else { return nil }
        let image = UIImage(cgImage: small)
        thumbs.setObject(image, forKey: shot.id as NSString)
        return image
    }

    private static let folder = URL.applicationSupportDirectory.appending(path: "sent-photos")
    private static func file(_ id: String) -> URL { folder.appending(path: id + ".jpg") }
}
