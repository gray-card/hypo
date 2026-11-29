import Foundation
import HypoLexicon

public struct FramesImportGear: Identifiable, Hashable, Sendable {
    public enum Kind: String, CaseIterable, Sendable {
        case camera, filmBack, lens, filter
        public var collection: String { "app.graycard.instance.\(rawValue)" }
        public var modelCollection: String { "app.graycard.catalog.\(rawValue)Type" }
    }

    public let uri: ATURI
    public let kind: Kind
    public let label: String
    public let make: String
    public let model: String
    public let serial: String
    public var id: ATURI { uri }

    public init(uri: ATURI, kind: Kind, label: String, make: String, model: String, serial: String) {
        self.uri = uri
        self.kind = kind
        self.label = label
        self.make = make
        self.model = model
        self.serial = serial
    }
}

struct FramesGearDescription: Sendable {
    let make: String
    let model: String
    let serial: String

    init?(value: Any?) {
        guard let fields = value as? [String: Any] else { return nil }
        make = fields["make"] as? String ?? ""
        model = fields["model"] as? String ?? fields["name"] as? String ?? ""
        serial = fields["serial"] as? String ?? ""
    }
}

struct FramesImportEquipment: Sendable {
    var owned: [FramesImportGear] = []
    var camera: ATURI?
    var filmBack: ATURI?

    func match(_ description: FramesGearDescription?, kind: FramesImportGear.Kind) -> ATURI? {
        guard let description, !Self.normalized(description.model).isEmpty else { return nil }
        let wanted = Self.normalized([description.make, description.model].joined(separator: " "))
        guard !wanted.isEmpty else { return nil }
        let matches = owned.filter { item in
            guard item.kind == kind else { return false }
            let candidate = Self.normalized([item.make, item.model].joined(separator: " "))
            guard !candidate.isEmpty else { return false }
            return (" " + candidate + " ").contains(" " + wanted + " ")
                || (" " + wanted + " ").contains(" " + candidate + " ")
        }
        let serial = Self.normalized(description.serial)
        if !serial.isEmpty {
            let exact = matches.filter { Self.normalized($0.serial) == serial }
            if exact.count == 1 { return exact.first?.uri }
            if matches.contains(where: { !Self.normalized($0.serial).isEmpty }) { return nil }
        }
        return matches.count == 1 ? matches.first?.uri : nil
    }

    func applied(to original: ExposureImport.Row) -> ExposureImport.Row {
        var row = original
        row.draft.camera = camera ?? row.draft.camera
        row.draft.lens = match(row.archiveLens, kind: .lens) ?? row.draft.lens
        if let filmBack { row.archiveFields["filmBack"] = .string(filmBack.rawValue) }
        var seen = Set<ATURI>()
        let filters = row.archiveFilters.compactMap { match($0, kind: .filter) }.filter {
            seen.insert($0).inserted
        }
        if !filters.isEmpty { row.archiveFields["filters"] = .array(filters.map { .string($0.rawValue) }) }
        return row
    }

    private static func normalized(_ text: String) -> String {
        text.folding(
            options: [.diacriticInsensitive, .widthInsensitive], locale: .init(identifier: "en_US_POSIX")
        )
        .lowercased().split { !$0.isLetter && !$0.isNumber }.joined(separator: " ")
    }
}
