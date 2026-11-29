import Foundation
import HypoLexicon

struct GalleryBatchRule: Codable, Sendable {
    static let collection = "app.graycard.rule.batch"
    var name = ""
    var scope: String? = "gallery"
    var when = GalleryBatchCondition(operator: "and", operands: [])
    var actions: [GalleryBatchAction] = []
    var notes: String?
    var createdAt = ATProtoDate(Date())
    var updatedAt: ATProtoDate?
    var recordType = Self.collection

    enum CodingKeys: String, CodingKey {
        case name, scope, when, actions, notes, createdAt, updatedAt
        case recordType = "$type"
    }

    static var altPreset: Self {
        .init(
            name: "Fill missing alt text", when: .init(field: "photo.alt", op: "empty"),
            actions: [.init(op: "setAlt", value: .string("{{gallery.title}} #{{index}}"), mode: "ifEmpty")])
    }

    static var equipmentPreset: Self {
        .init(name: "Fill EXIF from equipment", actions: [.init(op: "projectCaptureToExif", mode: "fill")])
    }
}

struct GalleryBatchCondition: Codable, Sendable {
    var `operator`: String?
    var operands: [Self]?
    var field: String?
    var op: String?
    var value: JSONValue?
    var pattern: String?
    var flags: String?

    func matches(_ lookup: (String) -> String, depth: Int = 0) throws -> Bool {
        guard depth <= 16 else {
            throw NativeAccountRecordError.validation("This rule has too many nested conditions.")
        }
        if let operation = `operator` {
            let children = operands ?? []
            switch operation {
            case "and": return try children.allSatisfy { try $0.matches(lookup, depth: depth + 1) }
            case "or": return try children.contains { try $0.matches(lookup, depth: depth + 1) }
            case "not":
                guard children.count == 1 else { return false }
                return try !children[0].matches(lookup, depth: depth + 1)
            default: return false
            }
        }
        let text = lookup(field ?? "")
        let expected = value.map(batchString) ?? ""
        switch op {
        case "empty", "notExists": return text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
        case "notEmpty", "exists": return !text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
        case "eq": return text == expected
        case "neq": return text != expected
        case "contains": return expected.isEmpty || text.range(of: expected, options: .literal) != nil
        case "startsWith": return text.hasPrefix(expected)
        case "endsWith": return text.hasSuffix(expected)
        case "matches":
            let flags = flags ?? "i"
            var options: NSRegularExpression.Options = []
            if flags.contains("i") { options.insert(.caseInsensitive) }
            if flags.contains("m") { options.insert(.anchorsMatchLines) }
            if flags.contains("s") { options.insert(.dotMatchesLineSeparators) }
            let regex = try NSRegularExpression(pattern: pattern ?? expected, options: options)
            return regex.firstMatch(in: text, range: NSRange(text.startIndex..<text.endIndex, in: text))
                != nil
        case "in":
            guard case .array(let items)? = value else { return false }
            return items.contains { batchString($0) == text }
        default:
            guard let left = Double(text), let right = Double(expected) else { return false }
            switch op {
            case "gt": return left > right
            case "gte": return left >= right
            case "lt": return left < right
            case "lte": return left <= right
            default: return false
            }
        }
    }
}

struct GalleryBatchAction: Codable, Sendable {
    var op = "setAlt"
    var field: String?
    var value: JSONValue?
    var ref: String?
    var mode: String?

    static let titles = [
        "setAlt": "Set alt text", "setGalleryDescription": "Set gallery description",
        "setExif": "Set EXIF field",
        "associateCamera": "Link camera", "associateLens": "Link lens",
        "projectCaptureToExif": "Copy equipment to EXIF",
    ]
}

struct GalleryBatchPreview: Sendable {
    struct Summary: Identifiable, Sendable {
        let id: String
        let title: String
        let fields: [String]
    }
    var summaries: [Summary] = []
    var changes: [NativeRecordChange] = []
}

struct NativeGalleryBatchContext: Sendable {
    static let exif = "social.grain.photo.exif"
    static let capture = "app.graycard.photo.capture"
    static let defaults = "app.graycard.gallery.defaults"
    static let numericExif: Set<String> = ["fNumber", "iSO", "focalLengthIn35mmFormat", "exposureTime"]
    static let exifFields = [
        "make", "model", "lensMake", "lensModel", "flash", "dateTimeOriginal",
        "fNumber", "iSO", "focalLengthIn35mmFormat", "exposureTime",
    ]
    static let supportingCollections = [
        exif, capture, defaults, "app.graycard.instance.camera",
        "app.graycard.instance.lens", InventoryKind.roll.collection, "app.graycard.catalog.cameraType",
        "app.graycard.catalog.lensType", "app.graycard.catalog.filmStock",
    ]

    let gallery: NativeAccountRecord
    let photos: [NativeAccountRecord]
    let records: [NativeAccountRecord]

    func preview(_ rule: GalleryBatchRule, selected: Set<String>) throws -> GalleryBatchPreview {
        guard !rule.actions.isEmpty, rule.actions.allSatisfy({ GalleryBatchAction.titles[$0.op] != nil })
        else {
            throw NativeAccountRecordError.validation("Choose actions supported for gallery photos.")
        }
        let originalGallery = gallery.fields
        var galleryDescription: String?
        var result = GalleryBatchPreview()
        let byURI = Dictionary(records.map { ($0.uri, $0) }, uniquingKeysWith: { first, _ in first })
        let exif = byPhoto(Self.exif)
        let capture = byPhoto(Self.capture)
        let defaults = records.first {
            $0.uri.contains("/\(Self.defaults)/") && $0.field("gallery") == gallery.uri
        }
        let now = ATProtoDate(Date()).rawValue
        for (index, photo) in photos.enumerated() where selected.contains(photo.uri) {
            let context = BatchPhotoContext(
                index: index + 1, gallery: originalGallery, photo: photo.fields,
                exif: exif[photo.uri]?.fields ?? [:], capture: capture[photo.uri]?.fields ?? [:],
                defaults: defaults?.fields ?? [:])
            guard try rule.when.matches(context.lookup) else { continue }
            let mutations = try context.applying(rule.actions, records: byURI)
            if let description = mutations.description, description != gallery.field("description") {
                if let galleryDescription, galleryDescription != description {
                    throw NativeAccountRecordError.validation(
                        "The rule produces different gallery descriptions for different photos.")
                }
                galleryDescription = description
            }
            let writes = try changes(
                for: photo, exif: exif[photo.uri], capture: capture[photo.uri], mutations: mutations, now: now
            )
            if !writes.isEmpty {
                result.changes += writes
                result.summaries.append(
                    .init(id: photo.uri, title: "Photo \(index + 1)", fields: mutations.labels))
            }
        }
        if let galleryDescription {
            guard galleryDescription.utf8.count <= 1_000 else {
                throw NativeAccountRecordError.validation(
                    "Use up to 1,000 bytes for the gallery description.")
            }
            var values = originalGallery
            values["description"] = galleryDescription
            result.changes.append(
                .init(
                    collection: WorkspaceCollection.gallery.rawValue, original: gallery,
                    data: try JSONSerialization.data(withJSONObject: values)))
            result.summaries.append(.init(id: gallery.uri, title: "Gallery", fields: ["Description"]))
        }
        return result
    }

    private func byPhoto(_ collection: String) -> [String: NativeAccountRecord] {
        Dictionary(
            records.filter { $0.uri.contains("/\(collection)/") }.map { ($0.field("photo"), $0) },
            uniquingKeysWith: { first, _ in first })
    }

    private func changes(
        for photo: NativeAccountRecord, exif: NativeAccountRecord?, capture: NativeAccountRecord?,
        mutations: BatchPhotoMutation, now: String
    ) throws -> [NativeRecordChange] {
        var result: [NativeRecordChange] = []
        if let alt = mutations.alt, alt != photo.field("alt") {
            guard alt.utf8.count <= 2_000 else {
                throw NativeAccountRecordError.validation(
                    "Shorten the generated alt text before applying this rule.")
            }
            var fields = photo.fields
            fields["alt"] = alt
            result.append(
                .init(
                    collection: WorkspaceCollection.photo.rawValue, original: photo,
                    data: try JSONSerialization.data(withJSONObject: fields)))
        }
        for (record, fields, collection) in [
            (exif, mutations.exif, Self.exif), (capture, mutations.capture, Self.capture),
        ] {
            guard !fields.isEmpty else { continue }
            var values = record?.fields ?? ["$type": collection, "photo": photo.uri, "createdAt": now]
            if record != nil, collection == Self.capture { values["updatedAt"] = now }
            for (field, value) in fields { values[field] = value is NSNull ? nil : value }
            result.append(
                .init(
                    collection: collection, original: record,
                    data: try JSONSerialization.data(withJSONObject: values)))
        }
        return result
    }
}

private struct BatchPhotoMutation {
    var alt: String?
    var description: String?
    var exif: [String: Any] = [:]
    var capture: [String: Any] = [:]
    var labels: [String] {
        (alt == nil ? [] : ["Alt text"]) + exif.keys.sorted().map { "EXIF \($0)" } + capture.keys.sorted()
    }
}

private struct BatchPhotoContext {
    let index: Int
    let gallery: [String: Any]
    let photo: [String: Any]
    let exif: [String: Any]
    let capture: [String: Any]
    let defaults: [String: Any]

    func lookup(_ key: String) -> String {
        if key == "index" { return String(index) }
        if key == "alt" { return photo["alt"] as? String ?? "" }
        let pieces = key.split(separator: ".").map(String.init)
        guard let root = pieces.first, let first = pieces.dropFirst().first else { return "" }
        let start: [String: Any]
        switch root {
        case "gallery": start = gallery
        case "record", "photo": start = photo
        case "exif":
            if NativeGalleryBatchContext.numericExif.contains(first), let value = exif[first] as? Double {
                return String(value / 1_000_000)
            }
            start = exif
        case "capture", "gear": start = defaults.merging(capture) { _, current in current }
        default: return ""
        }
        let value = pieces.dropFirst().reduce(start as Any?) { ($0 as? [String: Any])?[$1] }
        return value.map { String(describing: $0) } ?? ""
    }

    func applying(_ actions: [GalleryBatchAction], records: [String: NativeAccountRecord]) throws
        -> BatchPhotoMutation
    {
        var output = BatchPhotoMutation()
        for action in actions {
            let value = render(action.value.map(batchString) ?? "")
            switch action.op {
            case "setAlt":
                if canSet(output.alt ?? lookup("photo.alt"), action) { output.alt = value }
            case "setGalleryDescription":
                if canSet(output.description ?? lookup("gallery.description"), action) {
                    output.description = value
                }
            case "associateCamera", "associateLens":
                let key = action.op == "associateCamera" ? "camera" : "lens"
                guard let ref = action.ref, !ref.isEmpty else {
                    throw NativeAccountRecordError.validation("Choose the \(key) for this action.")
                }
                if ref != lookup("capture.\(key)") { output.capture[key] = ref }
            case "setExif":
                guard let key = action.field, NativeGalleryBatchContext.exifFields.contains(key) else {
                    throw NativeAccountRecordError.validation("Choose an EXIF field for this action.")
                }
                if canSet(String(describing: output.exif[key] ?? lookup("exif.\(key)")), action),
                    value != lookup("exif.\(key)")
                {
                    output.exif[key] = try exifValue(value, key: key)
                }
            case "projectCaptureToExif":
                let projected = project(records: records, changed: output.capture)
                for (key, value) in projected
                where canSet(
                    String(describing: output.exif[key] ?? lookup("exif.\(key)")), action
                ) {
                    if !NSDictionary(dictionary: [key: value]).isEqual(to: [key: exif[key] ?? NSNull()]) {
                        output.exif[key] = value
                    }
                }
            default: break
            }
        }
        return output
    }

    private func canSet(_ previous: String, _ action: GalleryBatchAction) -> Bool {
        !["ifEmpty", "fill"].contains(action.mode ?? "")
            || previous.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
    }

    private func render(_ template: String) -> String {
        template.replacing(/\{\{\s*([\w.]+)\s*\}\}/) { match in lookup(String(match.1)) }
    }

    private func exifValue(_ value: String, key: String) throws -> Any {
        if value.isEmpty { return NSNull() }
        if key == "dateTimeOriginal" { return try ATProtoDate(value).rawValue }
        guard NativeGalleryBatchContext.numericExif.contains(key) else { return value }
        let fraction = value.split(separator: "/")
        let amount =
            if fraction.count == 2, let numerator = Double(fraction[0]), let denominator = Double(fraction[1])
            {
                numerator / denominator
            } else { Double(value) }
        guard let amount, amount.isFinite, amount >= 0,
            let scaled = Int(exactly: (amount * 1_000_000).rounded())
        else { throw NativeAccountRecordError.validation("Enter a valid number for EXIF \(key).") }
        return scaled
    }

    private func project(records: [String: NativeAccountRecord], changed: [String: Any]) -> [String: Any] {
        func linked(_ key: String) -> NativeAccountRecord? {
            records[changed[key] as? String ?? lookup("capture.\(key)")]
        }
        let camera = linked("camera").flatMap { records[$0.field("type")] }?.fields ?? [:]
        let lens = linked("lens").flatMap { records[$0.field("type")] }?.fields ?? [:]
        let stock = linked("filmRoll").flatMap { records[$0.field("stock")] }?.fields ?? [:]
        var values: [String: Any] = [:]
        values["make"] = camera["make"]
        values["model"] = camera["model"]
        values["lensMake"] = lens["make"]
        values["lensModel"] = lens["model"]
        values["focalLengthIn35mmFormat"] = lens["focalLength35mm"] ?? lens["focalLengthMin"]
        values["fNumber"] = lens["maxAperture"]
        if let iso = stock["iso"] as? Double { values["iSO"] = Int(exactly: (iso * 1_000_000).rounded()) }
        return values
    }
}

private func batchString(_ value: JSONValue) -> String {
    switch value {
    case .string(let text): text
    case .number(let number): Int(exactly: number).map(String.init) ?? String(number)
    case .bool(let boolean): String(boolean)
    case .array(let items): items.map(batchString).joined(separator: ",")
    default: ""
    }
}
