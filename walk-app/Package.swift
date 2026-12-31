// swift-tools-version: 6.0
// ルート判定だけをXcodeなしでテストするための定義。アプリ本体は Sanpo.xcodeproj でビルドする。
import PackageDescription

let package = Package(
    name: "SanpoCore",
    targets: [
        .target(name: "SanpoCore", path: "Sanpo/Core"),
        .testTarget(name: "SanpoCoreTests", dependencies: ["SanpoCore"], path: "Tests"),
    ]
)
