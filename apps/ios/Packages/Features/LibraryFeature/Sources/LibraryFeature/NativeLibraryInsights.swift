import HypoLexicon
import SwiftUI

struct NativeLibraryInsights: View {
    let repo: String
    let store: NativeAccountRecords
    @State private var records: [String: [NativeAccountRecord]] = [:]
    @State private var loading = true
    @State private var incomplete = false

    private let metrics: [(label: String, collection: String)] = [
        ("Film rolls", InventoryKind.roll.collection),
        ("Film stocks", GeneratedRecordNSID.catalogFilmStock.rawValue),
        ("Cameras", "app.graycard.instance.camera"),
        ("Lenses", "app.graycard.instance.lens"),
        ("Chemistry", "app.graycard.instance.chemistry"),
        ("Scanners", "app.graycard.instance.scanner"),
        ("Labs", "app.graycard.instance.labAccount"),
        ("Storage locations", "app.graycard.instance.storageLocation"),
        ("Developments", GeneratedRecordNSID.processDevelopSession.rawValue),
        ("Digitizations", WorkspaceCollection.scanning.rawValue),
    ]

    var body: some View {
        List {
            if records.isEmpty && loading {
                ProgressView("Loading insights…")
            }
            if incomplete {
                Label("Some records could not be refreshed.", systemImage: "arrow.clockwise")
                    .foregroundStyle(.secondary)
            }
            if !records.isEmpty {
                Section("Library at a glance") {
                    ForEach(metrics, id: \.collection) { metric in
                        LabeledContent(
                            metric.label, value: "\(records[metric.collection, default: []].count)")
                    }
                }
                rollStatus
                mostUsed
                chemistryStatus
            }
        }
        .navigationTitle("Insights")
        .task(id: repo) { await load() }
        .refreshable { await load() }
    }

    @ViewBuilder private var rollStatus: some View {
        let rolls = records[InventoryKind.roll.collection, default: []]
        let counts = Dictionary(grouping: rolls) { roll in
            let status = roll.field("status")
            return status.isEmpty ? "Unknown" : status
        }
        if !counts.isEmpty {
            Section("Film rolls by status") {
                ForEach(counts.sorted { $0.key < $1.key }, id: \.key) { status, entries in
                    LabeledContent(status.replacingOccurrences(of: "-", with: " ").capitalized) {
                        Text(entries.count, format: .number)
                    }
                }
            }
        }
    }

    @ViewBuilder private var mostUsed: some View {
        let captures = records[NativeGalleryBatchContext.capture, default: []]
        let current = Dictionary(grouping: captures) { capture in
            let photo = capture.field("photo")
            return photo.isEmpty ? capture.uri : photo
        }
        .values.compactMap { revisions in revisions.max { $0.createdAt < $1.createdAt } }
        let references = current.flatMap { item in
            ["camera", "filmBack", "lens", "filmRoll"].map { item.field($0) }.filter { !$0.isEmpty }
                + item.references("filters")
        }
        let counts = Dictionary(grouping: references, by: { $0 })
        if !counts.isEmpty {
            let titles = Dictionary(
                records.values.flatMap { $0 }.map { ($0.uri, $0.title) },
                uniquingKeysWith: { first, _ in first })
            Section("Most used") {
                ForEach(Array(counts.sorted(by: mostUsedFirst).prefix(6)), id: \.key) { uri, uses in
                    LabeledContent(titles[uri] ?? uri, value: "\(uses.count)×")
                }
            }
        }
    }

    @ViewBuilder private var chemistryStatus: some View {
        let items = records["app.graycard.instance.chemistry", default: []]
        if !items.isEmpty {
            Section("Chemistry status") {
                ForEach(items) { item in
                    DisclosureGroup(item.title) { NativeChemistryStatus(item: item) }
                }
            }
        }
    }

    private func mostUsedFirst(_ lhs: (key: String, value: [String]), _ rhs: (key: String, value: [String]))
        -> Bool
    {
        lhs.value.count == rhs.value.count ? lhs.key < rhs.key : lhs.value.count > rhs.value.count
    }

    private func load() async {
        let collections =
            metrics.map(\.collection) + [
                "app.graycard.instance.filmBack", "app.graycard.instance.filter",
                NativeGalleryBatchContext.capture,
            ]
        await withTaskGroup(of: (String, [NativeAccountRecord]?, Bool).self) { group in
            for collection in collections {
                group.addTask {
                    let local = try? await store.cached(repo: repo, collection: collection)
                    return (collection, local, true)
                }
            }
            var snapshot: [String: [NativeAccountRecord]] = [:]
            for await (collection, local, _) in group { snapshot[collection] = local }
            guard !Task.isCancelled else { return }
            records = snapshot

            for collection in collections {
                group.addTask {
                    do {
                        try await store.updateCache(repo: repo, collection: collection)
                        return (collection, try await store.cached(repo: repo, collection: collection), true)
                    } catch { return (collection, nil, false) }
                }
            }
            var failed = false
            for await (collection, latest, refreshed) in group {
                if !refreshed { failed = true }
                if let latest { snapshot[collection] = latest }
            }
            if !Task.isCancelled {
                records = snapshot
                incomplete = failed
                loading = false
            }
        }
    }
}

private struct NativeChemistryStatus: View {
    let item: NativeAccountRecord

    var body: some View {
        let fields = item.fields
        let volume = fields["volumeMl"] as? Double
        let remaining = fields["volumeRemainingMl"] as? Double
        let used = fields["rollsProcessed"] as? Int
        let recommended = fields["maxRollsRecommended"] as? Int
        if let volume, volume > 0, let remaining {
            ProgressView(value: min(volume, max(0, remaining)), total: volume) {
                Text("\(remaining, format: .number) of \(volume, format: .number) mL remaining")
            }
        } else if let remaining {
            Text("\(remaining, format: .number) mL remaining")
        } else if let volume {
            Text("\(volume, format: .number) mL total")
        } else {
            Text("Volume not recorded").foregroundStyle(.secondary)
        }
        if let used, let recommended {
            LabeledContent("Roll usage", value: "\(used) of \(recommended) recommended")
            if recommended > 0, used >= recommended {
                Text(used == recommended ? "Recommended limit reached" : "Recommended limit exceeded")
            }
        } else if let used {
            LabeledContent("Rolls used", value: "\(used)")
        } else if let recommended {
            LabeledContent("Recommended rolls", value: "\(recommended)")
        }
        if let expiry = try? ATProtoDate(item.field("expiresAt")), expiry.date < Date() {
            Label("Past use-by date", systemImage: "exclamationmark.circle").foregroundStyle(.orange)
        }
    }
}
