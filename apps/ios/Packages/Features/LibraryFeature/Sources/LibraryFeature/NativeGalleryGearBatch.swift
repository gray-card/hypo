import Foundation
import HypoLexicon
import SwiftUI

struct NativeGalleryGearBatch: View {
    @Environment(\.dismiss) private var dismiss
    let photos: [NativeAccountRecord]
    let repo: String
    let store: NativeAccountRecords
    let onApplied: () async -> Void
    @State private var selected: Set<String> = []
    @State private var links: [String: [String]] = [:]
    @State private var confirming = false
    @State private var saving = false
    @State private var error: String?

    private let fields: [WorkspaceReferenceField] = [
        .init(key: "camera", label: "Camera", collection: "app.graycard.instance.camera"),
        .init(key: "filmBack", label: "Film back", collection: "app.graycard.instance.filmBack"),
        .init(key: "lens", label: "Lens", collection: "app.graycard.instance.lens"),
        .init(
            key: "filters", label: "Filter stack", collection: "app.graycard.instance.filter", multiple: true),
        .init(key: "filmRoll", label: "Film roll", collection: "app.graycard.instance.filmRoll"),
    ]

    var body: some View {
        NavigationStack {
            Form {
                NavigationLink {
                    NativeBatchPhotoSelection(photos: photos, selected: $selected)
                } label: {
                    LabeledContent("Photos", value: "\(selected.count) selected")
                }
                Section("Capture details") {
                    ForEach(fields) { field in reference(field) }
                }
                if let error { Text(error).foregroundStyle(.red) }
            }
            .navigationTitle("Set gear")
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("Cancel") { dismiss() }.disabled(saving)
                }
                ToolbarItem(placement: .confirmationAction) {
                    Button("Apply gear") { confirming = true }
                        .disabled(saving || selected.isEmpty || links.values.allSatisfy(\.isEmpty))
                }
            }
            .confirmationDialog("Set gear on \(selected.count) photos?", isPresented: $confirming) {
                Button("Apply and save") { Task { await save() } }
            }
            .interactiveDismissDisabled(saving)
        }
        .task { selected = Set(photos.map(\.uri)) }
    }

    private func reference(_ field: WorkspaceReferenceField) -> some View {
        let values = Binding(get: { links[field.key, default: []] }, set: { links[field.key] = $0 })
        return NavigationLink {
            NativeReferencePicker(field: field, repo: repo, store: store, values: values)
        } label: {
            LabeledContent(
                field.label,
                value: values.wrappedValue.isEmpty ? "Choose" : "\(values.wrappedValue.count) selected")
        }
    }

    private func save() async {
        guard !saving else { return }
        saving = true
        defer { saving = false }
        do {
            let collection = NativeGalleryBatchContext.capture
            try await store.updateCache(repo: repo, collection: collection)
            let existing = try await store.cached(repo: repo, collection: collection)
            let byPhoto = Dictionary(
                existing.map { ($0.field("photo"), $0) }, uniquingKeysWith: { first, _ in first })
            let time = ATProtoDate(Date()).rawValue
            let edits = try photos.filter { selected.contains($0.uri) }.map { photo in
                let prior = byPhoto[photo.uri]
                var values = prior?.fields ?? ["$type": collection, "photo": photo.uri, "createdAt": time]
                if prior != nil { values["updatedAt"] = time }
                for field in fields {
                    let chosen = links[field.key, default: []]
                    guard !chosen.isEmpty else { continue }
                    values[field.key] = field.multiple ? chosen : chosen[0]
                }
                return NativeRecordChange(
                    collection: collection, original: prior,
                    data: try JSONSerialization.data(withJSONObject: values))
            }
            try await store.saveBatch(repo: repo, changes: edits)
            await onApplied()
            dismiss()
        } catch { self.error = error.localizedDescription }
    }
}
