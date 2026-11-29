import Foundation
import HypoLexicon
import SwiftUI

struct NativePhotoThumbnail: View {
    let url: URL
    let title: String

    var body: some View {
        AsyncImage(url: url) { phase in
            if let image = phase.image {
                image.resizable().scaledToFit()
            } else if phase.error != nil {
                Label("Image unavailable", systemImage: "photo")
            } else {
                ProgressView().frame(maxWidth: .infinity, minHeight: 100)
            }
        }
        .accessibilityLabel(title)
    }
}

struct NativeGalleryContents: View {
    let record: NativeAccountRecord
    let repo: String
    let pds: URL?
    let store: NativeAccountRecords
    var onGalleryUpdate: (NativeAccountRecord) -> Void = { _ in }
    @State private var photos: [NativeAccountRecord] = []
    @State private var galleryItems: [NativeAccountRecord] = []
    @State private var presentation: GalleryPresentation?
    @State private var selected: [String] = []
    @State private var failure: String?
    @State private var isSaving = false

    var body: some View {
        List {
            gallerySection
            if !record.summary.isEmpty { Section("Notes") { Text(record.summary) } }
            if let date = try? ATProtoDate(record.createdAt) {
                LabeledContent("Created", value: date.date.formatted(date: .abbreviated, time: .shortened))
            }
        }
        .task(id: record.uri) { await reload() }
        .refreshable { await reload() }
        .sheet(item: $presentation) { content in sheet(content) }
    }

    private var gallerySection: some View {
        Section("Photos") {
            if photos.isEmpty { Text("No photos in this gallery").foregroundStyle(.secondary) }
            ForEach(photos) { photo in
                if let url = photo.imageURL(repo: repo, pds: pds) {
                    NavigationLink {
                        ScrollView { NativePhotoThumbnail(url: url, title: photo.title).padding() }
                            .navigationTitle(photo.title)
                    } label: {
                        Text(photo.title == "Untitled" ? "Photo" : photo.title)
                    }
                }
            }
            if !photos.isEmpty {
                NavigationLink {
                    NativeSceneSearchView(repo: repo) {
                        let captions = Dictionary(
                            uniqueKeysWithValues: photos.map { ($0.uri, record.title + " " + record.summary) }
                        )
                        let scenes = try await store.sceneSearchRecords(repo: repo)
                        return .init(records: photos, captions: captions, scenes: scenes, pds: pds)
                    }
                } label: {
                    Label("Search this gallery", systemImage: "magnifyingglass")
                }
            }
            Button("Add existing photo", systemImage: "plus.circle") {
                selected = []
                presentation = .picker
            }
            .disabled(isSaving)
            if store.uploadGalleryBlob != nil {
                Button("Upload from Photos", systemImage: "photo.badge.plus") { presentation = .upload }
            }
            if !photos.isEmpty {
                DisclosureGroup("Manage gallery") {
                    Button("Batch edit", systemImage: "square.stack") { presentation = .batch }
                    Button("Set gear", systemImage: "camera.aperture") { presentation = .gear }
                    Button("Analyze photos", systemImage: "viewfinder") { presentation = .analysis }
                    Button("Reorder or remove photos", systemImage: "list.bullet") {
                        presentation = .organization
                    }
                    Button("Apply workflow", systemImage: "point.3.connected.trianglepath.dotted") {
                        presentation = .workflows
                    }
                    Button("Gallery defaults", systemImage: "slider.horizontal.3") {
                        Task { await openDefaults() }
                    }
                }
            }
            if let failure { Text(failure).font(.footnote).foregroundStyle(.red) }
        }
    }

    @ViewBuilder
    private func sheet(_ content: GalleryPresentation) -> some View {
        switch content {
        case .batch:
            NativeGalleryBatchView(gallery: record, photos: photos, repo: repo, store: store) {
                await loadCache()
                if let updated = try? await store.cached(
                    repo: repo, collection: WorkspaceCollection.gallery.rawValue
                )
                .first(where: { $0.uri == record.uri }) {
                    onGalleryUpdate(updated)
                }
            }
        case .gear:
            NativeGalleryGearBatch(photos: photos, repo: repo, store: store) { await loadCache() }
        case .analysis:
            NativeGalleryAnalysisView(photos: photos, repo: repo, pds: pds, store: store) {
                await loadCache()
            }
        case .organization:
            NativeGalleryOrganization(
                links: galleryItems,
                names: Dictionary(uniqueKeysWithValues: photos.map { ($0.uri, $0.title) }),
                repo: repo, store: store
            ) { await loadCache() }
        case .upload:
            NativeGalleryUploadView { photo, alt in
                try await store.addPhoto(
                    photo, alt: alt, repo: repo, gallery: record.uri, position: nextPosition)
                await loadCache()
            }
        case .workflows:
            NativeGalleryWorkflows(photos: photos, repo: repo, store: store)
        case .defaults(let record):
            NativeInventoryEditor(
                kind: .galleryDefaults, repo: repo, store: store, original: record,
                seed: ["gallery": .string(self.record.uri)]
            ) { _ in }
        case .picker:
            NavigationStack {
                NativeReferencePicker(
                    field: .init(
                        key: "item", label: "Add photos", collection: WorkspaceCollection.photo.rawValue,
                        multiple: true),
                    repo: repo, store: store, values: $selected
                )
                .toolbar {
                    ToolbarItem(placement: .cancellationAction) {
                        Button("Cancel") { presentation = nil }.disabled(isSaving)
                    }
                    ToolbarItem(placement: .confirmationAction) {
                        Button("Add photos") { Task { await addPhotos() } }.disabled(
                            isSaving || selected.isEmpty)
                    }
                }
            }
            .interactiveDismissDisabled(isSaving)
        }
    }

    private let linksCollection = "social.grain.gallery.item"

    private func openDefaults() async {
        do {
            let collection = InventoryKind.galleryDefaults.collection
            try await store.updateCache(repo: repo, collection: collection)
            let records = try await store.cached(repo: repo, collection: collection)
            presentation = .defaults(records.first { $0.field("gallery") == record.uri })
        } catch { failure = error.localizedDescription }
    }

    private func loadCache() async {
        guard let links = try? await store.cached(repo: repo, collection: linksCollection),
            let allPhotos = try? await store.cached(
                repo: repo, collection: WorkspaceCollection.photo.rawValue)
        else { return }
        galleryItems = links.filter { $0.field("gallery") == record.uri }.sorted { $0.position < $1.position }
        let byURI = Dictionary(uniqueKeysWithValues: allPhotos.map { ($0.uri, $0) })
        var seen = Set<String>()
        photos = galleryItems.compactMap { item in
            let uri = item.field("item")
            return seen.insert(uri).inserted ? byURI[uri] : nil
        }
    }

    private func reload() async {
        await loadCache()
        async let links: Void? = try? store.updateCache(repo: repo, collection: linksCollection)
        async let images: Void? = try? store.updateCache(
            repo: repo, collection: WorkspaceCollection.photo.rawValue)
        _ = await (links, images)
        await loadCache()
    }

    private func addPhotos() async {
        guard !isSaving, !selected.isEmpty else { return }
        let linked = Set(galleryItems.map { $0.field("item") })
        let photos = selected.filter { !linked.contains($0) }
        guard !photos.isEmpty else {
            presentation = nil
            return
        }
        isSaving = true
        defer { isSaving = false }
        do {
            let time = ATProtoDate(Date()).rawValue
            let start = min(nextPosition, Int.max - photos.count)
            let changes = try photos.enumerated().map { offset, photo in
                NativeRecordChange(
                    collection: linksCollection,
                    data: try JSONSerialization.data(withJSONObject: [
                        "$type": linksCollection, "gallery": record.uri, "item": photo,
                        "position": start + offset, "createdAt": time,
                    ]))
            }
            try await store.saveBatch(repo: repo, changes: changes)
            failure = nil
            presentation = nil
            await loadCache()
        } catch {
            failure = "The photos couldn’t be added. Try again."
            presentation = nil
        }
    }

    private var nextPosition: Int { min(galleryItems.last?.position ?? -1, Int.max - 1) + 1 }
}

private enum GalleryPresentation: Identifiable {
    case picker, upload, batch, gear, analysis, organization, workflows
    case defaults(NativeAccountRecord?)

    var id: String {
        switch self {
        case .picker: "picker"
        case .upload: "upload"
        case .batch: "batch"
        case .gear: "gear"
        case .analysis: "analysis"
        case .organization: "organization"
        case .workflows: "workflows"
        case .defaults: "defaults"
        }
    }
}

private struct NativeGalleryWorkflows: View {
    @Environment(\.dismiss) private var dismiss
    let photos: [NativeAccountRecord]
    let repo: String
    let store: NativeAccountRecords
    @State private var selection: Set<String> = []
    @State private var template: [String] = []
    @State private var working = false
    @State private var message: String?
    @State private var confirming = false

    var body: some View {
        NavigationStack {
            Form {
                NavigationLink {
                    NativeReferencePicker(
                        field: .init(
                            key: "template", label: "Workflow template",
                            collection: WorkspaceCollection.workflowTemplate.rawValue),
                        repo: repo, store: store, values: $template)
                } label: {
                    LabeledContent("Workflow template", value: template.isEmpty ? "Choose" : "Selected")
                }
                NavigationLink {
                    NativeBatchPhotoSelection(photos: photos, selected: $selection)
                } label: {
                    LabeledContent("Photos", value: "\(selection.count) selected")
                }
                Button("Start workflow runs") { confirming = true }
                    .disabled(working || template.isEmpty || selection.isEmpty)
                if let message { Text(message).foregroundStyle(.secondary) }
            }
            .navigationTitle("Apply workflow")
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("Done") { dismiss() }.disabled(working)
                }
            }
            .interactiveDismissDisabled(working)
            .confirmationDialog(
                "Start a run for each selected photo without a workflow?", isPresented: $confirming
            ) {
                Button("Start runs") { Task { await apply() } }
            }
        }
        .task { selection = Set(photos.map(\.uri)) }
    }

    private func apply() async {
        guard !working, let uri = template.first else { return }
        working = true
        defer { working = false }
        do {
            let templates = try await store.cached(
                repo: repo, collection: WorkspaceCollection.workflowTemplate.rawValue)
            guard let record = templates.first(where: { $0.uri == uri }) else {
                throw NativeAccountRecordError.validation("Choose an available workflow template.")
            }
            let count = try await store.startGalleryWorkflows(
                repo: repo, template: record,
                photos: photos.map(\.uri).filter { selection.contains($0) })
            if count == 0 {
                message = "The selected photos already have workflows."
            } else {
                message = "\(count) workflow runs queued."
            }
        } catch { message = error.localizedDescription }
    }
}

private struct NativeGalleryOrganization: View {
    @Environment(\.dismiss) private var dismiss
    let original: [NativeAccountRecord]
    let names: [String: String]
    let repo: String
    let store: NativeAccountRecords
    let onSave: () async -> Void
    @State private var links: [NativeAccountRecord]
    @State private var confirming = false
    @State private var saving = false
    @State private var error: String?

    init(
        links: [NativeAccountRecord], names: [String: String], repo: String, store: NativeAccountRecords,
        onSave: @escaping () async -> Void
    ) {
        original = links
        self.names = names
        self.repo = repo
        self.store = store
        self.onSave = onSave
        _links = State(initialValue: links)
    }

    var body: some View {
        NavigationStack {
            List {
                ForEach(links) { link in
                    let title = names[link.field("item")]
                    Text(title.flatMap { $0 == "Untitled" ? nil : $0 } ?? "Photo")
                }
                .onMove { links.move(fromOffsets: $0, toOffset: $1) }
                .onDelete { links.remove(atOffsets: $0) }
                if let error { Text(error).foregroundStyle(.red) }
            }
            .navigationTitle("Gallery order")
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("Cancel") { dismiss() }.disabled(saving)
                }
                ToolbarItem(placement: .confirmationAction) {
                    Button("Save changes") {
                        if links.count < original.count { confirming = true } else { Task { await save() } }
                    }
                    .disabled(saving || links == original)
                }
                #if os(iOS)
                    ToolbarItem(placement: .secondaryAction) { EditButton() }
                #endif
            }
            .confirmationDialog("Remove these photos from the gallery?", isPresented: $confirming) {
                Button("Remove from gallery", role: .destructive) { Task { await save() } }
            } message: {
                Text("The photos stay in your library.")
            }
            .interactiveDismissDisabled(saving)
        }
    }

    private func save() async {
        guard !saving else { return }
        saving = true
        defer { saving = false }
        do {
            let collection = "social.grain.gallery.item"
            let remaining = Set(links.map(\.uri))
            var changes = original.filter { !remaining.contains($0.uri) }
                .map { NativeRecordChange(collection: collection, original: $0) }
            for (position, link) in links.enumerated() where position != link.position {
                var fields = link.fields
                fields["position"] = position
                changes.append(
                    .init(
                        collection: collection, original: link,
                        data: try JSONSerialization.data(withJSONObject: fields)))
            }
            try await store.saveBatch(repo: repo, changes: changes)
            await onSave()
            dismiss()
        } catch { self.error = error.localizedDescription }
    }
}
