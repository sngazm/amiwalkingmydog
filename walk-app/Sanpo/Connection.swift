import Foundation
import Security

/// 散歩サーバーの住所と、本人の合言葉。
struct Connection: Equatable {
    let base: URL
    let token: String

    struct Status: Decodable {
        enum State: String, Decodable { case walking, idle, unknown }
        let state: State
        /// 散歩を始めた時刻 (ミリ秒)。
        let since: Double?
        /// 「お試し」が終わる時刻 (ミリ秒)。お試し中でなければない。
        let trialUntil: Double?
        /// 犬の写真を待っている人。古いサーバーは返さない。
        let photoRequests: [PhotoRequest]?
        /// 送った写真の既読とリアクション。古いサーバーは返さない。
        let sentPhotos: [SentPhoto]?
        /// 散歩への意気込み。なければnull。古いサーバーは返さない。
        let word: String?
    }

    /// 「https://サーバー/#合言葉」の形の接続コードを読む。
    init?(code: String) {
        guard let parts = URLComponents(string: code.trimmingCharacters(in: .whitespacesAndNewlines)),
              let token = parts.fragment, !token.isEmpty, let host = parts.host
        else { return nil }
        #if !DEBUG
        guard parts.scheme == "https" else { return nil }
        #endif
        var base = URLComponents()
        base.scheme = parts.scheme
        base.host = host
        base.port = parts.port
        guard let url = base.url else { return nil }
        self.base = url
        self.token = token
    }

    func status() async throws -> Status {
        try await send("GET", "/api/owner/status")
    }

    /// 自宅を出たことを知らせる。サーバーがTileの出発と突き合わせ、散歩かどうかを決める。
    func left() async throws {
        _ = try await send("POST", "/api/owner/left")
    }

    /// iPhoneのそばにTileがあることを知らせる。サーバーはAtomの受信の途切れと合わせて、早めに出発と判定する。
    /// 家のWi-Fiに戻ったら、nilで取り消す。
    func near(wifiLostAt: Date?) async throws {
        let body = ["leftSec": wifiLostAt.map { max(0, -$0.timeIntervalSinceNow) }]
        _ = try await send("POST", "/api/owner/near", JSONEncoder().encode(body))
    }

    /// 位置は送らない。送るのはルート名と残り時間だけ。
    func report(_ guess: Guess?) async throws -> Status {
        struct Body: Encodable {
            let name: String?
            let minSec: Double
            let maxSec: Double
            func encode(to encoder: Encoder) throws {
                var c = encoder.container(keyedBy: CodingKeys.self)
                try c.encode(name, forKey: .name)  // 未定のときも省かずnullを送る
                try c.encode(minSec, forKey: .minSec)
                try c.encode(maxSec, forKey: .maxSec)
            }
            enum CodingKeys: CodingKey { case name, minSec, maxSec }
        }
        let limit = 6 * 3600.0
        let body = guess.map {
            Body(name: $0.name, minSec: min(limit, $0.remaining.lowerBound), maxSec: min(limit, $0.remaining.upperBound))
        }
        return try await send("POST", "/api/owner/route", JSONEncoder().encode(body))
    }

    /// 電波と判定の状態。呼んでいる間、Atomは細かく報告する。
    func signal() async throws -> SignalReport {
        try await .decode(request("GET", "/api/owner/live"))
    }

    func audience() async throws -> Audience {
        try await .decode(request("GET", "/api/owner/audience"))
    }

    /// これから30分の間に始まる散歩を「お試し」にする。友達に通知せず、サイトにも出ない。
    func setTrial(_ on: Bool) async throws -> Status {
        try await send("POST", "/api/owner/trial", JSONEncoder().encode(["on": on]))
    }

    /// 出発の通知と散歩サイトに添える意気込み。空なら消す。
    func setWord(_ text: String) async throws -> Status {
        try await send("POST", "/api/owner/word", JSONEncoder().encode(["text": text]))
    }

    struct Hint: Decodable {
        enum Result: String, Decodable { case sent, trial, walking, recent }
        let result: Result
        let devices: Int
        /// 次に送れる時刻 (ミリ秒)。
        let nextAt: Double?
    }

    /// 「散歩をする気配が出ています」と友達に知らせる。続けては送れず、お試し中は送らない。
    func hint() async throws -> Hint {
        try await JSONDecoder().decode(Hint.self, from: request("POST", "/api/owner/hint"))
    }

    /// 「散歩ではない」。サーバーは、Tileが家に戻るまで散歩を始め直さない。
    func cancel() async throws {
        _ = try await request("POST", "/api/owner/cancel")
    }

    /// 送った写真の住所。番号を知っていれば、合言葉なしで見られる。
    func photoURL(_ id: String) -> URL { base.appending(path: "photo/\(id)") }

    struct PhotoResult: Decodable { let sent: Int, status: Status }

    /// 選んだ人に写真 (JPEG) と一言を送る。一言は空でもよい。もう渡した人には、サーバーが二重に送らない。
    func send(photo: Data, to ids: Set<String>, comment: String) async throws -> PhotoResult {
        try await JSONDecoder().decode(PhotoResult.self, from: request(
            "POST", "/api/owner/photo", photo, query: [URLQueryItem(name: "to", value: ids.joined(separator: ","))], type: "image/jpeg",
            headers: ["x-comment": comment.addingPercentEncoding(withAllowedCharacters: Self.plain) ?? ""], timeout: 60))
    }

    /// 符号化しなくてよい文字。.alphanumericsは日本語も含むので使わない。
    private static let plain = CharacterSet(charactersIn: "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789")

    /// 着信の通知の宛先を登録する。
    func register(voipToken: String, sandbox: Bool, accepting: Bool) async throws {
        struct Body: Encodable { let token: String, sandbox: Bool, accepting: Bool }
        _ = try await request("POST", "/api/owner/device",
                              JSONEncoder().encode(Body(token: voipToken, sandbox: sandbox, accepting: accepting)))
    }

    /// 通話の取り次ぎにつなぐための要求。
    func callRequest(id: String) -> URLRequest? {
        guard var parts = URLComponents(url: base, resolvingAgainstBaseURL: false) else { return nil }
        parts.scheme = parts.scheme == "http" ? "ws" : "wss"
        parts.path = "/api/owner/call"
        parts.queryItems = [URLQueryItem(name: "id", value: id)]
        guard let url = parts.url else { return nil }
        var request = URLRequest(url: url, timeoutInterval: 15)
        request.setValue("Bearer \(token)", forHTTPHeaderField: "authorization")
        return request
    }

    private func send(_ method: String, _ path: String, _ body: Data? = nil) async throws -> Status {
        try await JSONDecoder().decode(Status.self, from: request(method, path, body))
    }

    private func request(_ method: String, _ path: String, _ body: Data? = nil, query: [URLQueryItem] = [],
                         type: String = "application/json", headers: [String: String] = [:], timeout: TimeInterval = 15) async throws -> Data {
        var url = base.appending(path: path)
        if !query.isEmpty { url.append(queryItems: query) }
        var request = URLRequest(url: url, timeoutInterval: timeout)
        request.httpMethod = method
        request.httpBody = body
        request.setValue("Bearer \(token)", forHTTPHeaderField: "authorization")
        request.setValue(type, forHTTPHeaderField: "content-type")
        for (name, value) in headers { request.setValue(value, forHTTPHeaderField: name) }
        let began = Date.now
        let (data, response): (Data, URLResponse)
        do {
            (data, response) = try await URLSession.shared.data(for: request)
        } catch {
            Log.add(.net, "\(method) \(path) 失敗: \(Log.describe(error))")
            throw error
        }
        let status = (response as? HTTPURLResponse)?.statusCode
        // 何秒かごとに呼ぶものは、失敗したときだけ残す。
        if status != 200 && status != 204 || path != "/api/owner/live" && path != "/api/owner/route" {
            Log.add(.net, "\(method) \(path) → \(status ?? 0) (\(Int(-began.timeIntervalSinceNow * 1000))ミリ秒)")
        }
        switch status {
        case 200, 204: return data
        case 401: throw Failure.wrongToken
        case let code: throw Failure.http(code ?? 0)
        }
    }

    enum Failure: LocalizedError {
        case wrongToken, http(Int)
        var errorDescription: String? {
            switch self {
            case .wrongToken: "接続コードの合言葉が違います。"
            case .http(let code): "サーバーがエラーを返しました (\(code))。"
            }
        }
    }

    // 合言葉があれば誰でも本人の散歩を操作できるので、キーチェーンに保存する。
    private static let query: [CFString: Any] = [kSecClass: kSecClassGenericPassword, kSecAttrService: "connection"]

    static func stored() -> Connection? {
        var out: CFTypeRef?
        let q = query.merging([kSecReturnData: true]) { $1 }
        guard SecItemCopyMatching(q as CFDictionary, &out) == errSecSuccess, let data = out as? Data else { return nil }
        return Connection(code: String(decoding: data, as: UTF8.self))
    }

    static func store(_ c: Connection?) {
        SecItemDelete(query as CFDictionary)
        guard let c else { return }
        let q = query.merging([
            kSecValueData: Data("\(c.base.absoluteString)/#\(c.token)".utf8),
            // 画面ロック中にも使う。
            kSecAttrAccessible: kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly,
        ]) { $1 }
        SecItemAdd(q as CFDictionary, nil)
    }
}
