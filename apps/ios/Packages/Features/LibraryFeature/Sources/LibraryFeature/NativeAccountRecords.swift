import Foundation
import HypoLexicon
import PersistenceKit
import SyncKit

public struct NativeAccountRecords: Sendable {
    let hydrator: any RecordHydrating
    let persistence: any PersistenceStore
    let engine: SyncEngine
    let uploadGalleryBlob: (@Sendable (String, Data) async throws -> Data)?

    public init(
        hydrator: any RecordHydrating, persistence: any PersistenceStore, engine: SyncEngine,
        uploadGalleryBlob: (@Sendable (String, Data) async throws -> Data)? = nil
    ) {
        self.hydrator = hydrator
        self.persistence = persistence
        self.engine = engine
        self.uploadGalleryBlob = uploadGalleryBlob
    }

    func addPhoto(_ photo: NativePreparedPhoto, alt: String, repo: String, gallery: String, position: Int)
        async throws
    {
        guard let uploadGalleryBlob, let uri = try? ATURI(gallery), uri.authority == repo,
            uri.collection?.rawValue == WorkspaceCollection.gallery.rawValue
        else { throw NativeAccountRecordError.validation("Choose an account gallery before uploading.") }
        let data = try await uploadGalleryBlob(repo, photo.data)
        guard let blob = try JSONSerialization.jsonObject(with: data) as? [String: Any],
            blob["$type"] as? String == "blob", blob["mimeType"] as? String == "image/jpeg",
            (blob["ref"] as? [String: String])?["$link"]?.isEmpty == false,
            blob["size"] as? Int == photo.data.count
        else {
            throw NativeAccountRecordError.validation("The repository returned an invalid photo descriptor.")
        }
        let photoKey = await NativeRecordKey.shared.next()
        let time = ATProtoDate(Date()).rawValue
        let photoCollection = WorkspaceCollection.photo.rawValue
        let itemCollection = "social.grain.gallery.item"
        let photoRecord = try JSONSerialization.data(withJSONObject: [
            "$type": photoCollection, "photo": blob,
            "aspectRatio": ["width": photo.width, "height": photo.height],
            "alt": alt, "createdAt": time,
        ])
        let galleryItem = try JSONSerialization.data(withJSONObject: [
            "$type": itemCollection, "gallery": gallery,
            "item": "at://\(repo)/\(photoCollection)/\(photoKey)",
            "position": position, "createdAt": time,
        ])
        try await engine.enqueueCreates(
            repo: repo,
            records: [
                (photoCollection, photoKey, photoRecord),
                (itemCollection, await NativeRecordKey.shared.next(), galleryItem),
            ])
    }

    func cached(repo: String, collection: String) async throws -> [NativeAccountRecord] {
        let state = try await persistence.snapshot()
        let pending = state.outbox.filter { $0.repo == repo && $0.collection == collection }
        let prefix = "at://\(repo)/\(collection)/"
        var records: [String: NativeAccountRecord] = [:]
        for record in state.records where record.collection == collection && record.uri.hasPrefix(prefix) {
            records[record.uri] = NativeAccountRecord(
                uri: record.uri, cid: record.cid, data: record.value,
                pending: record.pendingOperationID != nil
            )
        }
        for change in pending {
            guard let key = change.rkey else { continue }
            let uri = change.uri ?? prefix + key
            if change.kind == .delete {
                records.removeValue(forKey: uri)
            } else if let record = change.record {
                records[uri] = NativeAccountRecord(
                    uri: uri, cid: change.swapRecord, data: record, pending: true)
            }
        }
        return records.values.sorted { left, right in
            if left.createdAt == right.createdAt { return left.uri < right.uri }
            return left.createdAt > right.createdAt
        }
    }

    func updateCache(repo: String, collection: String) async throws {
        var cursor: String?
        var seen = Set<String>()
        repeat {
            try Task.checkCancellation()
            let page = try await hydrator.list(
                .init(repo: repo, collection: collection, limit: 100, cursor: cursor))
            let snapshot = try await persistence.snapshot()
            let pendingKeys = Set(
                snapshot.outbox.filter { $0.repo == repo && $0.collection == collection }.compactMap(\.rkey))
            let remote = page.records.filter {
                !pendingKeys.contains($0.rkey) && $0.uri.hasPrefix("at://\(repo)/\(collection)/")
            }
            if !remote.isEmpty { try await persistence.apply(remote.map { .upsertRecord($0.cached()) }) }
            cursor = page.cursor
            if let cursor, !seen.insert(cursor).inserted { throw NativeAccountRecordError.invalidPage }
        } while cursor != nil && seen.count < 50
    }

    @discardableResult
    func save(repo: String, collection: String, existing: NativeAccountRecord?, data: Data) async throws
        -> NativeAccountRecord
    {
        if collection.hasPrefix("app.graycard.") {
            let issues = try GeneratedLexiconValidator.validate(data, as: NSID(collection))
            if let issue = issues.first { throw NativeAccountRecordError.validation(issue.message) }
        }
        if let existing {
            let uri = try ATURI(existing.uri)
            guard uri.authority == repo, uri.collection?.rawValue == collection,
                let key = uri.recordKey, !existing.pending, let cid = existing.cid
            else { throw NativeAccountRecordError.pendingEdit }
            let snapshot = try await persistence.snapshot()
            guard
                !snapshot.outbox.contains(where: {
                    $0.repo == repo && $0.collection == collection && $0.rkey == key
                })
            else { throw NativeAccountRecordError.pendingEdit }
            try await engine.enqueuePut(
                repo: repo, collection: collection, rkey: key, uri: uri.rawValue, record: data,
                swapRecord: cid)
            return NativeAccountRecord(uri: uri.rawValue, cid: cid, data: data, pending: true)
        } else {
            let key = await NativeRecordKey.shared.next()
            try await engine.enqueueCreate(repo: repo, collection: collection, rkey: key, record: data)
            return NativeAccountRecord(
                uri: "at://\(repo)/\(collection)/\(key)", cid: nil, data: data, pending: true)
        }
    }
}

struct NativeAccountRecord: Identifiable, Hashable, Sendable {
    let uri: String
    let cid: String?
    let data: Data
    let pending: Bool

    var id: String { uri }

    private var fields: [String: Any] {
        (try? JSONSerialization.jsonObject(with: data) as? [String: Any]) ?? [:]
    }

    var title: String {
        for key in ["title", "name", "label", "alt", "method", "templateName"] {
            if let value = fields[key] as? String, !value.isEmpty { return value }
        }
        if let stage = fields["stage"] as? [String: Any] {
            if let name = (stage["label"] ?? stage["name"] ?? stage["kind"]) as? String { return name }
            if let type = stage["$type"] as? String, let kind = type.split(separator: "#").last {
                return String(kind).replacingOccurrences(of: "Stage", with: "").capitalized
            }
            return "Workflow stage"
        }
        return "Untitled"
    }

    var summary: String { (fields["notes"] ?? fields["description"] ?? fields["summary"]) as? String ?? "" }
    var createdAt: String { fields["createdAt"] as? String ?? "" }

    func field(_ key: String) -> String { fields[key] as? String ?? "" }
    func references(_ key: String) -> [String] { fields[key] as? [String] ?? [] }
    func objects(_ key: String) -> [[String: Any]] { fields[key] as? [[String: Any]] ?? [] }
    func hasField(_ key: String) -> Bool { fields[key] != nil }
    func childField(_ parent: String, key: String) -> String {
        (fields[parent] as? [String: Any])?[key] as? String ?? ""
    }
    var position: Int { fields["position"] as? Int ?? 0 }

    func imageURL(repo: String, pds: URL?) -> URL? {
        guard let pds, pds.scheme == "https", let photo = fields["photo"] as? [String: Any],
            let reference = photo["ref"] as? [String: String], let cid = reference["$link"],
            var endpoint = URLComponents(
                url: pds.appending(path: "xrpc/com.atproto.sync.getBlob"), resolvingAgainstBaseURL: false)
        else { return nil }
        endpoint.queryItems = [.init(name: "did", value: repo), .init(name: "cid", value: cid)]
        return endpoint.url
    }
}

enum NativeAccountRecordError: LocalizedError {
    case invalidPage
    case pendingEdit
    case validation(String)

    var errorDescription: String? {
        switch self {
        case .invalidPage: "This collection couldn’t be refreshed."
        case .pendingEdit: "Wait for earlier changes to sync before editing this record."
        case .validation(let message): message
        }
    }
}
