import Foundation
import HypoLexicon
import Observation
import SwiftUI

@MainActor
@Observable
public final class NativeCommunityModel {
    fileprivate let records = NativeCommunityRecords()
    fileprivate var following: [NativeCommunityEntry] = []
    fileprivate var followingRepo: String?
    fileprivate var follows: [NativePhotographer] = []
    fileprivate var loadedPeople = 0
    fileprivate var loading = false
    fileprivate var followingFailed = false

    public init() {}

    public func loadFollowing(repo: String?, refresh: Bool = false) async {
        if followingRepo == repo && !refresh && (!following.isEmpty || loading) { return }
        if followingRepo != repo {
            following = []
            follows = []
            loadedPeople = 0
            loading = false
            followingFailed = false
            followingRepo = repo
        }
        guard let repo, !loading else { return }
        loading = true
        defer { if followingRepo == repo { loading = false } }
        do {
            let people = try await records.following(repo)
            guard followingRepo == repo, !Task.isCancelled else { return }
            let activity = await records.activity(for: Array(people.prefix(8)))
            guard followingRepo == repo, !Task.isCancelled else { return }
            follows = people
            loadedPeople = min(people.count, 8)
            following = activity
            followingFailed = false
        } catch {
            if followingRepo == repo && !Task.isCancelled { followingFailed = true }
        }
    }

    fileprivate func loadMoreFollowing() async {
        guard let repo = followingRepo, !loading, loadedPeople < follows.count else { return }
        loading = true
        defer { if followingRepo == repo { loading = false } }
        let next = Array(follows.dropFirst(loadedPeople).prefix(8))
        let items = await records.activity(for: next)
        guard followingRepo == repo, !Task.isCancelled else { return }
        loadedPeople += next.count
        following = (following + items).sorted { $0.record.date > $1.record.date }
    }
}

public struct NativeCommunityView: View {
    public enum Mode: Sendable { case following, discover }
    let mode: Mode
    let model: NativeCommunityModel
    let repo: String?
    let signIn: () -> Void
    @State private var setups: [NativeCommunityEntry] = []
    @State private var cursor: String?
    @State private var loading = false
    @State private var failed = false
    @State private var query = ""
    @State private var people: [NativePhotographer] = []

    public init(mode: Mode, model: NativeCommunityModel, repo: String?, signIn: @escaping () -> Void) {
        self.mode = mode
        self.model = model
        self.repo = repo
        self.signIn = signIn
    }

    public var body: some View {
        Group {
            if mode == .following {
                followingView
                    .task(id: repo) { await model.loadFollowing(repo: repo) }
            } else {
                discoverView
                    .searchable(text: $query, prompt: "Find a photographer")
                    .task { if setups.isEmpty { await loadDiscover(reset: true) } }
                    .task(id: query) { await search() }
            }
        }
        .navigationTitle(mode == .following ? "Following" : "Discover")
    }

    private var followingView: some View {
        Group {
            if repo == nil {
                ContentUnavailableView {
                    Label("Sign in to see following activity", systemImage: "person.2")
                } description: {
                    Text("See public Hypo activity from your Bluesky and Grain follows.")
                } actions: {
                    Button("Open Settings", action: signIn).buttonStyle(.borderedProminent)
                }
            } else {
                List {
                    ForEach(model.following) { entry in
                        NavigationLink {
                            CommunityEntryView(entry: entry, records: model.records)
                        } label: {
                            entryLabel(entry)
                        }
                    }
                    if model.loading { ProgressView("Checking activity…") }
                    if model.followingFailed {
                        Button("Retry") { Task { await model.loadFollowing(repo: repo, refresh: true) } }
                    }
                    if model.loadedPeople < model.follows.count && !model.loading {
                        Button("Load more activity") { Task { await model.loadMoreFollowing() } }
                    }
                    if model.following.isEmpty && !model.loading && !model.followingFailed
                        && model.loadedPeople == model.follows.count
                    {
                        ContentUnavailableView("No recent activity", systemImage: "person.2")
                    }
                }
                .refreshable { await model.loadFollowing(repo: repo, refresh: true) }
            }
        }
    }

    private var discoverView: some View {
        List {
            if trimmedQuery.isEmpty {
                ForEach(setups) { entry in
                    NavigationLink {
                        CommunityEntryView(entry: entry, records: model.records)
                    } label: {
                        entryLabel(entry)
                    }
                }
                if loading { ProgressView("Loading setups…") }
                if failed { Button("Retry") { Task { await loadDiscover(reset: setups.isEmpty) } } }
                if cursor != nil && !loading {
                    Button("More setups") { Task { await loadDiscover(reset: false) } }
                }
                if setups.isEmpty && !loading && !failed && cursor == nil {
                    ContentUnavailableView("No setups found", systemImage: "camera")
                }
            } else {
                ForEach(people) { person in
                    NavigationLink(person.name) { PhotographerView(person: person, records: model.records) }
                }
            }
        }
        .refreshable { await loadDiscover(reset: true) }
    }

    private func entryLabel(_ entry: NativeCommunityEntry) -> some View {
        VStack(alignment: .leading, spacing: 4) {
            Text(entry.record.title).font(.headline)
            Text(entry.photographer.name).foregroundStyle(.secondary)
            if let date = try? ATProtoDate(entry.record.date) {
                Text(date.date, style: .relative).font(.caption).foregroundStyle(.secondary)
            }
        }
    }

    private var trimmedQuery: String { query.trimmingCharacters(in: .whitespacesAndNewlines) }

    private func search() async {
        people = []
        let value = trimmedQuery
        guard value.count > 1 else { return }
        do {
            try await Task.sleep(for: .milliseconds(250))
            let results = try await model.records.search(value)
            if !Task.isCancelled { people = results }
        } catch { return }
    }

    private func loadDiscover(reset: Bool) async {
        guard !loading else { return }
        loading = true
        defer { loading = false }
        do {
            let page = try await model.records.discover(cursor: reset ? nil : cursor)
            guard !Task.isCancelled else { return }
            var seen = Set(reset ? [] : setups.map(\.id))
            let unique = page.entries.filter { seen.insert($0.id).inserted }
            if reset { setups = unique } else { setups += unique }
            cursor = page.cursor
            failed = false
        } catch { if !Task.isCancelled { failed = true } }
    }
}

private struct CommunityEntryView: View {
    let entry: NativeCommunityEntry
    let records: NativeCommunityRecords

    var body: some View {
        List {
            NavigationLink(entry.photographer.name) {
                PhotographerView(person: entry.photographer, records: records)
            }
            LabeledContent("Record", value: entry.record.kind)
            if let notes = entry.record.notes { Section("Notes") { Text(notes) } }
        }
        .navigationTitle(entry.record.title)
    }
}

private struct PhotographerView: View {
    let person: NativePhotographer
    let records: NativeCommunityRecords
    @State private var setups: [NativeCommunityEntry] = []
    @State private var loading = true
    @State private var failed = false

    var body: some View {
        List {
            if let handle = person.handle { Text("@\(handle)").foregroundStyle(.secondary) }
            NavigationLink {
                NativePublicGalleries(person: person, records: records)
            } label: {
                Label("Browse galleries", systemImage: "photo.on.rectangle")
            }
            NavigationLink {
                NativeSceneSearchView(repo: person.did) { try await records.photoSearch(person) }
            } label: {
                Label("Search photos", systemImage: "magnifyingglass")
            }
            NavigationLink {
                NativeProfilePhotosView(repo: person.did) { try await records.profilePhotos(person) }
            } label: {
                Label("Map and filters", systemImage: "map")
            }
            Section("Public setups") {
                if loading { ProgressView("Loading setups…") }
                if failed { Button("Retry") { Task { await load() } } }
                if !loading && !failed && setups.isEmpty {
                    Text("No public setups").foregroundStyle(.secondary)
                }
                ForEach(setups) { entry in
                    NavigationLink(entry.record.title) {
                        List {
                            if let notes = entry.record.notes { Text(notes) }
                            if let kind = entry.record.text("kind") { LabeledContent("Kind", value: kind) }
                        }
                        .navigationTitle(entry.record.title)
                    }
                }
            }
        }
        .navigationTitle(person.name)
        .task { await load() }
    }

    private func load() async {
        loading = true
        defer { loading = false }
        do {
            setups = try await records.profile(person)
            failed = false
        } catch { failed = true }
    }
}
