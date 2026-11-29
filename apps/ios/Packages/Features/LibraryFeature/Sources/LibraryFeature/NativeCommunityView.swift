import DesignSystem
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
                            destination(entry)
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
                        destination(entry)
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
            if entry.record.title != entry.photographer.name {
                Text(entry.photographer.name).foregroundStyle(.secondary)
            }
            if let date = try? ATProtoDate(entry.record.date) {
                Text(date.date, style: .relative).font(.caption).foregroundStyle(.secondary)
            }
        }
    }

    @ViewBuilder private func destination(_ entry: NativeCommunityEntry) -> some View {
        if entry.record.kind == "Setup" {
            PhotographerView(person: entry.photographer, records: model.records, featuredSetup: entry)
        } else {
            CommunityEntryView(entry: entry, records: model.records)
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
    var featuredSetup: NativeCommunityEntry?
    @State private var library: NativeCommunityRecords.GalleryLibrary?
    @State private var galleryFailed = false

    var body: some View {
        ScrollView {
            LazyVStack(alignment: .leading, spacing: 20) {
                if let handle = person.handle {
                    Text("@\(handle)").font(.subheadline).foregroundStyle(.secondary)
                }
                profileActions
                gallerySection
            }
            .padding()
        }
        .navigationTitle(person.name)
        .task(id: person.did) { await loadGalleries() }
        .refreshable { await loadGalleries() }
    }

    private var profileActions: some View {
        InstrumentPanel {
            VStack(spacing: 0) {
                profileLink("Public setup", icon: "camera") {
                    PublicSetupView(
                        person: person, records: records, featured: featuredSetup, library: library)
                }
                Divider()
                profileLink("Galleries", icon: "photo.on.rectangle") {
                    if let library {
                        NativePublicGalleries(person: person, library: library)
                    } else {
                        PublicGalleryLoader(person: person, records: records)
                    }
                }
                Divider()
                profileLink("Search photos", icon: "magnifyingglass") {
                    NativeSceneSearchView(repo: person.did) { try await records.photoSearch(person) }
                }
                Divider()
                profileLink("Map and filters", icon: "map") {
                    NativeProfilePhotosView(repo: person.did) { try await records.profilePhotos(person) }
                }
            }
        }
    }

    private func profileLink<Destination: View>(
        _ title: String, icon: String, @ViewBuilder content: () -> Destination
    ) -> some View {
        NavigationLink(destination: content()) {
            HStack {
                Image(systemName: icon).foregroundStyle(HypoTheme.ColorToken.accent).frame(width: 26)
                Text(title)
                Spacer()
                Image(systemName: "chevron.right").font(.caption.weight(.semibold)).foregroundStyle(
                    .secondary)
            }
            .frame(minHeight: 44)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
    }

    private var gallerySection: some View {
        VStack(alignment: .leading, spacing: 10) {
            Text("Galleries").font(.title3.bold()).accessibilityAddTraits(.isHeader)
            if let library, !library.galleries.isEmpty {
                NativePublicGalleryGrid(
                    person: person, library: library, galleries: Array(library.galleries.prefix(4)))
            } else if galleryFailed {
                Button("Retry loading galleries") { Task { await loadGalleries() } }
            } else if library == nil {
                ProgressView("Loading galleries…")
            } else {
                Text("No public galleries").foregroundStyle(.secondary)
            }
        }
    }

    private func loadGalleries() async {
        do {
            let loaded = try await records.galleries(person)
            guard !Task.isCancelled else { return }
            library = loaded
            galleryFailed = false
        } catch { if !Task.isCancelled { galleryFailed = true } }
    }

}

private struct PublicSetupView: View {
    let person: NativePhotographer
    let records: NativeCommunityRecords
    let featured: NativeCommunityEntry?
    let library: NativeCommunityRecords.GalleryLibrary?
    @State private var setups: [NativeCommunityEntry] = []
    @State private var inventory: [NativeCommunityRecords.GearSection]?
    @State private var inventoryFailed = false
    @State private var setupsFailed = false

    var body: some View {
        List {
            ForEach(setups) { setup in
                let title = setup.record.title == person.name ? "Featured setup" : setup.record.title
                if setup.record.notes != nil || setup.record.text("gallery") != nil || setup.record.hasGear {
                    Section(title) { setupContent(setup) }
                }
            }
            if let inventory {
                ForEach(inventory) { group in
                    Section(group.title) { ForEach(group.labels, id: \.self) { Text($0) } }
                }
                if inventory.isEmpty {
                    ContentUnavailableView("No public gear listed", systemImage: "camera")
                }
            } else if inventoryFailed {
                Button("Retry loading gear") { Task { await loadInventory() } }
            } else {
                ProgressView("Loading gear…")
            }
            if setupsFailed { Button("Retry loading setups") { Task { await loadSetups() } } }
        }
        .navigationTitle("Public setup")
        .task(id: person.did) { await loadInventory() }
        .task(id: person.did) { await loadSetups() }
        .refreshable {
            async let gear: Void = loadInventory()
            async let published: Void = loadSetups()
            _ = await (gear, published)
        }
    }

    private func setupContent(_ setup: NativeCommunityEntry) -> some View {
        Group {
            if let notes = setup.record.notes { Text(notes) }
            if let uri = setup.record.text("gallery") {
                NavigationLink("Featured gallery") {
                    if let library, let gallery = library.galleries.first(where: { $0.uri == uri }) {
                        NativePublicGallery(
                            person: person, gallery: gallery, pds: library.pds,
                            photos: library.index.photosByGallery[uri, default: []])
                    } else {
                        PublicGalleryLoader(person: person, records: records, featuredURI: uri)
                    }
                }
            }
            if setup.record.hasGear {
                DisclosureGroup("Featured gear") {
                    SetupGearList(setup: setup.record, person: person, records: records)
                }
            }
        }
    }

    private func loadSetups() async {
        if setups.isEmpty, let featured { setups = [featured] }
        do {
            var loaded = try await records.profile(person)
            guard !Task.isCancelled else { return }
            if let featured {
                loaded.removeAll { $0.id == featured.id }
                loaded.insert(featured, at: 0)
            }
            setups = loaded
            setupsFailed = false
        } catch { if !Task.isCancelled { setupsFailed = true } }
    }

    private func loadInventory() async {
        do {
            let loaded = try await records.publicGear(person)
            guard !Task.isCancelled else { return }
            inventory = loaded
            inventoryFailed = false
        } catch { if !Task.isCancelled { inventoryFailed = true } }
    }
}

private struct SetupGearList: View {
    let setup: PublicCommunityRecord
    let person: NativePhotographer
    let records: NativeCommunityRecords
    @State private var gear: [NativeAccountRecord]?

    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            if let gear {
                ForEach(gear) { item in
                    if item.title != "Untitled" { Text(item.title) }
                }
                if gear.allSatisfy({ $0.title == "Untitled" }) {
                    Text("Gear details unavailable").foregroundStyle(.secondary)
                }
            } else {
                ProgressView("Loading gear…")
            }
        }
        .task(id: setup.uri) {
            guard gear == nil else { return }
            let loaded = await records.gear(for: setup, person: person)
            if !Task.isCancelled { gear = loaded }
        }
    }
}
