import Foundation
import HypoLexicon
import SwiftUI

struct NativeAccountRecordForm: View {
    @Environment(\.dismiss) private var dismiss
    let collection: WorkspaceCollection
    let repo: String
    let store: NativeAccountRecords
    let original: NativeAccountRecord?
    let onSave: (NativeAccountRecord) -> Void
    @State private var name: String
    @State private var notes: String
    @State private var selection: String
    @State private var links: [String: [String]]
    @State private var rows: [WorkspaceFormRow]
    @State private var isSaving = false
    @State private var failure: String?

    init(
        collection: WorkspaceCollection, repo: String, store: NativeAccountRecords,
        original: NativeAccountRecord?, onSave: @escaping (NativeAccountRecord) -> Void
    ) {
        self.collection = collection
        self.repo = repo
        self.store = store
        self.original = original
        self.onSave = onSave
        _name = State(initialValue: collection.nameKey.map { original?.field($0) ?? "" } ?? "")
        _notes = State(initialValue: original?.summary ?? "")
        let choices = Self.choices(collection)
        _selection = State(
            initialValue: choices.map { field in
                let value = original?.field(field.key) ?? ""
                return value.isEmpty ? field.values[0].id : value
            } ?? "")
        _links = State(
            initialValue: Dictionary(
                uniqueKeysWithValues: collection.referenceFields.map { field in
                    let scalar = original?.field(field.key) ?? ""
                    return (
                        field.key,
                        field.multiple
                            ? original?.references(field.key) ?? [] : (scalar.isEmpty ? [] : [scalar])
                    )
                }))
        _rows = State(initialValue: Self.readRows(collection, original: original))
    }

    var body: some View {
        NavigationStack {
            Form {
                Section {
                    if collection.nameKey != nil {
                        TextField(collection == .photo ? "Alt text" : "Name", text: $name)
                    }
                    if collection != .photo {
                        TextField("Notes", text: $notes, axis: .vertical).lineLimit(2...6)
                    }
                    if let field = Self.choices(collection) {
                        Picker(field.title, selection: $selection) {
                            if !field.values.contains(where: { $0.id == selection }) {
                                Text(selection).tag(selection)
                            }
                            ForEach(field.values) { Text($0.title).tag($0.id) }
                        }
                    }
                    if let failure { Text(failure).foregroundStyle(.red) }
                }
                if collection == .setup && original == nil {
                    Text("Publishing makes this setup visible in Discover.").font(.footnote).foregroundStyle(
                        .secondary)
                }
                if !collection.referenceFields.isEmpty {
                    Section("Links") {
                        ForEach(collection.referenceFields) { field in
                            NavigationLink {
                                NativeReferencePicker(
                                    field: field, repo: repo, store: store, values: linksBinding(field))
                            } label: {
                                LabeledContent(
                                    field.label, value: "\(links[field.key, default: []].count) linked")
                            }
                        }
                    }
                }
                if let items = Self.rowsKey(collection) {
                    Section(collection == .scanSetup ? "Components" : "Steps") {
                        ForEach($rows) { $row in
                            DisclosureGroup(row.label.isEmpty ? row.kind.capitalized : row.label) {
                                TextField("Name", text: $row.label)
                                TextField(collection == .scanSetup ? "Role" : "Stage kind", text: $row.kind)
                            }
                        }
                        .onDelete { rows.remove(atOffsets: $0) }
                        .onMove { rows.move(fromOffsets: $0, toOffset: $1) }
                        Button(
                            collection == .scanSetup ? "Add component" : "Add step",
                            systemImage: "plus.circle"
                        ) {
                            rows.append(.init(kind: items == "components" ? "camera" : "capture"))
                        }
                    }
                }
            }
            .navigationTitle(original == nil ? "Add record" : "Edit record")
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("Cancel") { dismiss() }.disabled(isSaving)
                }
                #if os(iOS)
                    if Self.rowsKey(collection) != nil {
                        ToolbarItem(placement: .secondaryAction) { EditButton() }
                    }
                #endif
                ToolbarItem(placement: .confirmationAction) {
                    Button(isSaving ? "Saving…" : "Save") { Task { await save() } }.disabled(isSaving)
                }
            }
            .interactiveDismissDisabled(isSaving)
        }
    }

    private func linksBinding(_ field: WorkspaceReferenceField) -> Binding<[String]> {
        Binding(get: { links[field.key, default: []] }, set: { links[field.key] = $0 })
    }

    private func save() async {
        guard !isSaving else { return }
        isSaving = true
        defer { isSaving = false }
        do {
            let object = try makeRecord()
            let data = try JSONSerialization.data(withJSONObject: object)
            let result = try await store.save(
                repo: repo, collection: collection.rawValue, existing: original, data: data)
            dismiss()
            onSave(result)
        } catch let validation as NativeAccountRecordError { failure = validation.localizedDescription } catch
        { failure = "The changes couldn’t be saved. Try again." }
    }

    private func makeRecord() throws -> [String: Any] {
        let now = ATProtoDate(Date()).rawValue
        var record: [String: Any] = ["$type": collection.rawValue, "createdAt": now]
        if let original {
            record = try JSONSerialization.jsonObject(with: original.data) as? [String: Any] ?? record
            if collection != .photo { record["updatedAt"] = now }
        }
        let trimmed = name.trimmingCharacters(in: .whitespacesAndNewlines)
        if let key = collection.nameKey {
            if key != "alt", key != "label", trimmed.isEmpty {
                throw NativeAccountRecordError.validation("Enter a name.")
            }
            if collection == .gallery, trimmed.utf8.count > 100 || notes.utf8.count > 1000 {
                throw NativeAccountRecordError.validation(
                    "Use up to 100 bytes for a gallery name and 1,000 for its description.")
            }
            record[key] = trimmed.isEmpty ? nil : trimmed
        }
        if collection != .photo { record[collection.notesKey] = notes.isEmpty ? nil : notes }
        if collection == .setup { record["registry"] = "https://hypo.graycard.app/ns/registry/1" }
        if let field = Self.choices(collection) { record[field.key] = selection }
        for field in collection.referenceFields {
            let values = links[field.key, default: []]
            record[field.key] = field.multiple ? (values.isEmpty ? nil : values) : values.first
        }
        if let key = Self.rowsKey(collection) {
            let kindKey = collection == .scanSetup ? "role" : "kind"
            record[key] = try rows.map { try $0.record(kindKey: kindKey) }
        }
        return record
    }

    private static func rowsKey(_ collection: WorkspaceCollection) -> String? {
        switch collection {
        case .scanSetup: "components"
        case .workflowTemplate: "steps"
        default: nil
        }
    }

    private static func readRows(_ collection: WorkspaceCollection, original: NativeAccountRecord?)
        -> [WorkspaceFormRow]
    {
        guard let key = rowsKey(collection), let data = original?.data,
            let object = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
            let members = object[key] as? [[String: Any]]
        else { return [] }
        let kindKey = key == "components" ? "role" : "kind"
        return members.map { member in
            WorkspaceFormRow(
                key: member["id"] as? String ?? UUID().uuidString,
                label: member["label"] as? String ?? "", kind: member[kindKey] as? String ?? "other",
                original: try? JSONSerialization.data(withJSONObject: member)
            )
        }
    }

    private struct Choice: Identifiable {
        let id: String
        let title: String
        init(_ key: String, _ label: String) { id = key; title = label }
    }

    private static func choices(_ collection: WorkspaceCollection) -> (
        key: String, title: String, values: [Choice]
    )? {
        switch collection {
        case .scanning, .scanSetup:
            (
                "method", "Method",
                [
                    .init("mirrorless-copy-stand", "Mirrorless copy stand"),
                    .init("dslr-copy-stand", "DSLR copy stand"),
                    .init("flatbed-negative", "Flatbed film scan"),
                    .init("flatbed-print", "Flatbed print scan"),
                    .init("dedicated-film-scanner", "Dedicated film scanner"),
                    .init("drum-scanner", "Drum scanner"),
                    .init("lab-scan", "Lab scan"), .init("smartphone", "Phone"),
                    .init("file-import", "File import"),
                    .init("direct-digital", "Direct digital"), .init("tethered-capture", "Tethered capture"),
                    .init("raw-export", "RAW export"), .init("other", "Other"),
                ]
            )
        case .workflowTemplate:
            (
                "medium", "Medium",
                [
                    .init("film", "Film"), .init("digital", "Digital"), .init("instant", "Instant"),
                    .init("other", "Other"),
                ]
            )
        case .workflowRun:
            (
                "status", "Status",
                [
                    .init("planned", "Planned"), .init("ready", "Ready"), .init("in-progress", "In progress"),
                    .init("blocked", "Blocked"), .init("completed", "Completed"),
                    .init("cancelled", "Cancelled"), .init("failed", "Failed"),
                ]
            )
        default: nil
        }
    }
}

private struct WorkspaceFormRow: Identifiable {
    let id = UUID()
    var key = UUID().uuidString.lowercased()
    var label = ""
    var kind: String
    var original: Data?

    func record(kindKey: String) throws -> [String: Any] {
        let normalized = kind.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !normalized.isEmpty else {
            throw NativeAccountRecordError.validation("Enter a role or stage kind for each item.")
        }
        var result = original.flatMap { try? JSONSerialization.jsonObject(with: $0) as? [String: Any] } ?? [:]
        result["id"] = key
        result[kindKey] = normalized
        result["label"] = label.isEmpty ? nil : label
        return result
    }
}

struct NativeReferencePicker: View {
    let field: WorkspaceReferenceField
    let repo: String
    let store: NativeAccountRecords
    @Binding var values: [String]
    @State private var records: [NativeAccountRecord] = []
    @State private var query = ""

    var body: some View {
        List {
            if !values.isEmpty { Button("Clear selection") { values = [] } }
            ForEach(records.filter { query.isEmpty || $0.title.localizedStandardContains(query) }) { record in
                Button {
                    if values.contains(record.uri) {
                        values.removeAll { $0 == record.uri }
                    } else if field.multiple {
                        values.append(record.uri)
                    } else {
                        values = [record.uri]
                    }
                } label: {
                    LabeledContent(record.title) {
                        if values.contains(record.uri) { Image(systemName: "checkmark") }
                    }
                    .contentShape(Rectangle())
                }
            }
        }
        .navigationTitle(field.label)
        .searchable(text: $query)
        .task(id: repo) {
            if let cached = try? await store.cached(repo: repo, collection: field.collection) {
                records = cached
            }
            try? await store.updateCache(repo: repo, collection: field.collection)
            if let cached = try? await store.cached(repo: repo, collection: field.collection) {
                records = cached
            }
        }
    }
}
