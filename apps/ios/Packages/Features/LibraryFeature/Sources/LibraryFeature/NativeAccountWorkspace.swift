import DesignSystem
import Foundation
import HypoLexicon
import SwiftUI

public enum NativeAccountWorkspaceKind: String, CaseIterable, Identifiable, Sendable {
    case inventory, galleries, scans, workflows, printing, setups

    public var id: Self { self }
    public var title: String {
        switch self {
        case .inventory: "Equipment and film"
        case .galleries: "Galleries"
        case .scans: "Scanning"
        case .workflows: "Workflows"
        case .printing: "Print plans"
        case .setups: "Published setups"
        }
    }

    var icon: String {
        switch self {
        case .inventory: "camera.on.rectangle"
        case .galleries: "photo.on.rectangle.angled"
        case .scans: "scanner"
        case .workflows: "point.3.connected.trianglepath.dotted"
        case .printing: "printer"
        case .setups: "camera.on.rectangle"
        }
    }

    fileprivate var collections: [WorkspaceCollection] {
        switch self {
        case .inventory, .printing: []
        case .galleries: [.gallery, .photo]
        case .scans: [.scanning, .scanSetup]
        case .workflows: [.workflowRun, .workflowTemplate]
        case .setups: [.setup]
        }
    }
}

public struct NativeLibraryTools: View {
    let repo: String?
    let pds: URL?
    let records: NativeAccountRecords
    let community: NativeCommunityModel
    let signIn: () -> Void

    public init(
        repo: String?, pds: URL?, records: NativeAccountRecords,
        community: NativeCommunityModel, signIn: @escaping () -> Void
    ) {
        self.repo = repo
        self.pds = pds
        self.records = records
        self.community = community
        self.signIn = signIn
    }

    public var body: some View {
        VStack(alignment: .leading, spacing: HypoTheme.Space.two) {
            Text("Workspaces").font(.headline)
            ForEach(NativeAccountWorkspaceKind.allCases) { kind in
                NavigationLink {
                    NativeAccountWorkspace(kind: kind, repo: repo, pds: pds, records: records, signIn: signIn)
                } label: {
                    row(kind.title, icon: kind.icon)
                }
                .buttonStyle(.plain)
            }
            if let repo {
                NavigationLink {
                    NativeDevelopmentRecordsView(repo: repo, store: records)
                } label: {
                    row("Development", icon: "flask")
                }
                .buttonStyle(.plain)
                NavigationLink {
                    NativeSceneSearchView(repo: repo) { try await photoSearch(repo: repo) }
                } label: {
                    row("Search photos", icon: "magnifyingglass")
                }
                .buttonStyle(.plain)
                NavigationLink {
                    NativeProfilePhotosView(repo: repo) { try await profilePhotos(repo: repo) }
                } label: {
                    row("Map and filters", icon: "map")
                }
                .buttonStyle(.plain)
                NavigationLink {
                    NativeLibraryInsights(repo: repo, store: records)
                } label: {
                    row("Insights", icon: "chart.bar")
                }
                .buttonStyle(.plain)

            }
            NavigationLink {
                NativeCommunityView(mode: .following, model: community, repo: repo, signIn: signIn)
            } label: {
                row("Following", icon: "person.2")
            }
            .buttonStyle(.plain)
            NavigationLink {
                NativeCommunityView(mode: .discover, model: community, repo: repo, signIn: signIn)
            } label: {
                row("Discover", icon: "safari")
            }
            .buttonStyle(.plain)
        }
    }

    @ViewBuilder
    public func developmentRecordsLink() -> some View {
        if let repo {
            NavigationLink {
                NativeDevelopmentRecordsView(repo: repo, store: records)
            } label: {
                row("Development sequences and history", icon: "flask")
            }
        }
    }

    private func profilePhotos(repo: String) async throws -> NativeProfilePhotoIndex {
        let batches = try await withThrowingTaskGroup(of: (String, [NativeAccountRecord]).self) { group in
            let store = records
            for collection in NativeProfilePhotoIndex.collections {
                group.addTask {
                    try? await store.updateCache(repo: repo, collection: collection)
                    try Task.checkCancellation()
                    return (collection, try await store.cached(repo: repo, collection: collection))
                }
            }
            var batches: [String: [NativeAccountRecord]] = [:]
            for try await (collection, batch) in group { batches[collection] = batch }
            return batches
        }
        let pds = pds
        return try await Task.detached(priority: .userInitiated) {
            try NativeProfilePhotoIndex(batches: batches, pds: pds)
        }.value
    }

    private func photoSearch(repo: String) async throws -> NativeSceneSearchView.Photos {
        async let scenes = records.sceneSearchRecords(repo: repo)
        async let photos = searchRecords(repo: repo, collection: WorkspaceCollection.photo.rawValue)
        async let galleries = searchRecords(repo: repo, collection: WorkspaceCollection.gallery.rawValue)
        async let items = searchRecords(repo: repo, collection: "social.grain.gallery.item")
        let captions = try await NativeSceneSearchInput.galleryCaptions(galleries: galleries, items: items)
        return try await .init(records: photos, captions: captions, scenes: scenes, pds: pds)
    }

    private func searchRecords(repo: String, collection: String) async throws -> [NativeAccountRecord] {
        try? await records.updateCache(repo: repo, collection: collection)
        try Task.checkCancellation()
        return try await records.cached(repo: repo, collection: collection)
    }

    private func row(_ title: String, icon: String) -> some View {
        HStack {
            Label(title, systemImage: icon)
            Spacer()
            Image(systemName: "chevron.right").font(.caption).foregroundStyle(.secondary)
        }
        .padding(.horizontal, HypoTheme.Space.two)
        .frame(minHeight: 44)
        .contentShape(Rectangle())
        .accessibilityIdentifier("library.native.\(title.lowercased())")
    }

    @ViewBuilder
    func inventoryLink(_ category: LibraryCategory) -> some View {
        let kinds: [InventoryKind] =
            switch category {
            case .cameras: InventoryKind.equipment.filter { ["camera", "filmBack"].contains($0.id) }
            case .lenses: InventoryKind.equipment.filter { ["lens", "filter"].contains($0.id) }
            case .chemistry: InventoryKind.equipment.filter { $0.id == "chemistry" }
            case .film: [.reserve]
            case .rolls: [.roll]
            case .recipes: []
            }
        if let repo {
            ForEach(kinds) { kind in
                NavigationLink {
                    NativeInventoryList(kind: kind, repo: repo, store: records)
                } label: {
                    Label("Manage \(kind.title.lowercased())", systemImage: "square.and.pencil")
                }
                .buttonStyle(.bordered)
            }
        }
    }

    func inventoryKind(_ item: LibraryItem) -> InventoryKind? {
        guard let repo, let uri = try? ATURI(item.id), uri.authority == repo,
            let collection = uri.collection?.rawValue
        else { return nil }
        return (InventoryKind.equipment + [.roll, .reserve]).first { $0.collection == collection }
    }

    @ViewBuilder
    func inventoryRecordLink(_ item: LibraryItem, onChange: @escaping () async -> Void) -> some View {
        if let repo, let kind = inventoryKind(item) {
            NavigationLink {
                NativeInventoryRecordRoute(
                    item: item, kind: kind, repo: repo, store: records, onChange: onChange)
            } label: {
                Label("Record details", systemImage: "square.and.pencil").frame(minHeight: 44)
            }
            .buttonStyle(.bordered)
        }
    }
}

enum WorkspaceCollection: String, Identifiable, Sendable {
    case gallery = "social.grain.gallery"
    case photo = "social.grain.photo"
    case scanning = "app.graycard.process.digitizeSession"
    case scanSetup = "app.graycard.instance.scanSetup"
    case workflowRun = "app.graycard.workflow.run"
    case workflowTemplate = "app.graycard.workflow.template"
    case setup = "app.graycard.setup"

    var id: String { rawValue }
    var title: String {
        switch self {
        case .gallery: "Galleries"
        case .photo: "Photos"
        case .scanning: "Scan sessions"
        case .scanSetup: "Scan setups"
        case .workflowRun: "Workflow runs"
        case .workflowTemplate: "Templates"
        case .setup: "Published setups"
        }
    }

    var nameKey: String? {
        switch self {
        case .gallery: "title"
        case .photo: "alt"
        case .scanning: nil
        case .workflowRun: "label"
        case .scanSetup, .workflowTemplate, .setup: "name"
        }
    }

    var notesKey: String {
        switch self {
        case .gallery: "description"
        case .setup: "summary"
        default: "notes"
        }
    }
    var canCreate: Bool { [.gallery, .scanning, .scanSetup, .workflowTemplate, .setup].contains(self) }
    var canEdit: Bool { true }

    var referenceFields: [WorkspaceReferenceField] {
        switch self {
        case .scanning:
            [
                .init(
                    key: "scanSetup", label: "Scan setup", collection: WorkspaceCollection.scanSetup.rawValue),
                .init(
                    key: "filmRolls", label: "Film rolls", collection: GraycardNSID.filmRoll.rawValue,
                    multiple: true),
                .init(
                    key: "photos", label: "Photos", collection: WorkspaceCollection.photo.rawValue,
                    multiple: true),
                .init(key: "scanner", label: "Scanner", collection: "app.graycard.instance.scanner"),
                .init(key: "camera", label: "Camera", collection: "app.graycard.instance.camera"),
                .init(key: "lens", label: "Lens", collection: "app.graycard.instance.lens"),
            ]
        case .setup:
            [.init(key: "gallery", label: "Gallery", collection: WorkspaceCollection.gallery.rawValue)]
        default: []
        }
    }
}

struct WorkspaceReferenceField: Identifiable {
    let key: String
    let label: String
    let collection: String
    var multiple = false
    var id: String { key }
}

public struct NativeAccountWorkspace: View {
    private let kind: NativeAccountWorkspaceKind
    private let repo: String?
    private let pds: URL?
    private let records: NativeAccountRecords
    private let signIn: () -> Void

    public init(
        kind: NativeAccountWorkspaceKind, repo: String?, pds: URL?, records: NativeAccountRecords,
        signIn: @escaping () -> Void
    ) {
        self.kind = kind
        self.repo = repo
        self.pds = pds
        self.records = records
        self.signIn = signIn
    }

    public var body: some View {
        Group {
            if let repo, kind == .inventory {
                NativeInventoryWorkspace(repo: repo, store: records)
            } else if let repo, kind == .printing {
                NativePrintPlans(repo: repo, pds: pds, store: records)
            } else if let repo, kind == .setups {
                NativeCollectionView(collection: .setup, repo: repo, pds: pds, store: records)
            } else if let repo {
                List(kind.collections) { collection in
                    NavigationLink(collection.title) {
                        NativeCollectionView(collection: collection, repo: repo, pds: pds, store: records)
                    }
                }
            } else {
                ContentUnavailableView {
                    Label("Sign in to open \(kind.title.lowercased())", systemImage: kind.icon)
                } description: {
                    Text("Open the records in your Hypo account.")
                } actions: {
                    Button("Open Settings", action: signIn).buttonStyle(.borderedProminent)
                }
            }
        }
        .navigationTitle(kind.title)
    }
}

private struct NativeCollectionView: View {
    let collection: WorkspaceCollection
    let repo: String
    let pds: URL?
    let store: NativeAccountRecords
    @State private var records: [NativeAccountRecord] = []
    @State private var galleryIndex: NativeGalleryIndex?
    @State private var isLoading = true
    @State private var error = false
    @State private var query = ""
    @State private var createsRecord = false

    var body: some View {
        Group {
            if collection == .gallery || collection == .photo {
                ScrollView {
                    if error { refreshNotice }
                    if collection == .gallery {
                        LazyVGrid(columns: [.init(.adaptive(minimum: 145), spacing: 12)], spacing: 16) {
                            ForEach(visibleRecords) { record in
                                NavigationLink {
                                    destination(record)
                                } label: {
                                    NativeGalleryCover(
                                        gallery: record,
                                        photo: galleryIndex?.photosByGallery[record.uri]?.first,
                                        repo: repo, pds: pds)
                                }
                                .buttonStyle(.plain)
                            }
                        }
                    } else {
                        NativePhotoGrid(photos: visibleRecords, repo: repo, pds: pds) { destination($0) }
                    }
                }
                .contentMargins(16)
            } else {
                List {
                    if error { refreshNotice }
                    ForEach(visibleRecords) { record in
                        NavigationLink {
                            destination(record)
                        } label: {
                            VStack(alignment: .leading, spacing: 4) {
                                Text(record.title).font(.headline)
                                if !record.summary.isEmpty {
                                    Text(record.summary).lineLimit(2).foregroundStyle(.secondary)
                                }
                                if record.pending {
                                    Label("Waiting to sync", systemImage: "clock").font(.caption)
                                }
                            }
                        }
                    }
                }
            }
        }
        .overlay {
            if isLoading && records.isEmpty { ProgressView("Loading \(collection.title.lowercased())…") }
            if !isLoading && !error && visibleRecords.isEmpty {
                ContentUnavailableView(
                    query.isEmpty ? "No \(collection.title.lowercased())" : "No matches", systemImage: "tray")
            }
        }
        .navigationTitle(collection.title)
        .searchable(text: $query)
        .toolbar {
            if collection.canCreate {
                ToolbarItem(placement: .primaryAction) {
                    Button(collection == .setup ? "Publish setup" : "Add record", systemImage: "plus") {
                        createsRecord = true
                    }
                }
            }
        }
        .task(id: repo) { await reload() }
        .refreshable { await reload() }
        .sheet(isPresented: $createsRecord) {
            NativeAccountRecordForm(collection: collection, repo: repo, store: store, original: nil) { _ in
                Task { await loadCache() }
            }
        }
    }

    private var refreshNotice: some View {
        Label("Showing available records. Pull to refresh.", systemImage: "arrow.clockwise").font(.footnote)
    }

    private func destination(_ record: NativeAccountRecord) -> some View {
        NativeAccountRecordView(collection: collection, repo: repo, pds: pds, store: store, record: record) {
            Task { await loadCache() }
        }
    }

    private func refreshGalleryIndex() async {
        async let photos: Void? = try? store.updateCache(
            repo: repo, collection: WorkspaceCollection.photo.rawValue)
        async let links: Void? = try? store.updateCache(repo: repo, collection: NativeGalleryIndex.links)
        _ = await (photos, links)
        if !Task.isCancelled { await loadCache() }
    }

    private var visibleRecords: [NativeAccountRecord] {
        guard !query.isEmpty else { return records }
        return records.filter {
            $0.title.localizedStandardContains(query) || $0.summary.localizedStandardContains(query)
        }
    }

    private func loadCache() async {
        if let local = try? await store.cached(repo: repo, collection: collection.rawValue) {
            records = local
        }
        if collection == .gallery {
            async let photos = store.cached(repo: repo, collection: WorkspaceCollection.photo.rawValue)
            async let links = store.cached(repo: repo, collection: NativeGalleryIndex.links)
            galleryIndex = try? await .init(photos: photos, links: links)
        }
    }

    private func reload() async {
        await loadCache()
        isLoading = true
        defer { isLoading = false }
        do {
            try await store.updateCache(repo: repo, collection: collection.rawValue)
            error = false
            await loadCache()
        } catch is CancellationError {
            return
        } catch { self.error = true }
        if collection == .gallery { await refreshGalleryIndex() }
    }
}

struct NativeAccountRecordView: View {
    let collection: WorkspaceCollection
    let repo: String
    let pds: URL?
    let store: NativeAccountRecords
    @State var record: NativeAccountRecord
    let onChange: () -> Void
    @State private var editing = false
    @State private var photoTool: NativePhotoTool?
    @State private var starting = false
    @State private var confirmsRun = false
    @State private var choosesSubjects = false
    @State private var runSubjects: [String: [String]] = [:]
    @State private var runMessage: String?
    @State private var finishingScan = false

    var body: some View {
        Group {
            if collection == .gallery {
                NativeGalleryContents(record: record, repo: repo, pds: pds, store: store) { updated in
                    record = updated
                    onChange()
                }
            } else {
                recordDetails
            }
        }
        .navigationTitle(collection == .photo && record.title == "Untitled" ? "Photo" : record.title)
        .toolbar {
            if collection.canEdit {
                ToolbarItem(placement: .primaryAction) {
                    Button("Edit") { editing = true }.disabled(record.pending)
                }
            }
        }
        .sheet(isPresented: $editing) {
            NativeAccountRecordForm(collection: collection, repo: repo, store: store, original: record) {
                replacement in
                record = replacement
                onChange()
            }
        }
        .sheet(item: $photoTool) { tool in
            NativePhotoToolSheet(tool: tool, photo: record, repo: repo, pds: pds, store: store) {
                if let photo = try? await store.cached(repo: repo, collection: collection.rawValue)
                    .first(where: { $0.uri == record.uri })
                {
                    record = photo
                }
                onChange()
            }
        }
        .confirmationDialog("Start a workflow run?", isPresented: $confirmsRun) {
            Button("Start run") { Task { await startRun() } }
            Button("Choose subjects") { choosesSubjects = true }
        }
        .sheet(isPresented: $choosesSubjects) { subjectPicker }
    }

    private var recordDetails: some View {
        List {
            if collection == .photo, let url = record.imageURL(repo: repo, pds: pds) {
                NativePhotoThumbnail(url: url, title: record.title)
            }
            if collection == .photo {
                DisclosureGroup("Photo tools") {
                    Button("Edit EXIF", systemImage: "slider.horizontal.3") { photoTool = .exif }
                    Button("Set gear", systemImage: "camera.aperture") { photoTool = .gear }
                    Button("Apply workflow", systemImage: "point.3.connected.trianglepath.dotted") {
                        photoTool = .workflow
                    }
                    if record.imageURL(repo: repo, pds: pds) != nil {
                        Button("Analyze photo", systemImage: "viewfinder") { photoTool = .analysis }
                    }
                }
            }
            if collection == .workflowRun { NativeWorkflowStages(run: record, repo: repo, store: store) }
            if collection == .workflowTemplate {
                Button("Start a run", systemImage: "play.circle") { confirmsRun = true }.disabled(starting)
                if let runMessage { Text(runMessage).foregroundStyle(.secondary) }
            }
            if collection == .scanning {
                if let date = try? ATProtoDate(record.field("finishedAt")) {
                    LabeledContent(
                        "Finished", value: date.date.formatted(date: .abbreviated, time: .shortened))
                } else {
                    Button("Finish scan session", systemImage: "checkmark.circle") {
                        Task { await finishScan() }
                    }
                    .disabled(finishingScan || record.pending)
                    if let runMessage { Text(runMessage).foregroundStyle(.secondary) }
                }
            }
            if !record.summary.isEmpty { Section("Notes") { Text(record.summary) } }
            if !record.field("method").isEmpty { LabeledContent("Method", value: record.field("method")) }
            if collection != .workflowRun, !record.field("status").isEmpty {
                LabeledContent("Status", value: record.field("status"))
            }
            ForEach(collection.referenceFields) { field in
                let count =
                    field.multiple
                    ? record.references(field.key).count : (record.field(field.key).isEmpty ? 0 : 1)
                if count > 0 { LabeledContent(field.label, value: "\(count) linked") }
            }
            if let date = try? ATProtoDate(record.createdAt) {
                LabeledContent("Created", value: date.date.formatted(date: .abbreviated, time: .shortened))
            }
        }
    }

    private var subjectPicker: some View {
        NavigationStack {
            List {
                ForEach(subjectFields) { field in
                    let values = Binding(
                        get: { runSubjects[field.key, default: []] },
                        set: { runSubjects[field.key] = $0 })
                    NavigationLink {
                        NativeReferencePicker(field: field, repo: repo, store: store, values: values)
                    } label: {
                        LabeledContent(field.label, value: "\(values.wrappedValue.count) linked")
                    }
                }
            }
            .navigationTitle("Workflow subjects")
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("Cancel") { choosesSubjects = false }
                }
                ToolbarItem(placement: .confirmationAction) {
                    Button("Start run") {
                        choosesSubjects = false
                        Task { await startRun(subjects: runSubjects.values.flatMap { $0 }) }
                    }
                    .disabled(runSubjects.values.allSatisfy(\.isEmpty))
                }
            }
        }
    }

    private var subjectFields: [WorkspaceReferenceField] {
        [
            .init(
                key: "rolls", label: "Film rolls", collection: InventoryKind.roll.collection, multiple: true),
            .init(key: "shoots", label: "Shoots", collection: "app.graycard.session.capture", multiple: true),
            .init(
                key: "photos", label: "Photos", collection: WorkspaceCollection.photo.rawValue, multiple: true
            ),
        ]
    }

    private func startRun(subjects: [String] = []) async {
        guard !starting else { return }
        starting = true
        defer { starting = false }
        do {
            try await store.startWorkflow(repo: repo, template: record, subjects: subjects)
            runMessage = "Run added to Workflow runs."
        } catch let error as NativeAccountRecordError {
            runMessage = error.localizedDescription
        } catch {
            runMessage = "This run couldn’t be created. Try again."
        }
    }

    private func finishScan() async {
        guard !finishingScan else { return }
        finishingScan = true
        defer { finishingScan = false }
        do {
            var values = record.fields
            let now = ATProtoDate(Date()).rawValue
            values["finishedAt"] = now
            values["updatedAt"] = now
            record = try await store.save(
                repo: repo, collection: collection.rawValue, existing: record,
                data: JSONSerialization.data(withJSONObject: values))
            onChange()
        } catch { runMessage = error.localizedDescription }
    }
}
