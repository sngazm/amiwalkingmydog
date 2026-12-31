import AppIntents

/// iOSは、Wi-Fiが切れただけでは眠っているアプリを起こさない。
/// 「ショートカット」アプリのオートメーション (Wi-Fiが切れたとき) から呼んでもらう。
struct LeftHomeWiFiIntent: AppIntent {
    static let title: LocalizedStringResource = "家のWi-Fiが切れた"
    static let description = IntentDescription("家を出たかどうかを位置で確かめ、散歩なら記録を始めます。")
    static let openAppWhenRun = false

    @MainActor
    func perform() async throws -> some IntentResult {
        Log.add(.app, "ショートカットから「家のWi-Fiが切れた」が呼ばれた")
        AppDelegate.shared?.tracker.homeWiFiLost()
        // 位置の受信が始まる前にアプリが眠らされないよう、少し待ってから終える。
        try? await Task.sleep(for: .seconds(5))
        return .result()
    }
}
