import SwiftUI

@main
struct SanpoApp: App {
    @UIApplicationDelegateAdaptor(AppDelegate.self) private var delegate
    @Environment(\.scenePhase) private var scenePhase

    var body: some Scene {
        WindowGroup {
            RootView()
                .environment(delegate.store)
                .environment(delegate.tracker)
                .environment(delegate.calls)
                .environment(delegate.notifier)
                .environment(delegate.finder)
                .environment(delegate.photos)
                .environment(delegate.album)
                .environment(delegate.words)
        }
        .onChange(of: scenePhase) { _, phase in
            Log.add(.app, "画面: \(phase)")
            if phase == .active {
                Task {
                    await delegate.tracker.refresh()
                    await delegate.calls.register()
                    await delegate.notifier.refresh()
                    // 「設定」で許可してもらったあとは、開き直したときに保存する。
                    await delegate.photos.saveUnsaved(asking: false)
                }
            }
        }
    }
}

/// 自宅を出るとiOSが画面なしでアプリを起動するので、画面ではなくここで位置の監視を用意する。
@MainActor
final class AppDelegate: NSObject, UIApplicationDelegate {
    /// SwiftUIが間に入るので、UIApplication.shared.delegate からはたどれない。
    private(set) static var shared: AppDelegate?

    let store = Store()
    private(set) lazy var tracker = WalkTracker(store: store)
    let finder = TileFinder()
    private(set) lazy var calls = CallManager(store: store)
    private(set) lazy var album = PhotoAlbum(store: store, tracker: tracker)
    private(set) lazy var photos = PhotoDesk(store: store, album: album)
    private(set) lazy var words = WordDesk(store: store)
    private(set) lazy var notifier = WalkNotifier(tracker: tracker, calls: calls, photos: photos)

    func application(_ application: UIApplication,
                     didFinishLaunchingWithOptions options: [UIApplication.LaunchOptionsKey: Any]?) -> Bool {
        Self.shared = self
        logLaunch(application, options)
        #if DEBUG
        if let code = ProcessInfo.processInfo.environment["SANPO_CONNECTION"] {
            store.connection = Connection(code: code)
        }
        #endif
        // 着信や、通知のボタンで起こされたときも、すぐ応じられるようにここで作る。
        let (calls, notifier, finder, photos, words) = (calls, notifier, finder, photos, words)
        tracker.onWalkStarted = { notifier.walkStarted() }
        tracker.onWalkEnded = { notifier.walkEnded() }
        tracker.onStatus = { calls.follow($0); photos.follow($0); words.follow($0) }
        photos.onAsked = { notifier.photosAsked($0) }
        photos.onReacted = { notifier.reacted($0) }
        tracker.onMaybeLeft = { finder.search($0) }
        tracker.onStopped = { finder.stop() }
        finder.onNear = { [tracker] in tracker.tileNear(wifiLostAt: $0) }
        tracker.prepare()
        return true
    }

    /// iOSに起こされたのか、本人が開いたのかを、あとで見分けられるようにする。
    private func logLaunch(_ application: UIApplication, _ options: [UIApplication.LaunchOptionsKey: Any]?) {
        let version = Bundle.main.executableURL.flatMap { try? $0.resourceValues(forKeys: [.contentModificationDateKey]).contentModificationDate }
        Log.add(.app, [
            "起動",
            "状態 \(application.applicationState == .background ? "背景" : "画面あり")",
            "きっかけ \(options.map { $0.keys.map(\.rawValue).joined(separator: ",") } ?? "なし")",
            "ロック \(!application.isProtectedDataAvailable)",
            "省電力 \(ProcessInfo.processInfo.isLowPowerModeEnabled)",
            "背景更新 \(application.backgroundRefreshStatus == .available)",
            "iOS \(UIDevice.current.systemVersion)",
            "ビルド \(version?.formatted(.iso8601) ?? "不明")",
        ].joined(separator: " / "))
        let center = NotificationCenter.default
        let watched: [(Notification.Name, String)] = [
            (UIApplication.protectedDataWillBecomeUnavailableNotification, "ロックされた"),
            (UIApplication.protectedDataDidBecomeAvailableNotification, "ロックが外れた"),
            (UIApplication.didReceiveMemoryWarningNotification, "メモリー不足の警告"),
            (UIApplication.willTerminateNotification, "終了する"),
            (.NSProcessInfoPowerStateDidChange, "省電力モードが変わった"),
        ]
        for (name, text) in watched {
            // アプリが動いている間ずっと見るので、外さない。
            _ = center.addObserver(forName: name, object: nil, queue: nil) { _ in Log.add(.app, text) }
        }
    }
}

struct RootView: View {
    @Environment(PhotoDesk.self) private var photos

    var body: some View {
        TabView {
            Tab("散歩", systemImage: "figure.walk") { WalkView() }
            Tab("ルート", systemImage: "point.topleft.down.to.point.bottomright.curvepath") { RoutesView() }
            Tab("設定", systemImage: "gearshape") { SettingsView() }
        }
        .sheet(item: Bindable(photos).sheet) { sheet in
            switch sheet {
            case .send: PhotoView()
            case .sent: SentPhotosView()
            }
        }
    }
}
