import SwiftUI

struct NativeSceneSearchView: View {
    struct Photos: Sendable {
        let records: [NativeAccountRecord]
        let captions: [String: String]
        let scenes: [NativeAccountRecord]
        let pds: URL?
    }

    let repo: String
    let load: () async throws -> Photos
    @AppStorage("photoSearchPreset") private var preset: NativeSceneSearchPreset = .balanced
    @AppStorage("photoSearchExpandConcepts") private var expandConcepts = false
    @State private var query = ""
    @State private var photos: [String: NativeAccountRecord] = [:]
    @State private var pds: URL?
    @State private var engine: NativeSceneSearch?
    @State private var hits: [NativeSceneSearch.Hit] = []
    @State private var searching = false
    @State private var error: String?

    var body: some View {
        List {
            Section {
                TextField("Search subjects, captions, or relationships", text: $query)
                    .submitLabel(.search)
                    .accessibilityIdentifier("photo-search.query")
                DisclosureGroup("Search options") {
                    Picker("Result strictness", selection: $preset) {
                        ForEach(NativeSceneSearchPreset.allCases) { Text($0.rawValue.capitalized).tag($0) }
                    }
                    Toggle("Expand concepts with Wikidata", isOn: $expandConcepts)
                    Text("Expansion looks up search terms and public scene labels on Wikidata.")
                        .font(.footnote)
                        .foregroundStyle(.secondary)
                }
            }
            if searching {
                ProgressView("Searching photos…")
            } else if let error {
                Text(error).foregroundStyle(.secondary)
            } else if !query.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
                results
            }
        }
        .navigationTitle("Search photos")
        .task(id: Request(query: query, preset: preset, expandConcepts: expandConcepts)) {
            await search()
        }
    }

    @ViewBuilder private var results: some View {
        let matches = hits.filter { $0.band == "match" }
        let near = hits.filter { $0.band == "near" }
        if matches.isEmpty { Text(near.isEmpty ? "No photos match." : "No strong matches.") }
        if !matches.isEmpty {
            Section("Matches") { ForEach(matches) { photoLink($0) } }
        }
        if !near.isEmpty {
            DisclosureGroup("Closest matches") { ForEach(near) { photoLink($0) } }
        }
    }

    @ViewBuilder private func photoLink(_ hit: NativeSceneSearch.Hit) -> some View {
        if let photo = photos[hit.uri] {
            let name = photo.title == "Untitled" ? "Photo" : photo.title
            if let url = photo.imageURL(repo: repo, pds: pds) {
                NavigationLink(name) {
                    ScrollView { NativePhotoThumbnail(url: url, title: name).padding() }
                        .navigationTitle("Photo")
                }
            } else {
                Text(name)
            }
        }
    }

    private func search() async {
        let term = query.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !term.isEmpty else {
            searching = false
            hits = []
            error = nil
            return
        }
        searching = true
        error = nil
        defer { if !Task.isCancelled { searching = false } }
        do {
            try await Task.sleep(for: .milliseconds(280))
            let searchEngine: NativeSceneSearch
            if let engine {
                searchEngine = engine
            } else {
                let loaded = try await load()
                try Task.checkCancellation()
                let index = try await Task.detached(priority: .userInitiated) {
                    try NativeSceneSearch(
                        input: .init(
                            photos: loaded.records, captions: loaded.captions, records: loaded.scenes)
                    )
                }.value
                try Task.checkCancellation()
                photos = Dictionary(
                    loaded.records.map { ($0.uri, $0) }, uniquingKeysWith: { first, _ in first })
                pds = loaded.pds
                engine = index
                searchEngine = index
            }
            let matches = try await searchEngine.search(term, preset: preset, expandConcepts: expandConcepts)
            try Task.checkCancellation()
            hits = matches.filter { photos[$0.uri] != nil }
        } catch is CancellationError {
        } catch {
            if !Task.isCancelled { self.error = error.localizedDescription }
        }
    }

    private struct Request: Equatable {
        let query: String
        let preset: NativeSceneSearchPreset
        let expandConcepts: Bool
    }
}
