import Foundation
import HypoLexicon

struct ExposureImport: Identifiable, Sendable {
    struct Row: Sendable {
        let line: Int
        var draft: ExposureDraft
        let takenAt: ATProtoDate?
        var archiveFields: [String: JSONValue] = [:]
        var omittedFields: Set<String> = []
        var archiveLens: FramesGearDescription?
        var archiveFilters: [FramesGearDescription] = []

        func record(createdAt: ATProtoDate, includesLocation: Bool) throws -> Data {
            var projected = draft
            if !includesLocation { projected.location = nil }
            let base = try projected.record(createdAt: createdAt, takenAt: takenAt)
            guard !archiveFields.isEmpty || !omittedFields.isEmpty else { return base }
            var values = try JSONDecoder().decode([String: JSONValue].self, from: base)
            values.merge(archiveFields) { _, archived in archived }
            for field in omittedFields { values.removeValue(forKey: field) }
            return try JSONEncoder().encode(values)
        }
    }

    let id = UUID()
    let roll: ATURI
    let rollName: String
    let rows: [Row]
    let isFramesArchive: Bool
    let archiveName: String?
    let archiveCamera: FramesGearDescription?

    init(data: Data, roll: ActiveRoll) throws {
        guard data.count <= 2_000_000, let text = String(data: data, encoding: .utf8) else {
            throw Failure.message("Choose a UTF-8 CSV file under 2 MB.")
        }
        let records = try Self.records(text)
        guard let header = records.first, records.count > 1 else {
            throw Failure.message("The CSV needs a header and at least one exposure.")
        }
        let columns = header.fields.map { $0.lowercased().filter { $0.isLetter || $0.isNumber } }
        let fields = try Columns(columns)
        let parsed = try records.dropFirst().map { record in
            try fields.read(record, roll: roll)
        }
        try self.init(parsedRows: parsed, roll: roll, isFramesArchive: false)
    }

    init(
        parsedRows: [Row], roll: ActiveRoll, isFramesArchive: Bool,
        archiveName: String? = nil, archiveCamera: FramesGearDescription? = nil
    ) throws {
        var parsed = parsedRows
        var indices: [Int: Set<Int>] = [:]
        for index in parsed.indices {
            let row = parsed[index]
            guard let exposure = row.draft.frameExposureIndex else { continue }
            guard indices[row.draft.frameNumber, default: []].insert(exposure).inserted else {
                throw Failure.line(row.line, "This frame and exposure number appear more than once.")
            }
        }
        let counts = Dictionary(grouping: parsed, by: { $0.draft.frameNumber }).mapValues(\.count)
        for index in parsed.indices {
            let row = parsed[index]
            let frame = row.draft.frameNumber
            if row.draft.frameExposureIndex != nil || (counts[frame] ?? 0) > 1 {
                parsed[index].draft.multipleExposure =
                    (counts[frame] ?? 0) > 1
                    || (row.draft.frameExposureIndex ?? 1) > 1
                if row.draft.frameExposureIndex == nil {
                    var next = 1
                    while indices[frame, default: []].contains(next) { next += 1 }
                    indices[frame, default: []].insert(next)
                    parsed[index].draft.frameExposureIndex = next
                }
            }
        }
        self.roll = roll.uri
        rollName = roll.label
        rows = parsed
        self.isFramesArchive = isFramesArchive
        self.archiveName = archiveName
        self.archiveCamera = archiveCamera
    }

    enum Failure: LocalizedError {
        case message(String)
        case line(Int, String)

        var errorDescription: String? {
            switch self {
            case .message(let message): message
            case .line(let line, let message): "Line \(line). \(message)"
            }
        }
    }

    private struct Record {
        let line: Int
        let fields: [String]
    }

    private struct Columns {
        let columns: [String]
        let frame: Int
        let aperture: Int
        let shutter: Int

        init(_ columns: [String]) throws {
            self.columns = columns
            guard let frame = Self.index(columns, ["frame", "framenumber", "frameno"]),
                let aperture = Self.index(columns, ["aperture", "fstop", "fnumber"]),
                let shutter = Self.index(columns, ["shutterspeed", "shutter", "exposuretime"])
            else { throw Failure.message("The CSV needs Frame, Aperture, and Shutter Speed columns.") }
            self.frame = frame
            self.aperture = aperture
            self.shutter = shutter
        }

        func read(_ record: Record, roll: ActiveRoll) throws -> Row {
            guard record.fields.count == columns.count else {
                throw Failure.line(record.line, "The number of columns differs from the header.")
            }
            var draft = ExposureDraft(roll: roll.uri, frameNumber: 0, camera: roll.camera)
            guard let number = Int(record.fields[frame].trimmed), (0...999).contains(number) else {
                throw Failure.line(record.line, "Enter a frame number from 0 to 999.")
            }
            draft.frameNumber = number
            let fStop = record.fields[aperture].trimmed
            draft.aperture = fStop.lowercased().hasPrefix("f/") ? String(fStop.dropFirst(2)) : fStop
            draft.shutterSpeed = record.fields[shutter].trimmed
            draft.note = value(record, ["note", "notes", "comments"], trim: false) ?? ""
            if let iso = value(record, ["ei", "iso", "filmspeed", "exposureindex"]) {
                guard let number = Int(iso), (1...204_800).contains(number) else {
                    throw Failure.line(
                        record.line, "The exposure index must be a whole number from 1 to 204800.")
                }
                draft.shotAtISO = number
            }
            if let index = value(record, ["exposure", "exposurenumber", "frameexposureindex"]) {
                guard let number = Int(index), (1...999).contains(number) else {
                    throw Failure.line(record.line, "Enter an exposure number from 1 to 999.")
                }
                draft.frameExposureIndex = number
            }
            let takenAt: ATProtoDate?
            do {
                takenAt = try value(record, ["date", "takenat", "datetime", "timestamp"]).map {
                    try ATProtoDate($0)
                }
            } catch { throw Failure.line(record.line, "Use an ISO 8601 date and time with a time zone.") }
            do { _ = try draft.record(createdAt: ATProtoDate(.distantPast), takenAt: takenAt) } catch let
                error as LoggerError
            {
                throw Failure.line(record.line, error.message)
            }
            return Row(line: record.line, draft: draft, takenAt: takenAt)
        }

        private func value(_ record: Record, _ names: Set<String>, trim: Bool = true) -> String? {
            guard let index = Self.index(columns, names) else { return nil }
            let value = record.fields[index]
            return value.trimmed.isEmpty ? nil : (trim ? value.trimmed : value)
        }

        private static func index(_ headers: [String], _ names: Set<String>) -> Int? {
            headers.firstIndex { names.contains($0) }
        }
    }

    private static func records(_ text: String) throws -> [Record] {
        enum State { case start, text, quoted, afterQuote }
        var state = State.start
        var result: [Record] = []
        var record: [String] = []
        var field = ""
        var line = 1
        var recordLine = 1

        func finishField() {
            record.append(field)
            field.removeAll(keepingCapacity: true)
            state = .start
        }

        func finishRecord() throws {
            finishField()
            if record.contains(where: { !$0.trimmed.isEmpty }) {
                result.append(Record(line: recordLine, fields: record))
            }
            guard result.count <= 1_001 else {
                throw Failure.message("Import up to 1,000 exposures at a time.")
            }
            record.removeAll(keepingCapacity: true)
        }

        let characters = text.drop(while: { $0 == "\u{FEFF}" })
        for character in characters {
            let isNewline = character == "\n" || character == "\r" || character == "\r\n"
            switch (state, character) {
            case (.start, "\""): state = .quoted
            case (.quoted, "\""): state = .afterQuote
            case (.afterQuote, "\""):
                field.append(character)
                state = .quoted
            case (.quoted, _): field.append(character)
            case (_, ","): finishField()
            case (_, _) where isNewline: try finishRecord()
            case (.afterQuote, _), (.text, "\""):
                throw Failure.line(line, "A quoted field is invalid.")
            default:
                field.append(character)
                state = .text
            }
            if isNewline {
                line += 1
                if state != .quoted { recordLine = line }
            }
        }
        guard state != .quoted else { throw Failure.line(recordLine, "A quoted field is unfinished.") }
        try finishRecord()
        return result
    }
}

private extension String {
    var trimmed: String { trimmingCharacters(in: .whitespacesAndNewlines) }
}
