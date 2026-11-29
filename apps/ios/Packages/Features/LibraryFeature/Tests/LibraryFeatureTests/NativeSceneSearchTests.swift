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
