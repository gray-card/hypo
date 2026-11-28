import SwiftUI

struct ExposureCSVPreview: View {
    @Environment(\.dismiss) private var dismiss
    let source: ExposureCSVImport
    let model: LoggerFeatureModel
    let onComplete: (String) -> Void
    @State private var isSaving = false
    @State private var error: String?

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
                Section("Preview") {
                    ForEach(source.rows.prefix(12), id: \.line) { row in
                        LabeledContent("Frame \(row.draft.frameNumber)") {
                            Text("f/\(row.draft.aperture) · \(row.draft.shutterSpeed)")
                                .monospacedDigit()
                        }
                    }
                    if source.rows.count > 12 { Text("\(source.rows.count - 12) more exposures") }
                }
            }
            .navigationTitle("Import exposures")
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("Cancel") { dismiss() }.disabled(isSaving)
                }
                ToolbarItem(placement: .confirmationAction) {
                    Button(isSaving ? "Importing…" : "Import exposures") { Task { await commit() } }
                        .disabled(isSaving)
                }
            }
            .interactiveDismissDisabled(isSaving)
        }
    }

    private func commit() async {
        guard !isSaving else { return }
        isSaving = true
        defer { isSaving = false }
        do {
            let count = try await model.importExposures(source)
            dismiss()
            onComplete(
                count == 0 ? "These exposures are already on the roll." : "Imported \(count) exposures.")
        } catch let failure as ExposureCSVImport.Failure {
            error = failure.localizedDescription
        } catch {
            self.error = "The exposures couldn’t be saved. Try importing again."
        }
    }
}
