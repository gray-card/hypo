import Foundation
import HypoLexicon
import JavaScriptCore

struct NativeSceneSearchInput: Encodable, Sendable {
    struct Document: Encodable, Sendable {
        let uri: String
        let text: String
    }

    struct Record: Encodable, Sendable {
        let uri: String
        let value: [String: JSONValue]

        init(_ record: NativeAccountRecord) throws {
            uri = record.uri
            value = try JSONDecoder().decode([String: JSONValue].self, from: record.data)
        }
    }

    let photos: [Document]
    let scenes: [Record]
    let sceneNodes: [Record]
    let sceneEdges: [Record]

    init(photos: [NativeAccountRecord], captions: [String: String], records: [NativeAccountRecord]) throws {
        self.photos = photos.map { photo in
            .init(
                uri: photo.uri, text: [photo.field("alt"), captions[photo.uri] ?? ""].joined(separator: " "))
        }
        let photoURIs = Set(photos.map(\.uri))
        let groups = Dictionary(grouping: records) { record in
            record.uri.split(separator: "/").dropLast().last
        }
        scenes = try groups[Substring(NativeSceneAnalysis.graph), default: []]
            .filter { photoURIs.contains($0.field("subject")) }.map(Record.init)
        let graphURIs = Set(scenes.map(\.uri))
        sceneNodes = try groups[Substring(NativeSceneAnalysis.node), default: []]
            .filter { graphURIs.contains($0.field("scene")) }.map(Record.init)
        sceneEdges = try groups[Substring(NativeSceneAnalysis.edge), default: []]
            .filter { graphURIs.contains($0.field("scene")) }.map(Record.init)
    }
    static func galleryCaptions(galleries: [NativeAccountRecord], items: [NativeAccountRecord]) -> [String:
        String]
    {
        let galleryText = Dictionary(
            galleries.map { ($0.uri, $0.title + " " + $0.summary) },
            uniquingKeysWith: { first, _ in first }
        )
        var captions: [String: String] = [:]
        for item in items {
            guard let text = galleryText[item.field("gallery")] else { continue }
            captions[item.field("item"), default: ""] += " " + text
        }
        return captions
    }

}

enum NativeSceneSearchPreset: String, Identifiable, CaseIterable, Sendable {
    case balanced, strict, broad
    var id: Self { self }
}

actor NativeSceneSearch {
    struct Hit: Decodable, Identifiable, Sendable {
        let uri: String
        let band: String
        var id: String { uri }
    }

    struct Candidate: Codable, Sendable {
        let uri: String
        let text: String
    }

    private struct ResultSet: Decodable {
        let hits: [Hit]
        let candidates: [Candidate]
    }

    private struct Preparation: Decodable {
        let terms: [String]
        let nodeQIDs: [String]
    }

    private struct Lookups: Encodable {
        let terms: [String: [String]]
        let ancestors: [String: [String]]
    }

    private let context: JSContext
    private let engine: JSValue
    private let wikidata = SceneSearchWikidata()

    init(input: NativeSceneSearchInput) throws {
        guard let url = Bundle.module.url(forResource: "HypoSceneSearchEngine", withExtension: "js"),
            let context = JSContext()
        else { throw SearchFailure.unavailable }
        let serialized = try JSONEncoder().encode(input)
        context.evaluateScript(try String(contentsOf: url, encoding: .utf8))
        guard
            let engine = context.objectForKeyedSubscript("HypoSceneSearchEngine")?
                .invokeMethod("create", withArguments: [String(decoding: serialized, as: UTF8.self)]),
            context.exception == nil, engine.isObject
        else { throw SearchFailure.unavailable }
        self.context = context
        self.engine = engine
    }

    func search(
        _ query: String, preset: NativeSceneSearchPreset, expandConcepts: Bool,
        rerank: (@Sendable ([Candidate]) async throws -> [String: Double])? = nil
    ) async throws -> [Hit] {
        context.exception = nil
        guard let output = engine.invokeMethod("prepare", withArguments: [query]),
            context.exception == nil, output.isString, let result = output.toString()
        else { throw SearchFailure.unavailable }
        let preparation = try JSONDecoder().decode(Preparation.self, from: Data(result.utf8))
        async let terms =
            expandConcepts ? wikidata.senses(for: Array(preparation.terms.prefix(20))) : [:]
        async let ancestors = expandConcepts ? wikidata.ancestors(for: preparation.nodeQIDs) : [:]
        let lookups = try await JSONEncoder().encode(Lookups(terms: terms, ancestors: ancestors))
        try Task.checkCancellation()
        let lookupJSON = String(decoding: lookups, as: UTF8.self)
        let initial = try await rank(
            query, preset: preset, lookups: lookupJSON, mode: rerank == nil ? "local" : "prepare")
        guard let rerank, !initial.candidates.isEmpty else { return initial.hits }
        let scores = try await rerank(initial.candidates)
        try Task.checkCancellation()
        let json = String(decoding: try JSONEncoder().encode(scores), as: UTF8.self)
        return try await rank(query, preset: preset, lookups: lookupJSON, mode: "rerank", scores: json).hits
    }

    private func rank(
        _ query: String, preset: NativeSceneSearchPreset, lookups: String, mode: String, scores: String = "{}"
    ) async throws -> ResultSet {
        let serialized: String = try await withCheckedThrowingContinuation { continuation in
            context.exception = nil
            guard
                let promise = engine.invokeMethod(
                    "search",
                    withArguments: [query, preset.rawValue, lookups, mode, scores]
                ), context.exception == nil, promise.isObject
            else {
                continuation.resume(throwing: SearchFailure.unavailable)
                return
            }
            let success: @convention(block) (String) -> Void = { result in
                continuation.resume(returning: result)
            }
            let failure: @convention(block) () -> Void = {
                continuation.resume(throwing: SearchFailure.unavailable)
            }
            promise.invokeMethod("then", withArguments: [success, failure])
        }
        return try JSONDecoder().decode(ResultSet.self, from: Data(serialized.utf8))
    }

    private enum SearchFailure: LocalizedError {
        case unavailable
        var errorDescription: String? { "Photo search is unavailable. Try again." }
    }
}
