// swift-tools-version: 6.1

import PackageDescription

let package = Package(
    name: "LibraryFeature",
    platforms: [
        .iOS(.v17),
        .macOS(.v14),
    ],
    products: [
        .library(name: "LibraryFeature", targets: ["LibraryFeature"])
    ],
    dependencies: [
        .package(path: "../../ATProtoClient"),
        .package(path: "../../CatalogKit"),
        .package(path: "../../DesignSystem"),
        .package(path: "../../HypoLexicon"),
        .package(path: "../../PersistenceKit"),
        .package(path: "../../SyncKit"),
        .package(path: "../LoggerFeature"),
        .package(path: "../TimerFeature"),
    ],
    targets: [
        .target(
            name: "LibraryFeature",
            dependencies: [
                "ATProtoClient",
                "CatalogKit",
                "DesignSystem",
                "HypoLexicon",
                "PersistenceKit",
                "SyncKit",
                "LoggerFeature",
                "TimerFeature",
            ],
            resources: [
                .copy("Resources/HypoSceneSearchEngine.js"), .copy("Resources/HypoProfileFilterEngine.js"),
            ]
        ),
        .testTarget(
            name: "LibraryFeatureTests",
            dependencies: [
                "LibraryFeature",
                "ATProtoClient",
                "CatalogKit",
                "HypoLexicon",
                "LoggerFeature",
                "PersistenceKit",
                "SyncKit",
            ]
        ),
    ],
    swiftLanguageModes: [.v6]
)
