import Foundation
import Observation
import UserNotifications

/// 散歩と判定されたことを本人に知らせ、通知のボタンからの操作を受ける。
@MainActor
@Observable
final class WalkNotifier: NSObject {
    private enum Action: String { case quiet, notWalk }
    private static let id = "walk"
    private static let withCalls = "walk-calls"
    nonisolated private static let photo = "photo"
    nonisolated private static let reaction = "photo-reaction"

    private(set) var permission: UNAuthorizationStatus = .notDetermined

    @ObservationIgnored private let center = UNUserNotificationCenter.current()
    @ObservationIgnored private let tracker: WalkTracker
    @ObservationIgnored private let calls: CallManager
    @ObservationIgnored private let photos: PhotoDesk

    init(tracker: WalkTracker, calls: CallManager, photos: PhotoDesk) {
        self.tracker = tracker
        self.calls = calls
        self.photos = photos
        super.init()
        center.delegate = self
        let quiet = UNNotificationAction(identifier: Action.quiet.rawValue, title: "この散歩は通話を受けない",
                                         icon: UNNotificationActionIcon(systemImageName: "phone.down"))
        let notWalk = UNNotificationAction(identifier: Action.notWalk.rawValue, title: "散歩ではない", options: .destructive,
                                           icon: UNNotificationActionIcon(systemImageName: "xmark"))
        center.setNotificationCategories([
            UNNotificationCategory(identifier: Self.id, actions: [notWalk], intentIdentifiers: []),
            UNNotificationCategory(identifier: Self.withCalls, actions: [quiet, notWalk], intentIdentifiers: []),
        ])
    }

    func refresh() async {
        permission = await center.notificationSettings().authorizationStatus
    }

    func request() async {
        _ = try? await center.requestAuthorization(options: [.alert, .sound])
        await refresh()
    }

    func walkStarted() {
        let open = calls.ready && calls.accepting && !calls.quiet
        let trial = tracker.trialUntil != nil
        let body = if trial {
            "お試しです。友達には知らせず、サイトにも出していません。"
        } else if open {
            "通話を受け付けています。長押しすると変えられます。"
        } else if calls.ready {
            "通話は受け付けていません。散歩サイトには「散歩中」と出ています。"
        } else {
            "散歩サイトに「散歩中」と出ています。違うときは長押ししてください。"
        }
        Log.add(.notice, "散歩の開始を知らせた")
        post("散歩が始まりました", body, category: open ? Self.withCalls : Self.id, sound: true)
    }

    /// 散歩が始まった通知のボタンも使えるよう、置き換えずに並べて出す。押すと写真を送る画面が開く。
    func photosAsked(_ asked: [PhotoRequest]) {
        let content = UNMutableNotificationContent()
        content.title = "犬の写真をせびられています"
        content.body = asked.map(\.title).joined(separator: "、") + "が待っています。押すと写真を送れます。"
        content.sound = .default
        center.add(UNNotificationRequest(identifier: Self.photo, content: content, trigger: nil))
    }

    /// 押すと、送った写真の画面が開く。
    func reacted(_ people: [SentPhoto.Person]) {
        let content = UNMutableNotificationContent()
        content.title = "犬の写真にリアクションが付きました"
        content.body = people.map { "\($0.title) \($0.emoji ?? "")" }.joined(separator: "、")
        content.sound = .default
        center.add(UNNotificationRequest(identifier: Self.reaction, content: content, trigger: nil))
    }

    /// 終わった散歩の通知のボタンを押せないようにする。
    func walkEnded() {
        center.removeAllDeliveredNotifications()
    }

    /// 前の通知と置き換える。同じ名前で出すと、ボタンを押した通知をiOSが片付けるときに、新しい通知まで消えてしまう。
    private func post(_ title: String, _ body: String, category: String = "", sound: Bool = false) {
        let content = UNMutableNotificationContent()
        content.title = title
        content.body = body
        content.categoryIdentifier = category
        content.sound = sound ? .default : nil
        center.removeAllDeliveredNotifications()
        center.add(UNNotificationRequest(identifier: UUID().uuidString, content: content, trigger: nil))
    }

    private func perform(_ raw: String) async {
        Log.add(.notice, "通知が押された: \(raw)")
        switch Action(rawValue: raw) {
        case .quiet:
            if await calls.setQuiet(true) {
                post("この散歩は通話を受けません", "次の散歩では、また受け付けます。", category: Self.id)
            } else {
                post("サーバーに伝えられませんでした", "まだ通話がかかってくることがあります。アプリを開くと、もう一度伝えます。", category: Self.withCalls)
            }
        case .notWalk:
            if await tracker.notWalk() {
                post("「散歩中」の表示をやめました", "Tileが家に戻るまで、散歩とは判定しません。")
            } else {
                post("取り消せませんでした", "電波のよいところで、もう一度試してください。", category: Self.id)
            }
        case nil: break  // 通知そのものを押したときは、アプリが開くだけでよい。
        }
    }
}

extension WalkNotifier: UNUserNotificationCenterDelegate {
    nonisolated func userNotificationCenter(_ center: UNUserNotificationCenter,
                                            willPresent notification: UNNotification) async -> UNNotificationPresentationOptions {
        [.banner, .list, .sound]
    }

    nonisolated func userNotificationCenter(_ center: UNUserNotificationCenter,
                                            didReceive response: UNNotificationResponse) async {
        switch response.notification.request.identifier {
        case Self.photo: await MainActor.run { photos.sheet = .send }
        // 写真を選んでいる途中なら、その画面を閉じない。
        case Self.reaction: await MainActor.run { if photos.sheet == nil { photos.sheet = .sent } }
        default: await perform(response.actionIdentifier)
        }
    }
}
