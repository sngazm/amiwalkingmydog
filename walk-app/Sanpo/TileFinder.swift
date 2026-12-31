import CoreBluetooth
import Observation
import UIKit

/// iPhoneのそばにTileがあるかを探し、見つかるまでの時間と電波の強さを記録する。
///
/// 家のWi-Fiが切れて1分たってもTileがそばにあれば知らせる。1分待つのは、Tileを家に置いて1人で出たときと区別するため。
@MainActor
@Observable
final class TileFinder: NSObject {
    enum Trigger: String, Codable { case wifiLost, leftHome, manual }

    struct Sighting: Codable, Hashable {
        /// 探し始めてからの秒数。
        var after: TimeInterval
        var rssi: Int
        /// iPhoneがTileに付けた番号。Tileが電波の番号を変えると変わる。
        var tile: UUID
    }

    struct Search: Codable, Identifiable {
        var id = UUID()
        var trigger: Trigger
        var at = Date.now
        /// 画面がロックされていたか。ロック中は、iOSが探す回数を減らす。
        var locked: Bool
        /// Bluetoothを使えて、実際に探せたか。
        var scanned = false
        /// 探し始めたとき、ほかのアプリ (Tileのアプリなど) とつながっていたTileの数。
        var connected = 0
        var sightings: [Sighting] = []
        var end: Date?
    }

    /// Tileが共通で名乗っている目印。電波の番号が変わっても、これは変わらない。
    private static let service = CBUUID(string: "FEED")
    /// Wi-Fiが切れてからこの時間がたったあとの受信だけを、一緒に出た手がかりにする。
    private static let nearAfter: TimeInterval = 60
    private static let nearWithin: TimeInterval = 10 * 60
    /// これより弱ければ、離れた場所にある (家に置いてきた、よその) Tileとみなす。
    private static let nearRssi = -80
    private static let maxSearches = 100
    private static let maxSightings = 30

    private(set) var searches: [Search]
    private(set) var authorization = CBManager.authorization
    /// 画面から探している間だけ、続けて届く値を記録する。
    var searchingByHand: Bool { active.map { $0.trigger == .manual } ?? false }

    /// 家のWi-Fiが切れたあと、Tileがそばにあると分かったときに1回呼ぶ。渡すのは、Wi-Fiが切れた時刻。
    @ObservationIgnored var onNear: (Date) -> Void = { _ in }
    /// 家のWi-Fiが切れた時刻。
    @ObservationIgnored private var wifiLostAt: Date?
    @ObservationIgnored private var nearFound = false
    @ObservationIgnored private var rescan: Task<Void, Never>?
    @ObservationIgnored private var central: CBCentralManager?
    @ObservationIgnored private var timeout: Task<Void, Never>?

    private var active: Search? { searches.first.flatMap { $0.end == nil ? $0 : nil } }

    override init() {
        searches = Store.load("tile-searches") ?? []
        super.init()
        // 前回、探している途中でアプリが終わっていたら、そこで終わりとする。
        for i in searches.indices where searches[i].end == nil { searches[i].end = searches[i].at }
    }

    /// 画面から探す。まだなら、ここでBluetoothの許可を求める。
    func searchByHand() { begin(.manual, for: .seconds(30)) }

    /// 家を出たかもしれないときに探す。許可がなければ何もしない (画面がないときは許可を求められない)。
    func search(_ trigger: Trigger) {
        guard CBManager.authorization == .allowedAlways else {
            return Log.add(.tile, "Bluetoothの許可がないので探さない (\(trigger.rawValue))")
        }
        begin(trigger, for: .seconds(5 * 60))
    }

    func stop() {
        timeout?.cancel()
        timeout = nil
        rescan?.cancel()
        rescan = nil
        if central?.state == .poweredOn { central?.stopScan() }
        guard let active else { return }
        Log.add(.tile, "探すのをやめた (\(active.trigger.rawValue)、届いた回数 \(active.sightings.count))")
        searches[0].end = .now
        save()
    }

    private func begin(_ trigger: Trigger, for limit: Duration) {
        stop()
        let search = Search(trigger: trigger, locked: !UIApplication.shared.isProtectedDataAvailable)
        Log.add(.tile, "探し始めた (\(trigger.rawValue)、ロック \(search.locked))")
        searches = Array(([search] + searches).prefix(Self.maxSearches))
        save()
        timeout = Task { [weak self] in
            try? await Task.sleep(for: limit)
            if !Task.isCancelled { self?.stop() }
        }
        if trigger == .wifiLost {
            wifiLostAt = search.at
            nearFound = false
        }
        if trigger != .manual, !nearFound {
            // 背景では同じTileを1回しか知らせてもらえないので、1分ごとに探し直して、まだそばにあるかを確かめる。
            rescan = Task { [weak self] in
                while true {
                    try? await Task.sleep(for: .seconds(Self.nearAfter))
                    guard !Task.isCancelled, let self, !nearFound else { return }
                    Log.add(.tile, "探し直す")
                    if central?.state == .poweredOn { central?.stopScan() }
                    scan()
                }
            }
        }
        if central == nil { central = CBCentralManager(delegate: self, queue: .main) } else { scan() }
    }

    /// Bluetoothの準備ができていれば探し始める。まだなら、準備ができたときにまた呼ばれる。
    private func scan() {
        guard let central, central.state == .poweredOn, let active else { return }
        searches[0].scanned = true
        searches[0].connected = central.retrieveConnectedPeripherals(withServices: [Self.service]).count
        save()
        central.scanForPeripherals(withServices: [Self.service],
                                   options: [CBCentralManagerScanOptionAllowDuplicatesKey: active.trigger == .manual])
    }

    private func found(_ tile: UUID, _ rssi: Int) {
        // 127は、強さを測れなかったという意味。
        guard let active, rssi != 127, active.sightings.count < Self.maxSightings else { return }
        let after = -active.at.timeIntervalSinceNow
        if let last = active.sightings.last(where: { $0.tile == tile }), after - last.after < 1 { return }
        Log.add(.tile, "届いた \(String(format: "%.1f", after))秒 \(rssi)dBm 番号 \(tile.uuidString.prefix(4))")
        searches[0].sightings.append(Sighting(after: after, rssi: rssi, tile: tile))
        save()
        guard active.trigger != .manual, !nearFound, rssi >= Self.nearRssi, let wifiLostAt else { return }
        // 家から離れたと分かったあとなら、待たなくてよい。古いWi-Fiの切断とは結び付けない。
        let since = -wifiLostAt.timeIntervalSinceNow
        guard since < Self.nearWithin, active.trigger == .leftHome || since >= Self.nearAfter else { return }
        nearFound = true
        onNear(wifiLostAt)
    }

    private func save() { Store.save(searches, "tile-searches") }
}

// queueに .main を渡しているので、通知はメインスレッドで届く。
extension TileFinder: CBCentralManagerDelegate {
    nonisolated func centralManagerDidUpdateState(_ central: CBCentralManager) {
        MainActor.assumeIsolated {
            authorization = CBManager.authorization
            Log.add(.tile, "Bluetoothの状態 \(central.state.rawValue) (5なら使える)、許可 \(authorization.rawValue)")
            scan()
        }
    }

    nonisolated func centralManager(_ central: CBCentralManager, didDiscover peripheral: CBPeripheral,
                                    advertisementData: [String: Any], rssi RSSI: NSNumber) {
        let (id, rssi) = (peripheral.identifier, RSSI.intValue)
        MainActor.assumeIsolated { found(id, rssi) }
    }
}
