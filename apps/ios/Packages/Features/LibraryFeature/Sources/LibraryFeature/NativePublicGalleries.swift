import SwiftUI

struct NativePublicGalleries: View {
    let person: NativePhotographer
    let library: NativeCommunityRecords.GalleryLibrary

    var body: some View {
        ScrollView {
            if library.galleries.isEmpty {
                ContentUnavailableView("No public galleries", systemImage: "photo.on.rectangle")
            } else {
                NativePublicGalleryGrid(person: person, library: library, galleries: library.galleries)
                    .padding()
            }
        }
        .navigationTitle("Galleries")
    }
}

struct NativePublicGalleryGrid: View {
    let person: NativePhotographer
    let library: NativeCommunityRecords.GalleryLibrary
    let galleries: [NativeAccountRecord]

    var body: some View {
        LazyVGrid(columns: [.init(.adaptive(minimum: 145), spacing: 12)], alignment: .leading, spacing: 16) {
            ForEach(galleries) { gallery in
                let photos = library.index.photosByGallery[gallery.uri, default: []]
                NavigationLink {
                    NativePublicGallery(person: person, gallery: gallery, pds: library.pds, photos: photos)
                } label: {
                    NativeGalleryCover(
                        gallery: gallery, photo: photos.first, repo: person.did, pds: library.pds)
                }
                .buttonStyle(.plain)
            }
        }
    }
}

struct NativePublicGallery: View {
    let person: NativePhotographer
    let gallery: NativeAccountRecord
    let pds: URL
    let photos: [NativeAccountRecord]

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 14) {
                if photos.isEmpty {
                    ContentUnavailableView("No photos in this gallery", systemImage: "photo")
                } else {
                    NativePhotoGrid(photos: photos, repo: person.did, pds: pds) {
                        NativePublicPhoto(photo: $0, repo: person.did, pds: pds)
                    }
                }
                if !gallery.summary.isEmpty { Text(gallery.summary).foregroundStyle(.secondary) }
            }
            .padding()
        }
        .navigationTitle(gallery.title)
    }
}

struct PublicGalleryLoader: View {
    let person: NativePhotographer
    let records: NativeCommunityRecords
    var featuredURI: String?
    @State private var library: NativeCommunityRecords.GalleryLibrary?
    @State private var failed = false

    var body: some View {
        Group {
            if let library, let featuredURI {
                if let gallery = library.galleries.first(where: { $0.uri == featuredURI }) {
                    NativePublicGallery(
                        person: person, gallery: gallery, pds: library.pds,
                        photos: library.index.photosByGallery[featuredURI, default: []])
                } else {
                    ContentUnavailableView("Featured gallery unavailable", systemImage: "photo.on.rectangle")
                }
            } else if let library {
                NativePublicGalleries(person: person, library: library)
            } else if failed {
                Button("Retry loading galleries") { Task { await load() } }
            } else {
                ProgressView("Loading galleries…")
            }
        }
        .task { if library == nil { await load() } }
    }

    private func load() async {
        do {
            let result = try await records.galleries(person)
            if !Task.isCancelled { library = result; failed = false }
        } catch { if !Task.isCancelled { failed = true } }
    }
}
