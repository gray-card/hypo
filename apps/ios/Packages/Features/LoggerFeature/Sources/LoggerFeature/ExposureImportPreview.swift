import HypoLexicon
import SwiftUI

struct ExposureImportPreview: View {
    @Environment(\.dismiss) private var dismiss
    let source: ExposureImport
    let model: LoggerFeatureModel
    let onComplete: (String) -> Void
    @State private var isSaving = false
    @State private var error: String?
    @State private var includesLocation = false
    @State private var createShoots = false
    @State private var useLocationsForGrouping = false
    @State private var sensitivity: FramesClusteringSensitivity = .balanced
    @State private var proposals: [FramesShootProposal] = []
    @State private var grouping = false
    @State private var equipment = FramesImportEquipment()
    @State private var gearLoading = true

    private var groupingOptions: GroupingOptions {
        .init(isEnabled: createShoots, sensitivity: sensitivity, useLocation: useLocationsForGrouping)
    }

    var body: some View {
        NavigationStack {
            List {
                Section {
                    LabeledContent("Roll", value: source.rollName)
                    LabeledContent("Exposures in file", value: "\(source.rows.count)")
                    if let error { Text(error).foregroundStyle(.red) }
                } footer: {
                    Text("Matching exposures are skipped. A conflicting exposure stops the import.")
                }
                if source.isFramesArchive && model.canImportShoots {
                    if gearLoading {
                        ProgressView("Looking up equipment…")
                    }
                    if !equipment.owned.isEmpty {
                        Section {
                            DisclosureGroup("Equipment") {
                                gearPicker("Camera", kind: .camera, selection: $equipment.camera)
                                gearPicker("Film back", kind: .filmBack, selection: $equipment.filmBack)
                            }
                        }
                        .disabled(isSaving)
                    }
                    Section("Shoots") {
                        Toggle("Create and link shoots", isOn: $createShoots)
                        if createShoots { shootOptions }
                    }
                    .disabled(isSaving)
                }
                Section("Preview") {
                    ForEach(source.rows.prefix(12), id: \.line) { row in
                        LabeledContent("Frame \(row.draft.frameNumber)") {
                            let aperture =
                                row.omittedFields.contains("aperture") ? "—" : "f/\(row.draft.aperture)"
                            let shutter =
                                row.omittedFields.contains("shutterSpeed") ? "—" : row.draft.shutterSpeed
                            Text("\(aperture) · \(shutter)")
                                .monospacedDigit()
                        }
                    }
                    if source.rows.count > 12 { Text("\(source.rows.count - 12) more exposures") }
                }
                if source.rows.contains(where: { $0.draft.location != nil }) {
                    Section {
                        Toggle("Include exposure locations", isOn: $includesLocation)
                    } footer: {
                        Text("Coordinates are included only when you turn this on.")
                    }
                }
            }
            .task(id: groupingOptions) { await suggestShoots() }
            .task { await loadGear() }
            .navigationTitle(source.isFramesArchive ? "Import Frames archive" : "Import exposures")
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("Cancel") { dismiss() }.disabled(isSaving)
                }
                ToolbarItem(placement: .confirmationAction) {
                    Button(isSaving ? "Importing…" : "Import exposures") { Task { await commit() } }
                        .disabled(isSaving || (createShoots && (grouping || proposals.isEmpty)))
                }
            }
            .interactiveDismissDisabled(isSaving)
        }
    }

    private func gearPicker(
        _ title: String, kind: FramesImportGear.Kind, selection: Binding<ATURI?>
    ) -> some View {
        Picker(title, selection: selection) {
            Text(kind == .camera ? "Use roll camera" : "No film back").tag(nil as ATURI?)
            ForEach(equipment.owned.filter { $0.kind == kind }) { item in
                Text(item.label).tag(Optional(item.uri))
            }
        }
    }

    private func loadGear() async {
        guard source.isFramesArchive, model.canImportShoots else { return }
        let items = await model.framesImportGear()
        guard !Task.isCancelled else { return }
        equipment.owned = items
        equipment.camera = equipment.match(source.archiveCamera, kind: .camera)
        gearLoading = false
    }

    @ViewBuilder private var shootOptions: some View {
        DisclosureGroup("Grouping options") {
            Picker("Sensitivity", selection: $sensitivity) {
                ForEach(FramesClusteringSensitivity.allCases) {
                    Text($0.rawValue.capitalized).tag($0)
                }
            }
            if source.rows.contains(where: { $0.draft.location != nil }) {
                Toggle("Use location to suggest boundaries", isOn: $useLocationsForGrouping)
            }
        }
        if grouping { ProgressView("Finding shoots…") }
        ForEach(Array(proposals.enumerated()), id: \.element.id) { index, proposal in
            DisclosureGroup {
                TextField("Shoot name", text: $proposals[index].label)
                if let boundary = proposal.boundaryBefore {
                    LabeledContent(
                        "Time since preceding frame",
                        value: Duration.seconds(boundary.gapSeconds).formatted(
                            .units(allowed: [.days, .hours, .minutes]))
                    )
                    if let distance = boundary.distanceKm, useLocationsForGrouping {
                        LabeledContent(
                            "Distance",
                            value: distance.formatted(.number.precision(.fractionLength(1))) + " km")
                    }
                }
                if index > 0 {
                    Button("Merge with previous shoot") {
                        let merged = proposals.remove(at: index)
                        proposals[index - 1].rows += merged.rows
                    }
                }
                if proposal.rows.count > 1 {
                    Menu("Split after frame") {
                        ForEach(Array(proposal.rows.dropLast().enumerated()), id: \.element.line) {
                            offset, row in
                            Button("Frame \(row.draft.frameNumber)") { split(at: offset + 1, in: index) }
                        }
                    }
                }
            } label: {
                LabeledContent(proposal.label, value: "\(proposal.rows.count) exposures")
            }
        }
    }

    private func split(at offset: Int, in index: Int) {
        let previous = proposals[index]
        proposals[index].rows = Array(previous.rows.prefix(offset))
        proposals.insert(
            .init(rows: Array(previous.rows.dropFirst(offset)), label: "\(previous.label) · 2"),
            at: index + 1
        )
    }

    private func suggestShoots() async {
        guard createShoots else {
            proposals = []
            grouping = false
            return
        }
        let options = groupingOptions
        let source = source
        grouping = true
        proposals = []
        error = nil
        let task = Task.detached(priority: .userInitiated) {
            try FramesShootPlanner.propose(
                for: source, sensitivity: options.sensitivity, useLocation: options.useLocation
            )
        }
        do {
            let suggestions = try await task.value
            guard !Task.isCancelled, options == groupingOptions else { return }
            proposals = suggestions
        } catch {
            guard !Task.isCancelled, options == groupingOptions else { return }
            self.error = error.localizedDescription
        }
        grouping = false
    }

    private struct GroupingOptions: Equatable, Sendable {
        let isEnabled: Bool
        let sensitivity: FramesClusteringSensitivity
        let useLocation: Bool
    }

    private func commit() async {
        guard !isSaving else { return }
        isSaving = true
        defer { isSaving = false }
        do {
            model.selectActiveRoll(source.roll)
            let count = try await model.importExposures(
                source, includesLocation: includesLocation, shoots: createShoots ? proposals : [],
                equipment: equipment
            )
            dismiss()
            onComplete(
                count == 0 ? "These exposures are already on the roll." : "Imported \(count) exposures.")
        } catch let failure as ExposureImport.Failure {
            error = failure.localizedDescription
        } catch {
            self.error = "The exposures couldn’t be saved. Try importing again."
        }
    }
}
