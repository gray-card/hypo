import Foundation
import Testing

@testable import LibraryFeature

@Test func workflowStageWaitsForBothPredecessorsAndKeepsLinkedSession() throws {
    let first = try workflowStage("capture", status: "ready")
    let second = try workflowStage("develop", status: "ready", optional: true)
    let merged = try workflowStage("digitize", status: "planned")
    let raw = try workflowRun([first, second, merged], edges: [(first, merged), (second, merged)])
    let progress = NativeWorkflowProgress(run: raw, records: [first, second, merged])
    #expect(!progress.canAct(on: merged))
    let now = Date(timeIntervalSince1970: 1_800_000_000)
    #expect(throws: NativeAccountRecordError.self) {
        try progress.advance(stage: first, action: .skip, session: nil, now: now)
    }

    let shoot = "at://did:plc:workflow/app.graycard.session.capture/first"
    let firstChanges = try progress.advance(stage: first, action: .complete, session: shoot, now: now)
    #expect(firstChanges.map(\.record.uri) == [first.uri, raw.uri])
    let finished = applying(firstChanges[0])
    #expect(finished.childField("stage", key: "shoot") == shoot)
    #expect(finished.childField("stage", key: "notes") == "Keep this note")

    let next = NativeWorkflowProgress(run: applying(firstChanges[1]), records: [finished, second, merged])
    let secondChanges = try next.advance(stage: second, action: .skip, session: nil, now: now)
    #expect(secondChanges.map(\.record.uri) == [second.uri, merged.uri, raw.uri])
    #expect(applying(secondChanges[0]).childField("stage", key: "status") == "skipped")
    let ready = applying(secondChanges[1])
    #expect(ready.childField("stage", key: "status") == "ready")

    let final = NativeWorkflowProgress(
        run: applying(secondChanges[2]), records: [finished, applying(secondChanges[0]), ready])
    let finalChanges = try final.advance(stage: ready, action: .complete, session: nil, now: now)
    #expect(applying(finalChanges[1]).field("status") == "completed")
    #expect(!applying(finalChanges[1]).field("completedAt").isEmpty)
}

@Test func workflowUsesExplicitEmptyGraphAndWaitsForMissingStageRecords() throws {
    let first = try workflowStage("capture", status: "ready")
    let second = try workflowStage("develop", status: "planned")
    let graph = try workflowRun([first, second])
    #expect(NativeWorkflowProgress(run: graph, records: [first, second]).canAct(on: second))
    #expect(!NativeWorkflowProgress(run: graph, records: [second]).canAct(on: second))
    let linear = try workflowRun([first, second], topology: "legacy-linear")
    #expect(!NativeWorkflowProgress(run: linear, records: [first, second]).canAct(on: second))
}

private func workflowStage(_ kind: String, status: String, optional: Bool = false) throws
    -> NativeAccountRecord
{
    let collection = "app.graycard.workflow.stage"
    let data = try JSONSerialization.data(withJSONObject: [
        "$type": collection,
        "stage": [
            "$type": "\(collection)#\(kind)Stage", "status": status, "optional": optional,
            "notes": "Keep this note",
        ],
    ])
    return .init(
        uri: "at://did:plc:workflow/\(collection)/\(kind)", cid: "cid-\(kind)", data: data, pending: false)
}

private func workflowRun(
    _ stages: [NativeAccountRecord], edges: [(NativeAccountRecord, NativeAccountRecord)] = [],
    topology: String = "graph"
) throws -> NativeAccountRecord {
    let data = try JSONSerialization.data(withJSONObject: [
        "topology": topology,
        "status": "ready",
        "stages": stages.enumerated().map { ["position": $0, "stage": $1.uri] },
        "branches": edges.map { ["fromStage": $0.uri, "toStage": $1.uri] },
    ])
    return .init(
        uri: "at://did:plc:workflow/app.graycard.workflow.run/run", cid: "cid-run", data: data, pending: false
    )
}

private func applying(_ change: (record: NativeAccountRecord, data: Data)) -> NativeAccountRecord {
    .init(uri: change.record.uri, cid: change.record.cid, data: change.data, pending: false)
}
