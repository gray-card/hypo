import Foundation
import HypoLexicon
import SwiftUI

enum NativeDevelopmentFields {
    static let choices = [
        "process": ["bw", "monobath", "c41", "e6", "ecn2", "reversal-bw", "other"],
        "tankType": ["tank", "tray", "rotary", "dip-and-dunk", "roller-transport", "other"],
        "developmentLocation": ["home", "lab", "other"],
    ]

    static let snapshotKeys: Set<String> = ["name", "process", "tankType", "steps", "notes"]

    static func snapshot(_ record: NativeAccountRecord) throws -> [String: JSONValue] {
        try JSONDecoder().decode([String: JSONValue].self, from: record.data)
            .filter { snapshotKeys.contains($0.key) }
    }

    static func stageTitle(_ fields: [String: JSONValue]) -> String {
        if case .string(let name) = fields["name"], !name.isEmpty { return name }
        if case .array(let roles) = fields["roles"], case .string(let role) = roles.first {
            return title(role)
        }
        if case .string(let kind) = fields["kind"] { return title(kind) }
        return "Stage"
    }

    static func title(_ value: String) -> String {
        value.replacingOccurrences(of: "-", with: " ").capitalized
    }
}

struct DevelopmentStageDraft: Identifiable {
    let id = UUID()
    var fields: [String: JSONValue] = ["roles": .array([]), "kind": .string("chemical-bath")]
}

struct NativeDevelopmentStages: View {
    @Binding var stages: [DevelopmentStageDraft]
    let isSession: Bool
    let repo: String
    let store: NativeAccountRecords

    var body: some View {
        Section("Processing stages") {
            ForEach($stages) { $stage in
                NavigationLink(NativeDevelopmentFields.stageTitle(stage.fields)) {
                    NativeDevelopmentStageEditor(
                        fields: $stage.fields, isSession: isSession, repo: repo, store: store)
                }
            }
            .onDelete { stages.remove(atOffsets: $0) }
            .onMove { stages.move(fromOffsets: $0, toOffset: $1) }
            Button("Add stage", systemImage: "plus.circle") { stages.append(.init()) }
                .disabled(stages.count >= 64)
        }
    }
}

private struct NativeDevelopmentStageEditor: View {
    @Binding var fields: [String: JSONValue]
    let isSession: Bool
    let repo: String
    let store: NativeAccountRecords

    var body: some View {
        Form {
            Section {
                TextField("Stage name", text: string("name"))
                choice(
                    "Stage kind", key: "kind",
                    options: [
                        "chemical-bath", "water-bath", "rinse", "wash", "rem-jet-removal", "re-exposure",
                        "drain", "dry", "other",
                    ])
                NavigationLink {
                    roles
                } label: {
                    LabeledContent(
                        "Chemistry roles",
                        value: references("roles").wrappedValue.map(NativeDevelopmentFields.title)
                            .joined(separator: ", "))
                }
                link(
                    "Chemistry", key: "chemistries", collection: "app.graycard.instance.chemistry",
                    multiple: true)
                TextField("Dilution", text: string("dilution"))
                TextField(
                    isSession ? "Reference time (seconds)" : "Planned time (seconds)",
                    text: number("publishedTimeSeconds"))
                TextField("Target temperature (°C)", text: measurement("temperatureSetpoint"))
            }
            if isSession {
                Section("Actual results") {
                    TextField("Planned time (seconds)", text: number("plannedTimeSeconds"))
                    TextField("Actual time (seconds)", text: number("actualTimeSeconds"))
                    TextField("Actual temperature (°C)", text: measurement("actualTemperature"))
                    choice(
                        "Time basis", key: "timeBasis",
                        options: ["published", "recipe-interpolation", "general-estimate", "manual"])
                    DateInventoryControl(label: "Started at", value: string("startedAt"))
                    DateInventoryControl(label: "Finished at", value: string("finishedAt"))
                    choice(
                        "Bath disposition", key: "disposition",
                        options: [
                            "one-shot-discarded", "discarded", "returned-to-stock", "retained", "replenished",
                            "exhausted", "not-applicable", "unknown",
                        ])
                }
            }
            DisclosureGroup("Agitation") {
                choice(
                    "Method", key: "agitationMethod",
                    options: [
                        "none", "inversion", "rotary", "swizzle-stick", "tray-rocking", "dip-and-dunk",
                        "roller-transport", "nitrogen-burst", "manual", "other",
                    ])
                TextField("Initial agitation (seconds)", text: agitation("initialSec"))
                TextField("Repeat every (seconds)", text: agitation("everySec"))
                TextField("Agitate for (seconds)", text: agitation("forSec"))
                TextField("Inversions per cycle", text: agitation("inversions"))
                Toggle(
                    "Continuous",
                    isOn: .init(
                        get: { schedule["continuous"] == .bool(true) },
                        set: { updateSchedule("continuous", value: $0 ? .bool(true) : nil) }))
                TextField("Agitation notes", text: agitation("note"))
            }
            DisclosureGroup("More details") {
                link("Catalog recipe", key: "recipe", collection: "app.graycard.catalog.devRecipe")
                TextField("Working volume (mL)", text: number("volumeMl"))
                TextField("Notes", text: string("notes"), axis: .vertical)
            }
        }
        .navigationTitle(NativeDevelopmentFields.stageTitle(fields))
    }

    private var roles: some View {
        let selected = references("roles")
        let options = [
            "pre-soak", "film-developer", "paper-developer", "first-developer", "color-developer",
            "reversal-bath",
            "stop", "bleach", "fixer", "conditioner", "pre-bleach", "stabilizer", "wash", "wash-aid",
            "clearing-agent",
            "hardener", "toner", "wetting-agent", "final-rinse", "sensitizer", "intensifier", "reducer",
            "other",
        ]
        return List(Array(Set(options + selected.wrappedValue)).sorted(), id: \.self) { role in
            Toggle(
                NativeDevelopmentFields.title(role),
                isOn: .init(
                    get: { selected.wrappedValue.contains(role) },
                    set: { include in
                        if include {
                            selected.wrappedValue.append(role)
                        } else {
                            selected.wrappedValue.removeAll { $0 == role }
                        }
                    }))
        }
        .navigationTitle("Chemistry roles")
    }

    private func link(_ label: String, key: String, collection: String, multiple: Bool = false) -> some View {
        let values: Binding<[String]> =
            multiple
            ? references(key)
            : .init(
                get: { string(key).wrappedValue.isEmpty ? [] : [string(key).wrappedValue] },
                set: { string(key).wrappedValue = $0.first ?? "" })
        return NavigationLink {
            NativeReferencePicker(
                field: .init(key: key, label: label, collection: collection, multiple: multiple),
                repo: repo, store: store, values: values)
        } label: {
            LabeledContent(
                label, value: values.wrappedValue.isEmpty ? "Choose" : "\(values.wrappedValue.count) linked")
        }
    }

    private func choice(_ label: String, key: String, options: [String]) -> some View {
        let binding = string(key)
        return Picker(label, selection: binding) {
            Text("Unspecified").tag("")
            ForEach(Array(Set(options + [binding.wrappedValue]).subtracting([""])).sorted(), id: \.self) {
                Text(NativeDevelopmentFields.title($0)).tag($0)
            }
        }
    }

    private func references(_ key: String) -> Binding<[String]> {
        .init(
            get: {
                guard case .array(let items) = fields[key] else { return [] }
                return items.compactMap { if case .string(let text) = $0 { text } else { nil } }
            },
            set: { fields[key] = .array($0.map(JSONValue.string)) })
    }

    private func string(_ key: String) -> Binding<String> {
        .init(get: { text(fields[key]) }, set: { fields[key] = $0.isEmpty ? nil : .string($0) })
    }

    private func number(_ key: String) -> Binding<String> {
        .init(get: { text(fields[key]) }, set: { fields[key] = numericValue($0) })
    }

    private func measurement(_ key: String) -> Binding<String> {
        let style = InventoryValueStyle.measure("celsius")
        return .init(
            get: {
                guard let value = fields[key] else { return "" }
                return style.display(value) ?? text(value)
            },
            set: {
                fields[key] = $0.isEmpty ? nil : ((try? style.parse($0)) ?? .string($0))
            })
    }

    private var schedule: [String: JSONValue] {
        if case .object(let value) = fields["agitationScheme"] { return value }
        return [:]
    }

    private func agitation(_ key: String) -> Binding<String> {
        .init(
            get: { text(schedule[key]) },
            set: {
                updateSchedule(
                    key, value: key == "note" ? ($0.isEmpty ? nil : .string($0)) : numericValue($0))
            })
    }

    private func updateSchedule(_ key: String, value: JSONValue?) {
        var result = schedule
        result[key] = value
        fields["agitationScheme"] = result.isEmpty ? nil : .object(result)
    }

    private func numericValue(_ text: String) -> JSONValue? {
        if text.isEmpty { return nil }
        if let integer = Int(text), let exact = Double(exactly: integer) { return .number(exact) }
        return .string(text)
    }

    private func text(_ value: JSONValue?) -> String {
        switch value {
        case .string(let text): text
        case .number(let value): Int(exactly: value).map(String.init) ?? String(value)
        default: ""
        }
    }
}

struct NativeDevelopmentRecordsView: View {
    let repo: String
    let store: NativeAccountRecords

    var body: some View {
        List {
            NavigationLink("Development sequences") {
                NativeInventoryList(kind: .developmentPlans, repo: repo, store: store)
            }
            NavigationLink("Development history") {
                NativeInventoryList(kind: .developmentSessions, repo: repo, store: store)
            }
        }
        .navigationTitle("Development")
    }
}
