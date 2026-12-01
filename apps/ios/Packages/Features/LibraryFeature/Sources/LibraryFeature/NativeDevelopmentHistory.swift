import Foundation
import HypoLexicon
import TimerFeature

private typealias DevelopmentSession = AppGraycardProcessDevelopSessionMain
private let developerRoles: Set<String> = ["film-developer", "first-developer", "color-developer"]

extension NativeAccountRecords {
    public func developmentSequences(repo: String) async throws -> [DevelopmentRecipeSelection] {
        let collection = InventoryKind.developmentPlans.collection
        try? await updateCache(repo: repo, collection: collection)
        try Task.checkCancellation()
        return try await cached(repo: repo, collection: collection).compactMap { record in
            guard let uri = try? ATURI(record.uri),
                let sequence = try? JSONDecoder().decode(
                    AppGraycardProcessDevelopmentPlanMain.self, from: record.data)
            else { return nil }
            return try? DevelopmentRecipeSelection(sequence: sequence, uri: uri)
        }
    }

    /// Changes the log, roll milestones, and chemistry usage in a single queued repo write.
    func saveDevelopment(repo: String, existing: NativeAccountRecord?, data: Data?) async throws
        -> NativeAccountRecord?
    {
        let collection = InventoryKind.developmentSessions.collection
        let prior = try existing.map { try JSONDecoder().decode(DevelopmentSession.self, from: $0.data) }
        let updated = try data.map { try JSONDecoder().decode(DevelopmentSession.self, from: $0) }
        if let updated { try updated.validateLog() }
        let key = existing == nil ? await NativeRecordKey.shared.next() : nil
        var changes = [NativeRecordChange(collection: collection, original: existing, data: data, key: key)]
        let rollURIs = Set(prior?.rollURIs ?? []).union(updated?.rollURIs ?? [])
        let chemistryURIs = (prior?.chemistryURIs ?? []).union(updated?.chemistryURIs ?? [])

        if !rollURIs.isEmpty || !chemistryURIs.isEmpty {
            let snapshot = try await persistence.snapshot()
            let otherSessions: [DevelopmentSession] = try cached(
                repo: repo, collection: collection, in: snapshot
            )
            .compactMap { record in
                guard record.uri != existing?.uri else { return nil }
                let relatedRoll = !rollURIs.isDisjoint(with: record.references("filmRolls"))
                let relatedChemistry = record.objects("steps").contains { step in
                    !chemistryURIs.isDisjoint(with: step["chemistries"] as? [String] ?? [])
                }
                guard relatedRoll || relatedChemistry else { return nil }
                return try JSONDecoder().decode(DevelopmentSession.self, from: record.data)
            }
            let before = otherSessions + [prior].compactMap { $0 }
            let after = otherSessions + [updated].compactMap { $0 }
            let now = ATProtoDate(Date()).rawValue
            let rollCollection = InventoryKind.roll.collection
            let rolls = cached(repo: repo, collection: rollCollection, in: snapshot)
            changes += try rollURIs.sorted().map { uri in
                guard let roll = rolls.first(where: { $0.uri == uri }) else {
                    throw NativeAccountRecordError.validation(
                        "Refresh the film rolls before saving this log.")
                }
                let previous = RollDevelopmentMilestones(
                    sessions: before.filter { $0.rollURIs.contains(uri) })
                let next = RollDevelopmentMilestones(sessions: after.filter { $0.rollURIs.contains(uri) })
                return .init(
                    collection: rollCollection, original: roll,
                    data: try next.applying(to: roll, previous: previous, now: now))
            }
            let chemistryCollection = "app.graycard.instance.chemistry"
            let chemistries = cached(repo: repo, collection: chemistryCollection, in: snapshot)
            changes += try chemistryURIs.sorted().map { uri in
                guard let chemistry = chemistries.first(where: { $0.uri == uri }) else {
                    throw NativeAccountRecordError.validation(
                        "Refresh the chemistry inventory before saving this log.")
                }
                return .init(
                    collection: chemistryCollection, original: chemistry,
                    data: try chemistryUsage(
                        chemistry, replacing: prior, with: updated, sessions: after, now: now))
            }
        }
        try await saveBatch(repo: repo, changes: changes)
        guard let data else { return nil }
        let uri = existing?.uri ?? key.map { "at://\(repo)/\(collection)/\($0)" }
        return uri.map { NativeAccountRecord(uri: $0, cid: existing?.cid, data: data, pending: true) }
    }

    private func chemistryUsage(
        _ chemistry: NativeAccountRecord, replacing prior: DevelopmentSession?,
        with updated: DevelopmentSession?,
        sessions: [DevelopmentSession], now: String
    ) throws -> Data {
        let uri = chemistry.uri
        let old = prior.flatMap { $0.chemistryURIs.contains(uri) ? $0 : nil }
        let new = updated.flatMap { $0.chemistryURIs.contains(uri) ? $0 : nil }
        var fields = try JSONDecoder().decode([String: JSONValue].self, from: chemistry.data)
        let oldCount = Set(old?.rollURIs ?? []).count
        let newCount = Set(new?.rollURIs ?? []).count
        let delta = (new == nil ? 0 : 1) - (old == nil ? 0 : 1)
        fields["rollsProcessed"] = .number(
            max(0, Double(chemistry.fields["rollsProcessed"] as? Int ?? 0) + Double(newCount - oldCount)))
        fields["sessionsUsed"] = .number(
            max(0, Double(chemistry.fields["sessionsUsed"] as? Int ?? 0) + Double(delta)))
        let last = try? ATProtoDate(chemistry.field("lastUsedAt")).date
        if last == nil || last == old?.finish.date {
            let latest = sessions.filter { $0.chemistryURIs.contains(uri) }.map(\.finish).max {
                $0.date < $1.date
            }
            fields["lastUsedAt"] = latest.map { .string($0.rawValue) }
        } else if let new, let last, new.finish.date > last {
            fields["lastUsedAt"] = .string(new.finish.rawValue)
        }
        fields["updatedAt"] = .string(now)
        return try JSONEncoder().encode(fields)
    }
}

private struct RollDevelopmentMilestones {
    let values: [String: JSONValue]
    let hasSessions: Bool

    init(sessions: [DevelopmentSession]) {
        let ordered = sessions.sorted { $0.finish.date < $1.finish.date }
        hasSessions = !ordered.isEmpty
        var fields: [String: JSONValue] = [:]
        fields["developmentStartedAt"] = ordered.compactMap(\.startedAt)
            .min { $0.date < $1.date }.map { .string($0.rawValue) }
        fields["developedAt"] = ordered.first.map { .string($0.finish.rawValue) }
        fields["developedWith"] = ordered.reversed().compactMap(\.developer).first.map { .string($0) }
        fields["lab"] = ordered.last?.lab.map { .string($0.rawValue) }
        fields["developmentLocation"] = ordered.last.map { .string($0.location) }
        values = fields
    }

    func applying(to roll: NativeAccountRecord, previous: Self, now: String) throws -> Data {
        var fields = try JSONDecoder().decode([String: JSONValue].self, from: roll.data)
        for key in Set(values.keys).union(previous.values.keys) {
            if let value = values[key] {
                fields[key] = value
            } else if fields[key] == previous.values[key] {
                fields[key] = nil
            }
        }
        let status = roll.field("status")
        if hasSessions, !["developed", "scanned", "archived"].contains(status) {
            fields["status"] = .string("developed")
        } else if !hasSessions, fields["developedAt"] == nil, ["developing", "developed"].contains(status) {
            fields["status"] = .string(fields["sentToLabAt"] == nil ? "exposed" : "at-lab")
        }
        fields["updatedAt"] = .string(now)
        let result = try JSONEncoder().encode(fields)
        let decoded = try JSONDecoder().decode(AppGraycardInstanceFilmRollMain.self, from: result)
        let issues = ConsumableLifecycleValidator.validate(
            FilmRollMilestones(
                loadedAt: decoded.loadedAt, partialAt: decoded.partialAt, exposedAt: decoded.exposedAt,
                unloadedAt: decoded.unloadedAt, sentToLabAt: decoded.sentToLabAt,
                developmentStartedAt: decoded.developmentStartedAt, developedAt: decoded.developedAt,
                receivedFromLabAt: decoded.receivedFromLabAt, scannedAt: decoded.scannedAt,
                archivedAt: decoded.archivedAt))
        guard issues.isEmpty else {
            throw NativeAccountRecordError.validation(
                "Check the development date against the linked roll’s history.")
        }
        return result
    }
}

private extension AppGraycardProcessDevelopSessionMain {
    var finish: ATProtoDate { finishedAt ?? createdAt }
    var rollURIs: [String] { (filmRolls ?? []).map(\.rawValue) }
    var chemistryURIs: Set<String> { Set((steps ?? []).flatMap { $0.chemistries ?? [] }.map(\.rawValue)) }
    var developer: String? {
        (steps ?? []).first { step in
            !developerRoles.isDisjoint(with: step.roles.map(\.rawValue)) && !(step.chemistries ?? []).isEmpty
        }?.chemistries?.first?.rawValue
    }
    var location: String {
        developmentLocation?.rawValue ?? (lab != nil || labService != nil ? "lab" : "home")
    }

    func validateLog() throws {
        if location == "lab", lab == nil,
            labService?.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty != false
        {
            throw NativeAccountRecordError.validation("Choose a lab or enter its name.")
        }
        var earliest = startedAt?.date
        for stage in steps ?? [] {
            if let start = stage.startedAt?.date {
                if start > finish.date || earliest.map({ start < $0 }) == true { throw chronologyError }
                earliest = start
            }
            if let end = stage.finishedAt?.date {
                if end > finish.date || earliest.map({ end < $0 }) == true { throw chronologyError }
                earliest = end
            }
        }
        if let start = startedAt, start.date > finish.date { throw chronologyError }
    }

    private var chronologyError: NativeAccountRecordError {
        .validation("Check the order of the development and stage dates.")
    }
}
