import CoreLocation
import Network
import Observation
import UIKit

/// 自宅を出たことに気づき、散歩中の位置を記録して、向かっているルートの見込みをサーバーへ送る。
///
/// 散歩かどうかを決めるのはサーバー。アプリは自宅を出たら知らせて記録を始める。Tileもほぼ同時に
/// 家を出ていればサーバーが散歩中にする。散歩中でないままなら、ただの外出とみなして記録を捨てる。
@MainActor
@Observable
final class WalkTracker: NSObject {
    struct Current: Codable {
        var track: [TrackPoint] = []
        var startedAt = Date.now
        /// アプリのボタンで始めたか。サーバーの状態にかかわらず記録を残す。
        var manual: Bool
        /// サーバーが一度でも散歩中になったか。
        var confirmed = false
        var leftHome = false
        /// 自宅を出たことをサーバーにまだ知らせていなければ、出た時刻。
        var unsentExit: Date?
        var reported = false
        /// Tileがそばにあると分かり、まだサーバーに知らせていなければ、家のWi-Fiが切れた時刻。
        var unsentNear: Date?
        /// 知らせたあと、家のWi-Fiに戻ったら取り消すために覚えておく。
        var sentNear: Bool?
        /// 家のWi-Fiが切れて始まり、家を離れたことをまだ位置で確かめていないか。
        var unverified = false
        var homeSince: Date?
        var distance: Double { length(of: track.map(\.coordinate)) }
    }

    private static let syncEvery: Duration = .seconds(30)
    /// サーバーが散歩中になるのを待つ時間。
    private static let confirmWithin: TimeInterval = 10 * 60
    private static let maxDuration: TimeInterval = 4 * 3600
    /// iOSの領域監視が当てになる最小の半径。
    private static let homeRadius = 100.0
    /// Wi-Fiが切れたあと、位置がこれだけ離れたら外出とみなす。家の中での切断と区別する。
    private static let leftAfter = 50.0
    private static let minWalk = 300.0

    private(set) var current: Current?
    /// 散歩として見せてよい記録。家を出ただけで、まだ散歩と判定されていないうちはnil。
    var walk: Current? { current.flatMap { $0.confirmed || $0.manual ? $0 : nil } }
    private(set) var guess: Guess?
    private(set) var authorization: CLAuthorizationStatus = .notDetermined
    private(set) var precise = true
    private(set) var here: Coordinate?
    private(set) var syncError: String?
    /// 「お試し」が終わる時刻。
    private(set) var trialUntil: Date?

    /// サーバーが散歩中と判定したとき、画面を開いて知った場合を除いて呼ぶ。
    @ObservationIgnored var onWalkStarted: () -> Void = {}
    /// 散歩中と判定された記録が終わったときに呼ぶ。
    @ObservationIgnored var onWalkEnded: () -> Void = {}
    /// サーバーの状態を受け取るたびに呼ぶ。
    @ObservationIgnored var onStatus: (Connection.Status) -> Void = { _ in }

    /// 家のWi-Fiが切れたときと、家から離れたと確かめたときに呼ぶ。Tileを探す計測に使う。
    @ObservationIgnored var onMaybeLeft: (TileFinder.Trigger) -> Void = { _ in }
    /// 記録が終わったときに、散歩だったかどうかにかかわらず呼ぶ。
    @ObservationIgnored var onStopped: () -> Void = {}

    @ObservationIgnored private let store: Store
    @ObservationIgnored private let manager = CLLocationManager()
    @ObservationIgnored private var matcher = RouteMatcher(routes: [])
    @ObservationIgnored private var syncing: Task<Void, Never>?
    /// 記録中だけ動かす。家の近くでWi-Fiにつながれば、帰宅と分かる。
    @ObservationIgnored private var network: NWPathMonitor?
    @ObservationIgnored private var wifiSince: Date?
    @ObservationIgnored private var trail: Coordinate?
    /// アプリで終了した散歩の開始時刻。サーバー側が散歩中のままでも、同じ散歩の記録を再開しない。
    @ObservationIgnored private var dismissed: Double?

    // 詳しい記録のための値。
    @ObservationIgnored private var usedCount = 0
    @ObservationIgnored private var roughCount = 0
    @ObservationIgnored private var lastPlace: Date?
    @ObservationIgnored private var lastState: Connection.Status.State?

    init(store: Store) {
        self.store = store
        super.init()
        manager.delegate = self
        manager.desiredAccuracy = kCLLocationAccuracyBest
        // 間引くと、背景で動き始めた直後に位置が届かず、iOSに早く眠らされる。
        manager.distanceFilter = kCLDistanceFilterNone
        manager.activityType = .fitness
        manager.pausesLocationUpdatesAutomatically = false
    }

    /// 起動のたびに呼ぶ。
    func prepare() {
        updateAuthorization()
        watchHome()
        // 散歩の途中でアプリが終了させられていたら続ける。
        if let saved: Current = Store.load("current") {
            if let last = saved.track.last, last.time.timeIntervalSinceNow > -15 * 60 {
                current = saved
                Log.add(.walk, "前の記録を続ける (\(describe(saved)))")
                rebuildMatcher()
                resume()
            } else {
                Log.add(.walk, "前の記録は古いか位置がないので捨てた (\(describe(saved)))")
                Store.remove("current")
                if saved.confirmed { onWalkEnded() }
            }
        }
    }

    // MARK: 操作

    func requestPermission() {
        if authorization == .notDetermined { manager.requestWhenInUseAuthorization() } else { manager.requestAlwaysAuthorization() }
    }

    func locate() { manager.requestLocation() }

    func setHome(_ c: Coordinate?) {
        store.home = c
        watchHome()
    }

    /// 始めた理由は、あとで調べられるように残す。
    func start(manual: Bool, reason: String) {
        if manual { store.note("ボタンで記録を始めた") }
        if let walk = current {
            Log.add(.walk, "すでに記録中 (\(describe(walk)))。始めようとした理由: \(reason)")
            if manual { current?.manual = true }
            return
        }
        guard authorization == .authorizedAlways || authorization == .authorizedWhenInUse else {
            return Log.add(.walk, "位置情報の許可がなく記録できない。始めようとした理由: \(reason)")
        }
        Log.add(.walk, "記録を始めた: \(reason)")
        current = Current(manual: manual)
        guess = nil
        matcher = RouteMatcher(routes: store.routes)
        resume()
    }

    /// ショートカットのオートメーションから呼ばれる。領域監視より早く気づける。
    func homeWiFiLost() {
        store.note("家のWi-Fiが切れた")
        // ボタンで先に記録を始めていても測る。散歩中と判定されたあと (帰宅の前後など) は測らない。
        if store.home != nil, current?.confirmed != true { onMaybeLeft(.wifiLost) }
        guard store.home != nil else { return Log.add(.walk, "自宅が未登録なので何もしない") }
        // ボタンで先に始めた記録でも、家を離れたかを位置で確かめて早く知らせる。
        if let walk = current, walk.confirmed || walk.reported || walk.unsentExit != nil {
            return Log.add(.walk, "外出はもう分かっているので何もしない (\(describe(walk)))")
        }
        start(manual: false, reason: "家のWi-Fiが切れた")
        current?.unverified = true
    }

    /// 家のWi-Fiが切れたあとも、Tileがそばにあると分かったときに呼ばれる。
    func tileNear(wifiLostAt: Date) {
        guard let walk = current, !walk.confirmed else { return }
        guard wifiSince == nil else { return Log.add(.walk, "Tileはそばにあるが、Wi-Fiにつながっているので知らせない") }
        store.note("Tileがそばにあることを確認")
        current?.unsentNear = wifiLostAt
        resume()  // 次の定期送信を待たずに知らせる
    }

    /// Wi-Fiにつながったら、家にいるとみなして取り消す。
    private func cancelNear() {
        guard let walk = current, !walk.confirmed else { return }
        current?.unsentNear = nil
        guard walk.sentNear == true, let connection = store.connection else { return }
        Task {
            do {
                try await connection.near(wifiLostAt: nil)
                current?.sentNear = nil
                Log.add(.walk, "Wi-Fiにつながったので、「Tileがそばにある」を取り消した")
            } catch { Log.add(.walk, "「Tileがそばにある」を取り消せない: \(Log.describe(error))") }
        }
    }

    func finishByHand() async {
        finish(keep: true, reason: "アプリで終了")
        if let status = try? await store.connection?.report(nil), status.state == .walking { dismissed = status.since }
    }

    /// 友達に知らせずに、散歩の判定と通知を試す。家にいてもサーバーの判定を読めるよう、記録も始める。
    func setTrial(_ on: Bool) async {
        guard let connection = store.connection else { return }
        do {
            received(try await connection.setTrial(on))
            syncError = nil
            store.note(on ? "お試しを始めた" : "お試しをやめた")
            if on { start(manual: false, reason: "お試し") }
        } catch { syncError = error.localizedDescription }
    }

    private var trying: Bool { trialUntil.map { $0 > .now } ?? false }

    private func received(_ status: Connection.Status) {
        trialUntil = status.trialUntil.map { Date(timeIntervalSince1970: $0 / 1000) }
        onStatus(status)
    }

    /// 散歩と間違えて判定されたとき、サイトの表示をやめて記録を捨てる。
    func notWalk() async -> Bool {
        do {
            try await store.connection?.cancel()
            store.note("「散歩ではない」と取り消した")
            finish(keep: false, reason: "「散歩ではない」と取り消した")
            if trying { start(manual: false, reason: "お試しの続き") }
            return true
        } catch {
            syncError = error.localizedDescription
            return false
        }
    }

    /// ルートを増やしたり消したりしたときに、散歩中の見込みへ反映する。
    func routesChanged() {
        if current != nil { rebuildMatcher() }
    }

    /// 画面を開いたとき、サーバーが散歩中なら記録を始める。
    func refresh() async {
        guard current == nil, let connection = store.connection else { return }
        do {
            let status = try await connection.status()
            received(status)
            syncError = nil
            if status.state == .walking, status.since != dismissed {
                store.note("サーバーが散歩中だったので記録を始めた")
                start(manual: false, reason: "画面を開いたとき、サーバーが散歩中だった")
                current?.confirmed = true
            }
        } catch { syncError = error.localizedDescription }
    }

    // MARK: 記録

    private func rebuildMatcher() {
        matcher = RouteMatcher(routes: store.routes)
        current?.track.forEach { matcher.add($0) }
        guess = matcher.guess(at: .now)
    }

    private func watchHome() {
        stopMonitoring("home")
        guard let home = store.home, authorization == .authorizedAlways else { return }
        let region = CLCircularRegion(center: home.cl, radius: Self.homeRadius, identifier: "home")
        region.notifyOnEntry = false
        manager.startMonitoring(for: region)
    }

    private func stopMonitoring(_ id: String) {
        for r in manager.monitoredRegions where r.identifier == id { manager.stopMonitoring(for: r) }
    }

    /// 記録中にiOSがアプリを眠らせても、歩いた先でまた起こしてもらうための予備。
    /// いまいる場所を監視し、離れたら起こされて、続きを記録する。
    private func watchHere(_ c: Coordinate) {
        if let trail, trail.distance(to: c) < 60 { return }
        trail = c
        let region = CLCircularRegion(center: c.cl, radius: Self.homeRadius, identifier: "trail")
        region.notifyOnEntry = false
        manager.startMonitoring(for: region)  // 同じ名前の監視は置き換わる
    }

    private func resume() {
        manager.allowsBackgroundLocationUpdates = true
        manager.showsBackgroundLocationIndicator = true
        manager.startUpdatingLocation()
        manager.startMonitoringSignificantLocationChanges()
        watchNetwork()
        syncing?.cancel()
        syncing = Task { [weak self] in
            while !Task.isCancelled {
                await self?.sync()
                try? await Task.sleep(for: Self.syncEvery)
            }
        }
    }

    private func watchNetwork() {
        guard network == nil else { return }
        let monitor = NWPathMonitor(requiredInterfaceType: .wifi)
        monitor.pathUpdateHandler = { [weak self] path in
            let connected = path.status == .satisfied
            MainActor.assumeIsolated {
                if connected != (self?.wifiSince != nil) { Log.add(.net, connected ? "Wi-Fiにつながった" : "Wi-Fiが切れた") }
                self?.wifiSince = connected ? self?.wifiSince ?? .now : nil
                if connected { self?.cancelNear() }
            }
        }
        monitor.start(queue: .main)
        network = monitor
    }

    /// 自宅を出たと分かったので、次の定期送信を待たずに知らせる。
    private func leftHome() {
        if current?.unverified == true { store.note("家から離れたことを確認") }
        onMaybeLeft(.leftHome)
        current?.unverified = false
        current?.unsentExit = .now
        if current != nil { resume() }
    }

    private func sync() async {
        guard let walk = current else { return }
        guess = matcher.guess(at: .now)
        Store.save(walk, "current")
        Log.add(.walk, "\(describe(walk))、位置 \(usedCount)回、粗くて使わない位置 \(roughCount)回")
        (usedCount, roughCount) = (0, 0)
        if -walk.startedAt.timeIntervalSinceNow > Self.maxDuration { return finish(keep: true, reason: "4時間たった") }
        if backHome(walk) { return finish(keep: true, reason: "家に戻った") }

        var state: Connection.Status.State?
        if let connection = store.connection {
            do {
                if let exit = walk.unsentExit {
                    // サーバーは届いた時刻を出発とみなすので、圏外などで遅れすぎたら送らない。
                    if -exit.timeIntervalSinceNow < Self.confirmWithin {
                        try await connection.left()
                        store.note("外出をサーバーに知らせた")
                    }
                    if current?.startedAt == walk.startedAt { current?.unsentExit = nil; current?.reported = true }
                }
                if let lost = walk.unsentNear {
                    // 取り消しと行き違わないよう、送る前に印を付ける。
                    if current?.startedAt == walk.startedAt { current?.unsentNear = nil; current?.sentNear = true }
                    do {
                        try await connection.near(wifiLostAt: lost)
                        Log.add(.walk, "Tileがそばにあることをサーバーに知らせた")
                    } catch {
                        if current?.startedAt == walk.startedAt, wifiSince == nil { current?.unsentNear = lost }
                        throw error
                    }
                }
                let status = try await connection.report(guess)
                state = status.state
                received(status)
                syncError = nil
            } catch {
                if Task.isCancelled { return }
                syncError = error.localizedDescription
            }
        }
        // 返事を待つ間に終わっていたら、何もしない。
        guard current?.startedAt == walk.startedAt else { return }
        if state != lastState {
            Log.add(.walk, "サーバーの状態 \(state?.rawValue ?? "不明")")
            lastState = state
        }
        if state == .walking {
            current?.confirmed = true
            if !walk.confirmed {
                store.note("サーバーが散歩中と判定")
                onWalkStarted()
            }
        } else if state == .idle, walk.confirmed {
            finish(keep: true, reason: "サーバーが散歩を終わりにした")
            // お試しの間は、何度でも試せるように判定を読み続ける。
            if trying { start(manual: false, reason: "お試しの続き") }
        } else if !walk.confirmed, !walk.manual, !trying, -walk.startedAt.timeIntervalSinceNow > Self.confirmWithin {
            store.note("散歩ではないので記録をやめた")
            finish(keep: false, reason: "10分たっても散歩中にならない")
        }
    }

    /// 座標を書かずに、記録の状態を1行で表す。
    private func describe(_ walk: Current) -> String {
        let away = store.home.flatMap { home in walk.track.last.map { "\(Int(home.distance(to: $0.coordinate)))m" } } ?? "不明"
        return "開始から\(Int(-walk.startedAt.timeIntervalSinceNow))秒、点 \(walk.track.count)、自宅から \(away)、"
            + "手動 \(walk.manual)、判定済み \(walk.confirmed)、離れたか確認中 \(walk.unverified)、外出を連絡済み \(walk.reported)、Wi-Fi \(wifiSince != nil)"
    }

    /// Atomが帰宅に気づかないときのために、一度離れてから自宅に3分いたら終わりとする。
    /// Wi-Fiにもつながっていれば、通り過ぎただけではないと早く分かる。
    private func backHome(_ walk: Current) -> Bool {
        guard let since = walk.homeSince else { return false }
        let wifi = wifiSince.map { -$0.timeIntervalSinceNow > 60 } ?? false
        return -since.timeIntervalSinceNow > (wifi ? 60 : 3 * 60)
    }

    private func finish(keep: Bool, reason: String) {
        guard let walk = current else { return }
        Log.add(.walk, "記録を終えた: \(reason) (\(describe(walk)))")
        if keep { store.note("散歩の記録を終えた (\(reason))") }
        lastState = nil
        syncing?.cancel()
        syncing = nil
        manager.stopUpdatingLocation()
        manager.stopMonitoringSignificantLocationChanges()
        stopMonitoring("trail")
        trail = nil
        network?.cancel()
        network = nil
        wifiSince = nil
        manager.allowsBackgroundLocationUpdates = false
        current = nil
        Store.remove("current")
        onStopped()
        if walk.confirmed { onWalkEnded() }
        defer { guess = nil }
        guard keep, let last = walk.track.last, walk.distance >= Self.minWalk else { return }

        let done = matcher.completed(at: last.time)
        let name = store.routes.first { $0.id == (done?.routeID ?? guess?.routeID) }?.name
        store.add(Walk(track: walk.track, end: last.time, routeName: name))
        if let done, let i = store.routes.firstIndex(where: { $0.id == done.routeID }) {
            store.routes[i].learn(ratio: done.ratio)
        }
    }

    private func received(_ locations: [CLLocation]) {
        for l in locations {
            logPlace(l)
            guard l.horizontalAccuracy >= 0 && l.horizontalAccuracy <= 50 else {
                roughCount += 1
                continue
            }
            usedCount += 1
            let c = Coordinate(l.coordinate)
            here = c
            if current != nil { watchHere(c) }
            guard var walk = current, l.timestamp > walk.startedAt.addingTimeInterval(-5) else { continue }
            if let home = store.home {
                let away = home.distance(to: c)
                if away > 150 { walk.leftHome = true }
                walk.homeSince = walk.leftHome && away < 50 ? walk.homeSince ?? l.timestamp : nil
            }
            if walk.track.last.map({ $0.coordinate.distance(to: c) >= 5 }) ?? true {
                let point = TrackPoint(coordinate: c, time: l.timestamp)
                walk.track.append(point)
                matcher.add(point)
                guess = matcher.guess(at: .now)
            }
            current = walk
            if walk.unverified, let home = store.home, home.distance(to: c) - l.horizontalAccuracy > Self.leftAfter { leftHome() }
        }
    }

    /// 家を離れたか確かめている間は細かく、そのほかは1分ごとに残す。
    private func logPlace(_ l: CLLocation) {
        let every: TimeInterval = current?.unverified == true ? 5 : 60
        if let lastPlace, -lastPlace.timeIntervalSinceNow < every { return }
        lastPlace = .now
        let away = store.home.map { "\(Int($0.distance(to: Coordinate(l.coordinate))))m" } ?? "不明"
        Log.add(.place, "自宅から \(away)、誤差 \(Int(l.horizontalAccuracy))m、\(Int(-l.timestamp.timeIntervalSinceNow))秒前の位置")
    }

    private func updateAuthorization() {
        authorization = manager.authorizationStatus
        precise = manager.accuracyAuthorization == .fullAccuracy
    }
}

// CLLocationManagerは作ったスレッド (ここではメイン) で通知を呼ぶ。
extension WalkTracker: CLLocationManagerDelegate {
    nonisolated func locationManagerDidChangeAuthorization(_ manager: CLLocationManager) {
        MainActor.assumeIsolated {
            let before = authorization
            updateAuthorization()
            Log.add(.place, "位置情報の許可 \(authorization.rawValue) (3なら常に)、正確 \(precise)")
            if authorization != before { watchHome() }
        }
    }

    nonisolated func locationManager(_ manager: CLLocationManager, didUpdateLocations locations: [CLLocation]) {
        MainActor.assumeIsolated { received(locations) }
    }

    nonisolated func locationManager(_ manager: CLLocationManager, didExitRegion region: CLRegion) {
        MainActor.assumeIsolated {
            if region.identifier == "trail" {
                Log.add(.place, "前にいた場所から離れた")
                if current == nil { stopMonitoring("trail") } else { resume() }
                return
            }
            store.note("家から100m以上離れた")
            start(manual: false, reason: "家から100m以上離れた")
            // Wi-Fiの切断で先に気づいて知らせていれば、もう一度は知らせない。
            if current?.confirmed == false, current?.reported == false { leftHome() }
        }
    }

    nonisolated func locationManager(_ manager: CLLocationManager, didFailWithError error: Error) {
        Log.add(.place, "位置を測れない: \(Log.describe(error))")
    }

    nonisolated func locationManager(_ manager: CLLocationManager, monitoringDidFailFor region: CLRegion?, withError error: Error) {
        Log.add(.place, "\(region?.identifier ?? "不明")の監視に失敗: \(Log.describe(error))")
    }
}

extension Coordinate {
    init(_ c: CLLocationCoordinate2D) { self.init(lat: c.latitude, lon: c.longitude) }
    var cl: CLLocationCoordinate2D { CLLocationCoordinate2D(latitude: lat, longitude: lon) }
}
