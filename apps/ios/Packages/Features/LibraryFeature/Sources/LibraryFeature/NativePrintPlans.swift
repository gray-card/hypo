import Foundation
import HypoLexicon
import SwiftUI
import TimerFeature

typealias PrintPlan = AppGraycardPrintExposurePlanMain
typealias PrintExposure = AppGraycardPrintExposurePlanExposure
typealias PrintSelection = AppGraycardPrintExposurePlanSelection
typealias PrintPoint = AppGraycardPrintExposurePlanPoint

enum NativePrintPlan {
    static let collection = "app.graycard.print.exposurePlan"

    static func timeline(_ plan: PrintPlan) throws -> [(start: Int, end: Int)] {
        guard !plan.name.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else {
            throw NativeAccountRecordError.validation("Name the print plan.")
        }
        guard plan.exposures.contains(where: { $0.action == .base }), plan.exposures.count <= 48 else {
            throw NativeAccountRecordError.validation("Add a base exposure and use at most 48 steps.")
        }
        var ids: Set<String> = []
        var cursor = 0
        var activeBase: (id: String, start: Int, duration: Int)?
        return try plan.exposures.map { step in
            guard !step.id.isEmpty, ids.insert(step.id).inserted, (1...3_600_000).contains(step.durationMs)
            else {
                throw NativeAccountRecordError.validation(
                    "Every step needs a unique ID and a valid exposure time.")
            }
            let regions = step.selections ?? []
            if step.action != .base && regions.isEmpty {
                throw NativeAccountRecordError.validation(
                    "Draw at least one region for every dodge and burn.")
            }
            guard regions.count <= 16, regions.isEmpty || plan.referencePhoto != nil,
                regions.allSatisfy(validRegion)
            else {
                throw NativeAccountRecordError.validation(
                    "Check the reference photo and its selection regions.")
            }
            switch step.action {
            case .base:
                let start = cursor
                activeBase = (step.id, start, step.durationMs)
                cursor += step.durationMs
                return (start, cursor)
            case .burn:
                let start = cursor
                activeBase = nil
                cursor += step.durationMs
                return (start, cursor)
            case .dodge:
                let offset = step.startOffsetMs ?? 0
                guard let activeBase, step.baseId == activeBase.id, offset >= 0,
                    offset <= activeBase.duration - step.durationMs
                else {
                    throw NativeAccountRecordError.validation(
                        "A dodge must follow its base and fit inside its time.")
                }
                let start = activeBase.start + offset
                return (start, start + step.durationMs)
            default:
                throw NativeAccountRecordError.validation("Choose base, dodge, or burn for each exposure.")
            }
        }
    }

    static func timerStages(_ plan: PrintPlan) throws -> [PrintTimerStage] {
        _ = try timeline(plan)
        return plan.exposures.filter { $0.action != .dodge }.map { step in
            let dodges = plan.exposures.filter { $0.action == .dodge && $0.baseId == step.id }
            let cues = dodges.flatMap { dodge -> [PrintTimerStage.Cue] in
                let offset = dodge.startOffsetMs ?? 0
                let target = dodge.targetLabel ?? dodge.label ?? "marked region"
                return [
                    .init(milliseconds: offset, instruction: "Dodge \(target)"),
                    .init(milliseconds: offset + dodge.durationMs, instruction: "End dodge on \(target)"),
                ].filter { $0.milliseconds < step.durationMs }
            }
            let label = step.label ?? step.action.rawValue.capitalized
            let name = step.grade.map { "\(label), grade \($0)" } ?? label
            let filters = [
                ("Cyan", step.filtration?.cyan), ("Magenta", step.filtration?.magenta),
                ("Yellow", step.filtration?.yellow),
            ].compactMap { label, value in value.map { "\(label) \($0)" } }
            let detail = ([step.targetLabel, step.toolNote, step.notes].compactMap { $0 } + filters).joined(
                separator: "\n")
            return .init(
                name: name, milliseconds: step.durationMs, detail: detail.isEmpty ? nil : detail, cues: cues)
        }
    }

    static func validRegion(_ region: PrintSelection) -> Bool {
        let required = ["brush": 1, "polygon": 3, "ellipse": 2, "linear-gradient": 2]
        guard let minimum = required[region.kind.rawValue], (minimum...256).contains(region.points.count)
        else {
            return false
        }
        return region.points.allSatisfy { (0...10_000).contains($0.x) && (0...10_000).contains($0.y) }
    }

    static func reusedRegion(_ record: NativeAccountRecord) -> PrintSelection? {
        let values = record.fields
        let vertices: [[Int]]
        switch record.field("kind") {
        case "polygon":
            guard let geometry = values["geometry"] as? [String: Any],
                let points = geometry["points"] as? [[Int]]
            else { return nil }
            vertices = points
        case "bbox":
            guard let box = values["bbox"] as? [String: Int], let x = box["x"], let y = box["y"],
                let w = box["w"], let h = box["h"], [x, y, w, h].allSatisfy({ (0...1_000_000).contains($0) })
            else { return nil }
            vertices = [[x, y], [x + w, y], [x + w, y + h], [x, y + h]]
        default: return nil
        }
        let points = vertices.prefix(256).compactMap { vertex -> PrintPoint? in
            guard vertex.count >= 2 else { return nil }
            func scaled(_ n: Int) -> Int { Int((Double(max(0, min(1_000_000, n))) / 100).rounded()) }
            return .init(x: scaled(vertex[0]), y: scaled(vertex[1]))
        }
        guard points.count >= 3 else { return nil }
        return .init(
            kind: .polygon, points: points, combine: .add, opacity: 10_000,
            sourceRegion: try? ATURI(record.uri))
    }
}

struct NativePrintPlans: View {
    let repo: String
    let pds: URL?
    let store: NativeAccountRecords
    @State private var plans: [NativeAccountRecord] = []
    @State private var editing: PrintEditRequest?
    @State private var logging: NativeAccountRecord?
    @State private var deleting: NativeAccountRecord?
    @State private var actionError: String?
    @State private var error = false
    @State private var loading = true

    var body: some View {
        List {
            NavigationLink("Print timer") { PrintTimerView() }
            NavigationLink("Print sessions") {
                NativeInventoryList(kind: .printSessions, repo: repo, store: store)
            }
            if error { Text("Couldn’t refresh. Pull down to try again.").font(.footnote) }
            if let actionError { Text(actionError).font(.footnote).foregroundStyle(.red) }
            ForEach(plans) { plan in
                Button {
                    editing = .init(record: plan)
                } label: {
                    VStack(alignment: .leading) {
                        Text(plan.title)
                        if plan.pending { Label("Waiting to sync", systemImage: "clock").font(.caption) }
                    }
                }
                .accessibilityIdentifier("print.plan.row")
                .swipeActions(edge: .trailing, allowsFullSwipe: false) {
                    Button("Delete", role: .destructive) { deleting = plan }.disabled(plan.pending)
                    Button("Log print") { logging = plan }.tint(.indigo).disabled(plan.pending)
                }
                .contextMenu {
                    Button("Log print", systemImage: "square.and.pencil") { logging = plan }
                        .disabled(plan.pending)
                    Button("Delete plan", systemImage: "trash", role: .destructive) { deleting = plan }
                        .disabled(plan.pending)
                }
            }
            if plans.isEmpty, !loading, !error {
                ContentUnavailableView("No print plans", systemImage: "printer")
            }
        }
        .overlay { if loading && plans.isEmpty { ProgressView() } }
        .navigationTitle("Print plans")
        .toolbar {
            ToolbarItem(placement: .primaryAction) {
                Button("New print plan", systemImage: "plus") { editing = .init(record: nil) }
            }
        }
        .sheet(item: $editing) { request in
            NativePrintPlanEditor(repo: repo, pds: pds, store: store, original: request.record) {
                await cached()
            }
        }
        .sheet(item: $logging) { plan in
            NativeInventoryEditor(
                kind: .printSessions, repo: repo, store: store, original: nil,
                seed: [
                    "exposurePlan": .string(plan.uri), "finishedAt": .string(ATProtoDate(Date()).rawValue),
                ]
            ) { _ in }
        }
        .confirmationDialog(
            "Delete this print plan?",
            isPresented: .init(
                get: { deleting != nil }, set: { if !$0 { deleting = nil } }), presenting: deleting
        ) { plan in
            Button("Delete plan", role: .destructive) { Task { await remove(plan) } }
        }
        .task(id: repo) { await refresh() }
        .task(id: repo) {
            let changes = await store.engine.changes()
            let prefix = "at://\(repo)/\(NativePrintPlan.collection)/"
            for await change in changes {
                if case .succeeded(_, let uri) = change, uri.hasPrefix(prefix) { await cached() }
            }
        }
        .refreshable { await refresh() }
    }

    private func remove(_ plan: NativeAccountRecord) async {
        do {
            try await store.saveBatch(
                repo: repo, changes: [.init(collection: NativePrintPlan.collection, original: plan)])
            actionError = nil
            await cached()
        } catch { actionError = error.localizedDescription }
    }

    private func cached() async {
        if let records = try? await store.cached(repo: repo, collection: NativePrintPlan.collection) {
            plans = records
        }
    }

    private func refresh() async {
        await cached()
        defer { loading = false }
        do {
            try await store.updateCache(repo: repo, collection: NativePrintPlan.collection)
            error = false
        } catch is CancellationError { return } catch { self.error = true }
        await cached()
    }
}

private struct PrintEditRequest: Identifiable {
    let id = UUID()
    let record: NativeAccountRecord?
}

private struct NativePrintPlanEditor: View {
    @Environment(\.dismiss) private var dismiss
    let repo: String
    let pds: URL?
    let store: NativeAccountRecords
    let original: NativeAccountRecord?
    let onSave: () async -> Void
    let canReadOriginal: Bool
    @State private var plan: PrintPlan
    @State private var photo: [String]
    @State private var photoRecord: NativeAccountRecord?
    @State private var error: String?
    @State private var saving = false
    @State private var advanced = false
    @State private var addsExposure = false

    private var pending: Bool { original?.pending == true }

    init(
        repo: String, pds: URL?, store: NativeAccountRecords, original: NativeAccountRecord?,
        onSave: @escaping () async -> Void
    ) {
        self.repo = repo
        self.pds = pds
        self.store = store
        self.original = original
        self.onSave = onSave
        let decoded = original.flatMap { try? JSONDecoder().decode(PrintPlan.self, from: $0.data) }
        canReadOriginal = original == nil || decoded != nil
        let plan =
            decoded
            ?? .init(
                name: "", exposures: [.init(id: UUID().uuidString, action: .base, durationMs: 10_000)],
                createdAt: ATProtoDate(Date()))
        _plan = State(initialValue: plan)
        _photo = State(initialValue: plan.referencePhoto.map { [$0.rawValue] } ?? [])
    }

    var body: some View {
        NavigationStack {
            Form {
                if pending {
                    Text("You can run this plan while it waits to sync. Editing is available after sync.")
                        .font(.footnote)
                }
                Section {
                    TextField("Plan name", text: $plan.name)
                    NavigationLink {
                        NativeReferencePicker(
                            field: .init(
                                key: "photo", label: "Reference photo",
                                collection: WorkspaceCollection.photo.rawValue), repo: repo, store: store,
                            values: $photo)
                    } label: {
                        LabeledContent(
                            "Reference photo",
                            value: photoRecord?.title ?? (photo.isEmpty ? "Choose" : "Linked"))
                    }
                }
                .disabled(pending)
                Section("Exposure sequence") {
                    let timeline = try? NativePrintPlan.timeline(plan)
                    ForEach(Array(plan.exposures.indices), id: \.self) { index in
                        if plan.exposures.indices.contains(index) {
                            NavigationLink {
                                NativePrintStep(
                                    step: $plan.exposures[index], photo: photoRecord, pds: pds,
                                    repo: repo, store: store, precedingBase: base(before: index))
                            } label: {
                                LabeledContent(
                                    plan.exposures[index].label
                                        ?? plan.exposures[index].action.rawValue.capitalized
                                ) {
                                    let step = plan.exposures[index]
                                    Text(
                                        timeline.map {
                                            "\(seconds($0[index].start))–\(seconds($0[index].end)) s"
                                        }
                                            ?? "\(seconds(step.durationMs)) s"
                                    ).monospacedDigit()
                                }
                            }
                        }
                    }
                    .onDelete { plan.exposures.remove(atOffsets: $0) }
                    .onMove { plan.exposures.move(fromOffsets: $0, toOffset: $1) }
                    DisclosureGroup(isExpanded: $addsExposure) {
                        Button("Add base exposure") { add(.base) }
                        Button("Add dodge") { add(.dodge) }.disabled(activeBase == nil)
                        Button("Add burn") { add(.burn) }
                    } label: {
                        Label("Add exposure", systemImage: "plus")
                    }
                    .disabled(plan.exposures.count >= 48)
                }
                .disabled(pending)
                if let stages = try? NativePrintPlan.timerStages(plan) {
                    NavigationLink {
                        PrintTimerView(sequence: stages)
                    } label: {
                        Label("Run exposure sequence", systemImage: "timer")
                    }
                }
                DisclosureGroup("Test strips and notes", isExpanded: $advanced) {
                    NativePrintTestStrips(strips: $plan.testStrips)
                    TextField(
                        "Plan notes", text: .init(get: { plan.notes ?? "" }, set: { plan.notes = $0 }),
                        axis: .vertical)
                }
                .disabled(pending)
                if let error { Text(error).foregroundStyle(.red) }
                if !canReadOriginal { Text("This print plan could not be opened.").foregroundStyle(.red) }
            }
            .navigationTitle(
                pending ? "Print plan" : (original == nil ? "New print plan" : "Edit print plan")
            )
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button(pending ? "Done" : "Cancel") { dismiss() }.disabled(saving)
                }
                ToolbarItem(placement: .confirmationAction) {
                    if !pending {
                        Button("Save plan") { Task { await save() } }.disabled(saving || !canReadOriginal)
                    }
                }
                #if os(iOS)
                    ToolbarItem(placement: .secondaryAction) { if !pending { EditButton() } }
                #endif
            }
            .interactiveDismissDisabled(saving)
            .task(id: photo.first) { await loadPhoto() }
        }
    }

    private var activeBase: PrintExposure? {
        plan.exposures.last(where: { $0.action != .dodge }).flatMap { $0.action == .base ? $0 : nil }
    }

    private func base(before index: Int) -> String? {
        plan.exposures.prefix(index).last { $0.action != .dodge }.flatMap { $0.action == .base ? $0.id : nil }
    }

    private func add(_ kind: AppGraycardPrintExposurePlanExposureAction) {
        let base = kind == .dodge ? activeBase : nil
        plan.exposures.append(
            .init(
                id: UUID().uuidString, action: kind, durationMs: min(base?.durationMs ?? 5_000, 5_000),
                baseId: base?.id))
        addsExposure = false
    }

    private func loadPhoto() async {
        guard let uri = photo.first else {
            photoRecord = nil
            plan.referencePhoto = nil
            plan.imageWidth = nil
            plan.imageHeight = nil
            return
        }
        guard
            let records = try? await store.cached(repo: repo, collection: WorkspaceCollection.photo.rawValue),
            !Task.isCancelled, photo.first == uri
        else { return }
        let matches = records.first { $0.uri == uri }
        photoRecord = matches
        plan.referencePhoto = try? ATURI(uri)
        if let size = matches?.fields["aspectRatio"] as? [String: Int] {
            plan.imageWidth = size["width"]
            plan.imageHeight = size["height"]
        }
    }

    private func save() async {
        guard !saving, canReadOriginal else { return }
        saving = true
        defer { saving = false }
        do {
            plan.name = plan.name.trimmingCharacters(in: .whitespacesAndNewlines)
            plan.recordType = NativePrintPlan.collection
            if original != nil { plan.updatedAt = ATProtoDate(Date()) }
            _ = try NativePrintPlan.timeline(plan)
            let updated = try JSONEncoder().encode(plan)
            let data: Data
            if let original {
                let knownKeys: Set<String> = [
                    "$type", "name", "referencePhoto", "imageWidth", "imageHeight",
                    "exposures", "testStrips", "notes", "createdAt", "updatedAt",
                ]
                let fields = try JSONDecoder().decode([String: JSONValue].self, from: updated)
                let previous = try JSONDecoder().decode([String: JSONValue].self, from: original.data)
                    .filter { !knownKeys.contains($0.key) }
                data = try JSONEncoder().encode(previous.merging(fields) { _, latest in latest })
            } else {
                data = updated
            }
            guard data.count <= 750_000 else {
                throw NativeAccountRecordError.validation("Simplify the regions to save this plan.")
            }
            try await store.save(
                repo: repo, collection: NativePrintPlan.collection, existing: original, data: data)
            await onSave()
            dismiss()
        } catch { self.error = error.localizedDescription }
    }
}

func seconds(_ milliseconds: Int) -> String {
    (Double(milliseconds) / 1_000).formatted(.number.precision(.fractionLength(0...3)))
}
