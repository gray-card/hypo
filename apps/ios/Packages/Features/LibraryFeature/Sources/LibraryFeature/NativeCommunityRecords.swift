import ATProtoClient
import Foundation
import HypoLexicon

struct NativePhotographer: Codable, Hashable, Identifiable, Sendable {
    let did: String
    let handle: String?
    let displayName: String?
    var id: String { did }
    var name: String { displayName.flatMap { $0.isEmpty ? nil : $0 } ?? handle ?? did }
}

struct NativeCommunityEntry: Identifiable, Hashable, Sendable {
    let photographer: NativePhotographer
    let record: PublicCommunityRecord
    var id: String { record.uri }
}

struct PublicCommunityRecord: Decodable, Hashable, Sendable {
    let uri: String
    let value: [String: HypoLexicon.JSONValue]

    func text(_ key: String) -> String? {
        if case .string(let value) = value[key], !value.isEmpty { return value }
        return nil
    }

    var kind: String {
        let collection = (try? ATURI(uri))?.collection?.rawValue
        let component = collection?.split(separator: ".").last.map(String.init) ?? "record"
        return switch component {
        case "filmRoll": "Film roll"
        case "developSession": "Development"
        case "digitizeSession": "Scanning"
        case "capture": "Shoot"
        case "setup": "Setup"
        default: component.capitalized
        }
    }

    var title: String { text("title") ?? text("name") ?? text("label") ?? kind }
    var notes: String? { text("summary") ?? text("notes") ?? text("description") }
    var hasGear: Bool { if case .array(let items) = value["gear"] { !items.isEmpty } else { false } }
    var date: String { text("publishedAt") ?? text("createdAt") ?? "" }
}

actor NativeCommunityRecords {
    private let publicDirectory = URL(string: "https://public.api.bsky.app")!
    private let constellation = URL(string: "https://constellation.microcosm.blue")!
    private let setupCollection = "app.graycard.setup"
    private let followCollection = "social.grain.graph.follow"
    private let registry = "https://hypo.graycard.app/ns/registry/1"
    private var repositories: [String: URL] = [:]

    func search(_ query: String) async throws -> [NativePhotographer] {
        let response: ActorSearch = try await request(
            publicDirectory, "xrpc/app.bsky.actor.searchActorsTypeahead",
            [
                "q": query, "limit": "20",
            ])
        return response.actors
    }

    func discover(cursor: String?) async throws -> (entries: [NativeCommunityEntry], cursor: String?) {
        let page: SetupLinks = try await request(
            constellation, "links",
            [
                "target": registry, "collection": setupCollection, "path": ".registry", "limit": "20",
                "cursor": cursor,
            ])
        let refs = page.records.filter { $0.collection == nil || $0.collection == setupCollection }
        let people = (try? await profiles(refs.map(\.did))) ?? [:]
        var result: [NativeCommunityEntry] = []
        for start in stride(from: 0, to: refs.count, by: 6) {
            let batch = Array(refs.dropFirst(start).prefix(6))
            let entries = await withTaskGroup(of: NativeCommunityEntry?.self) { group in
                for reference in batch {
                    let person =
                        people[reference.did]
                        ?? NativePhotographer(did: reference.did, handle: nil, displayName: nil)
                    group.addTask { try? await self.hydrate(reference, person: person) }
                }
                var items: [NativeCommunityEntry] = []
                for await item in group {
                    if let item { items.append(item) }
                }
                return items
            }
            result += entries
        }
        let indexedOrder = refs.enumerated().reduce(into: [String: Int]()) { positions, item in
            positions["at://\(item.element.did)/\(setupCollection)/\(item.element.rkey)"] = item.offset
        }
        return (
            result.sorted { indexedOrder[$0.id, default: .max] < indexedOrder[$1.id, default: .max] },
            page.cursor
        )
    }

    func following(_ did: String) async throws -> [NativePhotographer] {
        async let blue = blueskyFollows(did)
        async let grain = grainFollows(did)
        let left = try? await blue
        let right = try? await grain
        guard left != nil || right != nil else { throw CommunityFailure.unavailable }
        var seen = Set([did])
        return ((left ?? []) + (right ?? [])).filter { seen.insert($0.did).inserted }
    }

    func activity(for people: [NativePhotographer]) async -> [NativeCommunityEntry] {
        await withTaskGroup(of: [NativeCommunityEntry].self) { group in
            for person in people { group.addTask { (try? await self.activity(for: person)) ?? [] } }
            var entries: [NativeCommunityEntry] = []
            for await items in group { entries += items }
            return entries.sorted { $0.record.date > $1.record.date }
        }
    }

    func profile(_ person: NativePhotographer) async throws -> [NativeCommunityEntry] {
        let url = try await repository(person.did)
        let setups = try await list(url, did: person.did, collection: setupCollection, limit: 100)
        return setups.records.map { NativeCommunityEntry(photographer: person, record: $0) }
    }

    func photoSearch(_ person: NativePhotographer) async throws -> NativeSceneSearchView.Photos {
        let pds = try await repository(person.did)
        let collections = [
            WorkspaceCollection.photo.rawValue, WorkspaceCollection.gallery.rawValue,
            "social.grain.gallery.item",
            NativeSceneAnalysis.graph, NativeSceneAnalysis.node, NativeSceneAnalysis.edge,
        ]
        let batches = try await withThrowingTaskGroup(of: (String, [NativeAccountRecord]).self) { group in
            for collection in collections {
                group.addTask {
                    let records = try await self.publicRecords(
                        pds: pds, did: person.did, collection: collection)
                    return (collection, records)
                }
            }
            var results: [String: [NativeAccountRecord]] = [:]
            for try await (collection, records) in group { results[collection] = records }
            return results
        }
        let captions = NativeSceneSearchInput.galleryCaptions(
            galleries: batches[WorkspaceCollection.gallery.rawValue, default: []],
            items: batches["social.grain.gallery.item", default: []]
        )
        return .init(
            records: batches[WorkspaceCollection.photo.rawValue, default: []], captions: captions,
            scenes: [NativeSceneAnalysis.graph, NativeSceneAnalysis.node, NativeSceneAnalysis.edge].flatMap {
                batches[$0, default: []]
            },
            pds: pds
        )
    }

    func profilePhotos(_ person: NativePhotographer) async throws -> NativeProfilePhotoIndex {
        let pds = try await repository(person.did)
        let batches = try await withThrowingTaskGroup(of: (String, [NativeAccountRecord]).self) { group in
            for collection in NativeProfilePhotoIndex.collections {
                group.addTask {
                    (
                        collection,
                        try await self.publicRecords(pds: pds, did: person.did, collection: collection)
                    )
                }
            }
            var records: [String: [NativeAccountRecord]] = [:]
            for try await (collection, batch) in group { records[collection] = batch }
            return records
        }
        return try await Task.detached(priority: .userInitiated) {
            try NativeProfilePhotoIndex(batches: batches, pds: pds)
        }.value
    }

    struct GalleryLibrary: Sendable {
        let galleries: [NativeAccountRecord]
        let index: NativeGalleryIndex
        let pds: URL
    }

    func galleries(_ person: NativePhotographer) async throws -> GalleryLibrary {
        let pds = try await repository(person.did)
        async let galleries = publicRecords(
            pds: pds, did: person.did, collection: WorkspaceCollection.gallery.rawValue)
        async let photos = publicRecords(
            pds: pds, did: person.did, collection: WorkspaceCollection.photo.rawValue)
        async let links = publicRecords(pds: pds, did: person.did, collection: NativeGalleryIndex.links)
        return try await .init(galleries: galleries, index: .init(photos: photos, links: links), pds: pds)
    }

    struct GearSection: Identifiable, Sendable {
        let title: String
        let labels: [String]
        var id: String { title }
    }

    func publicGear(_ person: NativePhotographer) async throws -> [GearSection] {
        let pds = try await repository(person.did)
        let kinds = [
            ("Cameras", "camera", "cameraType"), ("Lenses", "lens", "lensType"),
            ("Filters", "filter", "filterType"), ("Scanners", "scanner", "scannerType"),
            ("Film stocks", "", "filmStock"),
        ]
        let results = await withTaskGroup(of: (Int, GearSection)?.self) { group in
            for (index, kind) in kinds.enumerated() {
                group.addTask {
                    let section = try? await self.gearSection(
                        pds: pds, did: person.did, title: kind.0, instance: kind.1, catalog: kind.2)
                    return section.map { (index, $0) }
                }
            }
            var results: [(Int, GearSection)] = []
            for await item in group {
                if let item { results.append(item) }
            }
            return results
        }
        try Task.checkCancellation()
        guard !results.isEmpty else { throw CommunityFailure.unavailable }
        return results.sorted { $0.0 < $1.0 }.map { $0.1 }.filter { !$0.labels.isEmpty }
    }

    private func gearSection(pds: URL, did: String, title: String, instance: String, catalog: String)
        async throws
        -> GearSection
    {
        let models = "app.graycard.catalog.\(catalog)"
        if instance.isEmpty {
            let stocks = try await publicRecords(pds: pds, did: did, collection: models)
            return .init(title: title, labels: Self.labels(stocks))
        }
        async let types = try? publicRecords(pds: pds, did: did, collection: models)
        let inventory = try await publicRecords(
            pds: pds, did: did, collection: "app.graycard.instance.\(instance)")
        let catalogRecords = await types ?? []
        let titles = Dictionary(
            catalogRecords.map { ($0.uri, $0.title) }, uniquingKeysWith: { first, _ in first })
        let labels = inventory.map { item in
            let model = titles[item.field("type")]
            if item.title == "Untitled" { return model ?? "Untitled" }
            if let model, model != item.title { return "\(item.title) (\(model))" }
            return item.title
        }
        return .init(title: title, labels: Self.orderedLabels(labels))
    }

    private static func labels(_ records: [NativeAccountRecord]) -> [String] {
        orderedLabels(records.map(\.title))
    }

    private static func orderedLabels(_ labels: [String]) -> [String] {
        Set(labels.filter { $0 != "Untitled" }).sorted {
            $0.localizedStandardCompare($1) == .orderedAscending
        }
    }

    func gear(for setup: PublicCommunityRecord, person: NativePhotographer) async -> [NativeAccountRecord] {
        guard case .array(let references) = setup.value["gear"],
            let pds = try? await repository(person.did)
        else { return [] }
        var seen = Set<String>()
        let uris = references.compactMap { ref -> ATURI? in
            guard case .string(let raw) = ref, seen.insert(raw).inserted, let uri = try? ATURI(raw),
                uri.authority == person.did, uri.collection?.rawValue.hasPrefix("app.graycard.") == true
            else { return nil }
            return uri
        }
        var result: [NativeAccountRecord] = []
        for start in stride(from: 0, to: uris.count, by: 6) {
            if Task.isCancelled { break }
            let batch = Array(uris.dropFirst(start).prefix(6))
            let entries = await withTaskGroup(of: (Int, NativeAccountRecord?).self) { group in
                for (index, uri) in batch.enumerated() {
                    group.addTask { (index, try? await self.setupGear(uri, pds: pds)) }
                }
                var values: [(Int, NativeAccountRecord?)] = []
                for await item in group { values.append(item) }
                return values.sorted { $0.0 < $1.0 }.compactMap { $0.1 }
            }
            result += entries
        }
        return result
    }

    private func setupGear(_ uri: ATURI, pds: URL) async throws -> NativeAccountRecord? {
        guard let collection = uri.collection?.rawValue, let key = uri.recordKey else { return nil }
        let record: PublicCommunityRecord = try await request(
            pds, "xrpc/com.atproto.repo.getRecord",
            ["repo": uri.authority, "collection": collection, "rkey": key])
        guard record.uri == uri.rawValue else { return nil }
        return .init(uri: record.uri, cid: nil, data: try JSONEncoder().encode(record.value), pending: false)
    }

    private func publicRecords(pds: URL, did: String, collection: String) async throws
        -> [NativeAccountRecord]
    {
        var records: [NativeAccountRecord] = []
        var cursor: String?
        var seen = Set<String>()
        repeat {
            try Task.checkCancellation()
            let page = try await list(pds, did: did, collection: collection, limit: 100, cursor: cursor)
            records += try page.records.map {
                .init(uri: $0.uri, cid: nil, data: try JSONEncoder().encode($0.value), pending: false)
            }
            cursor = page.cursor
        } while cursor.map({ seen.insert($0).inserted }) == true
        return records
    }

    private func hydrate(_ reference: SetupLink, person: NativePhotographer) async throws
        -> NativeCommunityEntry
    {
        let endpoint = try await repository(reference.did)
        let record: PublicCommunityRecord = try await request(
            endpoint, "xrpc/com.atproto.repo.getRecord",
            [
                "repo": reference.did, "collection": setupCollection, "rkey": reference.rkey,
            ])
        let expected = "at://\(reference.did)/\(setupCollection)/\(reference.rkey)"
        guard record.uri == expected, record.text("registry") == registry else {
            throw CommunityFailure.unavailable
        }
        return NativeCommunityEntry(photographer: person, record: record)
    }

    private func activity(for person: NativePhotographer) async throws -> [NativeCommunityEntry] {
        let pds = try await repository(person.did)
        let description: RepoDescription = try await request(
            pds, "xrpc/com.atproto.repo.describeRepo", ["repo": person.did])
        let excluded = [
            "app.graycard.scene.edge", "app.graycard.scene.node", "app.graycard.scene.region",
            "app.graycard.workflow.stage",
        ]
        let collections = description.collections.filter {
            $0.hasPrefix("app.graycard.") && !excluded.contains($0)
        }
        var entries: [NativeCommunityEntry] = []
        for collection in collections {
            try Task.checkCancellation()
            if let page = try? await list(pds, did: person.did, collection: collection, limit: 3) {
                entries += page.records.map { NativeCommunityEntry(photographer: person, record: $0) }
            }
        }
        return Array(entries.sorted { $0.record.date > $1.record.date }.prefix(15))
    }

    private func blueskyFollows(_ did: String) async throws -> [NativePhotographer] {
        var people: [NativePhotographer] = []
        var cursor: String?
        var visited = Set<String>()
        repeat {
            try Task.checkCancellation()
            let page: Follows = try await request(
                publicDirectory, "xrpc/app.bsky.graph.getFollows",
                [
                    "actor": did, "limit": "100", "cursor": cursor,
                ])
            people += page.follows
            cursor = page.cursor
            if let cursor, !visited.insert(cursor).inserted { break }
        } while cursor != nil && visited.count < 100
        return people
    }

    private func grainFollows(_ did: String) async throws -> [NativePhotographer] {
        let pds = try await repository(did)
        var subjects: [String] = []
        var cursor: String?
        var visited = Set<String>()
        repeat {
            try Task.checkCancellation()
            let page = try await list(pds, did: did, collection: followCollection, limit: 100, cursor: cursor)
            subjects += page.records.compactMap { $0.text("subject") }.filter { $0.hasPrefix("did:") }
            cursor = page.cursor
            if let cursor, !visited.insert(cursor).inserted { break }
        } while cursor != nil && visited.count < 100
        let known = (try? await profiles(subjects)) ?? [:]
        return subjects.map { known[$0] ?? NativePhotographer(did: $0, handle: nil, displayName: nil) }
    }

    private func profiles(_ dids: [String]) async throws -> [String: NativePhotographer] {
        let unique = Array(Set(dids)).sorted()
        var result: [String: NativePhotographer] = [:]
        for start in stride(from: 0, to: unique.count, by: 25) {
            let actors = unique.dropFirst(start).prefix(25).map { URLQueryItem(name: "actors", value: $0) }
            let page: Profiles = try await request(
                publicDirectory, "xrpc/app.bsky.actor.getProfiles", query: actors)
            for person in page.profiles { result[person.did] = person }
        }
        return result
    }

    private func list(_ base: URL, did: String, collection: String, limit: Int, cursor: String? = nil)
        async throws -> PublicRecordPage
    {
        try await request(
            base, "xrpc/com.atproto.repo.listRecords",
            [
                "repo": did, "collection": collection, "limit": String(limit), "cursor": cursor,
            ])
    }

    private func repository(_ did: String) async throws -> URL {
        if let url = repositories[did] { return url }
        let url = try await ATProtoIdentityResolver().repositoryEndpoint(forDID: did)
        repositories[did] = url
        return url
    }

    private func request<Value: Decodable>(_ base: URL, _ path: String, _ parameters: [String: String?])
        async throws -> Value
    {
        try await request(
            base, path,
            query: parameters.compactMap { key, value in
                value.map { URLQueryItem(name: key, value: $0) }
            })
    }

    private func request<Value: Decodable>(_ base: URL, _ path: String, query: [URLQueryItem]) async throws
        -> Value
    {
        guard var components = URLComponents(url: base.appending(path: path), resolvingAgainstBaseURL: false),
            components.scheme == "https"
        else { throw CommunityFailure.unavailable }
        components.queryItems = query
        guard let url = components.url else { throw CommunityFailure.unavailable }
        let (data, response) = try await URLSession.shared.data(
            for: URLRequest(url: url, timeoutInterval: 10))
        guard let http = response as? HTTPURLResponse,
            http.url?.scheme == "https", data.count <= 8_000_000
        else { throw CommunityFailure.unavailable }
        guard (200..<300).contains(http.statusCode) else {
            if path == "xrpc/com.atproto.repo.getRecord",
                (try? JSONDecoder().decode(ProtocolFailure.self, from: data))?.error == "RecordNotFound"
            {
                throw CommunityFailure.missingRecord
            }
            throw CommunityFailure.unavailable
        }
        return try JSONDecoder().decode(Value.self, from: data)
    }

    enum CommunityFailure: Error { case unavailable, missingRecord }
    private struct ProtocolFailure: Decodable { let error: String }
    private struct ActorSearch: Decodable { let actors: [NativePhotographer] }
    private struct Follows: Decodable { let follows: [NativePhotographer]; let cursor: String? }
    private struct Profiles: Decodable { let profiles: [NativePhotographer] }
    private struct RepoDescription: Decodable { let collections: [String] }
    private struct PublicRecordPage: Decodable { let records: [PublicCommunityRecord]; let cursor: String? }
    private struct SetupLink: Decodable { let did: String; let collection: String?; let rkey: String }
    private struct SetupLinks: Decodable {
        let linking_records: [SetupLink]?
        let links: [SetupLink]?
        let cursor: String?
        var records: [SetupLink] { linking_records ?? links ?? [] }
    }
}
