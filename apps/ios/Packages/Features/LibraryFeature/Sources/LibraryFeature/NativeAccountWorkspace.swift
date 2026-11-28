import DesignSystem
import Foundation
import HypoLexicon
import SwiftUI

public enum NativeAccountWorkspaceKind: String, CaseIterable, Identifiable, Sendable {
    case galleries, scans, workflows, setups

    public var id: Self { self }
    public var title: String {
        switch self {
        case .galleries: "Galleries"
        case .scans: "Scanning"
        case .workflows: "Workflows"
        case .setups: "Published setups"
        }
    }

    var icon: String {
        switch self {
        case .galleries: "photo.on.rectangle.angled"
        case .scans: "scanner"
        case .workflows: "point.3.connected.trianglepath.dotted"
        case .setups: "camera.on.rectangle"
        }
    }

    fileprivate var collections: [WorkspaceCollection] {
        switch self {
        case .galleries: [.gallery, .photo]
        case .scans: [.scanning, .scanSetup]
        case .workflows: [.workflowRun, .workflowTemplate, .developmentPlan]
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
}

enum WorkspaceCollection: String, Identifiable, Sendable {
    case gallery = "social.grain.gallery"
    case photo = "social.grain.photo"
    case scanning = "app.graycard.process.digitizeSession"
    case scanSetup = "app.graycard.instance.scanSetup"
    case workflowRun = "app.graycard.workflow.run"
    case workflowTemplate = "app.graycard.workflow.template"
    case developmentPlan = "app.graycard.process.developmentPlan"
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
        case .developmentPlan: "Development plans"
        case .setup: "Published setups"
        }
    }

    var nameKey: String? {
        switch self {
        case .gallery: "title"
        case .photo: "alt"
        case .scanning: nil
        case .workflowRun: "label"
        case .scanSetup, .workflowTemplate, .developmentPlan, .setup: "name"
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
            if let repo, kind == .setups {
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
    @State private var isLoading = true
    @State private var error = false
    @State private var query = ""
    @State private var createsRecord = false

    var body: some View {
        List {
            if error {
                Label("Showing available records. Pull to refresh.", systemImage: "arrow.clockwise")
                    .font(.footnote)
            }
            ForEach(visibleRecords) { record in
                NavigationLink {
                    NativeAccountRecordView(
                        collection: collection, repo: repo, pds: pds, store: store, record: record
                    ) {
                        Task { await loadCache() }
                    }
                } label: {
                    VStack(alignment: .leading, spacing: 4) {
                        Text(record.title).font(.headline)
                        if !record.summary.isEmpty {
                            Text(record.summary).lineLimit(2).foregroundStyle(.secondary)
                        }
                        if record.pending { Label("Waiting to sync", systemImage: "clock").font(.caption) }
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
    }
}

private struct NativeAccountRecordView: View {
    let collection: WorkspaceCollection
    let repo: String
    let pds: URL?
    let store: NativeAccountRecords
    @State var record: NativeAccountRecord
    let onChange: () -> Void
    @State private var editing = false
    @State private var starting = false
    @State private var confirmsRun = false
    @State private var runMessage: String?

    var body: some View {
        List {
            if collection == .gallery {
                NativeGalleryContents(record: record, repo: repo, pds: pds, store: store)
            }
            if collection == .photo, let url = record.imageURL(repo: repo, pds: pds) {
                NativePhotoThumbnail(url: url, title: record.title)
            }
            if collection == .workflowRun { NativeWorkflowStages(run: record, repo: repo, store: store) }
            if collection == .workflowTemplate {
                Button("Start a run", systemImage: "play.circle") { confirmsRun = true }.disabled(starting)
                if let runMessage { Text(runMessage).foregroundStyle(.secondary) }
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
        .navigationTitle(record.title)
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
        .confirmationDialog("Start a workflow run?", isPresented: $confirmsRun) {
            Button("Start run") { Task { await startRun() } }
        }
    }

    private func startRun() async {
        guard !starting else { return }
        starting = true
        defer { starting = false }
        do {
            try await store.startWorkflow(repo: repo, template: record)
            runMessage = "Run added to Workflow runs."
        } catch let error as NativeAccountRecordError {
            runMessage = error.localizedDescription
        } catch {
            runMessage = "This run couldn’t be created. Try again."
        }
    }
}
