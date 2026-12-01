import Foundation
import HypoLexicon

enum NativeSceneAnalysis {
    static let graph = "app.graycard.scene.graph"
    static let node = "app.graycard.scene.node"
    static let region = "app.graycard.scene.region"
    static let edge = "app.graycard.scene.edge"
    static let collections = [graph, node, region, edge]

    static func edits(
        photo: NativeAccountRecord, analysis: GalleryImageDescription, existing: [NativeAccountRecord],
        repo: String, groundings: [String: String]
    ) async throws -> [NativeRecordChange] {
        let time = ATProtoDate(Date()).rawValue
        let provenance = ["source": "analysis", "confidence": "likely", "assertedAt": time]
        let alt = limited(
            analysis.altText.isEmpty ? (analysis.description ?? "") : analysis.altText, bytes: 1_000)
        guard !alt.isEmpty else {
            throw NativeAccountRecordError.validation("The analysis returned no alt text.")
        }
        var photoFields = photo.fields
        photoFields["alt"] = alt
        var changes: [NativeRecordChange] = [
            .init(
                collection: WorkspaceCollection.photo.rawValue, original: photo,
                data: try JSONSerialization.data(withJSONObject: photoFields))
        ]
        let newGraph = try await create(
            graph,
            [
                "subject": photo.uri, "ontologies": [String](), "provenance": provenance,
            ], repo: repo, time: time)
        changes.append(newGraph.change)
        var nodes: [String: String] = [:]
        for object in analysis.objects.prefix(64) where nodes[object.key] == nil {
            let label = limited(object.type, bytes: 128)
            guard !object.key.isEmpty, !label.isEmpty else { continue }
            var fields: [String: Any] = [
                "scene": newGraph.uri,
                "type": ["id": groundings[label.lowercased()] ?? label, "label": label],
                "provenance": provenance,
            ]
            if let label = object.label, !label.isEmpty { fields["label"] = limited(label, bytes: 256) }
            if let box = object.box {
                let newRegion = try await create(
                    region, ["photo": photo.uri, "kind": "bbox", "bbox": box.scaled],
                    repo: repo, time: time)
                changes.append(newRegion.change)
                fields["region"] = newRegion.uri
            }
            let newNode = try await create(node, fields, repo: repo, time: time)
            changes.append(newNode.change)
            nodes[object.key] = newNode.uri
        }
        for relation in analysis.relations.prefix(128) {
            let label = limited(relation.type, bytes: 128)
            guard let from = nodes[relation.from], let to = nodes[relation.to], from != to, !label.isEmpty
            else {
                continue
            }
            let newEdge = try await create(
                edge,
                [
                    "scene": newGraph.uri, "from": from, "to": to,
                    "type": ["id": groundings[label.lowercased()] ?? label, "label": label],
                    "provenance": provenance,
                ], repo: repo, time: time)
            changes.append(newEdge.change)
        }
        return changes + removePriorAnalysis(photoURI: photo.uri, existing: existing)
    }

    private static func create(_ collection: String, _ fields: [String: Any], repo: String, time: String)
        async throws -> (uri: String, change: NativeRecordChange)
    {
        let key = await NativeRecordKey.shared.next()
        var values = fields
        values["$type"] = collection
        values["createdAt"] = time
        let data = try JSONSerialization.data(withJSONObject: values)
        return ("at://\(repo)/\(collection)/\(key)", .init(collection: collection, data: data, key: key))
    }

    private static func removePriorAnalysis(photoURI: String, existing: [NativeAccountRecord])
        -> [NativeRecordChange]
    {
        let oldGraphs = existing.filter { $0.uri.contains("/\(graph)/") && $0.field("subject") == photoURI }
        let graphURIs = Set(oldGraphs.map(\.uri))
        let oldNodes = existing.filter {
            $0.uri.contains("/\(node)/") && graphURIs.contains($0.field("scene"))
        }
        let oldEdges = existing.filter {
            $0.uri.contains("/\(edge)/") && graphURIs.contains($0.field("scene"))
        }
        let oldRegions = Set(oldNodes.map { $0.field("region") })
        let stillUsed = Set(
            existing.filter { $0.uri.contains("/\(node)/") && !graphURIs.contains($0.field("scene")) }
                .map { $0.field("region") })
        let regions = existing.filter {
            $0.uri.contains("/\(region)/") && oldRegions.contains($0.uri) && !stillUsed.contains($0.uri)
        }
        return (oldEdges + oldNodes + regions + oldGraphs).compactMap { record in
            (try? ATURI(record.uri).collection?.rawValue).map { .init(collection: $0, original: record) }
        }
    }

    private static func limited(_ text: String, bytes: Int) -> String {
        var result = ""
        var remaining = bytes
        for character in text.trimmingCharacters(in: .whitespacesAndNewlines) {
            let size = String(character).utf8.count
            guard remaining >= size else { break }
            result.append(character)
            remaining -= size
        }
        return result
    }
}

actor NativeGalleryGrounding {
    private var cached: [String: String] = [:]
    private var lookedUp: Set<String> = []

    func matches(for description: GalleryImageDescription) async -> [String: String] {
        let labels =
            (description.objects.prefix(64).map(\.type) + description.relations.prefix(128).map(\.type))
            .map { $0.trimmingCharacters(in: .whitespacesAndNewlines).lowercased() }
        for label in Set(labels).sorted() where !label.isEmpty && !lookedUp.contains(label) {
            if Task.isCancelled { break }
            lookedUp.insert(label)
            if let id = try? await search(label) { cached[label] = id }
        }
        return cached
    }

    private func search(_ label: String) async throws -> String? {
        var endpoint = URLComponents(string: "https://www.wikidata.org/w/api.php")!
        endpoint.queryItems = [
            .init(name: "action", value: "wbsearchentities"), .init(name: "format", value: "json"),
            .init(name: "language", value: "en"), .init(name: "type", value: "item"),
            .init(name: "search", value: label), .init(name: "limit", value: "20"),
        ]
        guard let url = endpoint.url else { return nil }
        var request = URLRequest(url: url, timeoutInterval: 8)
        request.setValue("Hypo-iOS (https://hypo.graycard.app)", forHTTPHeaderField: "User-Agent")
        let (data, response) = try await URLSession.shared.data(for: request)
        guard let http = response as? HTTPURLResponse, http.statusCode == 200,
            let object = try JSONSerialization.jsonObject(with: data) as? [String: Any],
            let candidates = object["search"] as? [[String: Any]]
        else { return nil }
        let matches = candidates.compactMap { item -> String? in
            guard (item["label"] as? String)?.lowercased() == label, let id = item["id"] as? String,
                id.wholeMatch(of: /Q[1-9][0-9]*/) != nil
            else { return nil }
            return id
        }
        return matches.count == 1 ? matches.first : nil
    }
}
