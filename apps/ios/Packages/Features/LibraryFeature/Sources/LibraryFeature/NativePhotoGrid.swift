import DesignSystem
import Foundation
import ImageIO
import SwiftUI

struct NativeGalleryIndex: Sendable {
    static let links = "social.grain.gallery.item"
    let photosByGallery: [String: [NativeAccountRecord]]

    init(photos: [NativeAccountRecord], links: [NativeAccountRecord]) {
        let photosByURI = Dictionary(photos.map { ($0.uri, $0) }, uniquingKeysWith: { first, _ in first })
        let ordered = links.map { link in
            let fields = link.fields
            return (
                uri: link.uri, gallery: fields["gallery"] as? String ?? "",
                item: fields["item"] as? String ?? "", position: fields["position"] as? Int ?? 0
            )
        }
        .sorted { ($0.position, $0.uri) < ($1.position, $1.uri) }
        var seen: [String: Set<String>] = [:]
        var groups: [String: [NativeAccountRecord]] = [:]
        for link in ordered {
            if let photo = photosByURI[link.item], seen[link.gallery, default: []].insert(link.item).inserted
            {
                groups[link.gallery, default: []].append(photo)
            }
        }
        photosByGallery = groups
    }
}

struct NativePhotoGrid<Destination: View>: View {
    let photos: [NativeAccountRecord]
    let repo: String
    let pds: URL?
    @ViewBuilder let open: (NativeAccountRecord) -> Destination

    var body: some View {
        LazyVGrid(columns: [.init(.adaptive(minimum: 100, maximum: 220), spacing: 4)], spacing: 4) {
            ForEach(photos) { photo in
                NavigationLink {
                    open(photo)
                } label: {
                    NativeImageTile(url: photo.imageURL(repo: repo, pds: pds))
                }
                .buttonStyle(.plain)
                .accessibilityLabel(photo.photoAccessibilityLabel)
                .accessibilityIdentifier("gallery.photo")
            }
        }
    }
}

struct NativeGalleryCover: View {
    let gallery: NativeAccountRecord
    let photo: NativeAccountRecord?
    let repo: String
    let pds: URL?

    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            NativeImageTile(url: photo?.imageURL(repo: repo, pds: pds), ratio: 1.35)
            Text(gallery.title).font(.headline).lineLimit(2)
            if gallery.pending { Label("Waiting to sync", systemImage: "clock").font(.caption) }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
    }
}

struct NativePublicPhoto: View {
    let photo: NativeAccountRecord
    let repo: String
    let pds: URL?

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 16) {
                if let url = photo.imageURL(repo: repo, pds: pds) {
                    NativePhotoThumbnail(url: url, title: photo.photoAccessibilityLabel)
                        .frame(maxWidth: .infinity)
                } else {
                    ContentUnavailableView("Image unavailable", systemImage: "photo")
                }
                if !photo.field("alt").isEmpty {
                    DisclosureGroup("Image description") { Text(photo.field("alt")) }
                }
            }
            .padding()
        }
        .navigationTitle("Photo")
    }
}

extension NativeAccountRecord {
    var photoAccessibilityLabel: String {
        let alt = field("alt")
        if !alt.isEmpty { return alt }
        let title = title
        return title == "Untitled" ? "Photo" : title
    }
}

private struct NativeImageTile: View {
    let url: URL?
    var ratio: CGFloat = 1
    @State private var thumbnail: CGImage?

    var body: some View {
        Rectangle()
            .fill(HypoTheme.ColorToken.elevated)
            .aspectRatio(ratio, contentMode: .fit)
            .overlay {
                GeometryReader { geometry in
                    if let thumbnail {
                        Image(decorative: thumbnail, scale: 1)
                            .resizable().scaledToFill()
                            .frame(width: geometry.size.width, height: geometry.size.height)
                    } else {
                        Image(systemName: "photo")
                            .font(.title3).foregroundStyle(.secondary)
                            .frame(maxWidth: .infinity, maxHeight: .infinity)
                    }
                }
            }
            .clipped()
            .accessibilityHidden(true)
            .task(id: url) {
                thumbnail = nil
                guard let url, let result = try? await NativeThumbnailCache.shared.load(url),
                    !Task.isCancelled
                else { return }
                thumbnail = result
            }
    }
}

private actor NativeThumbnailCache {
    static let shared = NativeThumbnailCache()
    private let cache = NSCache<NSURL, CGImage>()

    private init() { cache.totalCostLimit = 36 * 1_024 * 1_024 }

    func load(_ url: URL) async throws -> CGImage? {
        if let cached = cache.object(forKey: url as NSURL) { return cached }
        let (data, response) = try await URLSession.shared.data(from: url)
        try Task.checkCancellation()
        guard (response as? HTTPURLResponse).map({ (200..<300).contains($0.statusCode) }) == true,
            let source = CGImageSourceCreateWithData(data as CFData, nil),
            let image = CGImageSourceCreateThumbnailAtIndex(
                source, 0,
                [
                    kCGImageSourceCreateThumbnailFromImageAlways: true,
                    kCGImageSourceCreateThumbnailWithTransform: true,
                    kCGImageSourceThumbnailMaxPixelSize: 560,
                ] as CFDictionary)
        else { return nil }
        cache.setObject(image, forKey: url as NSURL, cost: image.bytesPerRow * image.height)
        return image
    }
}
