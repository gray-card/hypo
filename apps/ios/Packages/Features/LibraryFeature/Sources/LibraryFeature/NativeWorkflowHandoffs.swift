import Foundation
import HypoLexicon
import SyncKit

struct WorkflowHandoff {
    static let sources: Set<String> = [
        "app.graycard.instance.filmRoll", "app.graycard.session.capture",
        "app.graycard.process.developSession", "app.graycard.process.digitizeSession",
        "app.graycard.process.printSession", "app.graycard.process.renderSession",
    ]
    let kind: String
    let subjects: Set<String>
    let session: String?
    let date: Date

    init?(_ record: NativeAccountRecord, collection: String) {
        var session: String? = record.uri
        var subjects: Set<String> = [record.uri]
        let dateValue: String
        switch collection {
        case "app.graycard.instance.filmRoll":
            kind = "capture"
            session = nil
            dateValue = record.field("exposedAt")
        case "app.graycard.session.capture":
            kind = "capture"
            subjects.formUnion(record.references("rolls"))
            dateValue = record.field("endedAt")
        case "app.graycard.process.developSession":
            kind = "develop"
            subjects.formUnion(record.references("filmRolls"))
            dateValue = record.field("finishedAt")
        case "app.graycard.process.digitizeSession":
            kind = "digitize"
            subjects.formUnion(record.references("filmRolls") + record.references("photos"))
            dateValue = record.field("finishedAt")
        case "app.graycard.process.printSession":
            kind = "print"
            subjects.formUnion(["filmRoll", "sourcePhoto", "subject"].map { record.field($0) })
            dateValue = record.field("finishedAt")
        case "app.graycard.process.renderSession":
            kind = "digital"
            subjects.formUnion(
                (record.objects("sourceArtifacts") + record.objects("outputArtifacts"))
                    .compactMap { $0["ref"] as? String })
            dateValue = record.field("finishedAt")
        default: return nil
        }
        guard let date = try? ATProtoDate(dateValue).date else { return nil }
        subjects.remove("")
        self.subjects = subjects
        self.session = session
        self.date = date
    }

    static func subjectKind(_ collection: String?) -> String? {
        switch collection {
        case "app.graycard.instance.filmRoll": "film-roll-latent"
        case "app.graycard.session.capture": "scene"
        case "social.grain.photo": "digital-raster"
        default: nil
        }
    }

    func nextStage(in progress: NativeWorkflowProgress) -> NativeAccountRecord? {
        let run = progress.run
        let start = run.field("plannedAt").isEmpty ? run.createdAt : run.field("plannedAt")
        let refs = (run.objects("subjects") + run.objects("products")).compactMap { $0["ref"] as? String }
        guard !run.pending, !subjects.isDisjoint(with: refs), let planned = try? ATProtoDate(start).date,
            date >= planned
        else { return nil }
        let matching = progress.stages.filter {
            $0.childField("stage", key: "$type").hasSuffix("#\(kind)Stage")
        }
        for stage in matching {
            let existingSession = stage.childField("stage", key: kind == "capture" ? "shoot" : "session")
            if let session, session == existingSession { return nil }
            if NativeWorkflowProgress.state(stage) == "completed",
                let completed = try? ATProtoDate(stage.childField("stage", key: "completedAt")).date,
                completed >= date
            {
                return nil
            }
        }
        return matching.first { !$0.pending && progress.canAct(on: $0) }
    }
}

/// Replays completed capture and process records into workflows after they enter the sync cache.
public actor NativeWorkflowHandoffDriver {
    private let records: NativeAccountRecords
    private var account: String?
    private var observing: Task<Void, Never>?
    private var reconciling = false
    private var replayRequested = false

    public init(records: NativeAccountRecords) { self.records = records }

    public func start(repo: String?) {
        guard account != repo else { return }
        observing?.cancel()
        account = repo
        guard let repo else { return }
        let engine = records.engine
        observing = Task { [weak self] in
            let changes = await engine.changes()
            await self?.hydrateAndReplay(repo: repo)
            for await change in changes {
                guard !Task.isCancelled else { return }
                if case .succeeded(_, let uri) = change { await self?.accept(uri: uri, repo: repo) }
            }
        }
    }

    private func hydrateAndReplay(repo: String) async {
        await replay(repo: repo)
        let store = records
        let runCollection = WorkspaceCollection.workflowRun.rawValue
        try? await store.updateCache(repo: repo, collection: runCollection)
        guard !Task.isCancelled, let runs = try? await store.cached(repo: repo, collection: runCollection),
            runs.contains(where: Self.canAdvance)
        else { return }
        await withTaskGroup(of: Void.self) { group in
            for collection in WorkflowHandoff.sources.union([stageCollection]) {
                group.addTask { try? await store.updateCache(repo: repo, collection: collection) }
            }
        }
        await replay(repo: repo)
    }

    private func accept(uri: String, repo: String) async {
        guard let record = try? ATURI(uri), record.authority == repo,
            let collection = record.collection?.rawValue,
            WorkflowHandoff.sources.contains(collection) || collection == stageCollection
                || collection == WorkspaceCollection.workflowRun.rawValue
        else { return }
        await replay(repo: repo)
    }

    private func replay(repo: String) async {
        guard account == repo else { return }
        if reconciling { replayRequested = true; return }
        reconciling = true
        repeat {
            replayRequested = false
            await process(repo: repo)
        } while replayRequested && account == repo && !Task.isCancelled
        reconciling = false
        if replayRequested, let account, account != repo { await replay(repo: account) }
    }

    private func process(repo: String) async {
        guard let state = try? await records.persistence.snapshot() else { return }
        let runs = records.cached(repo: repo, collection: WorkspaceCollection.workflowRun.rawValue, in: state)
            .filter(Self.canAdvance)
        guard !runs.isEmpty else { return }
        let stages = records.cached(repo: repo, collection: stageCollection, in: state)
        let handoffs = WorkflowHandoff.sources.flatMap { collection in
            records.cached(repo: repo, collection: collection, in: state)
                .compactMap { WorkflowHandoff($0, collection: collection) }
        }.sorted { $0.date < $1.date }
        for run in runs {
            guard account == repo, !Task.isCancelled else { return }
            let progress = NativeWorkflowProgress(run: run, records: stages)
            for handoff in handoffs {
                guard let stage = handoff.nextStage(in: progress) else { continue }
                do {
                    try await records.advanceWorkflow(
                        repo: repo, run: run, stageURI: stage.uri, action: .complete,
                        session: handoff.session, completedAt: handoff.date)
                    break
                } catch { continue }
            }
        }
    }

    private static func canAdvance(_ run: NativeAccountRecord) -> Bool {
        !run.pending && !["completed", "failed", "cancelled"].contains(run.field("status"))
            && (!run.objects("subjects").isEmpty || !run.objects("products").isEmpty)
    }
}
