import SwiftUI

struct NativePublicGalleries: View {
    let person: NativePhotographer
    let records: NativeCommunityRecords
    @State private var galleries: [NativeAccountRecord]?
    @State private var failed = false

    var body: some View {
        List {
            if failed {
                Button("Retry loading galleries") { Task { await load() } }
            }
            if let galleries {
                if galleries.isEmpty { Text("No public galleries").foregroundStyle(.secondary) }
                ForEach(galleries) { record in
                    NavigationLink(record.title) {
                        NativePublicGallery(person: person, gallery: record, records: records)
                    }
                }
            } else if !failed {
                ProgressView("Loading galleries…")
            }
        }
        .navigationTitle("Galleries")
        .task { if galleries == nil { await load() } }
        .refreshable { await load() }
    }

    private func load() async {
        do {
            galleries = try await records.galleries(person)
            failed = false
        } catch {
            if !Task.isCancelled { failed = true }
        }
    }
}

private struct NativePublicGallery: View {
    let person: NativePhotographer
    let gallery: NativeAccountRecord
    let records: NativeCommunityRecords
    @State private var photos: [NativeAccountRecord]?
    @State private var pds: URL?
    @State private var failed = false

    var body: some View {
        List {
            if !gallery.summary.isEmpty { Text(gallery.summary) }
            if failed {
                Button("Retry loading photos") { Task { await load() } }
            }
            if let photos {
                if photos.isEmpty { Text("No photos in this gallery").foregroundStyle(.secondary) }
                ForEach(photos) { photo in
                    let title = photo.title == "Untitled" ? "Photo" : photo.title
                    if let url = photo.imageURL(repo: person.did, pds: pds) {
                        NativePhotoThumbnail(url: url, title: title)
                            .frame(maxWidth: .infinity)
                            .listRowSeparator(.hidden)
                    } else {
                        Label(title, systemImage: "photo")
                    }
                }
            } else if !failed {
                ProgressView("Loading photos…")
            }
        }
        .navigationTitle(gallery.title)
        .task { if photos == nil { await load() } }
        .refreshable { await load() }
    }

    private func load() async {
        do {
            let result = try await records.photos(in: gallery, for: person)
            pds = result.pds
            photos = result.records
            failed = false
        } catch {
            if !Task.isCancelled { failed = true }
        }
    }
}
