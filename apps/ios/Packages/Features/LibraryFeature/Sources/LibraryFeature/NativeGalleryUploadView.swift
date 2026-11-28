import Foundation
import ImageIO
import PhotosUI
import SwiftUI
import UniformTypeIdentifiers

struct NativePreparedPhoto: Sendable {
    let data: Data
    let width: Int
    let height: Int

    static func prepare(_ original: Data) throws -> Self {
        guard let source = CGImageSourceCreateWithData(original as CFData, nil) else {
            throw NativeAccountRecordError.validation("Choose a supported photo.")
        }
        for dimension in [2400, 1800, 1350, 1000, 750, 500] {
            let options: [CFString: Any] = [
                kCGImageSourceCreateThumbnailFromImageAlways: true,
                kCGImageSourceCreateThumbnailWithTransform: true,
                kCGImageSourceThumbnailMaxPixelSize: dimension,
            ]
            guard let image = CGImageSourceCreateThumbnailAtIndex(source, 0, options as CFDictionary) else {
                continue
            }
            let compressed = NSMutableData()
            guard
                let destination = CGImageDestinationCreateWithData(
                    compressed, UTType.jpeg.identifier as CFString, 1, nil)
            else { continue }
            CGImageDestinationAddImage(
                destination, image, [kCGImageDestinationLossyCompressionQuality: 0.82] as CFDictionary)
            if CGImageDestinationFinalize(destination), (1...1_000_000).contains(compressed.length) {
                return Self(data: compressed as Data, width: image.width, height: image.height)
            }
        }
        throw NativeAccountRecordError.validation("This photo couldn’t be prepared for upload.")
    }
}

struct NativeGalleryUploadView: View {
    @Environment(\.dismiss) private var dismiss
    let upload: (NativePreparedPhoto, String) async throws -> Void
    @State private var selection: PhotosPickerItem?
    @State private var photo: NativePreparedPhoto?
    @State private var alt = ""
    @State private var loading = false
    @State private var uploading = false
    @State private var failure: String?

    var body: some View {
        let selectionTitle = photo == nil ? "Choose photo" : "Choose another photo"
        NavigationStack {
            Form {
                Section {
                    PhotosPicker(selection: $selection, matching: .images) {
                        Label(selectionTitle, systemImage: "photo")
                    }
                    .disabled(uploading)
                    if let photo, let source = CGImageSourceCreateWithData(photo.data as CFData, nil),
                        let image = CGImageSourceCreateImageAtIndex(source, 0, nil)
                    {
                        Image(decorative: image, scale: 1).resizable().scaledToFit().frame(maxHeight: 250)
                    }
                    if loading { ProgressView("Preparing photo…") }
                    if let failure { Text(failure).foregroundStyle(.red) }
                }
                Section {
                    TextField("Alt text", text: $alt, axis: .vertical).lineLimit(2...5)
                } footer: {
                    Text("The photo will be published to this account gallery.")
                }
            }
            .navigationTitle("Upload photo")
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("Cancel") { dismiss() }.disabled(uploading)
                }
                ToolbarItem(placement: .confirmationAction) {
                    Button(uploading ? "Uploading…" : "Upload") { Task { await save() } }
                        .disabled(photo == nil || loading || uploading)
                }
            }
            .interactiveDismissDisabled(uploading)
            .task(id: selection) { await prepare() }
        }
    }

    private func prepare() async {
        photo = nil
        failure = nil
        guard let selection else { return }
        loading = true
        defer { if self.selection == selection { loading = false } }
        do {
            guard let data = try await selection.loadTransferable(type: Data.self) else {
                throw NativeAccountRecordError.validation("Choose a supported photo.")
            }
            let prepared = try await Task.detached(priority: .userInitiated) {
                try NativePreparedPhoto.prepare(data)
            }.value
            if !Task.isCancelled && self.selection == selection { photo = prepared }
        } catch {
            if !Task.isCancelled { failure = "This image couldn’t be opened. Try another photo." }
        }
    }

    private func save() async {
        guard let photo, !uploading else { return }
        uploading = true
        defer { uploading = false }
        do {
            try await upload(photo, alt.trimmingCharacters(in: .whitespacesAndNewlines))
            dismiss()
        } catch {
            failure = "This photo couldn’t be uploaded. Check your connection and try again."
        }
    }
}
