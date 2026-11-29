import Foundation
import HypoLexicon
import PersistenceKit
import SwiftUI

let stageCollection = "app.graycard.workflow.stage"

extension NativeAccountRecords {
    func workflowProgress(repo: String, run: NativeAccountRecord) async throws -> NativeWorkflowProgress {
        async let runs = cached(repo: repo, collection: WorkspaceCollection.workflowRun.rawValue)
        async let stages = cached(repo: repo, collection: stageCollection)
        let current = try await runs.first { $0.uri == run.uri } ?? run
        return try await NativeWorkflowProgress(run: current, records: stages)
    }

    func advanceWorkflow(
        repo: String, run: NativeAccountRecord, stageURI: String, action: WorkflowStageAction,
        session: String?, completedAt: Date = Date()
    ) async throws {
        let progress = try await workflowProgress(repo: repo, run: run)
        guard let stage = progress.stages.first(where: { $0.uri == stageURI }) else {
            throw NativeAccountRecordError.validation(
                "This stage is unavailable. Refresh the workflow and try again.")
        }
        if let session {
            let uri = try ATURI(session)
            guard let reference = NativeWorkflowProgress.sessionReference(for: stage),
                uri.authority == repo, uri.collection?.rawValue == reference.collection, uri.recordKey != nil
            else {
                throw NativeAccountRecordError.validation(
                    "Choose a session from your account for this stage.")
            }
        }
        let changes = try progress.advance(stage: stage, action: action, session: session, now: completedAt)
        let writes = try changes.map { change in
            let uri = try ATURI(change.record.uri)
            guard uri.authority == repo, let collection = uri.collection, let key = uri.recordKey,
                let cid = change.record.cid, !change.record.pending
            else { throw NativeAccountRecordError.pendingEdit }
            let issues = try GeneratedLexiconValidator.validate(change.data, as: collection)
            if let issue = issues.first { throw NativeAccountRecordError.validation(issue.message) }
            return (
                collection: collection.rawValue, rkey: key, uri: uri.rawValue, record: change.data, cid: cid
            )
        }
        do {
            try await engine.enqueueCheckedPuts(repo: repo, records: writes)
        } catch PersistenceError.staleCachedRecord {
            throw NativeAccountRecordError.pendingEdit
        }
    }
}

extension NativeAccountRecords {
    func startWorkflow(repo: String, template: NativeAccountRecord, subjects: [String] = []) async throws {
        let plan = try await planWorkflow(repo: repo, template: template, subjects: subjects)
        try await saveBatch(repo: repo, changes: plan.changes)
    }

    func startGalleryWorkflows(repo: String, template: NativeAccountRecord, photos: [String]) async throws
        -> Int
    {
        let linksCollection = "app.graycard.photo.workflow"
        try await updateCache(repo: repo, collection: linksCollection)
        let existing = try await cached(repo: repo, collection: linksCollection)
        let linked = Set(existing.map { $0.field("photo") })
        var changes: [NativeRecordChange] = []
        var count = 0
        for photo in photos where !linked.contains(photo) {
            let plan = try await planWorkflow(repo: repo, template: template, subjects: [photo])
            changes += plan.changes
            let data = try JSONSerialization.data(withJSONObject: [
                "$type": linksCollection, "photo": photo, "run": plan.uri,
                "createdAt": ATProtoDate(Date()).rawValue,
            ])
            changes.append(.init(collection: linksCollection, data: data))
            count += 1
        }
        try await saveBatch(repo: repo, changes: changes)
        return count
    }

    private func planWorkflow(repo: String, template: NativeAccountRecord, subjects: [String]) async throws
        -> (uri: String, changes: [NativeRecordChange])
    {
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
                let key = await NativeRecordKey.shared.next()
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
        if !subjects.isEmpty {
            run["subjects"] = try subjects.map { subject in
                let uri = try ATURI(subject)
                guard uri.authority == repo, uri.recordKey != nil,
                    let kind = WorkflowHandoff.subjectKind(uri.collection?.rawValue)
                else {
                    throw NativeAccountRecordError.validation(
                        "Choose a photo, shoot, or roll from your account.")
                }
                return ["kind": kind, "ref": subject]
            }
        }
        run["templateRevision"] = template.cid
        let runData = try JSONSerialization.data(withJSONObject: run)
        let collection = WorkspaceCollection.workflowRun.rawValue
        let key = await NativeRecordKey.shared.next()
        let changes =
            stages.map { NativeRecordChange(collection: stageCollection, data: $0.data, key: $0.key) }
            + [.init(collection: collection, data: runData, key: key)]
        return ("at://\(repo)/\(collection)/\(key)", changes)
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
    @State private var progress: NativeWorkflowProgress?

    var body: some View {
        Section("Stages") {
            if let progress {
                let status = progress.run.field("status")
                if !status.isEmpty { LabeledContent("Status", value: workflowStatusLabel(status)) }
                if !progress.isFullyLoaded {
                    Text("Some stages are still loading.").foregroundStyle(.secondary)
                } else {
                    LabeledContent(
                        "Finished", value: "\(progress.completedCount) of \(progress.stages.count)")
                }
                ForEach(Array(progress.stages.enumerated()), id: \.element.uri) { index, stage in
                    NavigationLink {
                        NativeWorkflowStageDetail(run: run, initial: stage, repo: repo, store: store) {
                            await load()
                        }
                    } label: {
                        LabeledContent(stage.title, value: stageStatusLabel(stage))
                    }
                    .accessibilityIdentifier("workflow.stage.\(index)")
                }
            } else {
                ProgressView("Loading workflow stages")
            }
        }
        .task(id: run.uri) {
            await load()
            try? await store.updateCache(repo: repo, collection: stageCollection)
            await load()
        }
    }

    private func load() async {
        progress = try? await store.workflowProgress(repo: repo, run: run)
    }
}

private struct NativeWorkflowStageDetail: View {
    let run: NativeAccountRecord
    let initial: NativeAccountRecord
    let repo: String
    let store: NativeAccountRecords
    let didChange: () async -> Void
    @State private var progress: NativeWorkflowProgress?
    @State private var session: [String] = []
    @State private var error: String?
    @State private var isSaving = false

    private var stage: NativeAccountRecord { progress?.stages.first { $0.uri == initial.uri } ?? initial }

    var body: some View {
        Form {
            Section {
                LabeledContent("Status") {
                    Text(stageStatusLabel(stage)).accessibilityIdentifier("workflow.stage-status")
                }
                let notes = stage.childField("stage", key: "notes")
                if !notes.isEmpty { Text(notes) }
                if let reference = NativeWorkflowProgress.sessionReference(for: stage) {
                    let linked = stage.childField("stage", key: reference.key)
                    if !linked.isEmpty { LabeledContent(reference.label, value: "Linked") }
                }
            }
            if progress?.canAct(on: stage) == true {
                Section {
                    if let reference = NativeWorkflowProgress.sessionReference(for: stage) {
                        NavigationLink {
                            NativeReferencePicker(
                                field: reference, repo: repo, store: store, values: $session)
                        } label: {
                            LabeledContent(
                                "Link \(reference.label.lowercased())",
                                value: session.isEmpty ? "Optional" : "Selected")
                        }
                    }
                    Button("Complete stage") { Task { await advance(.complete) } }
                    if NativeWorkflowProgress.optional(stage) {
                        Button("Skip optional stage") { Task { await advance(.skip) } }
                    }
                }
                .disabled(isSaving)
            } else if NativeWorkflowProgress.state(stage) == "planned" {
                Section { Text("Finish the preceding stages to continue.").foregroundStyle(.secondary) }
            }
            if let error { Section { Text(error).foregroundStyle(.red) } }
        }
        .navigationTitle(stage.title)
        .task { await refresh() }
    }

    private func refresh() async {
        progress = try? await store.workflowProgress(repo: repo, run: run)
    }

    private func advance(_ action: WorkflowStageAction) async {
        guard !isSaving else { return }
        isSaving = true
        error = nil
        defer { isSaving = false }
        do {
            try await store.advanceWorkflow(
                repo: repo, run: run, stageURI: stage.uri, action: action,
                session: action == .complete ? session.first : nil)
            await refresh()
            await didChange()
        } catch {
            self.error = error.localizedDescription
            await refresh()
        }
    }
}

private func stageStatusLabel(_ stage: NativeAccountRecord) -> String {
    workflowStatusLabel(NativeWorkflowProgress.state(stage))
}

private func workflowStatusLabel(_ status: String) -> String {
    status.replacingOccurrences(of: "-", with: " ").capitalized
}
