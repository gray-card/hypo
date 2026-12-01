import Foundation
import HypoLexicon

enum WorkflowStageAction: String {
    case complete, skip

    var status: String { self == .complete ? "completed" : "skipped" }
    var dateField: String { self == .complete ? "completedAt" : "skippedAt" }
}

struct NativeWorkflowProgress {
    let run: NativeAccountRecord
    let stages: [NativeAccountRecord]
    private let incoming: [String: [String]]
    private let statuses: [String: String]
    let isFullyLoaded: Bool

    init(run: NativeAccountRecord, records: [NativeAccountRecord]) {
        self.run = run
        let links = run.objects("stages").sorted {
            ($0["position"] as? Int ?? 0) < ($1["position"] as? Int ?? 0)
        }
        var seen: Set<String> = []
        let uris = links.compactMap { $0["stage"] as? String }.filter { seen.insert($0).inserted }
        let recordsByURI = Dictionary(records.map { ($0.uri, $0) }, uniquingKeysWith: { first, _ in first })
        stages = uris.compactMap { recordsByURI[$0] }
        isFullyLoaded = stages.count == links.count
        statuses = Dictionary(uniqueKeysWithValues: stages.map { ($0.uri, Self.state($0)) })

        var incoming: [String: [String]] = [:]
        let branches = run.objects("branches")
        for branch in branches {
            guard let from = branch["fromStage"] as? String, let to = branch["toStage"] as? String else {
                continue
            }
            incoming[to, default: []].append(from)
        }
        let hasExplicitGraph =
            run.field("topology") == "graph"
            || branches.contains { branch in
                ["templateConnectionId", "fromPort", "toPort"].contains { branch[$0] != nil }
            }
        if !hasExplicitGraph {
            for (from, to) in zip(uris, uris.dropFirst()) where incoming[to] == nil { incoming[to] = [from] }
        }
        self.incoming = incoming
    }

    static func state(_ stage: NativeAccountRecord) -> String {
        let state = stage.childField("stage", key: "status")
        return state.isEmpty ? "planned" : state
    }

    static func optional(_ stage: NativeAccountRecord) -> Bool {
        stage.childBoolean("stage", key: "optional")
    }

    var completedCount: Int { statuses.values.filter(Self.isFinished).count }

    func canAct(on stage: NativeAccountRecord) -> Bool {
        isFullyLoaded && !["completed", "cancelled", "failed"].contains(run.field("status"))
            && isActionable(stage, statuses: statuses)
    }

    func advance(
        stage: NativeAccountRecord, action: WorkflowStageAction, session: String?, now: Date
    ) throws -> [(record: NativeAccountRecord, data: Data)] {
        guard canAct(on: stage), action == .complete || Self.optional(stage) else {
            throw NativeAccountRecordError.validation(
                "Finish this stage’s prerequisites first. Only optional stages can be skipped.")
        }
        let timestamp = ATProtoDate(now).rawValue
        var statuses = statuses
        statuses[stage.uri] = action.status
        var changes = [
            (
                stage,
                try stageData(
                    stage, status: action.status, timestamp: timestamp, dateField: action.dateField,
                    session: session)
            )
        ]
        for candidate in stages
        where Self.state(candidate) == "planned" && isActionable(candidate, statuses: statuses) {
            changes.append((candidate, try stageData(candidate, status: "ready", timestamp: timestamp)))
        }
        var runValue = try run.jsonObject()
        let complete = statuses.values.allSatisfy(Self.isFinished)
        runValue["status"] = complete ? "completed" : "in-progress"
        if runValue["startedAt"] == nil { runValue["startedAt"] = timestamp }
        if complete { runValue["completedAt"] = timestamp }
        runValue["updatedAt"] = timestamp
        changes.append((run, try JSONSerialization.data(withJSONObject: runValue)))
        return changes
    }

    private func isActionable(_ stage: NativeAccountRecord, statuses: [String: String]) -> Bool {
        guard let status = statuses[stage.uri],
            ["planned", "ready", "in-progress", "blocked"].contains(status)
        else {
            return false
        }
        return incoming[stage.uri, default: []].allSatisfy { statuses[$0].map(Self.isFinished) == true }
    }

    private static func isFinished(_ status: String) -> Bool { status == "completed" || status == "skipped" }

    private func stageData(
        _ stage: NativeAccountRecord, status: String, timestamp: String, dateField: String? = nil,
        session: String? = nil
    ) throws -> Data {
        var record = try stage.jsonObject()
        guard var payload = record["stage"] as? [String: Any] else {
            throw NativeAccountRecordError.validation("This stage is missing its workflow details.")
        }
        payload["status"] = status
        payload["updatedAt"] = timestamp
        if let dateField { payload[dateField] = timestamp }
        if let session, let reference = Self.sessionReference(for: stage) { payload[reference.key] = session }
        record["stage"] = payload
        return try JSONSerialization.data(withJSONObject: record)
    }

    static func sessionReference(for stage: NativeAccountRecord) -> WorkspaceReferenceField? {
        switch stage.childField("stage", key: "$type").split(separator: "#").last {
        case "captureStage": .init(key: "shoot", label: "Shoot", collection: "app.graycard.session.capture")
        case "developStage":
            .init(
                key: "session", label: "Development session",
                collection: "app.graycard.process.developSession")
        case "digitizeStage":
            .init(key: "session", label: "Scan session", collection: "app.graycard.process.digitizeSession")
        case "digitalStage":
            .init(key: "session", label: "Render session", collection: "app.graycard.process.renderSession")
        case "printStage":
            .init(key: "session", label: "Print session", collection: "app.graycard.process.printSession")
        default: nil
        }
    }
}

extension NativeAccountRecord {
    fileprivate func jsonObject() throws -> [String: Any] {
        guard let value = try JSONSerialization.jsonObject(with: data) as? [String: Any] else {
            throw NativeAccountRecordError.validation("This workflow record could not be read.")
        }
        return value
    }

    fileprivate func childBoolean(_ parent: String, key: String) -> Bool {
        ((try? jsonObject()[parent]) as? [String: Any])?[key] as? Bool ?? false
    }
}
