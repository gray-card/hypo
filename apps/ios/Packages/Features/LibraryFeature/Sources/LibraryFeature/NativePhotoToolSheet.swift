import HypoLexicon
import SwiftUI

enum NativePhotoTool: String, Identifiable {
    case exif, gear, workflow, analysis
    var id: Self { self }
}

struct NativePhotoToolSheet: View {
    let tool: NativePhotoTool
    let photo: NativeAccountRecord
    let repo: String
    let pds: URL?
    let store: NativeAccountRecords
    let onSaved: () async -> Void

    var body: some View {
        switch tool {
        case .exif:
            NativePhotoEXIFEditor(photo: photo, repo: repo, store: store)
        case .gear:
            NativeGalleryGearBatch(photos: [photo], repo: repo, store: store, onApplied: onSaved)
        case .workflow:
            NativeGalleryWorkflows(photos: [photo], repo: repo, store: store)
        case .analysis:
            NativeGalleryAnalysisView(photos: [photo], repo: repo, pds: pds, store: store, onSaved: onSaved)
        }
    }
}

private struct NativePhotoEXIFEditor: View {
    @Environment(\.dismiss) private var dismiss
    let photo: NativeAccountRecord
    let repo: String
    let store: NativeAccountRecords
    @State private var values: [String: String] = [:]
    @State private var baseline: [String: String] = [:]
    @State private var original: NativeAccountRecord?
    @State private var ready = false
    @State private var saving = false
    @State private var error: String?

    private let fields = [
        ("make", "Camera make"), ("model", "Camera model"), ("lensMake", "Lens make"),
        ("lensModel", "Lens model"),
        ("fNumber", "Aperture"), ("exposureTime", "Shutter time (seconds)"), ("iSO", "ISO"),
        ("focalLengthIn35mmFormat", "35 mm equivalent focal length"),
        ("dateTimeOriginal", "Date taken (ISO 8601)"),
        ("flash", "Flash"),
    ]
    private let collection = NativeGalleryBatchContext.exif

    var body: some View {
        NavigationStack {
            Form {
                if !ready && error == nil { ProgressView("Loading metadata…") }
                ForEach(fields, id: \.0) { key, label in
                    TextField(
                        label,
                        text: Binding(get: { values[key, default: ""] }, set: { values[key] = $0 })
                    )
                    .accessibilityIdentifier("photo.exif.\(key)")
                    .disabled(!ready || saving)
                }
                if let error {
                    Text(error).foregroundStyle(.red)
                    if !ready { Button("Retry") { Task { await load() } } }
                }
            }
            .navigationTitle("EXIF")
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("Cancel") { dismiss() }.disabled(saving)
                }
                ToolbarItem(placement: .confirmationAction) {
                    Button("Save") { Task { await save() } }.disabled(!ready || saving || values == baseline)
                }
            }
            .task { await load() }
            .interactiveDismissDisabled(saving)
        }
    }

    private func load() async {
        error = nil
        do {
            try await store.updateCache(repo: repo, collection: collection)
            original = try await store.cached(repo: repo, collection: collection)
                .first { $0.field("photo") == photo.uri }
            let source = original?.fields ?? [:]
            baseline = Dictionary(
                uniqueKeysWithValues: fields.map { key, _ in
                    if let value = source[key] as? NSNumber {
                        return (key, String(value.doubleValue / 1_000_000))
                    }
                    return (key, source[key] as? String ?? "")
                })
            values = baseline
            ready = true
        } catch {
            if !Task.isCancelled { self.error = "The photo metadata could not be loaded." }
        }
    }

    private func save() async {
        guard ready, !saving else { return }
        saving = true
        error = nil
        defer { saving = false }
        do {
            let time = ATProtoDate(Date()).rawValue
            var record = original?.fields ?? ["$type": collection, "photo": photo.uri, "createdAt": time]
            for (key, _) in fields where values[key] != baseline[key] {
                let raw = values[key, default: ""].trimmingCharacters(in: .whitespacesAndNewlines)
                record[key] = raw.isEmpty ? nil : try NativeGalleryBatchContext.exifValue(raw, key: key)
            }
            let data = try JSONSerialization.data(withJSONObject: record)
            _ = try await store.save(repo: repo, collection: collection, existing: original, data: data)
            dismiss()
        } catch { self.error = error.localizedDescription }
    }
}
