import MapKit
import SwiftUI

/// 近い写真をまとめた、地図の1か所分。
struct ShotGroup: Identifiable {
    let shots: [Shot]
    var id: String { shots[0].id }

    static func make(_ shots: [Shot], reach: Double) -> [ShotGroup] {
        clusters(shots, within: reach) { $0.coordinate }.map(ShotGroup.init)
    }

    /// 地図の上で、写真1枚分の幅が何メートルにあたるか。これより近い写真をまとめる。
    @MainActor
    static func reach(_ proxy: MapProxy) -> Double? {
        guard let a = proxy.convert(CGPoint(x: 100, y: 100), from: .local),
              let b = proxy.convert(CGPoint(x: 100 + Thumb.side * 1.35, y: 100), from: .local)
        else { return nil }
        return Coordinate(a).distance(to: Coordinate(b))
    }
}

/// 地図に写真を並べる。押すと大きく見せる。
struct ShotMarks: MapContent {
    let groups: [ShotGroup]
    let album: PhotoAlbum
    let open: (ShotGroup) -> Void

    var body: some MapContent {
        ForEach(groups) { group in
            Annotation("", coordinate: group.shots[0].coordinate.cl) {
                Button { open(group) } label: { Thumb(image: album.thumb(group.shots[0]), count: group.shots.count) }
                    .buttonStyle(.plain)
                    .accessibilityLabel("送った写真 \(group.shots.count)枚")
            }
        }
    }
}

private struct Thumb: View {
    static let side: CGFloat = 48
    let image: UIImage?
    let count: Int

    var body: some View {
        Group {
            if let image { Image(uiImage: image).resizable().scaledToFill() } else { Color.gray }
        }
        .frame(width: Self.side, height: Self.side)
        .clipShape(.rect(cornerRadius: 8))
        .overlay { RoundedRectangle(cornerRadius: 8).stroke(.white, lineWidth: 3) }
        .shadow(radius: 2)
        .overlay(alignment: .topTrailing) {
            if count > 1 {
                Text("\(count)").font(.caption.bold()).monospacedDigit().foregroundStyle(.white)
                    .padding(.horizontal, 6).frame(minWidth: 20, minHeight: 20)
                    .background(Color.walkingInk, in: .capsule).offset(x: 8, y: -8)
            }
        }
    }
}

/// 地図で押した場所の写真を、横にめくって見る。
struct ShotsView: View {
    @Environment(PhotoAlbum.self) private var album
    @Environment(\.dismiss) private var dismiss
    let shots: [Shot]

    var body: some View {
        NavigationStack {
            TabView {
                ForEach(shots) { shot in
                    VStack(spacing: 12) {
                        if let image = album.image(shot) {
                            Image(uiImage: image).resizable().scaledToFit().accessibilityLabel("送った写真")
                        } else {
                            Text("写真を読み込めませんでした。").foregroundStyle(.secondary)
                        }
                        if let comment = shot.comment { Text("「\(comment)」").bold() }
                        Text(shot.at, format: .dateTime.year().month().day().weekday().hour().minute())
                            .font(.subheadline).foregroundStyle(.secondary)
                    }
                    .padding(.horizontal)
                    .padding(.bottom, 48)
                }
            }
            .tabViewStyle(.page)
            .indexViewStyle(.page(backgroundDisplayMode: .always))
            .navigationTitle(shots.count > 1 ? "送った写真 \(shots.count)枚" : "送った写真")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar { ToolbarItem(placement: .cancellationAction) { Button("閉じる") { dismiss() } } }
        }
    }
}
