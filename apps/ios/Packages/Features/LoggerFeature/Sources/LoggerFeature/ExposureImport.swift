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

    init(data: Data, roll: ActiveRoll, sourceTimeZone: TimeZone = .current) throws {
        guard data.count <= 2_000_000, let text = String(data: data, encoding: .utf8) else {
            throw Failure.message("Choose a UTF-8 CSV file under 2 MB.")
        }
        let headerLine = text.split(whereSeparator: \.isNewline).first ?? ""
        let delimiter = headerLine.contains("\t") ? "\t" : (headerLine.contains(";") ? ";" : ",")
        let records = try Self.records(text, delimiter: Character(delimiter))
        guard let header = records.first, records.count > 1 else {
            throw Failure.message("The CSV needs a header and at least one exposure.")
        }
        let columns = header.fields.map { $0.lowercased().filter { $0.isLetter || $0.isNumber } }
        let fields = try Columns(columns)
        let parsed = try records.dropFirst().map { record in
            try fields.read(record, roll: roll, timeZone: sourceTimeZone)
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
            guard
                let frame = Self.index(
                    columns, ["frame", "framenumber", "frameno", "shot", "shotnumber", "exposurenumber"]),
                let aperture = Self.index(columns, ["aperture", "fstop", "fnumber", "f", "av"]),
                let shutter = Self.index(
                    columns, ["shutterspeed", "shutter", "exposuretime", "shutterseconds", "tv", "speed"])
            else { throw Failure.message("The CSV needs Frame, Aperture, and Shutter Speed columns.") }
            self.frame = frame
            self.aperture = aperture
            self.shutter = shutter
        }

        func read(_ record: Record, roll: ActiveRoll, timeZone: TimeZone) throws -> Row {
            guard record.fields.count == columns.count else {
                throw Failure.line(record.line, "The number of columns differs from the header.")
            }
            var draft = ExposureDraft(roll: roll.uri, frameNumber: 0, camera: roll.camera)
            guard let number = Int(record.fields[frame].trimmed), (0...999).contains(number) else {
                throw Failure.line(record.line, "Enter a frame number from 0 to 999.")
            }
            draft.frameNumber = number
            let fStop = record.fields[aperture].trimmed.replacingOccurrences(of: "ƒ", with: "f")
            var apertureValue = fStop
            if apertureValue.lowercased().hasPrefix("f") { apertureValue.removeFirst() }
            if apertureValue.hasPrefix("/") { apertureValue.removeFirst() }
            let importedAperture = apertureValue.replacingOccurrences(of: ",", with: ".").trimmed
            let importedShutter = record.fields[shutter].trimmed.lowercased()
                .replacingOccurrences(of: " seconds", with: "s")
                .replacingOccurrences(of: " sec", with: "s")
                .replacingOccurrences(of: "″", with: "s")
                .replacingOccurrences(of: ",", with: ".")
            if !importedAperture.isEmpty { draft.aperture = importedAperture }
            if !importedShutter.isEmpty { draft.shutterSpeed = importedShutter }
            draft.note =
                value(record, ["note", "notes", "comments", "subject", "description"], trim: false) ?? ""
            if let iso = value(record, ["ei", "iso", "isoei", "filmspeed", "exposureindex"]) {
                guard let number = Int(iso), (1...204_800).contains(number) else {
                    throw Failure.line(
                        record.line, "The exposure index must be a whole number from 1 to 204800.")
                }
                draft.shotAtISO = number
            }
            if let column = Self.index(columns, ["exposure", "exposurenumber", "frameexposureindex"]),
                column != frame, let index = value(record, [columns[column]])
            {
                guard let number = Int(index), (1...999).contains(number) else {
                    throw Failure.line(record.line, "Enter an exposure number from 1 to 999.")
                }
                draft.frameExposureIndex = number
            }
            let takenAt = try date(record, timeZone: timeZone)
            draft.location = try location(record, takenAt: takenAt)
            do { _ = try draft.record(createdAt: ATProtoDate(.distantPast), takenAt: takenAt) } catch let
                error as LoggerError
            {
                throw Failure.line(record.line, error.message)
            }
            var row = Row(line: record.line, draft: draft, takenAt: takenAt)
            if importedAperture.isEmpty { row.omittedFields.insert("aperture") }
            if importedShutter.isEmpty { row.omittedFields.insert("shutterSpeed") }
            if let identifier = value(record, ["sourceidentifier", "shotid", "frameid"]) {
                row.archiveFields["sourceIdentifier"] = .string(identifier)
            }
            if let mode = value(record, ["meteringmode", "metering"]) {
                row.archiveFields["meteringMode"] = .string(mode)
            }
            for (key, headers) in [
                ("exposureCompensation", ["exposurecompensation", "exposurecomp", "evcompensation"]),
                ("focusDistance", ["focusdistance"]),
            ] {
                if let text = value(record, Set(headers)) { row.archiveFields[key] = .string(text) }
            }
            if let text = value(record, ["focallength", "focal", "focallengthmm"]),
                let length = Double(text.lowercased().replacingOccurrences(of: "mm", with: "").trimmed),
                let mm = Int(exactly: length.rounded()), mm > 0
            {
                row.archiveFields["focalLength"] = .number(Double(mm))
            }
            return row
        }

        private func date(_ record: Record, timeZone: TimeZone) throws -> ATProtoDate? {
            let stamp = value(
                record,
                ["date", "takenat", "datetime", "timestamp", "dateandtime", "capturedate", "exposuredate"])
            guard let stamp else { return nil }
            let time = value(record, ["time", "capturetime", "exposuretimeofday"])
            let combined = stamp.count == 10 ? stamp + "T" + (time ?? "00:00") : stamp
            if let iso = try? ATProtoDate(combined) { return iso }
            if let separator = combined.firstIndex(of: " "),
                combined.distance(from: combined.startIndex, to: separator) == 10,
                let iso = try? ATProtoDate(combined.replacingCharacters(in: separator...separator, with: "T"))
            {
                return iso
            }
            guard
                let match = combined.wholeMatch(
                    of: /(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})(?::(\d{2}))?/),
                let year = Int(match.1), let month = Int(match.2), let day = Int(match.3),
                let hour = Int(match.4), let minute = Int(match.5)
            else { throw Failure.line(record.line, "Use YYYY-MM-DD or an ISO 8601 date and time.") }
            let second = match.6.flatMap { Int($0) } ?? 0
            var calendar = Calendar(identifier: .gregorian)
            calendar.timeZone = timeZone
            let components = DateComponents(
                year: year, month: month, day: day, hour: hour, minute: minute, second: second)
            let fields: Set<Calendar.Component> = [.year, .month, .day, .hour, .minute, .second]
            guard components.isValidDate(in: calendar), let date = calendar.date(from: components) else {
                throw Failure.line(
                    record.line, "This local date and time is invalid in the selected time zone.")
            }
            let resolved = calendar.dateComponents(fields, from: date)
            guard fields.allSatisfy({ resolved.value(for: $0) == components.value(for: $0) }) else {
                throw Failure.line(record.line, "This local time does not exist in the selected time zone.")
            }
            return ATProtoDate(date)
        }

        private func location(_ record: Record, takenAt: ATProtoDate?) throws -> AppGraycardDefsGeoLocation? {
            let latitude = value(record, ["latitude", "lat", "gpslatitude"])
            let longitude = value(record, ["longitude", "lon", "lng", "gpslongitude"])
            guard latitude != nil || longitude != nil else { return nil }
            guard let latitude, let longitude,
                let lat = Double(latitude.replacingOccurrences(of: ",", with: ".")),
                let lon = Double(longitude.replacingOccurrences(of: ",", with: ".")),
                (-90...90).contains(lat), (-180...180).contains(lon)
            else { throw Failure.line(record.line, "Enter both latitude and longitude in decimal degrees.") }
            return .init(
                latitude: Int((lat * 10_000_000).rounded()),
                longitude: Int((lon * 10_000_000).rounded()), capturedAt: takenAt
            )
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

    private static func records(_ text: String, delimiter: Character) throws -> [Record] {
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
            case (_, let separator) where separator == delimiter: finishField()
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
