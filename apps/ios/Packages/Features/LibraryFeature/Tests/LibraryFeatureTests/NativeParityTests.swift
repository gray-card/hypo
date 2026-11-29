import Foundation
import HypoLexicon
import Testing

@testable import LibraryFeature

@Test func inventoryEditorsExposeRequiredIdentityAndReserveFields() {
    let reserve = InventoryKind.reserve.fields
    #expect(reserve.first(where: { $0.key == "stock" })?.target == "app.graycard.catalog.filmStock")
    #expect(reserve.first(where: { $0.key == "quantity" })?.required == true)
    #expect(reserve.first(where: { $0.key == "storage" })?.options.contains("freezer") == true)
    #expect(reserve.first(where: { $0.key == "expiresAt" })?.format == "datetime")
}

@Test func inventoryShutterAndApertureFieldsWriteCanonicalScaledValues() throws {
    let camera = try #require(InventoryKind.equipment.first { $0.id == "camera" }?.catalog)
    let shutter = try #require(camera.fields.first { $0.key == "minShutterSpeed" })
    #expect(try shutter.valueStyle.parse("1/125") == .number(8_000))
    #expect(shutter.valueStyle.display(.number(8_000)) == "0.008")
    let lens = try #require(InventoryKind.equipment.first { $0.id == "lens" }?.catalog)
    let steps = try #require(lens.fields.first { $0.key == "apertureSteps" })
    #expect(
        try steps.valueStyle.parse("f/2.8, 4, 5.6")
            == .array([.number(2_800_000), .number(4_000_000), .number(5_600_000)]))
}

@Test func galleryBatchRespectsSelectionAndPreservesPhotoMetadata() throws {
    let gallery = try parityRecord("social.grain.gallery", "g", ["title": "Contact sheets"])
    let first = try parityRecord("social.grain.photo", "a", ["alt": "Written alt text"])
    let second = try parityRecord("social.grain.photo", "b", ["aspectRatio": ["width": 36, "height": 24]])
    let third = try parityRecord("social.grain.photo", "c", ["alt": ""])
    let context = NativeGalleryBatchContext(gallery: gallery, photos: [first, second, third], records: [])
    let result = try context.preview(.altPreset, selected: [first.uri, second.uri])
    #expect(result.changes.count == 1)
    let edit = try #require(result.changes.first)
    #expect(edit.original?.uri == second.uri)
    let data = try #require(edit.data)
    let fields = try #require(JSONSerialization.jsonObject(with: data) as? [String: Any])
    #expect(fields["alt"] as? String == "Contact sheets #2")
    #expect(fields["aspectRatio"] as? [String: Int] == ["width": 36, "height": 24])
}

@Test func galleryRuleRejectsConflictingDescriptionAcrossPhotos() throws {
    let gallery = try parityRecord("social.grain.gallery", "g", ["title": "Gallery"])
    let first = try parityRecord("social.grain.photo", "a", ["alt": "First"])
    let second = try parityRecord("social.grain.photo", "b", ["alt": "Second"])
    let context = NativeGalleryBatchContext(gallery: gallery, photos: [first, second], records: [])
    let rule = GalleryBatchRule(
        name: "Description",
        actions: [
            .init(op: "setGalleryDescription", value: .string("{{photo.alt}}"))
        ])
    #expect(throws: NativeAccountRecordError.self) {
        try context.preview(rule, selected: [first.uri, second.uri])
    }
}

@Test func printPlanKeepsDodgesInsideTheirBaseAndBurnsInSequence() throws {
    let photo = try ATURI("at://did:plc:parity/social.grain.photo/picture")
    let ellipse = PrintSelection(kind: .ellipse, points: [.init(x: 200, y: 300), .init(x: 7_000, y: 6_000)])
    var plan = PrintPlan(
        name: "Contact print",
        exposures: [
            .init(id: "base", action: .base, durationMs: 10_000),
            .init(
                id: "dodge", action: .dodge, durationMs: 2_000, baseId: "base", startOffsetMs: 3_000,
                selections: [ellipse]),
            .init(id: "burn", action: .burn, durationMs: 4_000, selections: [ellipse]),
        ], createdAt: ATProtoDate(Date()), referencePhoto: photo)
    let timeline = try NativePrintPlan.timeline(plan)
    #expect(timeline.map(\.start) == [0, 3_000, 10_000])
    #expect(timeline.map(\.end) == [10_000, 5_000, 14_000])
    let stages = try NativePrintPlan.timerStages(plan)
    #expect(stages.map(\.milliseconds) == [10_000, 4_000])
    #expect(stages.first?.cues.map(\.milliseconds) == [3_000, 5_000])
    plan.exposures[1].startOffsetMs = 9_000
    #expect(throws: NativeAccountRecordError.self) { try NativePrintPlan.timeline(plan) }
}

@Test func scanHandoffMatchesItsLinkedRunAndIgnoresOlderSessions() throws {
    let roll = "at://did:plc:parity/app.graycard.instance.filmRoll/roll"
    let stage = try parityRecord(
        "app.graycard.workflow.stage", "scan",
        [
            "stage": ["$type": "app.graycard.workflow.stage#digitizeStage", "status": "ready"]
        ])
    let run = try parityRecord(
        "app.graycard.workflow.run", "run",
        [
            "plannedAt": "2026-01-02T00:00:00Z", "status": "ready", "topology": "graph",
            "subjects": [["kind": "film-roll-latent", "ref": roll]],
            "stages": [["stage": stage.uri, "position": 0]],
        ])
    let progress = NativeWorkflowProgress(run: run, records: [stage])
    let collection = "app.graycard.process.digitizeSession"
    let scan = try parityRecord(
        collection, "new", ["finishedAt": "2026-01-03T00:00:00Z", "filmRolls": [roll]])
    let old = try parityRecord(
        collection, "old", ["finishedAt": "2026-01-01T00:00:00Z", "filmRolls": [roll]])
    #expect(WorkflowHandoff(scan, collection: collection)?.nextStage(in: progress)?.uri == stage.uri)
    #expect(WorkflowHandoff(old, collection: collection)?.nextStage(in: progress) == nil)
}

@Test func hostedAnalysisUsesTheSelectedProviderAndWritesKnownRelationships() async throws {
    let sample = #"""
        {"altText":"A tree at the edge of a field.","objects":[
        {"key":"tree","type":"tree","box":{"x":0.1,"y":0.2,"w":0.5,"h":0.7}},
        {"key":"field","type":"field"}],
        "relations":[{"from":"tree","to":"field","type":"beside"},{"from":"missing","to":"tree","type":"above"}]}
        """#
    let claude = try JSONSerialization.data(withJSONObject: ["content": [["type": "text", "text": sample]]])
    let gemini = try JSONSerialization.data(withJSONObject: [
        "candidates": [
            ["content": ["parts": [["text": sample]]]]
        ]
    ])
    let image = Data([1, 2, 3])
    for (provider, response, host) in [
        (GalleryAnalysisProvider.claude, claude, "api.anthropic.com"),
        (.gemini, gemini, "generativelanguage.googleapis.com"),
    ] {
        let request = try provider.request(image: image, key: "fixture-key", model: "fixture-model")
        #expect(request.url?.host == host)
        let result = try provider.parse(response)
        let photo = try parityRecord("social.grain.photo", "analysis", [:])
        let edits = try await NativeSceneAnalysis.edits(
            photo: photo, analysis: result, existing: [],
            repo: "did:plc:parity", groundings: ["tree": "Q10884"])
        #expect(edits.filter { $0.collection == NativeSceneAnalysis.edge }.count == 1)
        let region = try #require(edits.first(where: { $0.collection == NativeSceneAnalysis.region })?.data)
        let object = try #require(JSONSerialization.jsonObject(with: region) as? [String: Any])
        #expect((object["bbox"] as? [String: Int])?["x"] == 100_000)
        let graph = edits.filter { $0.collection == NativeSceneAnalysis.graph }
        #expect(graph.count == 1)
    }
}

@Test func galleryIndexKeepsPublishedOrderAndSkipsBrokenOrDuplicateLinks() throws {
    let collection = "social.grain.photo"
    let first = try parityRecord(collection, "first", ["alt": "First photo"])
    let second = try parityRecord(collection, "second", [:])
    let gallery = "at://did:plc:parity/social.grain.gallery/gallery"
    let members = NativeGalleryIndex.links
    let links = try [
        parityRecord(members, "later", ["gallery": gallery, "item": second.uri, "position": 3]),
        parityRecord(members, "first", ["gallery": gallery, "item": first.uri, "position": 1]),
        parityRecord(members, "copy", ["gallery": gallery, "item": first.uri, "position": 2]),
        parityRecord(members, "missing", ["gallery": gallery, "item": collection, "position": 0]),
    ]
    let index = NativeGalleryIndex(photos: [second, first], links: links)
    #expect(index.photosByGallery[gallery]?.map(\.uri) == [first.uri, second.uri])
    #expect(first.photoAccessibilityLabel == "First photo")
    #expect(second.photoAccessibilityLabel == "Photo")
}

private func parityRecord(_ collection: String, _ key: String, _ fields: [String: Any]) throws
    -> NativeAccountRecord
{
    .init(
        uri: "at://did:plc:parity/\(collection)/\(key)", cid: "test-\(key)",
        data: try JSONSerialization.data(withJSONObject: fields), pending: false)
}
