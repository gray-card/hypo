import Foundation
import HypoLexicon
import JavaScriptCore

enum FramesClusteringSensitivity: String, CaseIterable, Identifiable, Sendable {
    case conservative, balanced, detailed
    var id: Self { self }
}

struct FramesShootProposal: Identifiable, Sendable {
    struct Boundary: Decodable, Sendable {
        let gapSeconds: Double
        let distanceKm: Double?
    }

    var rows: [ExposureImport.Row]
    var label: String
    var boundaryBefore: Boundary?
    var id: Int { rows[0].line }

    func record(rows: [ExposureImport.Row], roll: ActiveRoll, createdAt: ATProtoDate) throws -> Data {
        let dates = rows.compactMap(\.takenAt).sorted { $0.date < $1.date }
        let start = dates.first
        let end = dates.last.flatMap { $0.date == start?.date ? nil : $0 }
        let name = label.trimmingCharacters(in: .whitespacesAndNewlines)
        let data = try JSONEncoder().encode(
            AppGraycardSessionCaptureMain(
                label: name.isEmpty ? roll.label : name, createdAt: createdAt,
                startedAt: start, endedAt: end,
                cameras: unique(rows.compactMap(\.draft.camera)),
                filmBacks: unique(
                    rows.compactMap { row in
                        if case .string(let value) = row.archiveFields["filmBack"] {
                            return try? ATURI(value)
                        }
                        return nil
                    }),
                lenses: unique(rows.compactMap(\.draft.lens)),
                rolls: [roll.uri],
                filters: unique(
                    rows.flatMap { row -> [ATURI] in
                        guard case .array(let values) = row.archiveFields["filters"] else { return [] }
                        return values.compactMap {
                            if case .string(let value) = $0 { return try? ATURI(value) }
                            return nil
                        }
                    }),
                provenance: .init(
                    source: "inferred", confidence: .likely, assertedAt: createdAt,
                    note:
                        "Shoot boundaries inferred from consecutive Frames exposures and reviewed during import."
                )
            )
        )
        if let issue = try GeneratedLexiconValidator.validate(data, as: GeneratedRecordNSID.sessionCapture)
            .first
        {
            throw ExposureImport.Failure.message(issue.message)
        }
        return data
    }
    private func unique(_ values: [ATURI]) -> [ATURI]? {
        var seen = Set<ATURI>()
        let ordered = values.filter { seen.insert($0).inserted }
        return ordered.isEmpty ? nil : ordered
    }

}

enum FramesShootPlanner {
    private struct Frame: Encodable {
        let line: Int
        let number: Int
        let createdAt: ATProtoDate?
        let latitude: Double?
        let longitude: Double?
    }

    private struct Group: Decodable {
        let lines: [Int]
        let boundaryBefore: FramesShootProposal.Boundary?
    }

    static func propose(
        for source: ExposureImport,
        sensitivity: FramesClusteringSensitivity,
        useLocation: Bool
    ) throws -> [FramesShootProposal] {
        let frames = source.rows.map { row in
            Frame(
                line: row.line,
                number: row.draft.frameNumber,
                createdAt: row.takenAt,
                latitude: useLocation
                    ? row.draft.location.flatMap(\.latitude).map { Double($0) / 10_000_000 } : nil,
                longitude: useLocation
                    ? row.draft.location.flatMap(\.longitude).map { Double($0) / 10_000_000 } : nil
            )
        }
        let input = try JSONEncoder().encode(["frames": frames])
        guard let url = Bundle.module.url(forResource: "HypoFramesEngine", withExtension: "js"),
            let context = JSContext()
        else { throw ExposureImport.Failure.message("Shoot suggestions are unavailable.") }
        context.evaluateScript(try String(contentsOf: url, encoding: .utf8))
        guard
            let output = context.objectForKeyedSubscript("HypoFramesEngine")?
                .invokeMethod(
                    "group",
                    withArguments: [
                        String(decoding: input, as: UTF8.self), sensitivity.rawValue, useLocation,
                    ]),
            context.exception == nil, output.isString, let result = output.toString()
        else { throw ExposureImport.Failure.message("Shoot suggestions could not be prepared.") }
        let groups = try JSONDecoder().decode([Group].self, from: Data(result.utf8))
        let byLine = Dictionary(uniqueKeysWithValues: source.rows.map { ($0.line, $0) })
        let name = source.archiveName.flatMap { $0.isEmpty ? nil : $0 } ?? source.rollName
        return groups.enumerated().compactMap { index, group in
            let rows = group.lines.compactMap { byLine[$0] }
            guard !rows.isEmpty else { return nil }
            return FramesShootProposal(
                rows: rows,
                label: groups.count == 1 ? name : "\(name) · Shoot \(index + 1)",
                boundaryBefore: group.boundaryBefore
            )
        }
    }
}
