import Foundation
import HypoLexicon
import SwiftUI

private let stageCollection = "app.graycard.workflow.stage"

extension NativeAccountRecords {
    func startWorkflow(repo: String, template: NativeAccountRecord) async throws {
        let uri = try ATURI(template.uri)
        guard uri.authority == repo, uri.collection?.rawValue == WorkspaceCollection.workflowTemplate.rawValue
        else {
            throw NativeAccountRecordError.validation("Choose one of your workflow templates.")
        }
        let steps = template.objects("steps").filter { Self.requiredOccurrences($0) > 0 }
        let stepIDs = Set(steps.compactMap { $0["id"] as? String })
        let explicitConnections = template.hasField("connections")
        let connections =
            explicitConnections
            ? template.objects("connections")
            : zip(steps, steps.dropFirst()).map {
                ["fromStep": $0["id"] ?? "", "toStep": $1["id"] ?? "", "label": "Next stage"]
            }
        let incoming = Set(
            connections.compactMap { link -> String? in
                guard let source = link["fromStep"] as? String, stepIDs.contains(source) else { return nil }
                return link["toStep"] as? String
            })
        let now = ATProtoDate(Date()).rawValue
        var stages: [PlannedStage] = []
        for step in steps {
            guard let id = step["id"] as? String, let kind = step["kind"] as? String else { continue }
            let count = Self.requiredOccurrences(step)
            guard count <= 512 - stages.count else {
                throw NativeAccountRecordError.validation("This run has too many stages.")
            }
            for occurrence in 0..<count {
                let data = try Self.plannedStage(
                    step, kind: kind, id: id, occurrence: occurrence + 1, ready: !incoming.contains(id),
                    now: now)
                let key = UUID().uuidString.lowercased()
                stages.append(
                    .init(
                        key: key, uri: "at://\(repo)/\(stageCollection)/\(key)", step: id,
                        occurrence: occurrence + 1, data: data))
            }
        }
        guard !stages.isEmpty else {
            throw NativeAccountRecordError.validation("Add a required step before starting a run.")
        }
        let branches = Self.branches(stages: stages, connections: connections)
        guard branches.count <= 512 else {
            throw NativeAccountRecordError.validation("This run has too many connections.")
        }
        var run: [String: Any] = [
            "$type": WorkspaceCollection.workflowRun.rawValue, "medium": template.field("medium"),
            "template": template.uri,
            "templateName": template.title, "topology": "graph", "status": "ready", "plannedAt": now,
            "createdAt": now,
            "branches": branches,
            "stages": stages.enumerated().map { index, stage in
                [
                    "stage": stage.uri, "position": index, "templateStepId": stage.step,
                    "occurrence": stage.occurrence,
                ] as [String: Any]
            },
        ]
        run["templateRevision"] = template.cid
        let runData = try JSONSerialization.data(withJSONObject: run)
        var writes: [(collection: String, rkey: String?, record: Data)] = stages.map {
            (stageCollection, $0.key, $0.data)
        }
        writes.append((WorkspaceCollection.workflowRun.rawValue, UUID().uuidString.lowercased(), runData))
        for write in writes {
            let issues = try GeneratedLexiconValidator.validate(write.record, as: NSID(write.collection))
            if let issue = issues.first { throw NativeAccountRecordError.validation(issue.message) }
        }
        try await engine.enqueueCreates(repo: repo, records: writes)
    }

    private static func requiredOccurrences(_ step: [String: Any]) -> Int {
        let minimum = (step["cardinality"] as? [String: Any])?["min"] as? Int ?? 1
        return step["optional"] as? Bool == true ? 0 : max(0, minimum)
    }

    private static func plannedStage(
        _ step: [String: Any], kind: String, id: String, occurrence: Int, ready: Bool, now: String
    ) throws -> Data {
        let standard: [String: (String, String?)] = [
            "capture": ("scene", "film-roll-latent"), "develop": ("film-roll-latent", "film-negative"),
            "digitize": ("film-negative", "digital-raster"), "digital": ("digital-raw", "digital-raster"),
            "print": ("film-negative", "physical-print"), "edit": ("digital-raster", "digital-raster"),
            "output": ("digital-raster", nil),
        ]
        let variant = standard[kind] == nil ? "other" : kind
        let (input, output) = standard[kind] ?? ("other", "other")
        var payload = step["stageDefaults"] as? [String: Any] ?? [:]
        payload["$type"] = "\(stageCollection)#\(variant)Stage"
        if payload["input"] == nil { payload["input"] = ["kind": input] }
        if let output, payload["output"] == nil { payload["output"] = ["kind": output] }
        if variant == "other" { payload["kind"] = kind }
        payload["processDefaults"] = step["processDefaults"]
        payload["templateStepId"] = id
        payload["occurrence"] = occurrence
        payload["plannedAt"] = now
        payload["createdAt"] = now
        payload["status"] = ready ? "ready" : "planned"
        return try JSONSerialization.data(withJSONObject: ["$type": stageCollection, "stage": payload])
    }

    private static func branches(stages: [PlannedStage], connections: [[String: Any]]) -> [[String: Any]] {
        let groups = Dictionary(grouping: stages, by: \.step)
        return connections.flatMap { connection -> [[String: Any]] in
            guard let from = connection["fromStep"] as? String, let to = connection["toStep"] as? String,
                let sources = groups[from], let destinations = groups[to]
            else { return [] }
            return (0..<max(sources.count, destinations.count)).map { index in
                var link: [String: Any] = [
                    "fromStage": sources[index % sources.count].uri,
                    "toStage": destinations[index % destinations.count].uri,
                    "label": connection["label"] ?? connection["id"] ?? "Next stage",
                ]
                link["templateConnectionId"] = connection["id"]
                for key in ["fromPort", "toPort", "artifactKind"] { link[key] = connection[key] }
                return link
            }
        }
    }
}

private struct PlannedStage {
    let key: String
    let uri: String
    let step: String
    let occurrence: Int
    let data: Data
}

struct NativeWorkflowStages: View {
    let run: NativeAccountRecord
    let repo: String
    let store: NativeAccountRecords
    @State private var stages: [NativeAccountRecord] = []

    var body: some View {
        Section("Stages") {
            if stages.isEmpty { Text("No stages available").foregroundStyle(.secondary) }
            ForEach(stages) { stage in
                LabeledContent(stage.title, value: stage.childField("stage", key: "status"))
            }
        }
        .task(id: run.uri) {
            await load()
            try? await store.updateCache(repo: repo, collection: stageCollection)
            await load()
        }
    }

    private func load() async {
        guard let cached = try? await store.cached(repo: repo, collection: stageCollection) else { return }
        let index = Dictionary(uniqueKeysWithValues: cached.map { ($0.uri, $0) })
        let links = run.objects("stages").sorted {
            ($0["position"] as? Int ?? 0) < ($1["position"] as? Int ?? 0)
        }
        stages = links.compactMap { link in (link["stage"] as? String).flatMap { index[$0] } }
    }
}
