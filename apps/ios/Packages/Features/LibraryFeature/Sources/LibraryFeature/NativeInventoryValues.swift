import Foundation
import HypoLexicon

enum InventoryValueStyle {
    case wire, scaled, strings, integers, scaledList, measure(String)

    init(key: String, definition: [String: JSONValue], type: String) {
        if type == "integer", case .string(let description)? = definition["description"],
            description.hasPrefix("Fixed-point number scaled by 1,000,000")
        {
            self = .scaled; return
        }
        if type == "array", case .object(let item)? = definition["items"] {
            switch item["type"] {
            case .string("string"):
                self = item["format"] == .string("at-uri") ? .wire : .strings
                return
            case .string("integer"): self = .integers; return
            case .string("ref") where item["ref"] == .string("app.graycard.defs#scaledInteger"):
                self = .scaledList; return
            default: break
            }
        }
        let units = ["maxAperture": "f-number", "defaultTemperature": "celsius", "factorStops": "stop"]
        if key == "pushPull", definition["ref"] == .string("app.graycard.defs#measure") {
            self = .measure("stop"); return
        }
        if type == "object", let unit = units[key] { self = .measure(unit); return }
        self = .wire
    }

    func display(_ value: JSONValue) -> String? {
        switch (self, value) {
        case (.scaled, .number(let number)):
            return Self.displayNumber(number / 1_000_000)
        case (.strings, .array(let list)):
            return list.compactMap { if case .string(let text) = $0 { text } else { nil } }.joined(
                separator: ", ")
        case (.integers, .array(let list)), (.scaledList, .array(let list)):
            let scale = if case .scaledList = self { 1_000_000.0 } else { 1.0 }
            return list.compactMap { item in
                if case .number(let number) = item { return Self.displayNumber(number / scale) }
                return nil
            }.joined(separator: ", ")
        case (.measure, .object(let measurement)):
            guard case .number(let number)? = measurement["value"] else { return nil }
            let scale = if case .number(let scale)? = measurement["scale"], scale > 0 { scale } else { 1.0 }
            return Self.displayNumber(number / scale)
        default: return nil
        }
    }

    func parse(_ text: String) throws -> JSONValue? {
        switch self {
        case .wire: return nil
        case .scaled: return try Self.scaledValue(text, scale: 1_000_000)
        case .strings: return .array(Self.parts(text).map(JSONValue.string))
        case .integers:
            return .array(try Self.parts(text).map { try Self.scaledValue($0, scale: 1) })
        case .scaledList:
            return .array(try Self.parts(text).map { try Self.scaledValue($0, scale: 1_000_000) })
        case .measure(let unit):
            return .object([
                "value": try Self.scaledValue(text, scale: 1_000), "unit": .string(unit),
                "scale": .number(1_000),
            ])
        }
    }

    private static func displayNumber(_ value: Double) -> String {
        Int(exactly: value).map(String.init) ?? String(value)
    }

    private static func parts(_ text: String) -> [String] {
        text.split(separator: ",").map { $0.trimmingCharacters(in: .whitespacesAndNewlines) }.filter {
            !$0.isEmpty
        }
    }

    private static func scaledValue(_ raw: String, scale: Double) throws -> JSONValue {
        var text = raw.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
        if text.hasPrefix("f/") { text = String(text.dropFirst(2)) }
        if text.hasSuffix("s") { text.removeLast() }
        if text.hasSuffix("mm") { text.removeLast(2) }
        let pieces = text.split(separator: "/").map { $0.trimmingCharacters(in: .whitespaces) }
        let value: Double?
        if pieces.count == 2, let numerator = Double(pieces[0]), let denominator = Double(pieces[1]) {
            value = numerator / denominator
        } else {
            value = Double(text.trimmingCharacters(in: .whitespaces))
        }
        if let value, value.isFinite {
            let scaled = scale == 1 ? value : (value * scale).rounded()
            if let integer = Int(exactly: scaled), let exact = Double(exactly: integer) {
                return .number(exact)
            }
        }
        throw NativeAccountRecordError.validation("Use a number or fraction for this measurement.")
    }
}
