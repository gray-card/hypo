import Foundation
import HypoLexicon

/// A separate local library. Its identifiers are never handed to the account outbox.
public actor DeviceRollStore: ActiveRollProviding, ExposureWriting, FrameDetailStoring,
    FilmRollLifecycleWriting
{
    private struct Archive: Codable {
        var rolls: [ActiveRoll] = []
        var records: [StoredExposure] = []
    }

    private struct StoredExposure: Codable {
        let uri: ATURI
        var data: Data
    }

    private let fileURL: URL?
    private var archive: Archive?

    public init(fileURL: URL?) { self.fileURL = fileURL }

    public func activeRolls() throws -> [ActiveRoll] {
        try load().rolls
    }

    public func addRoll(label: String, stock: String, iso: Int?, capacity: Int?) throws -> ActiveRoll {
        let name = label.trimmingCharacters(in: .whitespacesAndNewlines)
        let stock = stock.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !name.isEmpty, !stock.isEmpty, name.utf8.count <= 128, stock.utf8.count <= 128,
            iso.map({ (1...204_800).contains($0) }) ?? true,
            capacity.map({ (1...999).contains($0) }) ?? true
        else { throw LoggerError.write("Enter a roll name, film stock, and valid optional numbers.") }
        let roll = ActiveRoll(
            uri: try Self.localURI(collection: GraycardNSID.filmRoll),
            label: name,
            stockName: stock,
            exposureIndex: iso,
            exposuresTotal: capacity,
            milestones: FilmRollMilestones(loadedAt: ATProtoDate(Date()))
        )
        var replacement = try load()
        replacement.rolls.insert(roll, at: 0)
        try save(replacement)
        return roll
    }

    public func createExposure(record: Data) throws { try createExposures(records: [record]) }

    public func createExposures(records: [Data]) throws {
        var replacement = try load()
        for data in records {
            let uri = try Self.localURI(collection: GraycardNSID.exposure)
            let exposure = try Self.decode(data, uri: uri)
            guard let rollIndex = replacement.rolls.firstIndex(where: { $0.uri == exposure.draft.roll })
            else { throw LoggerError.write("Choose a roll saved on this iPhone.") }
            replacement.rolls[rollIndex].exposuresUsed = max(
                replacement.rolls[rollIndex].exposuresUsed, exposure.draft.frameNumber
            )
            replacement.records.append(StoredExposure(uri: uri, data: data))
        }
        if !records.isEmpty { try save(replacement) }
    }

    public func exposures(roll: ATURI) throws -> [ExposureDetail] {
        try load().records.compactMap { entry in
            let exposure = try Self.decode(entry.data, uri: entry.uri)
            return exposure.draft.roll == roll ? exposure : nil
        }
    }

    public func exposures(roll: ATURI, frameNumber: Int) throws -> [ExposureDetail] {
        try exposures(roll: roll).filter { $0.draft.frameNumber == frameNumber }
    }

    public func frames(roll: ATURI) throws -> [FrameSummary] {
        let groups = Dictionary(grouping: try exposures(roll: roll)) { $0.draft.frameNumber }
        return groups.map { frame, exposures in
            let latest = exposures.max {
                ($0.takenAt ?? $0.createdAt).date < ($1.takenAt ?? $1.createdAt).date
            }
            return FrameSummary(
                frameNumber: frame,
                exposureCount: exposures.count,
                latestTakenAt: latest.map { $0.takenAt ?? $0.createdAt },
                aperture: latest?.draft.aperture,
                shutterSpeed: latest?.draft.shutterSpeed
            )
        }.sorted { $0.frameNumber < $1.frameNumber }
    }

    public func updateExposure(uri: ATURI, record: Data) throws {
        var replacement = try load()
        let exposure = try Self.decode(record, uri: uri)
        guard let index = replacement.records.firstIndex(where: { $0.uri == uri }),
            let rollIndex = replacement.rolls.firstIndex(where: { $0.uri == exposure.draft.roll })
        else { throw LoggerError.write("This frame or roll is unavailable on this iPhone.") }
        let original = try Self.decode(replacement.records[index].data, uri: uri)
        guard original.draft.roll == exposure.draft.roll else {
            throw LoggerError.write("Choose a frame on the original roll.")
        }
        replacement.records[index].data = try ExposureDetail.mergeEdits(
            record, into: replacement.records[index].data)
        replacement.rolls[rollIndex].exposuresUsed = max(
            replacement.rolls[rollIndex].exposuresUsed, exposure.draft.frameNumber
        )
        try save(replacement)
    }

    public func updateFilmRollLifecycle(_ update: FilmRollLifecycleUpdate) throws {
        let errors = ConsumableLifecycleValidator.validate(update.milestones)
        guard errors.isEmpty else { throw LoggerError.lifecycle(errors) }
        var replacement = try load()
        guard let index = replacement.rolls.firstIndex(where: { $0.uri == update.roll }) else {
            throw LoggerError.write("This roll is unavailable on this iPhone.")
        }
        replacement.rolls[index].milestones = update.milestones
        replacement.rolls[index].developmentLocation = update.developmentLocation
        try save(replacement)
    }

    private func load() throws -> Archive {
        if let archive { return archive }
        guard let fileURL else { throw LoggerError.read("Device storage is unavailable.") }
        let loaded: Archive
        do {
            loaded = try JSONDecoder().decode(Archive.self, from: Data(contentsOf: fileURL))
        } catch let error as CocoaError where error.code == .fileReadNoSuchFile {
            loaded = Archive()
        }
        archive = loaded
        return loaded
    }

    private func save(_ replacement: Archive) throws {
        guard let fileURL else { throw LoggerError.write("Device storage is unavailable.") }
        try FileManager.default.createDirectory(
            at: fileURL.deletingLastPathComponent(), withIntermediateDirectories: true)
        try JSONEncoder().encode(replacement).write(to: fileURL, options: .atomic)
        archive = replacement
    }

    private static func localURI(collection: NSID) throws -> ATURI {
        try ATURI("at://did:example:hypo-device/\(collection.rawValue)/\(UUID().uuidString.lowercased())")
    }

    private static func decode(_ data: Data, uri: ATURI) throws -> ExposureDetail {
        guard let record = try ExposureDetail(record: data, uri: uri) else {
            throw LoggerError.read("The saved record has no frame or roll.")
        }
        return record
    }
}
