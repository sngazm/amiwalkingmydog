import Foundation

/// 散歩サイトで通知を登録している端末の数と、過去のお知らせの結果。
struct Audience: Decodable {
    struct Services: Decodable { let apple: Int, google: Int, other: Int }
    struct Week: Decodable { let added: Int, removed: Int }
    struct Notice: Decodable, Identifiable {
        let at: Date
        let target: Int
        /// AppleやGoogleの配信の仕組みが受け取った数。
        let accepted: Int
        let failed: Int
        /// 「散歩の気配」のお知らせか。
        let hint: Bool?
        var id: Date { at }
    }

    let devices: Int
    let services: Services
    let week: Week
    let notices: [Notice]

    static func decode(_ data: Data) throws -> Audience {
        let decoder = JSONDecoder()
        decoder.dateDecodingStrategy = .millisecondsSince1970
        return try decoder.decode(Audience.self, from: data)
    }
}
