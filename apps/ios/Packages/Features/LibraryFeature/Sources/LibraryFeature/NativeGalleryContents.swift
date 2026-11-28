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
    @State private var photos: [NativeAccountRecord] = []
    @State private var galleryItems: [NativeAccountRecord] = []
    @State private var showPicker = false
    @State private var showsUpload = false
    @State private var selected: [String] = []
    @State private var failure: String?
    @State private var isSaving = false

    var body: some View {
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
            Button("Add existing photo", systemImage: "plus.circle") {
                selected = []
                showPicker = true
            }
            .disabled(isSaving)
            if store.uploadGalleryBlob != nil {
                Button("Upload from Photos", systemImage: "photo.badge.plus") { showsUpload = true }
            }
            if let failure { Text(failure).font(.footnote).foregroundStyle(.red) }
        }
        .task(id: record.uri) { await reload() }
        .sheet(isPresented: $showsUpload) {
            NativeGalleryUploadView { photo, alt in
                try await store.addPhoto(
                    photo, alt: alt, repo: repo, gallery: record.uri, position: nextPosition)
                await loadCache()
            }
        }
        .sheet(isPresented: $showPicker) {
            NavigationStack {
                NativeReferencePicker(
                    field: .init(
                        key: "item", label: "Add photo", collection: WorkspaceCollection.photo.rawValue),
                    repo: repo, store: store, values: $selected
                )
                .toolbar {
                    ToolbarItem(placement: .cancellationAction) {
                        Button("Cancel") { showPicker = false }.disabled(isSaving)
                    }
                    ToolbarItem(placement: .confirmationAction) {
                        Button("Add photo") { Task { await addPhoto() } }.disabled(
                            isSaving || selected.isEmpty)
                    }
                }
            }
            .interactiveDismissDisabled(isSaving)
        }
    }

    private let linksCollection = "social.grain.gallery.item"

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

    private func addPhoto() async {
        guard !isSaving, let photo = selected.first else { return }
        guard !galleryItems.contains(where: { $0.field("item") == photo }) else {
            showPicker = false
            return
        }
        isSaving = true
        defer { isSaving = false }
        do {
            let data = try JSONSerialization.data(withJSONObject: [
                "$type": linksCollection, "gallery": record.uri, "item": photo,
                "position": nextPosition, "createdAt": ATProtoDate(Date()).rawValue,
            ])
            try await store.save(repo: repo, collection: linksCollection, existing: nil, data: data)
            failure = nil
            showPicker = false
            await loadCache()
        } catch {
            failure = "This photo couldn’t be added. Try again."
            showPicker = false
        }
    }

    private var nextPosition: Int { min(galleryItems.last?.position ?? -1, Int.max - 1) + 1 }
}
