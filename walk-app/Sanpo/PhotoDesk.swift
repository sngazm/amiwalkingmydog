import Observation
import Photos
import UIKit

/// 散歩サイトで犬の写真を待っている人。
struct PhotoRequest: Decodable, Identifiable, Equatable {
    let id: String
    /// 友達が入れた名前。空なら匿名。
    let name: String
    /// せびった時刻 (ミリ秒)。
    let at: Double

    var title: String { name.isEmpty ? "匿名さん" : name }
}

/// 送った写真と、受け取った人の様子。
struct SentPhoto: Decodable, Identifiable, Equatable {
    struct Person: Decodable, Identifiable, Equatable {
        let id: String
        let name: String
        /// 通知の結果。知らない値が来ても散歩の状態まで読めなくならないよう、文字のまま受ける。
        let push: String
        /// 写真が相手の画面に出た時刻 (ミリ秒)。まだならnull。
        let seenAt: Double?
        let emoji: String?

        var title: String { name.isEmpty ? "匿名さん" : name }
        var state: String {
            if let seenAt {
                return "既読 " + Date(timeIntervalSince1970: seenAt / 1000).formatted(.dateTime.month().day().hour().minute())
            }
            return switch push {
            case "ok": "未読・通知は送りました"
            case "trying": "未読・通知を送っています"
            case "failed": "未読・通知を送れませんでした。サイトを開けば見られます"
            default: "未読・通知を登録していないので、サイトを開くと見られます"
            }
        }
    }

    let id: String
    /// 送った時刻 (ミリ秒)。
    let at: Double
    /// 添えた一言。古いサーバーは返さない。
    let comment: String?
    let to: [Person]

    var date: Date { Date(timeIntervalSince1970: at / 1000) }
    var summary: String {
        let emoji = to.compactMap(\.emoji).joined()
        return "既読 \(to.filter { $0.seenAt != nil }.count)/\(to.count)人" + (emoji.isEmpty ? "" : " " + emoji)
    }
}

/// 友達から届いた「犬の写真がほしい」を受け、撮った写真を選んだ人に送る。
///
/// おねだりは、散歩中に30秒ごとに読むサーバーの状態に載ってくる。
@MainActor
@Observable
final class PhotoDesk {
    private(set) var requests: [PhotoRequest] = []
    /// 送った写真。新しい順。
    private(set) var sent: [SentPhoto] = []
    /// 既読を読み直せなかった理由。
    private(set) var error: String?

    /// ここで撮って、まだiPhoneの「写真」に保存できていない枚数。
    private(set) var unsaved = 0
    @ObservationIgnored private var saving = false

    enum Sheet: String, Identifiable { case send, sent; var id: Self { self } }
    /// 開いている画面。通知を押したときにも開く。
    var sheet: Sheet?

    /// 新しくせびられたときに呼ぶ。
    @ObservationIgnored var onAsked: ([PhotoRequest]) -> Void = { _ in }
    /// 新しく絵文字が付いたときに呼ぶ。
    @ObservationIgnored var onReacted: ([SentPhoto.Person]) -> Void = { _ in }
    @ObservationIgnored private let store: Store
    @ObservationIgnored private let album: PhotoAlbum
    /// 知らせたリアクション。「番号+絵文字」で覚え、別の絵文字に変わったときはまた知らせる。
    @ObservationIgnored private var knownReactions = Set(UserDefaults.standard.stringArray(forKey: "knownReactions") ?? []) {
        didSet { UserDefaults.standard.set(Array(knownReactions), forKey: "knownReactions") }
    }
    /// 知らせたおねだり。アプリが起動し直しても、同じ人を二度知らせない。
    @ObservationIgnored private var known = Set(UserDefaults.standard.stringArray(forKey: "knownPhotoRequests") ?? []) {
        didSet { UserDefaults.standard.set(Array(known), forKey: "knownPhotoRequests") }
    }

    init(store: Store, album: PhotoAlbum) {
        self.store = store
        self.album = album
        unsaved = Self.unsavedFiles().count
    }

    /// サーバーの状態が分かるたびに呼ぶ。
    func follow(_ status: Connection.Status) {
        let new = status.photoRequests ?? []
        if new != requests { requests = new }
        let asked = new.filter { !known.contains($0.id) }
        let ids = Set(new.map(\.id))
        if ids != known { known = ids }
        if !asked.isEmpty {
            Log.add(.photo, "新しくせびられた \(asked.count)人")
            onAsked(asked)
        }
        if let photos = status.sentPhotos {
            followSent(photos)
            album.follow(photos)
        }
    }

    private func followSent(_ new: [SentPhoto]) {
        guard new != sent else { return }
        let seen = { (all: [SentPhoto]) in all.flatMap(\.to).filter { $0.seenAt != nil }.count }
        if seen(new) != seen(sent) { Log.add(.photo, "既読 \(seen(new))人 / 送った\(new.flatMap(\.to).count)人") }
        sent = new
        let key = { (p: SentPhoto.Person) in p.id + (p.emoji ?? "") }
        let reacted = new.flatMap(\.to).filter { $0.emoji != nil }
        let fresh = reacted.filter { !knownReactions.contains(key($0)) }
        let keys = Set(reacted.map(key))
        if keys != knownReactions { knownReactions = keys }
        if !fresh.isEmpty {
            Log.add(.photo, "新しいリアクション \(fresh.count)件")
            onReacted(fresh)
        }
    }

    /// 既読とリアクションを読み直す。
    func refresh() async {
        guard let connection = store.connection else { error = Failure.notConnected.localizedDescription; return }
        do {
            follow(try await connection.status())
            error = nil
        } catch {
            // 画面を閉じて途中でやめただけなら、失敗ではない。
            if Task.isCancelled { return }
            Log.add(.photo, "既読を読めなかった: \(Log.describe(error))")
            self.error = error.localizedDescription
        }
    }

    /// 送った人数を返す。撮った場所は送らず、このiPhoneの地図にだけ残す。
    func send(_ photo: Data, to ids: Set<String>, comment: String, origin: PhotoAlbum.Origin?) async throws -> Int {
        guard let connection = store.connection else { throw Failure.notConnected }
        let done = try await connection.send(photo: photo, to: ids, comment: comment)
        Log.add(.photo, "\(ids.count)人に送り、\(done.sent)人に届けた (\(photo.count / 1000)KB)")
        if done.sent > 0, let new = done.status.sentPhotos?.first {
            if let origin, origin.coordinate != nil {
                album.add(new.id, origin, comment: new.comment, jpeg: photo)
            } else {
                album.skip(new.id)
            }
        }
        follow(done.status)
        return done.sent
    }

    /// 撮った写真を、縮める前の大きさでiPhoneの「写真」に足す。
    ///
    /// 「設定」で許可を変えるとiOSがアプリを終わらせるので、先にファイルに残し、保存できたら消す。
    func save(shot image: UIImage) async {
        do {
            guard let data = image.jpegData(compressionQuality: 0.95) else { throw Failure.unreadable }
            try FileManager.default.createDirectory(at: Self.unsavedFolder, withIntermediateDirectories: true)
            try data.write(to: Self.unsavedFolder.appending(path: UUID().uuidString + ".jpg"), options: .atomic)
        } catch {
            Log.add(.photo, "撮った写真をアプリに残せなかった: \(Log.describe(error))")
        }
        // 許可しないままでも、たまり続けないようにする。
        for old in Self.unsavedFiles().dropLast(Self.maxUnsaved) {
            try? FileManager.default.removeItem(at: old)
            Log.add(.photo, "保存できないままの古い写真を消した")
        }
        unsaved = Self.unsavedFiles().count
        await saveUnsaved(asking: true)
    }

    /// まだ保存していない写真を「写真」に足す。中を見る許可は求めない。
    func saveUnsaved(asking: Bool) async {
        guard !saving, unsaved > 0 else { return }
        saving = true
        defer { saving = false; unsaved = Self.unsavedFiles().count }
        var status = PHPhotoLibrary.authorizationStatus(for: .addOnly)
        if asking { status = await PHPhotoLibrary.requestAuthorization(for: .addOnly) }
        guard status == .authorized || status == .limited else {
            Log.add(.photo, "「写真」に保存する許可がない (\(status.rawValue))。残り\(unsaved)枚")
            return
        }
        for file in Self.unsavedFiles() {
            do {
                let shotAt = Self.created(file)
                // この処理は写真の仕組みの側のスレッドで呼ばれる。
                try await PHPhotoLibrary.shared().performChanges { @Sendable in
                    PHAssetChangeRequest.creationRequestForAssetFromImage(atFileURL: file)?.creationDate = shotAt
                }
                try FileManager.default.removeItem(at: file)
                Log.add(.photo, "撮った写真を保存した")
            } catch {
                Log.add(.photo, "撮った写真を保存できなかった: \(Log.describe(error))")
                return
            }
        }
    }

    private static let unsavedFolder = URL.applicationSupportDirectory.appending(path: "unsaved-photos")
    private static let maxUnsaved = 20

    /// 古い順。
    private static func unsavedFiles() -> [URL] {
        let files = try? FileManager.default.contentsOfDirectory(at: unsavedFolder, includingPropertiesForKeys: [.creationDateKey])
        return (files ?? []).filter { $0.pathExtension == "jpg" }.sorted { created($0) < created($1) }
    }

    private static func created(_ file: URL) -> Date {
        (try? file.resourceValues(forKeys: [.creationDateKey]))?.creationDate ?? .now
    }

    /// 小さくして描き直す。元の写真に付いている撮影場所などの情報は、ここで落ちる。
    static func prepare(_ image: UIImage) throws -> Data {
        let scale = min(1, maxSide / max(image.size.width, image.size.height, 1))
        let size = CGSize(width: (image.size.width * scale).rounded(), height: (image.size.height * scale).rounded())
        let format = UIGraphicsImageRendererFormat()
        format.scale = 1
        format.opaque = true
        format.preferredRange = .standard
        let small = UIGraphicsImageRenderer(size: size, format: format).image { _ in
            image.draw(in: CGRect(origin: .zero, size: size))
        }
        for quality in [0.8, 0.6, 0.4, 0.2] {
            if let data = small.jpegData(compressionQuality: quality), data.count <= maxBytes { return data }
        }
        throw Failure.tooLarge
    }

    private static let maxSide: CGFloat = 1600
    /// サーバーが受け取れるのは1.9MBまで。
    private static let maxBytes = 1_800_000

    enum Failure: LocalizedError {
        case notConnected, tooLarge, unreadable
        var errorDescription: String? {
            switch self {
            case .notConnected: "サーバーに未接続です。"
            case .tooLarge: "写真を小さくできませんでした。別の写真を選んでください。"
            case .unreadable: "写真を読み込めませんでした。別の写真を選んでください。"
            }
        }
    }
}
