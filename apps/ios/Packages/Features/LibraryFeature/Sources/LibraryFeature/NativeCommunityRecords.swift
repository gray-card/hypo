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
    var notes: String? { text("notes") ?? text("description") }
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
        guard let http = response as? HTTPURLResponse, (200..<300).contains(http.statusCode),
            http.url?.scheme == "https", data.count <= 8_000_000
        else { throw CommunityFailure.unavailable }
        return try JSONDecoder().decode(Value.self, from: data)
    }

    enum CommunityFailure: Error { case unavailable }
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
