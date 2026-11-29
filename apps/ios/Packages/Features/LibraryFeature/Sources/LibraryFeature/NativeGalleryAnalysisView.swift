import SwiftUI

struct NativeGalleryAnalysisView: View {
    @Environment(\.dismiss) private var dismiss
    let photos: [NativeAccountRecord]
    let repo: String
    let pds: URL?
    let store: NativeAccountRecords
    let onSaved: () async -> Void
    @State private var selected: Set<String> = []
    @State private var provider: GalleryAnalysisProvider = .claude
    @State private var key = ""
    @State private var model = ""
    @State private var remembersKey = false
    @State private var groundLabels = true
    @State private var confirmations = false
    @State private var results: [AnalysisReview] = []
    @State private var failures = 0
    @State private var progress: Int?
    @State private var saving = false
    @State private var task: Task<Void, Never>?
    @State private var error: String?

    var body: some View {
        NavigationStack {
            Form {
                Section {
                    Picker("Provider", selection: $provider) {
                        ForEach(GalleryAnalysisProvider.allCases) { Text($0.name).tag($0) }
                    }
                    SecureField("Provider API key", text: $key)
                    NavigationLink {
                        NativeBatchPhotoSelection(photos: photos, selected: $selected)
                    } label: {
                        LabeledContent("Photos", value: "\(selected.count) selected")
                    }
                    DisclosureGroup("Provider options") {
                        TextField("Model", text: $model, prompt: Text(provider.defaultModel))
                        Toggle("Remember key in Keychain", isOn: $remembersKey)
                        Toggle("Match labels on Wikidata", isOn: $groundLabels)
                        Button("Forget saved key", role: .destructive) { forgetKey() }
                    }
                }
                .disabled(progress != nil || saving)
                if let progress {
                    LabeledContent("Analyzing", value: "\(progress) of \(selected.count)")
                    Button("Stop analysis", role: .cancel) { task?.cancel() }
                } else {
                    Button("Analyze selected photos") { confirmations = true }
                        .disabled(
                            saving || selected.isEmpty || key.trimmingCharacters(in: .whitespaces).isEmpty)
                }
                if !results.isEmpty {
                    Section("Review analysis") {
                        ForEach(results) { item in
                            DisclosureGroup(
                                item.photo.title == "Untitled" ? "Photo \(item.number)" : item.photo.title
                            ) {
                                Text(item.analysis.altText)
                                if let description = item.analysis.description, !description.isEmpty {
                                    Text(description).foregroundStyle(.secondary)
                                }
                                LabeledContent("Objects", value: "\(item.analysis.objects.count)")
                                LabeledContent("Relations", value: "\(item.analysis.relations.count)")
                            }
                        }
                        Button("Save reviewed analyses") { Task { await save() } }
                            .disabled(progress != nil || saving)
                    }
                }
                if failures > 0 {
                    Text("\(failures) photos could not be analyzed.").foregroundStyle(.secondary)
                }
                if let error { Text(error).foregroundStyle(.red) }
            }
            .navigationTitle("Image analysis")
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("Done") { dismiss() }.disabled(saving || progress != nil)
                }
            }
            .interactiveDismissDisabled(saving || progress != nil)
            .confirmationDialog("Analyze photos with \(provider.name)?", isPresented: $confirmations) {
                Button("Send for analysis") { task = Task { await analyze() } }
            } message: {
                Text(
                    "The provider receives a smaller copy of each selected image and may charge for analysis."
                )
            }
            .task { selected = Set(photos.map(\.uri)) }
            .task(id: provider) {
                key = GalleryAnalysisKey.read(repo: repo, provider: provider)
                remembersKey = !key.isEmpty
                model = ""
            }
        }
    }

    private func forgetKey() {
        GalleryAnalysisKey.remove(repo: repo, provider: provider)
        key = ""
        remembersKey = false
    }

    private func analyze() async {
        guard progress == nil else { return }
        let key = key.trimmingCharacters(in: .whitespacesAndNewlines)
        let model = model.trimmingCharacters(in: .whitespacesAndNewlines)
        let provider = provider
        let matches = photos.enumerated().filter { selected.contains($0.element.uri) }
        let client = NativeGalleryAnalysisClient()
        failures = 0
        results = []
        error = nil
        progress = 0
        defer { progress = nil; task = nil }
        do {
            if remembersKey { try GalleryAnalysisKey.save(key, repo: repo, provider: provider) }
            for (index, photo) in matches {
                guard !Task.isCancelled else { return }
                do {
                    guard let url = photo.imageURL(repo: repo, pds: pds) else {
                        throw NativeAccountRecordError.validation("This photo has no available image.")
                    }
                    let analysis = try await client.analyze(
                        photo: url, provider: provider, model: model, key: key)
                    try Task.checkCancellation()
                    results.append(.init(photo: photo, number: index + 1, analysis: analysis))
                } catch is CancellationError { return } catch {
                    self.error = error.localizedDescription
                    failures += 1
                }
                progress = (progress ?? 0) + 1
            }
        } catch { self.error = error.localizedDescription }
    }

    private func save() async {
        guard !saving, progress == nil else { return }
        saving = true
        error = nil
        defer { saving = false }
        do {
            let store = store
            let repo = repo
            let existing = try await withThrowingTaskGroup(of: [NativeAccountRecord].self) { group in
                for collection in NativeSceneAnalysis.collections {
                    group.addTask {
                        try await store.updateCache(repo: repo, collection: collection)
                        return try await store.cached(repo: repo, collection: collection)
                    }
                }
                var records: [NativeAccountRecord] = []
                for try await batch in group { records += batch }
                return records
            }
            let grounding = NativeGalleryGrounding()
            var changes: [NativeRecordChange] = []
            for item in results {
                let terms = groundLabels ? await grounding.matches(for: item.analysis) : [:]
                changes += try await NativeSceneAnalysis.edits(
                    photo: item.photo, analysis: item.analysis,
                    existing: existing, repo: repo, groundings: terms)
            }
            try await store.saveBatch(repo: repo, changes: changes)
            await onSaved()
            dismiss()
        } catch { self.error = error.localizedDescription }
    }
}

private struct AnalysisReview: Identifiable {
    let photo: NativeAccountRecord
    let number: Int
    let analysis: GalleryImageDescription
    var id: String { photo.uri }
}
