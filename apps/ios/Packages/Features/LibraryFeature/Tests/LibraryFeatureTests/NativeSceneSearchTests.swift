import Foundation
import Testing

@testable import LibraryFeature

@Test func nativePhotoSearchMatchesRelationshipsAndCaptionsWithTheSharedEngine() async throws {
    let prefix = "at://did:plc:search/"
    func record(_ path: String, _ value: [String: Any]) throws -> NativeAccountRecord {
        .init(
            uri: prefix + path, cid: nil, data: try JSONSerialization.data(withJSONObject: value),
            pending: false)
    }
    let riding = try record("social.grain.photo/riding", ["alt": "A cyclist crossing a bridge"])
    let other = try record("social.grain.photo/other", ["alt": "Long exposure of the river"])
    let scene = try record("app.graycard.scene.graph/riding", ["subject": riding.uri])
    let person = try record(
        "app.graycard.scene.node/person", ["scene": scene.uri, "type": ["id": "Q5", "label": "person"]])
    let bicycle = try record(
        "app.graycard.scene.node/bicycle",
        ["scene": scene.uri, "type": ["id": "Q11442", "label": "bicycle"]])
    let edge = try record(
        "app.graycard.scene.edge/riding",
        [
            "scene": scene.uri, "from": person.uri, "to": bicycle.uri,
            "type": ["id": "riding", "label": "riding"],
        ])
    let engine = try NativeSceneSearch(
        input: .init(photos: [riding, other], captions: [:], records: [scene, person, bicycle, edge]))
    let relationships = try await engine.search(
        "person riding bicycle", preset: .strict, expandConcepts: false)
    #expect(relationships.first?.uri == riding.uri)
    let captions = try await engine.search("river", preset: .balanced, expandConcepts: false)
    #expect(captions.first?.uri == other.uri)
}

@Test func rankingUsesSharedFusionAndSendsOnlyCandidateText() async throws {
    func photo(_ name: String) -> NativeAccountRecord {
        .init(
            uri: "at://did:plc:test/social.grain.photo/\(name)", cid: nil,
            data: Data(#"{"alt":"Cat on a chair"}"#.utf8), pending: false)
    }
    let first = photo("first")
    let second = photo("second")
    let input = try NativeSceneSearchInput(photos: [first, second], captions: [:], records: [])
    let engine = try NativeSceneSearch(input: input)
    let baseline = try await engine.search("cat", preset: .balanced, expandConcepts: false)
    #expect(baseline.count == 2)
    let boosted = try #require(baseline.last?.uri)
    let boostedResults = try await engine.search("cat", preset: .balanced, expandConcepts: false) {
        candidates in
        #expect(candidates.count == 2)
        let request = try NativeSearchRanking(provider: .claude, key: "fixture", model: "test")
            .request("cat", candidates: candidates)
        let text = String(decoding: try #require(request.httpBody), as: UTF8.self)
        #expect(text.contains("Cat on a chair"))
        #expect(!text.contains("at://"))
        return [boosted: 1]
    }
    #expect(boostedResults.first?.uri == boosted)
}

@Test func profileMapAndFiltersUseSharedPhotoMetadata() throws {
    let photo = "at://did:plc:test/social.grain.photo/first"
    let roll = "at://did:plc:test/app.graycard.instance.filmRoll/roll"
    let stock = "at://did:plc:test/app.graycard.catalog.filmStock/hp5"
    func record(_ uri: String, _ fields: [String: Any]) throws -> NativeAccountRecord {
        .init(uri: uri, cid: nil, data: try JSONSerialization.data(withJSONObject: fields), pending: false)
    }
    let index = try NativeProfilePhotoIndex(
        batches: [
            "social.grain.photo": [try record(photo, ["alt": "Bridge"])],
            "app.graycard.instance.filmRoll": [try record(roll, ["stock": stock])],
            "app.graycard.catalog.filmStock": [try record(stock, ["name": "HP5 Plus", "iso": 400])],
            "app.graycard.instance.exposure": [
                try record(
                    "at://did:plc:test/app.graycard.instance.exposure/e1",
                    [
                        "photo": photo, "roll": roll, "aperture": "5.6", "takenAt": "2026-02-02T12:00:00Z",
                        "location": ["latitude": 431_650_000, "longitude": -776_100_000],
                    ])
            ],
        ], pds: nil)
    let area = try #require(index.areas.first)
    #expect(abs(area.latitude - 43.15) < 0.00001)
    #expect(abs(area.longitude - -77.6) < 0.00001)
    #expect(
        index.matches(
            photo, facets: [.film: [stock], .iso: ["400"]], areas: [area.id],
            from: "2026-02-02", through: "2026-02-02"))
    #expect(!index.matches(photo, facets: [.aperture: ["8"]], areas: [area.id], from: nil, through: nil))
}

@Test func rankingDecodesBothProvidersAndIgnoresOutOfRangeScores() throws {
    let candidates = [
        NativeSceneSearch.Candidate(uri: "first", text: "Riverside"),
        NativeSceneSearch.Candidate(uri: "second", text: "Bridge"),
    ]
    let geminiRequest = try NativeSearchRanking(provider: .gemini, key: "fixture", model: "test")
        .request("Bridge", candidates: candidates)
    let requestBody = try #require(geminiRequest.httpBody)
    let body = try #require(JSONSerialization.jsonObject(with: requestBody) as? [String: Any])
    let format = try #require(body["generationConfig"] as? [String: Any])
    #expect(format["responseMimeType"] as? String == "application/json")
    #expect(format["responseJsonSchema"] is [String: Any])
    let output =
        #"{"scores":[{"index":2,"relevance":3},{"index":1,"relevance":4},{"index":8,"relevance":1}]}"#
    let claude = try JSONSerialization.data(withJSONObject: ["content": [["type": "text", "text": output]]])
    let gemini = try JSONSerialization.data(
        withJSONObject: ["candidates": [["content": ["parts": [["text": output]]]]]])
    for (provider, response) in [(GalleryAnalysisProvider.claude, claude), (.gemini, gemini)] {
        let ranker = NativeSearchRanking(provider: provider, key: "fixture", model: "test")
        #expect(try ranker.decode(response, candidates: candidates) == ["second": 1])
    }
}
