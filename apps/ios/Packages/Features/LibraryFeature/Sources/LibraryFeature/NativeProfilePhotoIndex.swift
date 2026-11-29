import Foundation
import JavaScriptCore

enum ProfilePhotoFacet: String, CaseIterable, Identifiable, Sendable {
    case camera, lens, filter, film, shoot, aperture, shutter, iso
    var id: Self { self }
    var title: String {
        switch self {
        case .film: "Film stock"
        case .iso: "ISO"
        default: rawValue.capitalized
        }
    }
}

struct NativeProfilePhotoIndex: Sendable {
    static let collections =
        [
            WorkspaceCollection.photo.rawValue, "social.grain.gallery.item", "social.grain.photo.exif",
            "app.graycard.photo.capture", "app.graycard.gallery.defaults", "app.graycard.session.capture",
            "app.graycard.instance.exposure", "app.graycard.instance.filmRoll",
            "app.graycard.catalog.filmStock",
        ]
        + ["camera", "lens", "filter"].flatMap { kind in
            ["app.graycard.instance.\(kind)", "app.graycard.catalog.\(kind)Type"]
        }
    struct Metadata: Decodable, Sendable {
        let cameras, cameraTypes, lenses, lensTypes, filters, filterTypes: Set<String>
        let films, shoots, apertures, shutters, isos: Set<String>
        let date, cell, cellLabel: String?
        let cellLat, cellLon: Double?

        func values(_ facet: ProfilePhotoFacet) -> Set<String> {
            switch facet {
            case .camera: cameras.union(cameraTypes)
            case .lens: lenses.union(lensTypes)
            case .filter: filters.union(filterTypes)
            case .film: films
            case .shoot: shoots
            case .aperture: apertures
            case .shutter: shutters
            case .iso: isos
            }
        }
    }

    struct Area: Identifiable, Sendable {
        let id: String
        let name: String
        let latitude: Double
        let longitude: Double
        var count: Int
    }

    let photos: [NativeAccountRecord]
    let pds: URL?
    let metadata: [String: Metadata]
    let areas: [Area]
    let options: [ProfilePhotoFacet: [String]]
    private let labels: [String: String]

    init(batches: [String: [NativeAccountRecord]], pds: URL?) throws {
        guard let url = Bundle.module.url(forResource: "HypoProfileFilterEngine", withExtension: "js"),
            let context = JSContext()
        else { throw Failure.engine }
        let photos = batches[WorkspaceCollection.photo.rawValue, default: []]
        let records = try batches.filter { $0.key != WorkspaceCollection.photo.rawValue }
            .mapValues { try $0.map(NativeSceneSearchInput.Record.init) }
        let input = try JSONEncoder().encode(records)
        context.evaluateScript(try String(contentsOf: url, encoding: .utf8))
        guard
            let output = context.objectForKeyedSubscript("HypoProfileFilterEngine")?
                .invokeMethod("build", withArguments: [String(decoding: input, as: UTF8.self)]),
            context.exception == nil, output.isString, let json = output.toString()
        else { throw Failure.engine }
        let all = try JSONDecoder().decode([String: Metadata].self, from: Data(json.utf8))
        let photoURIs = Set(photos.map(\.uri))
        let byPhoto = all.filter { photoURIs.contains($0.key) }
        self.photos = photos
        self.pds = pds
        metadata = byPhoto
        let titles = Dictionary(
            batches.values.flatMap { $0 }.map { ($0.uri, $0.title) },
            uniquingKeysWith: { first, _ in first })
        labels = titles
        options = Dictionary(
            uniqueKeysWithValues: ProfilePhotoFacet.allCases.map { facet in
                let values = Set(byPhoto.values.flatMap { $0.values(facet) })
                return (
                    facet,
                    values.sorted {
                        (titles[$0] ?? $0).localizedStandardCompare(titles[$1] ?? $1) == .orderedAscending
                    }
                )
            })
        var cells: [String: Area] = [:]
        for photo in photos {
            guard let item = byPhoto[photo.uri], let key = item.cell,
                let lat = item.cellLat, let lon = item.cellLon,
                (-90...90).contains(lat), (-180...180).contains(lon)
            else { continue }
            let fallback = String(format: "%.2f, %.2f", lat, lon)
            // Coordinate labels are derived from the same public grid as the map markers.
            cells[key, default: .init(id: key, name: fallback, latitude: lat, longitude: lon, count: 0)]
                .count += 1
        }
        areas = cells.values.sorted { $0.count == $1.count ? $0.id < $1.id : $0.count > $1.count }
    }

    func title(_ value: String, facet: ProfilePhotoFacet) -> String {
        if facet == .aperture { return "ƒ/\(value)" }
        return labels[value] ?? value
    }

    func matches(
        _ uri: String, facets: [ProfilePhotoFacet: Set<String>], areas: Set<String>,
        from: String?, through: String?
    ) -> Bool {
        let item = metadata[uri]
        for (facet, selection) in facets where !selection.isEmpty {
            guard let item, !selection.isDisjoint(with: item.values(facet)) else { return false }
        }
        if !areas.isEmpty, item?.cell.map(areas.contains) != true { return false }
        let date = item?.date.map { String($0.prefix(10)) }
        if let from, date.map({ $0 >= from }) != true { return false }
        if let through, date.map({ $0 <= through }) != true { return false }
        return true
    }

    private enum Failure: LocalizedError {
        case engine
        var errorDescription: String? { "The photo filters couldn’t be opened." }
    }
}
