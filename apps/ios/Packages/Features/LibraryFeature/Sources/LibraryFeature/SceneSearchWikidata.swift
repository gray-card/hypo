import Foundation

actor SceneSearchWikidata {
    private var terms: [String: [String]] = [:]
    private var hierarchy: [String: [String]] = [:]

    func senses(for labels: [String]) async -> [String: [String]] {
        let missing = labels.filter { terms[$0] == nil && !Self.isQID($0) }
        await withTaskGroup(of: (String, [String]?).self) { group in
            for label in missing {
                group.addTask { (label, try? await Self.senses(for: label)) }
            }
            for await (label, matches) in group {
                if let matches { terms[label] = matches }
            }
        }
        return terms.filter { labels.contains($0.key) }
    }

    func ancestors(for qids: [String]) async -> [String: [String]] {
        let missing = qids.filter { hierarchy[$0] == nil && Self.isQID($0) }
        for start in stride(from: 0, to: missing.count, by: 100) {
            guard !Task.isCancelled else { break }
            let chunk = Array(missing[start..<min(start + 100, missing.count)])
            if let matches = try? await Self.ancestors(forChunk: chunk) {
                hierarchy.merge(matches) { _, newer in newer }
            }
        }
        return hierarchy.filter { qids.contains($0.key) }
    }

    private static func senses(for label: String) async throws -> [String] {
        let result = try await request(
            host: "www.wikidata.org", path: "/w/api.php",
            params: [
                "action": "wbsearchentities", "format": "json", "language": "en", "type": "item",
                "search": label, "limit": "15",
            ])
        let matches = result["search"] as? [[String: Any]] ?? []
        let ranked = matches.sorted {
            let left = ($0["label"] as? String)?.caseInsensitiveCompare(label) == .orderedSame
            let right = ($1["label"] as? String)?.caseInsensitiveCompare(label) == .orderedSame
            return left && !right
        }
        return Array(ranked.compactMap { $0["id"] as? String }.filter(isQID).prefix(3))
    }

    private static func ancestors(forChunk qids: [String]) async throws -> [String: [String]] {
        let values = qids.map { "wd:\($0)" }.joined(separator: " ")
        let query = """
            SELECT ?item ?anc WHERE {
              VALUES ?item { \(values) }
              ?item wdt:P279*|wdt:P31/wdt:P279*|wdt:P361/(wdt:P279|wdt:P361)* ?anc .
            }
            """
        let result = try await request(
            host: "query.wikidata.org", path: "/sparql", params: ["query": query, "format": "json"],
            accept: "application/sparql-results+json"
        )
        let bindings =
            (result["results"] as? [String: Any])?["bindings"] as? [[String: [String: String]]] ?? []
        var matches = Dictionary(uniqueKeysWithValues: qids.map { ($0, [$0]) })
        for binding in bindings {
            guard let from = binding["item"]?["value"]?.split(separator: "/").last,
                let to = binding["anc"]?["value"]?.split(separator: "/").last,
                isQID(String(to))
            else { continue }
            matches[String(from)]?.append(String(to))
        }
        return matches
    }

    private static func isQID(_ value: String) -> Bool { value.wholeMatch(of: /Q[1-9][0-9]*/) != nil }

    private static func request(
        host: String, path: String, params: [String: String], accept: String = "application/json"
    ) async throws -> [String: Any] {
        var endpoint = URLComponents()
        endpoint.scheme = "https"
        endpoint.host = host
        endpoint.path = path
        endpoint.queryItems = params.sorted { $0.key < $1.key }.map(URLQueryItem.init)
        guard let url = endpoint.url else { throw URLError(.badURL) }
        var request = URLRequest(url: url, timeoutInterval: 3)
        request.setValue(accept, forHTTPHeaderField: "Accept")
        request.setValue("Hypo-iOS (https://hypo.graycard.app)", forHTTPHeaderField: "User-Agent")
        let (data, response) = try await URLSession.shared.data(for: request)
        guard (response as? HTTPURLResponse)?.statusCode == 200,
            let response = try JSONSerialization.jsonObject(with: data) as? [String: Any]
        else { throw URLError(.badServerResponse) }
        return response
    }
}
