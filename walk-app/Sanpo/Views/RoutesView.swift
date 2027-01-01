import MapKit
import SwiftUI

struct RoutesView: View {
    @Environment(Store.self) private var store
    @Environment(WalkTracker.self) private var tracker
    @State private var drawing = false

    var body: some View {
        NavigationStack {
            List {
                Section {
                    ForEach(store.routes) { route in
                        NavigationLink(value: route.id) {
                            VStack(alignment: .leading) {
                                Text(route.name)
                                Text("\(distanceText(route.distance))・\(route.timed ? "" : "目安")\(minutesText(route.duration))")
                                    .font(.subheadline).foregroundStyle(.secondary)
                            }
                        }
                    }
                    .onDelete {
                        store.routes.remove(atOffsets: $0)
                        tracker.routesChanged()
                    }
                } footer: {
                    if store.routes.isEmpty {
                        Text("いつものルートを登録すると、散歩中にどのルートか判定します。地図に描くか、歩いた記録から登録できます。")
                    }
                }
                if !store.walks.isEmpty {
                    Section("最近の散歩") {
                        ForEach(store.walks) { walk in
                            NavigationLink(value: walk) {
                                VStack(alignment: .leading) {
                                    Text(walk.start.formatted(.dateTime.month().day().weekday().hour().minute()))
                                    Text("\(walk.routeName ?? "登録なし")・\(distanceText(walk.distance))・\(minutesText(walk.end.timeIntervalSince(walk.start)))")
                                        .font(.subheadline).foregroundStyle(.secondary)
                                }
                            }
                        }
                        .onDelete { store.walks.remove(atOffsets: $0) }
                    }
                }
            }
            .navigationTitle("ルート")
            .navigationDestination(for: UUID.self) { RouteDetail(id: $0) }
            .navigationDestination(for: Walk.self) { WalkDetail(walk: $0) }
            .toolbar { Button("地図に描く", systemImage: "plus") { drawing = true } }
            .fullScreenCover(isPresented: $drawing) { DrawRouteView() }
        }
    }
}

private struct RouteDetail: View {
    @Environment(Store.self) private var store
    @Environment(WalkTracker.self) private var tracker
    let id: UUID
    @State private var name = ""

    var body: some View {
        if let i = store.routes.firstIndex(where: { $0.id == id }) {
            let route = store.routes[i]
            PathMap(path: route.points.map(\.coordinate))
                .safeAreaInset(edge: .bottom) {
                    VStack(alignment: .leading, spacing: 8) {
                        TextField("ルート名", text: $name).textFieldStyle(.roundedBorder).onSubmit { rename(i) }
                        Text(route.timed ? "\(distanceText(route.distance))・普段\(minutesText(route.duration))"
                             : "\(distanceText(route.distance))・目安\(minutesText(route.duration))。一度歩くと、実際の時間に直します。")
                            .font(.subheadline)
                    }
                    .padding().background(.regularMaterial)
                }
                .navigationTitle(route.name)
                .navigationBarTitleDisplayMode(.inline)
                .onAppear { name = route.name }
                .onDisappear { rename(i) }
        }
    }

    private func rename(_ i: Int) {
        let n = cleaned(name)
        guard !n.isEmpty, store.routes.indices.contains(i), store.routes[i].id == id, store.routes[i].name != n else { return }
        store.routes[i].name = n
        tracker.routesChanged()
    }
}

private struct WalkDetail: View {
    @Environment(Store.self) private var store
    @Environment(PhotoAlbum.self) private var album
    @Environment(\.dismiss) private var dismiss
    let walk: Walk
    @State private var naming = false

    var body: some View {
        PathMap(path: walk.track.map(\.coordinate), shots: album.shots.filter { (walk.start...max(walk.start, walk.end)).contains($0.at) })
            .navigationTitle(walk.start.formatted(.dateTime.month().day().hour().minute()))
            .navigationBarTitleDisplayMode(.inline)
            .toolbar { Button("ルートに登録") { naming = true } }
            .nameRoute(isPresented: $naming) { name in
                store.routes.append(Route(name: name, walked: walk.track, home: store.home))
                dismiss()
            }
    }
}

private struct DrawRouteView: View {
    @Environment(Store.self) private var store
    @Environment(WalkTracker.self) private var tracker
    @Environment(\.dismiss) private var dismiss
    /// タップごとに足した線。1つ戻せるように分けて持つ。
    @State private var legs: [[Coordinate]] = []
    @State private var start: Coordinate?
    @State private var followRoads = true
    @State private var searching = false
    @State private var naming = false
    @State private var camera: MapCameraPosition = .automatic

    private var path: [Coordinate] { (start.map { [$0] } ?? []) + legs.flatMap { $0 } }

    var body: some View {
        NavigationStack {
            MapReader { proxy in
                Map(position: $camera) {
                    if let start { Marker("出発", systemImage: "house.fill", coordinate: start.cl) }
                    MapPolyline(coordinates: path.map(\.cl)).stroke(.tint, lineWidth: 5)
                    if let end = legs.last?.last { Annotation("", coordinate: end.cl) { Circle().fill(.tint).frame(width: 14) } }
                }
                .onTapGesture { p in
                    if let c = proxy.convert(p, from: .local) { add(Coordinate(c)) }
                }
            }
            .safeAreaInset(edge: .bottom) {
                VStack(spacing: 12) {
                    Text(legs.isEmpty ? "通る場所を順にタップしてください。" : distanceText(length(of: path))).font(.headline)
                    Toggle("道に沿って線を引く", isOn: $followRoads)
                    HStack {
                        Button("1つ戻す", systemImage: "arrow.uturn.backward") { undo() }.disabled(path.isEmpty)
                        Spacer()
                        if searching { ProgressView() }
                        Spacer()
                        Button("出発点へ戻る", systemImage: "house") { if let start { add(start) } }.disabled(legs.isEmpty)
                    }
                }
                .disabled(searching)
                .padding().background(.regularMaterial)
            }
            .navigationTitle("ルートを描く")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("やめる") { dismiss() } }
                ToolbarItem(placement: .confirmationAction) {
                    Button("保存") { naming = true }.disabled(legs.isEmpty || searching)
                }
            }
            .nameRoute(isPresented: $naming) { name in
                store.routes.append(Route(name: name, drawn: path))
                tracker.routesChanged()
                dismiss()
            }
        }
        .onAppear {
            start = store.home
            if let c = store.home ?? tracker.here {
                camera = .region(MKCoordinateRegion(center: c.cl, latitudinalMeters: 1500, longitudinalMeters: 1500))
            }
        }
    }

    private func undo() {
        if legs.isEmpty { start = nil } else { legs.removeLast() }
    }

    private func add(_ to: Coordinate) {
        guard !searching else { return }
        guard let from = path.last else { return start = to }
        guard followRoads else { return legs.append([to]) }
        searching = true
        Task {
            legs.append(await roads(from, to) ?? [to])
            searching = false
        }
    }

    /// 道が見つからない公園の中などは直線でつなぐ。大きな遠回りになる場合も同じ。
    private func roads(_ a: Coordinate, _ b: Coordinate) async -> [Coordinate]? {
        let request = MKDirections.Request()
        request.source = MKMapItem(placemark: MKPlacemark(coordinate: a.cl))
        request.destination = MKMapItem(placemark: MKPlacemark(coordinate: b.cl))
        request.transportType = .walking
        guard let route = try? await MKDirections(request: request).calculate().routes.first,
              route.distance < a.distance(to: b) * 3 + 100
        else { return nil }
        var points = [CLLocationCoordinate2D](repeating: .init(), count: route.polyline.pointCount)
        route.polyline.getCoordinates(&points, range: NSRange(location: 0, length: points.count))
        return points.map(Coordinate.init)
    }
}

/// サーバーが受け付けるのは40文字まで。
private func cleaned(_ name: String) -> String {
    String(name.trimmingCharacters(in: .whitespacesAndNewlines).prefix(20))
}

private extension View {
    func nameRoute(isPresented: Binding<Bool>, save: @escaping (String) -> Void) -> some View {
        modifier(NameRoute(isPresented: isPresented, save: save))
    }
}

private struct NameRoute: ViewModifier {
    @Binding var isPresented: Bool
    let save: (String) -> Void
    @State private var name = ""

    func body(content: Content) -> some View {
        content.alert("ルートの名前", isPresented: $isPresented) {
            TextField("例: 川沿い", text: $name)
            Button("保存") { save(cleaned(name)) }.disabled(cleaned(name).isEmpty)
            Button("やめる", role: .cancel) {}
        } message: {
            Text("散歩中は、誰でも見られる散歩サイトにこの名前が出ます。住所が分かる名前は避けてください。")
        }
    }
}
