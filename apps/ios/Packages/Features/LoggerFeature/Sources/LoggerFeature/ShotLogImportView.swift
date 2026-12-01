import HypoLexicon
import SwiftUI

struct ShotLogImportFiles: Identifiable {
    let id = UUID()
    let urls: [URL]
}

enum ShotLogFile {
    static func read(_ url: URL, roll: ActiveRoll, timeZone: TimeZone = .current) throws -> ExposureImport {
        let hasAccess = url.startAccessingSecurityScopedResource()
        defer { if hasAccess { url.stopAccessingSecurityScopedResource() } }
        let ext = url.pathExtension.lowercased()
        guard ["frames", "csv", "tsv", "txt"].contains(ext) else {
            throw ExposureImport.Failure.message("Choose a Frames, CSV, or TSV shot log.")
        }
        let handle = try FileHandle(forReadingFrom: url)
        defer { try? handle.close() }
        let data = try handle.read(upToCount: 2_000_001) ?? Data()
        return try ext == "frames"
            ? ExposureImport(framesData: data, roll: roll)
            : ExposureImport(data: data, roll: roll, sourceTimeZone: timeZone)
    }
}

struct ShotLogImportView: View {
    let files: ShotLogImportFiles
    let model: LoggerFeatureModel
    @Environment(\.dismiss) private var dismiss
    @State private var destination: [URL: ATURI] = [:]
    @State private var completed: [URL: String] = [:]
    @State private var reviewing: ExposureImport?
    @State private var currentFile: URL?
    @State private var loadingFile: URL?
    @State private var failure: String?
    @State private var timeZoneID = TimeZone.current.identifier

    var body: some View {
        NavigationStack {
            List {
                ForEach(files.urls, id: \.self) { file in
                    Section(file.lastPathComponent) {
                        if let result = completed[file] {
                            Label(result, systemImage: "checkmark.circle")
                        } else {
                            Picker("Destination roll", selection: selection(for: file)) {
                                ForEach(model.availableRolls, id: \.uri) { roll in
                                    Text(roll.label).tag(roll.uri)
                                }
                            }
                            Button(loadingFile == file ? "Reading…" : "Review exposures") {
                                Task { await review(file) }
                            }.disabled(loadingFile != nil)
                        }
                    }
                }
                if files.urls.contains(where: { $0.pathExtension.lowercased() != "frames" }) {
                    DisclosureGroup("Date and time") {
                        Picker("Time zone for unzoned dates", selection: $timeZoneID) {
                            ForEach(TimeZone.knownTimeZoneIdentifiers, id: \.self) { zone in
                                Text(zone.replacingOccurrences(of: "_", with: " ")).tag(zone)
                            }
                        }
                        #if os(iOS)
                            .pickerStyle(.navigationLink)
                        #endif
                        Text(
                            "Dates without a time use midnight. Timestamps with an offset keep their original time."
                        )
                        .font(.footnote).foregroundStyle(.secondary)
                    }
                }
                if let failure { Text(failure).foregroundStyle(.red) }
            }
            .navigationTitle("Import shot logs")
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("Done") { dismiss() }.disabled(loadingFile != nil)
                }
            }
            .interactiveDismissDisabled(loadingFile != nil)
            .sheet(item: $reviewing) { preview in
                ExposureImportPreview(source: preview, model: model) { message in
                    if let currentFile { completed[currentFile] = message }
                }
            }
            .onAppear {
                if destination.isEmpty {
                    destination = Dictionary(
                        files.urls.map { ($0, model.activeRoll.uri) }, uniquingKeysWith: { first, _ in first }
                    )
                }
            }
        }
    }

    private func selection(for file: URL) -> Binding<ATURI> {
        Binding(
            get: { destination[file] ?? model.activeRoll.uri },
            set: { destination[file] = $0 }
        )
    }

    private func review(_ file: URL) async {
        guard loadingFile == nil else { return }
        loadingFile = file
        failure = nil
        defer { loadingFile = nil }
        let destination = selection(for: file).wrappedValue
        guard let roll = model.availableRolls.first(where: { $0.uri == destination }) else {
            failure = "Choose an available roll."
            return
        }
        let timeZone = TimeZone(identifier: timeZoneID) ?? .current
        do {
            let preview = try await Task.detached(priority: .userInitiated) {
                try ShotLogFile.read(file, roll: roll, timeZone: timeZone)
            }.value
            try Task.checkCancellation()
            currentFile = file
            reviewing = preview
        } catch let error as ExposureImport.Failure {
            failure = "\(file.lastPathComponent) — \(error.localizedDescription)"
        } catch {
            if !Task.isCancelled { failure = "\(file.lastPathComponent) couldn’t be opened." }
        }
    }
}
