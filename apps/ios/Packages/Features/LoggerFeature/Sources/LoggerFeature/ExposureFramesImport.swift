import CoreFoundation
import Foundation
import HypoLexicon

extension ExposureImport {
    init(framesData: Data, roll: ActiveRoll) throws {
        guard framesData.count <= 2_000_000,
            let archive = try JSONSerialization.jsonObject(with: framesData) as? [String: Any],
            let frames = archive["frames"] as? [[String: Any]], !frames.isEmpty
        else { throw Failure.message("Choose a Frames archive with at least one exposure under 2 MB.") }
        guard frames.count <= 1_000 else { throw Failure.message("Import up to 1,000 exposures at a time.") }
        let defaultISO =
            Self.number(archive["iso"]) ?? Self.number((archive["stock"] as? [String: Any])?["iso"])
        try self.init(
            parsedRows: frames.enumerated().map { index, frame in
                try Self.readFrame(frame, index: index + 1, roll: roll, iso: defaultISO)
            },
            roll: roll,
            isFramesArchive: true,
            archiveName: (archive["name"] as? String)?.trimmingCharacters(in: .whitespacesAndNewlines),
            archiveCamera: FramesGearDescription(value: archive["camera"])
        )
    }

    private static func readFrame(_ frame: [String: Any], index: Int, roll: ActiveRoll, iso: Double?) throws
        -> Row
    {
        let indexNumber = number(frame["number"])
        guard let rawFrameNumber = indexNumber, let frameNumber = Int(exactly: rawFrameNumber.rounded()),
            (0...999).contains(frameNumber)
        else { throw Failure.line(index, "Choose an archive with frame numbers from 0 to 999.") }
        let takenAt: ATProtoDate?
        do {
            takenAt = try (frame["createdAt"] as? String).flatMap { $0.isEmpty ? nil : try ATProtoDate($0) }
        } catch { throw Failure.line(index, "The exposure date is invalid.") }
        var draft = ExposureDraft(roll: roll.uri, frameNumber: frameNumber, camera: roll.camera)
        var omissions = Set<String>()
        if let aperture = number(frame["aperture"]), aperture > 0 {
            draft.aperture = compact(aperture)
        } else {
            omissions.insert("aperture")
        }
        if let exposure = number(frame["shutterSpeed"]), exposure > 0 {
            draft.shutterSpeed = try shutter(exposure, index: index)
        } else {
            omissions.insert("shutterSpeed")
        }
        if let iso, let integer = Int(exactly: iso.rounded()), (1...204_800).contains(integer) {
            draft.shotAtISO = integer
        }
        draft.note = frame["notes"] as? String ?? ""
        draft.location = location(frame, takenAt: takenAt)

        var row = Row(line: index, draft: draft, takenAt: takenAt)
        row.omittedFields = omissions
        row.archiveFields = metadata(frame)
        row.archiveLens = FramesGearDescription(value: frame["lens"])
        let filters = (frame["filters"] as? [Any] ?? []).compactMap { FramesGearDescription(value: $0) }
        row.archiveFilters =
            filters.isEmpty ? FramesGearDescription(value: frame["filter"]).map { [$0] } ?? [] : filters
        do { _ = try row.record(createdAt: ATProtoDate(Date()), includesLocation: false) } catch let error
            as LoggerError
        { throw Failure.line(index, error.message) }
        return row
    }

    private static func metadata(_ frame: [String: Any]) -> [String: JSONValue] {
        var fields: [String: JSONValue] = [:]
        if let value = frame["id"] as? String, !value.isEmpty {
            fields["sourceIdentifier"] = .string("frames:\(value)")
        }
        if let value = number(frame["focal"]), value.rounded() >= 1 {
            fields["focalLength"] = .number(value.rounded())
        }
        if let text = frame["focusDistance"] as? String, !text.isEmpty {
            fields["focusDistance"] = .string(text)
        } else if let value = number(frame["focusDistance"]) {
            fields["focusDistance"] = .string("\(compact(value))m")
        }
        if let value = frame["hasFlash"] as? Bool { fields["flash"] = .bool(value) }
        if let value = number(frame["exposure"]), value != 0 {
            fields["exposureCompensation"] = .string((value > 0 ? "+" : "") + compact(value))
        }
        if let timezone =
            (frame["timeZoneIdentifier"] ?? (frame["placemark"] as? [String: Any])?["timeZoneIdentifier"])
            as? String
        {
            fields["timeZone"] = .string(timezone)
        }
        let exposurePrograms = [
            1: "manual", 2: "program", 3: "aperture-priority", 4: "shutter-priority", 5: "creative",
            6: "action", 7: "portrait", 8: "landscape",
        ]
        let meteringModes = [
            1: "average", 2: "center-weighted", 3: "spot", 4: "multi-spot", 5: "matrix", 6: "partial",
            255: "other",
        ]
        if let value = choice(frame["exposureProgram"], values: exposurePrograms) {
            fields["exposureProgram"] = .string(value)
        }
        if let value = choice(frame["meteringMode"], values: meteringModes) {
            fields["meteringMode"] = .string(value)
        }
        return fields
    }

    private static func shutter(_ seconds: Double, index: Int) throws -> String {
        if seconds >= 1 { return compact(seconds) + "s" }
        guard let denominator = Int(exactly: (1 / seconds).rounded()) else {
            throw Failure.line(index, "The shutter speed is outside the supported range.")
        }
        return "1/\(denominator)"
    }

    private static func location(_ frame: [String: Any], takenAt: ATProtoDate?) -> AppGraycardDefsGeoLocation?
    {
        guard let latitude = number(frame["latitude"]), (-90...90).contains(latitude),
            let longitude = number(frame["longitude"]), (-180...180).contains(longitude)
        else { return nil }
        return AppGraycardDefsGeoLocation(
            latitude: Int((latitude * 10_000_000).rounded()),
            longitude: Int((longitude * 10_000_000).rounded()),
            altitude: number(frame["altitude"]).flatMap { Int(exactly: ($0 * 1_000).rounded()) },
            capturedAt: takenAt
        )
    }

    private static func choice(_ candidate: Any?, values: [Int: String]) -> String? {
        if let value = candidate as? String, !value.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
            return value
        }
        return number(candidate).flatMap(Int.init(exactly:)).flatMap { values[$0] }
    }

    private static func number(_ candidate: Any?) -> Double? {
        let value: Double?
        if let scalar = candidate as? NSNumber, CFGetTypeID(scalar) != CFBooleanGetTypeID() {
            value = scalar.doubleValue
        } else if let text = candidate as? String {
            value = Double(text)
        } else {
            value = nil
        }
        return value.flatMap { $0.isFinite ? $0 : nil }
    }

    private static func compact(_ number: Double) -> String {
        number.formatted(
            .number.precision(.fractionLength(0...2)).grouping(.never).locale(
                Locale(identifier: "en_US_POSIX")))
    }
}
