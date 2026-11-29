import Foundation
import HypoLexicon
import PhotosUI
import SwiftUI

struct NativeInventoryEditor: View {
    @Environment(\.dismiss) private var dismiss
    let kind: InventoryKind
    let repo: String
    let store: NativeAccountRecords
    let original: NativeAccountRecord?
    let seed: [String: JSONValue]
    let onSave: (NativeAccountRecord) async -> Void
    private let fields: [InventoryField]
    private let supportsImage: Bool
    @State private var inputs: [String: String] = [:]
    @State private var selectedImage: PhotosPickerItem?
    @State private var removeImage = false
    @State private var hasImage = false
    @State private var modelEditor: InventoryKind?
    @State private var saving = false
    @State private var failure: String?
    @State private var dirty: Set<String> = []
    @State private var developmentStages: [DevelopmentStageDraft] = []
    @State private var confirmsSequenceCopy = false

    init(
        kind: InventoryKind, repo: String, store: NativeAccountRecords, original: NativeAccountRecord?,
        seed: [String: JSONValue], onSave: @escaping (NativeAccountRecord) async -> Void
    ) {
        self.kind = kind
        self.repo = repo
        self.store = store
        self.original = original
        self.seed = seed
        self.onSave = onSave
        let descriptors = kind.fields
        fields = descriptors.filter {
            $0.type != "blob" && (seed[$0.key] == nil || !["subject", "gallery"].contains($0.key))
        }
        supportsImage = descriptors.contains { $0.key == "image" }
    }

    var body: some View {
        NavigationStack {
            Form {
                Section {
                    if original == nil, let domain = NativeCatalogPresets.domains[kind.collection] {
                        NavigationLink("Browse catalog presets") {
                            NativeCatalogPresets(domain: domain) { values in applyPreset(values) }
                        }
                    }
                    ForEach(fields.filter { $0.required || $0.basicOrder != nil || $0.key == "notes" }) {
                        field in
                        if shows(field) { control(field) }
                    }
                    if isDevelopmentSession, showsHomeFields, !inputs["developmentPlan", default: ""].isEmpty
                    {
                        Button("Copy sequence stages") { confirmsSequenceCopy = true }
                    }
                }
                if kind == .developmentPlans || (isDevelopmentSession && showsHomeFields) {
                    NativeDevelopmentStages(
                        stages: $developmentStages, isSession: isDevelopmentSession, repo: repo, store: store)
                }
                let advanced = fields.filter { !$0.required && $0.basicOrder == nil && $0.key != "notes" }
                if !advanced.isEmpty {
                    DisclosureGroup("More details") {
                        ForEach(advanced) { field in if shows(field) { control(field) } }
                    }
                }
                if supportsImage, store.uploadGalleryBlob != nil {
                    DisclosureGroup("Record photo") {
                        PhotosPicker(selection: $selectedImage, matching: .images) {
                            Label("Choose photo", systemImage: "photo")
                        }
                        if selectedImage != nil { Text("Photo selected").font(.footnote) }
                        if hasImage { Toggle("Remove current photo", isOn: $removeImage) }
                    }
                }
                if let failure { Text(failure).foregroundStyle(.red) }
            }
            .navigationTitle(original == nil ? "Add record" : "Edit record")
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("Cancel") { dismiss() }.disabled(saving)
                }
                #if os(iOS)
                    if kind == .developmentPlans || isDevelopmentSession {
                        ToolbarItem(placement: .secondaryAction) { EditButton() }
                    }
                #endif
                ToolbarItem(placement: .confirmationAction) {
                    Button("Save") { Task { await save() } }.disabled(saving)
                }
            }
            .interactiveDismissDisabled(saving)
            .confirmationDialog("Replace the stages in this log?", isPresented: $confirmsSequenceCopy) {
                Button("Copy sequence stages") { Task { await copySequence() } }
            }
            .sheet(item: $modelEditor) { catalog in
                NativeInventoryEditor(kind: catalog, repo: repo, store: store, original: nil, seed: [:]) {
                    model in
                    binding(kind.modelKey).wrappedValue = model.uri
                }
            }
        }
        .onAppear { if inputs.isEmpty { initialize() } }
    }

    private var isDevelopmentSession: Bool { kind == .developmentSessions }
    private var showsHomeFields: Bool { inputs["developmentLocation"] != "lab" }

    private func shows(_ field: InventoryField) -> Bool {
        guard isDevelopmentSession else { return true }
        if ["lab", "labService"].contains(field.key) { return !showsHomeFields }
        if ["tankType", "developmentPlan"].contains(field.key) { return showsHomeFields }
        return true
    }

    private func selectedDevelopmentPlan() async throws -> [String: JSONValue] {
        let uri = inputs["developmentPlan", default: ""]
        let collection = InventoryKind.developmentPlans.collection
        let records = try await store.cached(repo: repo, collection: collection)
        guard let plan = records.first(where: { $0.uri == uri }) else {
            throw NativeAccountRecordError.validation("Choose an available development sequence.")
        }
        return try NativeDevelopmentFields.snapshot(plan)
    }

    private func copySequence() async {
        do {
            let snapshot = try await selectedDevelopmentPlan()
            for key in ["process", "tankType"] {
                if case .string(let value) = snapshot[key] { binding(key).wrappedValue = value }
            }
            loadStages(snapshot["steps"])
        } catch { failure = error.localizedDescription }
    }

    private func loadStages(_ value: JSONValue?) {
        guard case .array(let values) = value else { developmentStages = []; return }
        developmentStages = values.compactMap {
            if case .object(let fields) = $0 { .init(fields: fields) } else { nil }
        }
    }

    @ViewBuilder
    private func control(_ field: InventoryField) -> some View {
        if let target = field.target, field.format == "at-uri" || field.isURIList {
            NavigationLink {
                reference(field, collection: target)
            } label: {
                LabeledContent(
                    field.label, value: referenceValues(field).isEmpty ? "Choose" : "Linked")
            }
            if field.key == kind.modelKey, let catalog = kind.catalog {
                Button("Add catalog model", systemImage: "plus.circle") { modelEditor = catalog }
            }
        } else if !field.options.isEmpty {
            Picker(field.label, selection: binding(field.key)) {
                Text("Unspecified").tag("")
                let current = inputs[field.key, default: ""]
                if !current.isEmpty, !field.options.contains(current) { Text(current).tag(current) }
                ForEach(field.options, id: \.self) {
                    Text($0.replacingOccurrences(of: "-", with: " ")).tag($0)
                }
            }
        } else if field.format == "datetime" {
            DateInventoryControl(label: field.label, value: binding(field.key))
        } else if field.type == "boolean" {
            Picker(field.label, selection: binding(field.key)) {
                Text("Unspecified").tag("")
                Text("Yes").tag("true")
                Text("No").tag("false")
            }
        } else {
            TextField(
                field.label, text: binding(field.key), axis: field.key == "notes" ? .vertical : .horizontal)
        }
    }

    private func reference(_ field: InventoryField, collection: String) -> some View {
        let value = binding(field.key)
        return NativeReferencePicker(
            field: .init(
                key: field.key, label: field.label, collection: collection, multiple: field.isURIList),
            repo: repo, store: store,
            values: .init(
                get: { referenceValues(field) },
                set: {
                    if field.isURIList {
                        let encoded = try? JSONEncoder().encode($0)
                        value.wrappedValue = encoded.flatMap { String(data: $0, encoding: .utf8) } ?? ""
                    } else {
                        value.wrappedValue = $0.first ?? ""
                    }
                }))
    }

    private func referenceValues(_ field: InventoryField) -> [String] {
        let value = inputs[field.key, default: ""]
        if field.isURIList { return (try? JSONDecoder().decode([String].self, from: Data(value.utf8))) ?? [] }
        return value.isEmpty ? [] : [value]
    }

    private func binding(_ key: String) -> Binding<String> {
        .init(
            get: { inputs[key, default: ""] },
            set: {
                inputs[key] = $0; dirty.insert(key)
            })
    }

    private func initialize() {
        let original =
            original.flatMap { try? JSONDecoder().decode([String: JSONValue].self, from: $0.data) } ?? [:]
        hasImage = original["image"] != nil
        let initial = original.merging(seed) { _, value in value }
        loadStages(initial["steps"])
        inputs = Dictionary(
            uniqueKeysWithValues: fields.compactMap { field in
                guard let value = initial[field.key] else { return nil }
                if let text = field.valueStyle.display(value) { return (field.key, text) }
                if case .string(let text) = value { return (field.key, text) }
                guard let data = try? JSONEncoder().encode(value),
                    let text = String(data: data, encoding: .utf8)
                else { return nil }
                return (field.key, text)
            })
    }

    private func applyPreset(_ values: [String: JSONValue]) {
        let fieldsByKey = Dictionary(uniqueKeysWithValues: fields.map { ($0.key, $0) })
        let portable = ["make", "model", "brand", "name", "iso", "format", "mount", "alternativeNames"]
        for key in portable {
            guard let field = fieldsByKey[key], let value = values[key] else { continue }
            if let text = field.valueStyle.display(value) {
                binding(key).wrappedValue = text
                continue
            }
            switch (field.type, value) {
            case ("string", .string(let text)): binding(key).wrappedValue = text
            case ("integer", .number(let number)):
                if let integer = Int(exactly: number) { binding(key).wrappedValue = String(integer) }
            case ("array", .array):
                if let data = try? JSONEncoder().encode(value), let text = String(data: data, encoding: .utf8)
                {
                    binding(key).wrappedValue = text
                }
            default: continue
            }
        }
    }

    private func save() async {
        guard !saving else { return }
        saving = true
        defer { saving = false }
        do {
            var record = try values()
            if kind == .printSessions, case .string(let uri)? = record["exposurePlan"],
                record["exposurePlanSnapshot"] == nil || dirty.contains("exposurePlan")
            {
                let plans = try await store.cached(repo: repo, collection: NativePrintPlan.collection)
                guard let plan = plans.first(where: { $0.uri == uri }) else {
                    throw NativeAccountRecordError.validation(
                        "Open the linked print plan before saving this session.")
                }
                let fields = try JSONDecoder().decode([String: JSONValue].self, from: plan.data)
                let snapshotKeys: Set<String> = [
                    "name", "referencePhoto", "imageWidth", "imageHeight",
                    "exposures", "testStrips", "notes",
                ]
                record["exposurePlanSnapshot"] = .object(fields.filter { snapshotKeys.contains($0.key) })
                if record["subject"] == nil { record["subject"] = fields["referencePhoto"] }
                if let decoded = try? JSONDecoder().decode(PrintPlan.self, from: plan.data),
                    let base = decoded.exposures.first(where: { $0.action == .base })
                {
                    if record["grade"] == nil { record["grade"] = base.grade.map(JSONValue.string) }
                    if record["exposureTimeSeconds"] == nil {
                        record["exposureTimeSeconds"] = .number((Double(base.durationMs) / 1_000).rounded())
                    }
                }
            }
            if kind == .printSessions, dirty.contains("exposurePlan"), record["exposurePlan"] == nil {
                record["exposurePlanSnapshot"] = nil
            }
            if let selectedImage, let upload = store.uploadGalleryBlob,
                let image = try await selectedImage.loadTransferable(type: Data.self)
            {
                let prepared = try await Task.detached { try NativePreparedPhoto.prepare(image) }.value
                let blob = try await upload(repo, prepared.data)
                record["image"] = try JSONDecoder().decode(JSONValue.self, from: blob)
            } else if removeImage {
                record["image"] = nil
            }
            if kind == .developmentPlans || (isDevelopmentSession && showsHomeFields) {
                record["steps"] = .array(developmentStages.map { .object($0.fields) })
            }
            if isDevelopmentSession, dirty.contains("developmentPlan") || original == nil {
                if showsHomeFields, record["developmentPlan"] != nil {
                    record["developmentPlanSnapshot"] = .object(try await selectedDevelopmentPlan())
                } else {
                    record["developmentPlanSnapshot"] = nil
                }
            }
            let data = try JSONEncoder().encode(record)
            if isDevelopmentSession {
                if let replacement = try await store.saveDevelopment(
                    repo: repo, existing: original, data: data)
                {
                    await onSave(replacement)
                }
            } else {
                let replacement = try await store.save(
                    repo: repo, collection: kind.collection, existing: original, data: data)
                await onSave(replacement)
            }
            dismiss()
        } catch { failure = error.localizedDescription }
    }

    private func values() throws -> [String: JSONValue] {
        let date = ATProtoDate(Date()).rawValue
        var record =
            try original.map { try JSONDecoder().decode([String: JSONValue].self, from: $0.data) } ?? seed
        record["$type"] = .string(kind.collection)
        if original == nil {
            record["createdAt"] = .string(date)
        } else {
            record["updatedAt"] = .string(date)
        }
        for field in fields where dirty.contains(field.key) || original == nil {
            let value = inputs[field.key, default: ""].trimmingCharacters(in: .whitespacesAndNewlines)
            if value.isEmpty {
                if field.required {
                    throw NativeAccountRecordError.validation("Enter \(field.label.lowercased()).")
                }
                record[field.key] = nil
                continue
            }
            if let converted = try field.valueStyle.parse(value) {
                record[field.key] = converted
                continue
            }
            switch field.type {
            case "string": record[field.key] = .string(value)
            case "integer":
                guard let integer = Int(value), let exact = Double(exactly: integer) else {
                    throw NativeAccountRecordError.validation(
                        "Enter a whole number for \(field.label.lowercased()).")
                }
                record[field.key] = .number(exact)
            case "boolean": record[field.key] = .bool(value == "true")
            default:
                guard let parsed = try? JSONDecoder().decode(JSONValue.self, from: Data(value.utf8)) else {
                    throw NativeAccountRecordError.validation(
                        "Check the format for \(field.label.lowercased()).")
                }
                record[field.key] = parsed
            }
        }
        return record
    }
}

struct DateInventoryControl: View {
    let label: String
    @Binding var value: String

    var body: some View {
        if value.isEmpty {
            Button("Set \(label.lowercased())") { value = ATProtoDate(Date()).rawValue }
        } else {
            DatePicker(
                label,
                selection: Binding(
                    get: { (try? ATProtoDate(value).date) ?? Date() },
                    set: { value = ATProtoDate($0).rawValue }))
            Button("Clear \(label.lowercased())") { value = "" }
        }
    }
}
