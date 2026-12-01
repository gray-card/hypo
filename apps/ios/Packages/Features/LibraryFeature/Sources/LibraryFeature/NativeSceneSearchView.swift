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
    @State private var rankProvider: GalleryAnalysisProvider = .claude
    @State private var rankKey = ""
    @State private var rankModel = ""
    @State private var rankStatus: String?
    @State private var rankRequest: UUID?
    @State private var ranking = false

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
                    DisclosureGroup("AI ranking") {
                        Picker("Provider", selection: $rankProvider) {
                            ForEach(GalleryAnalysisProvider.allCases) { Text($0.name).tag($0) }
                        }
                        SecureField("API key", text: $rankKey)
                        TextField("Model (optional)", text: $rankModel)
                        Text(
                            "Ranking sends this query and up to 30 text descriptions to the selected provider."
                        )
                        .font(.footnote).foregroundStyle(.secondary)
                        Button(ranking ? "Ranking…" : "Rank results") { rankRequest = UUID() }
                            .disabled(
                                hits.isEmpty || searching || ranking
                                    || rankKey.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
                        if let rankStatus { Text(rankStatus).font(.footnote).foregroundStyle(.secondary) }
                    }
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
            rankRequest = nil
            rankStatus = nil
            ranking = false
            await search()
        }
        .task(id: rankRequest) {
            if rankRequest != nil { await rerank() }
        }
        .onChange(of: rankProvider) { _, _ in
            rankRequest = nil
            ranking = false
            rankStatus = nil
            rankKey = ""
            rankModel = ""
        }
    }

    private func rerank() async {
        guard let engine else { return }
        let term = query.trimmingCharacters(in: .whitespacesAndNewlines)
        let provider = NativeSearchRanking(
            provider: rankProvider,
            key: rankKey.trimmingCharacters(in: .whitespacesAndNewlines),
            model: rankModel.trimmingCharacters(in: .whitespacesAndNewlines))
        ranking = true
        rankStatus = nil
        defer { if !Task.isCancelled { ranking = false } }
        do {
            let ranked = try await engine.search(term, preset: preset, expandConcepts: expandConcepts) {
                candidates in
                try await provider.scores(term, candidates: candidates)
            }
            try Task.checkCancellation()
            hits = ranked.filter { photos[$0.uri] != nil }
            rankStatus = "Results ranked with \(provider.provider.name)."
        } catch {
            if !Task.isCancelled {
                rankStatus = "AI ranking couldn’t finish. Your original results are still available."
            }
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
