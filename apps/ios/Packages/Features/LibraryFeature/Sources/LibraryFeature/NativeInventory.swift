import Foundation
import HypoLexicon
import SwiftUI

struct InventoryKind: Identifiable, Hashable {
    let id: String
    let title: String
    var model: String?
    var modelKey = "type"

    var collection: String {
        id.contains(".") ? id : "app.graycard.instance.\(id)"
    }

    var catalog: Self? {
        model.map { .init(id: "app.graycard.catalog.\($0)", title: "Catalog models") }
    }

    static let reserve = Self(
        id: "filmStockpile", title: "Film reserve", model: "filmStock", modelKey: "stock")
    static let roll = Self(id: "filmRoll", title: "Film rolls", model: "filmStock", modelKey: "stock")
    static let maintenance = Self(id: "app.graycard.process.maintenanceSession", title: "Maintenance")
    static let shoots = Self(id: "app.graycard.session.capture", title: "Shoots")
    static let developmentPlans = Self(
        id: "app.graycard.process.developmentPlan", title: "Development sequences")
    static let developmentSessions = Self(
        id: "app.graycard.process.developSession", title: "Development history")
    static let printSessions = Self(id: "app.graycard.process.printSession", title: "Print sessions")
    static let galleryDefaults = Self(id: "app.graycard.gallery.defaults", title: "Gallery defaults")
    static let equipment: [Self] = [
        .init(id: "camera", title: "Cameras", model: "cameraType"),
        .init(id: "lens", title: "Lenses", model: "lensType"),
        .init(id: "filmBack", title: "Film backs", model: "filmBackType"),
        .init(id: "filter", title: "Filters", model: "filterType"),
        .init(id: "meter", title: "Meters", model: "meterType"),
        .init(id: "scanner", title: "Scanners", model: "scannerType"),
        .init(id: "enlarger", title: "Enlargers", model: "enlargerType"),
        .init(id: "enlargingLens", title: "Enlarging lenses", model: "enlargingLensType"),
        .init(id: "lightSource", title: "Light sources", model: "lightSourceType"),
        .init(id: "printer", title: "Printers", model: "printerType"),
        .init(id: "chemistry", title: "Chemistry", model: "chemistryType"),
        .init(id: "labAccount", title: "Labs", model: "lab", modelKey: "lab"),
        .init(id: "storageLocation", title: "Storage locations"),
    ]

    var fields: [InventoryField] {
        guard let nsid = try? NSID(collection) else { return [] }
        let schema = GeneratedLexiconValidator.editorFields(for: nsid)
        var managed: Set<String> = [
            "createdAt", "updatedAt", "provenance", "fieldProvenance", "exposurePlanSnapshot",
        ]
        let isDevelopment = self == .developmentPlans || self == .developmentSessions
        if isDevelopment { managed.formUnion(["steps", "developmentPlanSnapshot"]) }
        let primary: [String]
        if isDevelopment {
            primary = [
                "name", "developmentLocation", "process", "filmRolls", "developmentPlan", "tankType",
                "finishedAt",
            ]
        } else if self == .printSessions {
            primary = [
                "printProcess", "printMethod", "exposurePlan", "subject", "filmRoll", "paper",
                "exposureTimeSeconds", "grade", "copies", "finishedAt",
            ]
        } else {
            primary = ["name", "make", "brand", "model", modelKey, "nickname", "label", "quantity", "format"]
        }
        let candidates = schema.properties.compactMap { key, value -> InventoryField? in
            guard !managed.contains(key), case .object(let definition) = value,
                case .string(let type)? = definition["type"]
            else { return nil }
            let choiceOptions = isDevelopment ? NativeDevelopmentFields.choices[key] : nil
            let options: [String]
            if let choiceOptions {
                options = choiceOptions
            } else if case .array(let values)? = definition["knownValues"] {
                options = values.compactMap { if case .string(let value) = $0 { value } else { nil } }
            } else {
                options = []
            }
            let format = if case .string(let value)? = definition["format"] { value } else { nil as String? }
            let target =
                key == "subject" && self == .printSessions
                ? "social.grain.photo"
                : (key == modelKey ? catalog?.collection : Self.referenceCollections[key])
            let isURIList: Bool
            if case .object(let item)? = definition["items"], case .string("at-uri")? = item["format"] {
                isURIList = true
            } else {
                isURIList = false
            }
            return InventoryField(
                key: key, type: choiceOptions == nil ? type : "string", format: format,
                options: options, target: target, required: schema.required.contains(key),
                basicOrder: primary.firstIndex(of: key), isURIList: isURIList,
                valueStyle: InventoryValueStyle(key: key, definition: definition, type: type))
        }
        return candidates.sorted {
            let left = $0.basicOrder ?? Int.max
            let right = $1.basicOrder ?? Int.max
            return left == right ? $0.label < $1.label : left < right
        }
    }

    private static let referenceCollections = [
        "camera": "app.graycard.instance.camera", "filmBack": "app.graycard.instance.filmBack",
        "lens": "app.graycard.instance.lens", "shoot": "app.graycard.session.capture",
        "filmRoll": "app.graycard.instance.filmRoll", "stockpile": "app.graycard.instance.filmStockpile",
        "storageLocation": "app.graycard.instance.storageLocation", "lab": "app.graycard.instance.labAccount",
        "developedWith": "app.graycard.instance.chemistry",
        "cameras": "app.graycard.instance.camera", "lenses": "app.graycard.instance.lens",
        "filmBacks": "app.graycard.instance.filmBack", "filters": "app.graycard.instance.filter",
        "rolls": "app.graycard.instance.filmRoll", "sourcePhoto": "social.grain.photo",
        "enlarger": "app.graycard.instance.enlarger", "enlargingLens": "app.graycard.instance.enlargingLens",
        "printer": "app.graycard.instance.printer", "lightSource": "app.graycard.instance.lightSource",
        "exposurePlan": "app.graycard.print.exposurePlan", "paper": "app.graycard.catalog.paperType",
        "workflowTemplate": "app.graycard.workflow.template",
        "filmRolls": "app.graycard.instance.filmRoll",
        "developmentPlan": "app.graycard.process.developmentPlan",
    ]
}

struct InventoryField: Identifiable {
    let key: String
    let type: String
    let format: String?
    let options: [String]
    let target: String?
    let required: Bool
    let basicOrder: Int?
    let isURIList: Bool
    let valueStyle: InventoryValueStyle

    var id: String { key }
    var label: String {
        switch key {
        case "type": "Model"
        case "stock": "Film stock"
        case "developmentPlan": "Processing sequence"
        case "subject": "Reference photo"
        case "exposureTimeSeconds": "Exposure (seconds)"
        case "developmentLocation": "Developed at"
        case "labService": "Lab name"
        case "tankType": "Tank or processor"
        case "pushPull": "Push or pull (stops)"
        case "shotAtIso": "Exposure index"
        case "volumeMl": "Starting volume (mL)"
        case "volumeRemainingMl": "Remaining volume (mL)"
        case "exposuresTotal": "Total frames"
        case "exposuresUsed": "Exposed frames"
        case "minShutterSpeed": "Fastest shutter (seconds)"
        case "maxShutterSpeed": "Slowest shutter (seconds)"
        case "flashSyncSpeed": "Flash sync speed (seconds)"
        case "shutterSpeedSteps": "Shutter steps (seconds)"
        case "focalLengthMin": "Minimum focal length (mm)"
        case "focalLengthMax": "Maximum focal length (mm)"
        case "maxAperture": "Widest aperture (f-number)"
        case "minAperture": "Smallest aperture (f-number)"
        default:
            key.replacingOccurrences(of: "([a-z0-9])([A-Z])", with: "$1 $2", options: .regularExpression)
                .replacingOccurrences(
                    of: "^.", with: String(key.prefix(1)).uppercased(), options: .regularExpression)
        }
    }
}

struct NativeInventoryWorkspace: View {
    let repo: String
    let store: NativeAccountRecords

    var body: some View {
        List {
            Section("Materials") {
                link(.reserve)
                link(.roll)
                link(.shoots)
            }
            Section("Equipment") {
                ForEach(InventoryKind.equipment) { kind in link(kind) }
            }
        }
        .navigationTitle("Equipment and film")
    }

    private func link(_ kind: InventoryKind) -> some View {
        NavigationLink(kind.title) { NativeInventoryList(kind: kind, repo: repo, store: store) }
    }
}

struct NativeInventoryList: View {
    let kind: InventoryKind
    let repo: String
    let store: NativeAccountRecords
    var subject: String?
    @State private var entries: [NativeAccountRecord] = []
    @State private var models: [String: String] = [:]
    @State private var search = ""
    @State private var loading = true
    @State private var failure: String?
    @State private var editor: InventoryEditorRequest?

    var body: some View {
        List {
            if let failure { Text(failure).foregroundStyle(.secondary) }
            ForEach(entries.filter { search.isEmpty || title($0).localizedStandardContains(search) }) {
                entry in
                NavigationLink {
                    NativeInventoryDetail(
                        kind: kind, repo: repo, store: store, record: entry, title: title(entry)
                    ) {
                        await load()
                    }
                } label: {
                    VStack(alignment: .leading) {
                        Text(title(entry))
                        if let count = entry.fields["quantity"] as? Int {
                            Text("\(count) in reserve").font(.caption)
                        }
                        if entry.pending { Label("Waiting to sync", systemImage: "clock").font(.caption) }
                    }
                }
            }
            if let catalog = kind.catalog {
                Section {
                    NavigationLink("Manage catalog models") {
                        NativeInventoryList(kind: catalog, repo: repo, store: store)
                    }
                }
            }
            if entries.isEmpty, !loading, failure == nil {
                ContentUnavailableView("No records", systemImage: "tray")
            }
        }
        .overlay { if loading && entries.isEmpty { ProgressView() } }
        .navigationTitle(kind.title)
        .searchable(text: $search)
        .toolbar {
            ToolbarItem(placement: .primaryAction) {
                if kind == .developmentSessions {
                    Menu("Log development", systemImage: "plus") {
                        Button("Log development batch") { developmentSeed("home") }
                        Button("Log lab development") { developmentSeed("lab") }
                    }
                } else {
                    Button(kind == .developmentPlans ? "New sequence" : "Add record", systemImage: "plus") {
                        editor = .init(
                            original: nil, seed: defaultSeed)
                    }
                }
            }
        }
        .sheet(item: $editor) { request in
            NativeInventoryEditor(
                kind: kind, repo: repo, store: store, original: request.original,
                seed: request.seed.merging(subject.map { ["subject": .string($0)] } ?? [:]) { value, _ in
                    value
                }
            ) { _ in await load() }
        }
        .task(id: repo) { await reload() }
        .refreshable { await reload() }
    }

    private var defaultSeed: [String: JSONValue] {
        switch kind {
        case .developmentPlans: ["process": .string("bw")]
        case .printSessions:
            [
                "printProcess": .string("silver-gelatin"), "printMethod": .string("enlargement"),
                "copies": .number(1),
            ]
        default: [:]
        }
    }

    private func developmentSeed(_ location: String) {
        editor = .init(
            original: nil,
            seed: [
                "developmentLocation": .string(location),
                "process": .string(location == "lab" ? "c41" : "bw"),
                "finishedAt": .string(ATProtoDate(Date()).rawValue),
            ])
    }

    private func title(_ entry: NativeAccountRecord) -> String {
        if kind == .developmentSessions {
            let process = entry.field("process").uppercased()
            let lab = entry.field("labService")
            let date = (try? ATProtoDate(entry.field("finishedAt")).date)?.formatted(
                date: .abbreviated, time: .omitted)
            return [process, lab, date ?? ""].filter { !$0.isEmpty }.joined(separator: " · ")
        }
        if entry.title != "Untitled" { return entry.title }
        return models[entry.field(kind.modelKey)]
            ?? (entry.field("kind").isEmpty ? kind.title : entry.field("kind"))
    }

    private func load() async {
        if let records = try? await store.cached(repo: repo, collection: kind.collection) {
            entries = records.filter { subject == nil || $0.field("subject") == subject }
        }
        if let catalog = kind.catalog,
            let records = try? await store.cached(repo: repo, collection: catalog.collection)
        {
            models = Dictionary(uniqueKeysWithValues: records.map { ($0.uri, $0.title) })
        }
    }

    private func reload() async {
        await load()
        defer { loading = false }
        do {
            try await store.updateCache(repo: repo, collection: kind.collection)
            if let catalog = kind.catalog {
                try? await store.updateCache(repo: repo, collection: catalog.collection)
            }
            failure = nil
        } catch is CancellationError { return } catch {
            failure = "Couldn’t refresh. Pull down to try again."
        }
        await load()
    }
}

private struct InventoryEditorRequest: Identifiable {
    let id = UUID()
    let original: NativeAccountRecord?
    var seed: [String: JSONValue] = [:]
}

struct NativeInventoryRecordRoute: View {
    let item: LibraryItem
    let kind: InventoryKind
    let repo: String
    let store: NativeAccountRecords
    let onChange: () async -> Void
    @State private var record: NativeAccountRecord?
    @State private var loading = true

    var body: some View {
        Group {
            if let record {
                NativeInventoryDetail(
                    kind: kind, repo: repo, store: store,
                    record: record, title: item.title, onChange: onChange)
            } else if loading {
                ProgressView("Loading record")
            } else {
                ContentUnavailableView("Record unavailable", systemImage: "tray")
            }
        }
        .task(id: item.id) {
            if await load() { return }
            try? await store.updateCache(repo: repo, collection: kind.collection)
            _ = await load()
            loading = false
        }
    }

    private func load() async -> Bool {
        record = try? await store.cached(repo: repo, collection: kind.collection).first { $0.uri == item.id }
        return record != nil
    }
}

private struct NativeInventoryDetail: View {
    @Environment(\.dismiss) private var dismiss
    let kind: InventoryKind
    let repo: String
    let store: NativeAccountRecords
    @State var record: NativeAccountRecord
    let title: String
    let onChange: () async -> Void
    @State private var editor: InventoryEditorRequest?
    @State private var confirmsDelete = false
    @State private var failure: String?

    var body: some View {
        List {
            if !record.summary.isEmpty { Text(record.summary) }
            if let quantity = record.fields["quantity"] as? Int {
                LabeledContent("In reserve", value: "\(quantity)")
            }
            if ["camera", "lens", "scanner", "enlarger"].contains(kind.id) {
                NavigationLink("Maintenance history") {
                    NativeInventoryList(kind: .maintenance, repo: repo, store: store, subject: record.uri)
                }
            }
            DisclosureGroup("Record actions") {
                if kind == .reserve {
                    Button("Duplicate reserve") { editor = .init(original: nil) }
                }
                Button("Delete record", role: .destructive) { confirmsDelete = true }.disabled(record.pending)
            }
            if let failure { Text(failure).foregroundStyle(.red) }
        }
        .navigationTitle(record.title == "Untitled" ? title : record.title)
        .toolbar {
            ToolbarItem(placement: .primaryAction) {
                Button("Edit") { editor = .init(original: record) }.disabled(record.pending)
            }
        }
        .confirmationDialog("Delete this record?", isPresented: $confirmsDelete) {
            Button("Delete record", role: .destructive) { Task { await remove() } }
        }
        .sheet(item: $editor) { request in
            NativeInventoryEditor(
                kind: kind, repo: repo, store: store, original: request.original,
                seed: request.original == nil ? duplicateSeed : [:]
            ) { replacement in
                if request.original != nil { record = replacement }
                await onChange()
            }
        }
    }

    private var duplicateSeed: [String: HypoLexicon.JSONValue] {
        let decoded =
            (try? JSONDecoder().decode([String: HypoLexicon.JSONValue].self, from: record.data)) ?? [:]
        let keys = Set(kind.fields.map(\.key))
        return decoded.filter { keys.contains($0.key) && $0.key != "image" }
    }

    private func remove() async {
        do {
            if kind == .developmentSessions {
                _ = try await store.saveDevelopment(repo: repo, existing: record, data: nil)
            } else {
                try await store.saveBatch(
                    repo: repo, changes: [.init(collection: kind.collection, original: record)])
            }
            await onChange()
            dismiss()
        } catch { failure = error.localizedDescription }
    }
}
