import CatalogKit
import Foundation
import HypoLexicon
import SwiftUI

struct NativeCatalogPresets: View {
    @Environment(\.dismiss) private var dismiss
    let domain: String
    let choose: ([String: HypoLexicon.JSONValue]) -> Void
    @State private var items: [CatalogItem] = []
    @State private var query = ""
    @State private var loaded = false

    static let domains = [
        "app.graycard.catalog.cameraType": "cameras", "app.graycard.catalog.lensType": "lenses",
        "app.graycard.catalog.filmBackType": "film-backs", "app.graycard.catalog.filmStock": "film-stocks",
        "app.graycard.catalog.enlargerType": "enlargers",
        "app.graycard.catalog.enlargingLensType": "enlarging-lenses",
    ]

    var body: some View {
        List {
            ForEach(
                items.filter { query.isEmpty || $0.label.localizedStandardContains(query) },
                id: \.stableIdentity
            ) { item in
                Button(item.label) {
                    if let data = try? JSONEncoder().encode(item.fields),
                        let values = try? JSONDecoder().decode(
                            [String: HypoLexicon.JSONValue].self, from: data)
                    {
                        choose(values)
                    }
                    dismiss()
                }
            }
            if items.isEmpty, loaded {
                Text("No bundled presets for this collection.").foregroundStyle(.secondary)
            }
        }
        .overlay { if !loaded { ProgressView() } }
        .navigationTitle("Catalog presets")
        .searchable(text: $query)
        .task(id: domain) {
            let domain = domain
            items = await Task.detached(priority: .userInitiated) {
                (try? BundledCatalog.load().shards[domain]?.items) ?? []
            }.value
            loaded = true
        }
    }
}
