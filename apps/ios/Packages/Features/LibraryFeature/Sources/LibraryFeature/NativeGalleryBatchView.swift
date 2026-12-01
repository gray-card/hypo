import Foundation
import HypoLexicon
import SwiftUI

struct NativeGalleryBatchView: View {
    @Environment(\.dismiss) private var dismiss
    let gallery: NativeAccountRecord
    let photos: [NativeAccountRecord]
    let repo: String
    let store: NativeAccountRecords
    let onApplied: () async -> Void
    @State private var selected: Set<String>
    @State private var rule = GalleryBatchRule.altPreset
    @State private var saved: [NativeAccountRecord] = []
    @State private var savedRule: NativeAccountRecord?
    @State private var supporting: [NativeAccountRecord]?
    @State private var preview: GalleryBatchPreview?
    @State private var message: String?
    @State private var working = false
    @State private var confirm = false

    init(
        gallery: NativeAccountRecord, photos: [NativeAccountRecord], repo: String,
        store: NativeAccountRecords,
        onApplied: @escaping () async -> Void
    ) {
        self.gallery = gallery
        self.photos = photos
        self.repo = repo
        self.store = store
        self.onApplied = onApplied
        _selected = State(initialValue: Set(photos.map(\.uri)))
    }

    var body: some View {
        NavigationStack {
            Form {
                Section {
                    Menu {
                        Button("Fill missing alt text") { choose(.altPreset) }
                        Button("Fill EXIF from equipment") { choose(.equipmentPreset) }
                        ForEach(saved) { entry in
                            Button(entry.title) {
                                if let rule = try? JSONDecoder().decode(
                                    GalleryBatchRule.self, from: entry.data)
                                {
                                    choose(rule, saved: entry)
                                }
                            }
                        }
                        Button("New rule") { choose(.init(actions: [.init()])) }
                    } label: {
                        LabeledContent("Rule", value: rule.name.isEmpty ? "New rule" : rule.name)
                    }
                    NavigationLink {
                        NativeBatchPhotoSelection(photos: photos, selected: $selected)
                    } label: {
                        LabeledContent("Photos", value: "\(selected.count) selected")
                    }
                }
                DisclosureGroup("Edit rule") {
                    TextField("Rule name", text: $rule.name)
                    NativeBatchConditions(condition: $rule.when)
                    ForEach(Array(rule.actions.indices), id: \.self) { index in
                        if rule.actions.indices.contains(index) {
                            DisclosureGroup("Action \(index + 1)") {
                                NativeBatchActionEditor(
                                    action: $rule.actions[index], repo: repo, store: store)
                                Button("Remove action", role: .destructive) { rule.actions.remove(at: index) }
                            }
                        }
                    }
                    Button("Add action", systemImage: "plus.circle") { rule.actions.append(.init()) }
                    Button(savedRule == nil ? "Save rule" : "Update saved rule") { Task { await saveRule() } }
                        .disabled(
                            working || rule.name.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
                                || rule.actions.isEmpty || savedRule?.pending == true)
                }
                if let message { Text(message).foregroundStyle(.secondary) }
                if let preview {
                    Section("Preview") {
                        if preview.summaries.isEmpty {
                            Text("No matching changes.").foregroundStyle(.secondary)
                        }
                        ForEach(preview.summaries) { item in
                            LabeledContent(item.title, value: item.fields.joined(separator: ", "))
                        }
                    }
                }
                Section {
                    Button("Preview changes") { Task { await makePreview() } }
                        .disabled(working || selected.isEmpty)
                    if let preview, !preview.changes.isEmpty {
                        Button("Apply changes") { confirm = true }.disabled(working)
                    }
                }
            }
            .navigationTitle("Batch edit")
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("Done") { dismiss() }.disabled(working)
                }
            }
            .interactiveDismissDisabled(working)
            .onChange(of: selected) { preview = nil }
            .onChange(of: ruleFingerprint) { preview = nil }
            .confirmationDialog("Apply the previewed changes?", isPresented: $confirm) {
                Button("Apply and save") { Task { await apply() } }
            }
            .task { await loadSaved() }
        }
    }

    private var ruleFingerprint: Data? {
        let encoder = JSONEncoder()
        encoder.outputFormatting = .sortedKeys
        return try? encoder.encode(rule)
    }

    private func choose(_ rule: GalleryBatchRule, saved: NativeAccountRecord? = nil) {
        self.rule = rule
        savedRule = saved
        preview = nil
        message = nil
    }

    private func loadSaved() async {
        let collection = GalleryBatchRule.collection
        try? await store.updateCache(repo: repo, collection: collection)
        let rules = (try? await store.cached(repo: repo, collection: collection)) ?? []
        saved = rules.filter { ["", "gallery", "selection"].contains($0.field("scope")) }
    }

    private func saveRule() async {
        guard !working else { return }
        working = true
        defer { working = false }
        do {
            if savedRule == nil {
                rule.createdAt = ATProtoDate(Date())
            } else {
                rule.updatedAt = ATProtoDate(Date())
            }
            savedRule = try await store.save(
                repo: repo, collection: GalleryBatchRule.collection,
                existing: savedRule, data: JSONEncoder().encode(rule))
            await loadSaved()
            message = "Rule saved."
        } catch { message = error.localizedDescription }
    }

    private func makePreview() async {
        guard !working else { return }
        working = true
        message = nil
        preview = nil
        defer { working = false }
        do {
            if supporting == nil, needsSupportingRecords {
                let store = store
                let repo = repo
                supporting = try await withThrowingTaskGroup(of: [NativeAccountRecord].self) { group in
                    for collection in NativeGalleryBatchContext.supportingCollections {
                        group.addTask {
                            try await store.updateCache(repo: repo, collection: collection)
                            return try await store.cached(repo: repo, collection: collection)
                        }
                    }
                    var list: [NativeAccountRecord] = []
                    for try await records in group { list += records }
                    return list
                }
            }
            let context = NativeGalleryBatchContext(
                gallery: gallery, photos: photos, records: supporting ?? [])
            let rule = rule
            let selected = selected
            preview = try await Task.detached(priority: .userInitiated) {
                try context.preview(rule, selected: selected)
            }.value
        } catch { message = error.localizedDescription }
    }

    private var needsSupportingRecords: Bool {
        if rule.actions.contains(where: {
            ["setExif", "associateCamera", "associateLens", "projectCaptureToExif"].contains($0.op)
        }) {
            return true
        }
        guard let text = ruleFingerprint.flatMap({ String(data: $0, encoding: .utf8) }) else { return false }
        return ["exif.", "capture.", "gear."].contains { text.contains($0) }
    }

    private func apply() async {
        guard !working, let preview, !preview.changes.isEmpty else { return }
        working = true
        defer { working = false }
        do {
            try await store.saveBatch(repo: repo, changes: preview.changes)
            await onApplied()
            dismiss()
        } catch {
            message = error.localizedDescription
            supporting = nil
            self.preview = nil
        }
    }
}

struct NativeBatchPhotoSelection: View {
    let photos: [NativeAccountRecord]
    @Binding var selected: Set<String>

    var body: some View {
        List {
            Button(selected.count == photos.count ? "Deselect all" : "Select all") {
                selected = selected.count == photos.count ? [] : Set(photos.map(\.uri))
            }
            ForEach(Array(photos.enumerated()), id: \.element.uri) { index, photo in
                Toggle(
                    photo.title == "Untitled" ? "Photo \(index + 1)" : photo.title,
                    isOn: Binding(
                        get: { selected.contains(photo.uri) },
                        set: { if $0 { selected.insert(photo.uri) } else { selected.remove(photo.uri) } }))
            }
        }
        .navigationTitle("Select photos")
    }
}

private struct NativeBatchConditions: View {
    @Binding var condition: GalleryBatchCondition

    var body: some View {
        if condition.operator != nil {
            Picker(
                "Match",
                selection: Binding(
                    get: { condition.operator ?? "and" },
                    set: {
                        condition.operator = $0
                        if $0 == "not" {
                            condition.operands = [
                                condition.operands?.first ?? .init(field: "photo.alt", op: "empty")
                            ]
                        }
                    })
            ) {
                Text("All conditions").tag("and")
                Text("Any condition").tag("or")
                Text("Negate condition").tag("not")
            }
            let operands = Binding(get: { condition.operands ?? [] }, set: { condition.operands = $0 })
            ForEach(Array(operands.wrappedValue.indices), id: \.self) { index in
                if operands.wrappedValue.indices.contains(index) {
                    DisclosureGroup("Condition \(index + 1)") {
                        NativeBatchConditions(condition: operands[index])
                        if condition.operator != "not" {
                            Button("Remove condition", role: .destructive) {
                                condition.operands?.remove(at: index)
                            }
                        }
                    }
                }
            }
            if condition.operator != "not" {
                Button("Add condition") {
                    condition.operands = (condition.operands ?? []) + [.init(field: "photo.alt", op: "empty")]
                }
                Button("Add group") {
                    condition.operands = (condition.operands ?? []) + [.init(operator: "and", operands: [])]
                }
            }
        } else {
            TextField(
                "Field (such as photo.alt)",
                text: Binding(
                    get: { condition.field ?? "" }, set: { condition.field = $0 }))
            Picker(
                "Comparison", selection: Binding(get: { condition.op ?? "empty" }, set: { condition.op = $0 })
            ) {
                ForEach(
                    [
                        "empty", "notEmpty", "eq", "neq", "contains", "startsWith", "endsWith",
                        "matches", "gt", "gte", "lt", "lte", "in", "exists", "notExists",
                    ], id: \.self
                ) { Text($0).tag($0) }
            }
            if condition.op == "matches" {
                TextField(
                    "Regular expression",
                    text: Binding(
                        get: { condition.pattern ?? "" }, set: { condition.pattern = $0 }))
            } else if !["empty", "notEmpty", "exists", "notExists"].contains(condition.op ?? "") {
                TextField(
                    condition.op == "in" ? "Comma-separated values" : "Value",
                    text: Binding(
                        get: { editableBatchValue(condition.value) },
                        set: {
                            condition.value =
                                condition.op == "in"
                                ? .array(
                                    $0.split(separator: ",").map {
                                        .string($0.trimmingCharacters(in: .whitespaces))
                                    })
                                : .string($0)
                        }))
            }
        }
    }
}

private struct NativeBatchActionEditor: View {
    @Binding var action: GalleryBatchAction
    let repo: String
    let store: NativeAccountRecords

    var body: some View {
        Picker("Action", selection: $action.op) {
            ForEach(GalleryBatchAction.titles.keys.sorted(), id: \.self) {
                Text(GalleryBatchAction.titles[$0] ?? $0).tag($0)
            }
        }
        if action.op == "setExif" {
            Picker("EXIF field", selection: Binding(get: { action.field ?? "" }, set: { action.field = $0 }))
            {
                Text("Choose").tag("")
                ForEach(NativeGalleryBatchContext.exifFields, id: \.self) { Text($0).tag($0) }
            }
        }
        if action.op == "associateCamera" || action.op == "associateLens" {
            let gear = action.op == "associateCamera" ? "camera" : "lens"
            NavigationLink {
                NativeReferencePicker(
                    field: .init(
                        key: gear, label: gear.capitalized,
                        collection: "app.graycard.instance.\(gear)"), repo: repo, store: store,
                    values: Binding(get: { action.ref.map { [$0] } ?? [] }, set: { action.ref = $0.first }))
            } label: {
                LabeledContent(gear.capitalized, value: action.ref == nil ? "Choose" : "Linked")
            }
        } else {
            if action.op != "projectCaptureToExif" {
                TextField(
                    "Value or template",
                    text: Binding(
                        get: { editableBatchValue(action.value) }, set: { action.value = .string($0) }),
                    axis: .vertical)
            }
            Toggle(
                "Only fill empty fields",
                isOn: Binding(
                    get: { ["fill", "ifEmpty"].contains(action.mode ?? "") },
                    set: { action.mode = $0 ? "ifEmpty" : "overwrite" }))
        }
    }
}

private func editableBatchValue(_ value: JSONValue?) -> String {
    switch value {
    case .string(let text): text
    case .array(let values): values.map { editableBatchValue($0) }.joined(separator: ",")
    case .number(let number): String(number)
    case .bool(let boolean): String(boolean)
    default: ""
    }
}
