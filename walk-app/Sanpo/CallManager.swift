import AVFoundation
import CallKit
import Observation
import PushKit
import WebRTC

/// 散歩サイトからの通話を受ける。
///
/// 1. サーバーがVoIP通知を送ると、眠っていてもiOSがアプリを起こす (PushKit)
/// 2. すぐに標準の着信画面を出す (CallKit)。出さないとiOSに強制終了される
/// 3. サーバーにつなぎ、相手の接続情報を受け取る。出たら答えを返す
/// 4. 音声は相手のブラウザと直接やり取りする (WebRTC)
@MainActor
@Observable
final class CallManager: NSObject {
    private final class Call {
        let uuid = UUID()
        let id: String
        var socket: URLSessionWebSocketTask?
        var peer: RTCPeerConnection?
        var microphone: RTCAudioTrack?
        var offer: Offer?
        /// 出たあと、相手の接続情報を待っている操作。
        var answering: CXAnswerCallAction?
        var candidates: [RTCIceCandidate] = []
        init(id: String) { self.id = id }
    }

    private struct Offer: Decodable {
        struct Server: Decodable {
            let urls: [String]
            let username: String?
            let credential: String?
        }
        let sdp: String
        let iceServers: [Server]
    }

    private(set) var microphone = AVAudioApplication.shared.recordPermission
    private(set) var error: String?
    /// 通話を受けない散歩の開始時刻。0なら、いまか次の散歩。その散歩が終わると元に戻る。
    private var quietSince = UserDefaults.standard.object(forKey: "quietSince") as? Double {
        didSet { UserDefaults.standard.set(quietSince, forKey: "quietSince") }
    }
    var quiet: Bool { quietSince != nil }
    /// 着信の通知を受け取れる状態か。
    var ready: Bool { token != nil && microphone == .granted }
    /// 本人がアプリで切り替える、着信の受付。
    var accepting = UserDefaults.standard.object(forKey: "accepting") as? Bool ?? true {
        didSet {
            UserDefaults.standard.set(accepting, forKey: "accepting")
            Task { await register() }
        }
    }

    @ObservationIgnored private let store: Store
    @ObservationIgnored private let provider: CXProvider
    @ObservationIgnored private let controller = CXCallController()
    @ObservationIgnored private let registry = PKPushRegistry(queue: .main)
    @ObservationIgnored private lazy var factory = RTCPeerConnectionFactory()
    private var token: String?
    @ObservationIgnored private var call: Call?

    init(store: Store) {
        self.store = store
        let config = CXProviderConfiguration()
        config.supportsVideo = false
        config.maximumCallGroups = 1
        config.maximumCallsPerCallGroup = 1
        config.supportedHandleTypes = [.generic]
        config.includesCallsInRecents = false  // かけ直せないので履歴に残さない
        provider = CXProvider(configuration: config)
        super.init()
        // 音声を始める時機はCallKitが決めるので、WebRTCに勝手に始めさせない。
        RTCAudioSession.sharedInstance().useManualAudio = true
        RTCAudioSession.sharedInstance().isAudioEnabled = false
        provider.setDelegate(self, queue: .main)
        registry.delegate = self
        registry.desiredPushTypes = [.voIP]
    }

    func requestMicrophone() async {
        _ = await AVAudioApplication.requestRecordPermission()
        microphone = AVAudioApplication.shared.recordPermission
        await register()
    }

    /// 通知の宛先と受付の状態をサーバーに知らせる。起動、接続、切り替えのたびに呼ぶ。
    @discardableResult
    func register() async -> Bool {
        microphone = AVAudioApplication.shared.recordPermission
        guard let token, let connection = store.connection else { return true }
        do {
            try await connection.register(voipToken: token, sandbox: Self.usesSandbox,
                                          accepting: accepting && !quiet && microphone == .granted)
            error = nil
            return true
        } catch {
            self.error = error.localizedDescription
            return false
        }
    }

    /// 散歩中は電波が途切れやすいので、届くまで何度か試す。
    @discardableResult
    func setQuiet(_ on: Bool) async -> Bool {
        quietSince = on ? quietSince ?? 0 : nil
        for wait in [0, 2, 5] {
            try? await Task.sleep(for: .seconds(wait))
            if await register() { return true }
        }
        return false
    }

    /// サーバーの状態が分かるたびに呼ぶ。断っていた散歩が終わっていれば、受付を戻す。
    func follow(_ status: Connection.Status) {
        guard let q = quietSince else { return }
        switch status.state {
        case .walking where q == 0: quietSince = status.since
        case .walking where q == status.since: break
        case .idle where q == 0: break
        case .unknown: break
        default: Task { await setQuiet(false) }
        }
    }

    /// Xcodeから直接入れたアプリには、Appleの開発用の経路で通知が届く。
    private static let usesSandbox: Bool = {
        guard let url = Bundle.main.url(forResource: "embedded", withExtension: "mobileprovision"),
              let data = try? Data(contentsOf: url) else { return false }
        let text = String(decoding: data, as: UTF8.self)
        return text.range(of: #"<key>aps-environment</key>\s*<string>development</string>"#, options: .regularExpression) != nil
    }()

    // MARK: 着信

    private func incoming(id: String, name: String, done: @escaping () -> Void) {
        let new = Call(id: id)
        Log.add(.call, "着信の通知が届いた (通話中 \(call != nil))")
        let update = CXCallUpdate()
        let caller = name.isEmpty ? "匿名さん" : name
        update.remoteHandle = CXHandle(type: .generic, value: caller)
        update.localizedCallerName = "\(caller) (散歩サイト)"
        update.hasVideo = false
        update.supportsHolding = false
        update.supportsGrouping = false
        update.supportsUngrouping = false
        update.supportsDTMF = false
        let busy = call != nil
        if !busy { call = new }
        provider.reportNewIncomingCall(with: new.uuid, update: update) { [weak self] error in
            // おやすみモードなどで鳴らせなかったときは、相手を待たせず断る。
            MainActor.assumeIsolated {
                if let error {
                    Log.add(.call, "着信画面を出せない: \(Log.describe(error))")
                    self?.finish(new, tell: true)
                }
                done()
            }
        }
        if busy {
            provider.reportCall(with: new.uuid, endedAt: nil, reason: .unanswered)
        } else {
            connect(new)
        }
    }

    private func connect(_ c: Call) {
        guard let request = store.connection?.callRequest(id: c.id) else { return end(c, .failed) }
        let socket = URLSession.shared.webSocketTask(with: request)
        c.socket = socket
        socket.resume()
        Task { [weak self] in
            do {
                while true {
                    if case .string(let text) = try await socket.receive() { try await self?.received(Data(text.utf8), c) }
                }
            } catch {
                Log.add(.call, "取り次ぎが切れた: \(Log.describe(error))")
                // 話し始めていれば、取り次ぎが切れても音声は続く。
                if c.peer == nil { self?.end(c, .failed) }
            }
        }
    }

    private struct Message: Decodable {
        struct Candidate: Decodable {
            let candidate: String
            let sdpMid: String?
            let sdpMLineIndex: Int32?
        }
        let type: String
        let candidate: Candidate?
    }

    private func received(_ data: Data, _ c: Call) async throws {
        guard call === c else { return }
        let m = try JSONDecoder().decode(Message.self, from: data)
        if m.type != "ice" { Log.add(.call, "取り次ぎから \(m.type)") }
        switch m.type {
        case "offer":
            c.offer = try JSONDecoder().decode(Offer.self, from: data)
            if let action = c.answering { await answer(c, action) }
        case "ice":
            guard let x = m.candidate else { return }
            let candidate = RTCIceCandidate(sdp: x.candidate, sdpMLineIndex: x.sdpMLineIndex ?? 0, sdpMid: x.sdpMid)
            if let peer = c.peer, peer.remoteDescription != nil { try? await peer.add(candidate) } else { c.candidates.append(candidate) }
        case "end":
            end(c, c.peer == nil ? .unanswered : .remoteEnded)
        default: break
        }
    }

    private func answer(_ c: Call, _ action: CXAnswerCallAction) async {
        c.answering = nil
        guard let offer = c.offer else { return }
        do {
            let config = RTCConfiguration()
            config.sdpSemantics = .unifiedPlan
            config.iceServers = offer.iceServers.map {
                RTCIceServer(urlStrings: $0.urls, username: $0.username, credential: $0.credential)
            }
            // 散歩に出てWi-Fiから携帯回線に変わっても、別の経路でつなぎ直せるようにする。
            config.continualGatheringPolicy = .gatherContinually
            let none = RTCMediaConstraints(mandatoryConstraints: nil, optionalConstraints: nil)
            guard let peer = factory.peerConnection(with: config, constraints: none, delegate: self) else { throw CallError.setup }
            c.peer = peer
            let track = factory.audioTrack(with: factory.audioSource(with: none), trackId: "mic")
            c.microphone = track
            peer.add(track, streamIds: ["walk"])
            try await peer.setRemoteDescription(RTCSessionDescription(type: .offer, sdp: offer.sdp))
            for x in c.candidates { try? await peer.add(x) }
            c.candidates = []
            let sdp = try await peer.answer(for: none)
            try await peer.setLocalDescription(sdp)
            guard call === c else { return action.fail() }
            send(c, ["type": "answer", "sdp": sdp.sdp])
            action.fulfill()
        } catch {
            Log.add(.call, "応答できない: \(Log.describe(error))")
            action.fail()
            end(c, .failed)
        }
    }

    private enum CallError: Error { case setup }

    private func send(_ c: Call, _ message: [String: Any]) {
        guard let data = try? JSONSerialization.data(withJSONObject: message) else { return }
        c.socket?.send(.string(String(decoding: data, as: UTF8.self))) { _ in }
    }

    /// 相手や回線の都合で終わったことを、着信画面にも伝える。
    private func end(_ c: Call, _ reason: CXCallEndedReason) {
        guard call === c else { return }
        Log.add(.call, "通話の終わる理由 \(reason.rawValue) (1失敗 2相手が切った 3出なかった)")
        provider.reportCall(with: c.uuid, endedAt: nil, reason: reason)
        finish(c, tell: true)
    }

    private func finish(_ c: Call, tell: Bool) {
        guard call === c else { return }
        Log.add(.call, "通話を終えた")
        call = nil
        c.answering?.fail()
        c.peer?.close()
        guard let socket = c.socket else { return }
        guard tell else { return socket.cancel(with: .normalClosure, reason: nil) }
        // 送り終えてから閉じないと、相手に届かないことがある。
        socket.send(.string(#"{"type":"bye"}"#)) { _ in socket.cancel(with: .normalClosure, reason: nil) }
    }

    private func connectionChanged(_ peer: RTCPeerConnection, _ state: RTCPeerConnectionState) {
        guard let c = call, c.peer === peer else { return }
        Log.add(.call, "音声の接続の状態 \(state.rawValue) (2接続 3途切れ 4失敗)")
        guard state == .failed else { return }
        end(c, .failed)
    }

    private func found(_ x: RTCIceCandidate, _ peer: RTCPeerConnection) {
        guard let c = call, c.peer === peer else { return }
        send(c, ["type": "ice", "candidate": [
            "candidate": x.sdp, "sdpMid": x.sdpMid ?? "0", "sdpMLineIndex": x.sdpMLineIndex,
        ] as [String: Any]])
    }
}

// PushKitとCallKitには、どちらもメインで呼ぶよう渡してある。
extension CallManager: PKPushRegistryDelegate {
    nonisolated func pushRegistry(_ registry: PKPushRegistry, didUpdate credentials: PKPushCredentials, for type: PKPushType) {
        let hex = credentials.token.map { String(format: "%02x", $0) }.joined()
        MainActor.assumeIsolated {
            token = hex
            Task { await register() }
        }
    }

    nonisolated func pushRegistry(_ registry: PKPushRegistry, didReceiveIncomingPushWith payload: PKPushPayload,
                                  for type: PKPushType, completion: @escaping () -> Void) {
        let id = payload.dictionaryPayload["callId"] as? String ?? ""
        let name = payload.dictionaryPayload["name"] as? String ?? ""
        MainActor.assumeIsolated { incoming(id: id, name: name, done: completion) }
    }
}

extension CallManager: CXProviderDelegate {
    nonisolated func providerDidReset(_ provider: CXProvider) {
        MainActor.assumeIsolated { if let call { finish(call, tell: true) } }
    }

    nonisolated func provider(_ provider: CXProvider, perform action: CXAnswerCallAction) {
        MainActor.assumeIsolated {
            guard let c = call, c.uuid == action.callUUID else { return action.fail() }
            Log.add(.call, "本人が出た")
            let audio = RTCAudioSession.sharedInstance()
            audio.lockForConfiguration()
            try? audio.setCategory(.playAndRecord, mode: .voiceChat, options: [.allowBluetoothHFP])
            audio.unlockForConfiguration()
            c.answering = action
            // 相手の接続情報がまだなら、届いたときに続ける。
            if c.offer != nil { Task { await answer(c, action) } }
        }
    }

    nonisolated func provider(_ provider: CXProvider, perform action: CXEndCallAction) {
        MainActor.assumeIsolated {
            Log.add(.call, "本人が切った")
            if let c = call, c.uuid == action.callUUID { finish(c, tell: true) }
            action.fulfill()
        }
    }

    nonisolated func provider(_ provider: CXProvider, perform action: CXSetMutedCallAction) {
        MainActor.assumeIsolated {
            call?.microphone?.isEnabled = !action.isMuted
            action.fulfill()
        }
    }

    nonisolated func provider(_ provider: CXProvider, didActivate session: AVAudioSession) {
        RTCAudioSession.sharedInstance().audioSessionDidActivate(session)
        RTCAudioSession.sharedInstance().isAudioEnabled = true
    }

    nonisolated func provider(_ provider: CXProvider, didDeactivate session: AVAudioSession) {
        RTCAudioSession.sharedInstance().isAudioEnabled = false
        RTCAudioSession.sharedInstance().audioSessionDidDeactivate(session)
    }
}

// WebRTCは自分のスレッドで呼んでくる。
extension CallManager: RTCPeerConnectionDelegate {
    nonisolated func peerConnection(_ peer: RTCPeerConnection, didChange state: RTCPeerConnectionState) {
        DispatchQueue.main.async { MainActor.assumeIsolated { self.connectionChanged(peer, state) } }
    }
    nonisolated func peerConnection(_ peer: RTCPeerConnection, didGenerate candidate: RTCIceCandidate) {
        DispatchQueue.main.async { MainActor.assumeIsolated { self.found(candidate, peer) } }
    }
    nonisolated func peerConnection(_ peer: RTCPeerConnection, didChange state: RTCSignalingState) {}
    nonisolated func peerConnection(_ peer: RTCPeerConnection, didAdd stream: RTCMediaStream) {}
    nonisolated func peerConnection(_ peer: RTCPeerConnection, didRemove stream: RTCMediaStream) {}
    nonisolated func peerConnectionShouldNegotiate(_ peer: RTCPeerConnection) {}
    nonisolated func peerConnection(_ peer: RTCPeerConnection, didChange state: RTCIceConnectionState) {}
    nonisolated func peerConnection(_ peer: RTCPeerConnection, didChange state: RTCIceGatheringState) {}
    nonisolated func peerConnection(_ peer: RTCPeerConnection, didRemove candidates: [RTCIceCandidate]) {}
    nonisolated func peerConnection(_ peer: RTCPeerConnection, didOpen channel: RTCDataChannel) {}
}
