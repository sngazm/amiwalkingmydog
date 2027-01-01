import PhotosUI
import SwiftUI

/// せびられているときだけ出し、写真を送る画面を開く。
struct PhotoButton: View {
    @Environment(PhotoDesk.self) private var desk

    var body: some View {
        if !desk.requests.isEmpty {
            Button { desk.sheet = .send } label: {
                Label("犬の写真を送る (\(desk.requests.count)人が待っています)", systemImage: "camera.fill")
                    .bold().foregroundStyle(Color.walkingInk).frame(maxWidth: .infinity, minHeight: 36)
            }
            .buttonStyle(.borderedProminent)
            .tint(.white)
        }
    }
}

/// 写真を撮るか選び、待っている人に送る。
struct PhotoView: View {
    /// サーバーが受け付ける文字数。
    private static let maxComment = 100

    @Environment(PhotoAlbum.self) private var album
    @Environment(PhotoDesk.self) private var desk
    @Environment(\.dismiss) private var dismiss
    @State private var photo: UIImage?
    /// ここで撮った写真で、まだ保存に回していないか。選んだ写真はもうiPhoneの「写真」に入っているので保存しない。
    @State private var isNewShot = false
    /// 写真を撮った時刻と場所。
    @State private var origin: PhotoAlbum.Origin?
    @State private var comment = ""
    @State private var picked: PhotosPickerItem?
    @State private var shooting = false
    /// 送らない人。あとからせびった人も、はじめは送る側に入る。
    @State private var skipped: Set<String> = []
    @State private var sending = false
    @State private var note: String?

    private var targets: Set<String> { Set(desk.requests.map(\.id)).subtracting(skipped) }

    var body: some View {
        NavigationStack {
            Form {
                Section {
                    if let photo {
                        Image(uiImage: photo).resizable().scaledToFit()
                            .frame(maxWidth: .infinity, maxHeight: 320)
                            .accessibilityLabel("送る写真")
                    }
                    if UIImagePickerController.isSourceTypeAvailable(.camera) {
                        Button(photo == nil ? "写真を撮る" : "撮り直す", systemImage: "camera") { shooting = true }
                    }
                    PhotosPicker(selection: $picked, matching: .images) {
                        Label("撮ってある写真から選ぶ", systemImage: "photo.on.rectangle")
                    }
                } footer: {
                    Text("撮影場所の情報は消してから送ります。ここで撮った写真は、送るときにiPhoneの「写真」にも保存します。")
                }
                Section {
                    TextField("一言コメント（なくても送れます）", text: $comment, axis: .vertical)
                        .onChange(of: comment) { _, text in
                            // サーバーと同じ数え方で切る。
                            let scalars = text.unicodeScalars
                            if scalars.count > Self.maxComment { comment = String(scalars.prefix(Self.maxComment)) }
                        }
                } footer: {
                    if photo != nil {
                        Text(origin?.coordinate == nil
                            ? "撮った場所が分からないので、この写真は地図に出ません。"
                            : "送ると、このアプリの地図の撮った場所にも出ます。")
                    }
                }
                Section("送る相手") {
                    if desk.requests.isEmpty { Text("待っている人はいません。").foregroundStyle(.secondary) }
                    ForEach(desk.requests) { r in
                        Toggle(isOn: Binding { !skipped.contains(r.id) } set: { on in
                            if on { skipped.remove(r.id) } else { skipped.insert(r.id) }
                        }) {
                            VStack(alignment: .leading) {
                                Text(r.title)
                                Text(Date(timeIntervalSince1970: r.at / 1000), format: .dateTime.hour().minute())
                                    .font(.footnote).foregroundStyle(.secondary)
                            }
                        }
                    }
                }
                Section {
                    Button { Task { await send() } } label: {
                        Text(sending ? "送っています" : "\(targets.count)人に送る").bold().frame(maxWidth: .infinity)
                    }
                    .disabled(photo == nil || targets.isEmpty || sending)
                } footer: {
                    if let note { Text(note) }
                }
                if desk.unsaved > 0, !sending {
                    Section {
                        Button("iPhoneにもう一度保存する") { Task { await desk.saveUnsaved(asking: true) } }
                    } footer: {
                        Text("撮った写真\(desk.unsaved)枚を、iPhoneの「写真」に保存できていません。iPhoneの「設定」→「アプリ」→「散歩」→「写真」で追加を許可すると、次にこのアプリを開いたときに保存します。")
                    }
                }
            }
            .navigationTitle("犬の写真を送る")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar { ToolbarItem(placement: .cancellationAction) { Button("閉じる") { dismiss() } } }
            .interactiveDismissDisabled(sending)
        }
        .fullScreenCover(isPresented: $shooting) {
            Camera { image in
                if let image { photo = image; origin = album.now(); isNewShot = true; note = nil }
                shooting = false
            }
            .ignoresSafeArea()
        }
        .onChange(of: picked) { _, item in
            guard let item else { return }
            Task { await load(item) }
        }
    }

    private func load(_ item: PhotosPickerItem) async {
        note = nil
        do {
            guard let data = try await item.loadTransferable(type: Data.self), let image = UIImage(data: data)
            else { throw PhotoDesk.Failure.unreadable }
            // 読み込む間に別の写真を選んでいたら、古いほうは捨てる。
            if picked == item { photo = image; origin = album.origin(of: data); isNewShot = false }
        } catch { note = PhotoDesk.Failure.unreadable.localizedDescription }
        if picked == item { picked = nil }
    }

    private func send() async {
        guard let photo else { return }
        sending = true
        defer { sending = false }
        // 送れなくても写真が残るよう、先に保存する。保存できなくても、送るのは続ける。
        if isNewShot {
            isNewShot = false
            await desk.save(shot: photo)
        }
        do {
            let sent = try await desk.send(PhotoDesk.prepare(photo), to: targets,
                                           comment: comment, origin: origin)
            if sent > 0 {
                note = "\(sent)人に送りました。"
                self.photo = nil
                comment = ""
                // 保存できていなければ、その案内を見せるために開いたままにする。
                if desk.requests.isEmpty, desk.unsaved == 0 { dismiss() }
            } else {
                note = "この人たちには、もう写真が届いています。"
            }
        } catch {
            // 届いたあとに返事だけが途切れることもあるが、もう一度押しても二重には届かない。
            note = "送れたか確かめられませんでした。もう一度押してください。\(error.localizedDescription)"
        }
    }
}

/// iOS標準の撮影画面。
private struct Camera: UIViewControllerRepresentable {
    let done: (UIImage?) -> Void

    func makeUIViewController(context: Context) -> UIImagePickerController {
        let picker = UIImagePickerController()
        picker.sourceType = .camera
        picker.delegate = context.coordinator
        return picker
    }

    func updateUIViewController(_ picker: UIImagePickerController, context: Context) {}

    func makeCoordinator() -> Coordinator { Coordinator(done: done) }

    final class Coordinator: NSObject, UIImagePickerControllerDelegate, UINavigationControllerDelegate {
        let done: (UIImage?) -> Void
        init(done: @escaping (UIImage?) -> Void) { self.done = done }

        func imagePickerController(_ picker: UIImagePickerController,
                                   didFinishPickingMediaWithInfo info: [UIImagePickerController.InfoKey: Any]) {
            done(info[.originalImage] as? UIImage)
        }

        func imagePickerControllerDidCancel(_ picker: UIImagePickerController) { done(nil) }
    }
}
