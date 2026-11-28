import DesignSystem
import Foundation
import HypoLexicon
import SwiftUI

@MainActor
@Observable
public final class DeviceRollsModel {
    public private(set) var rolls: [ActiveRoll] = []
    public private(set) var logger: LoggerFeatureModel?
    public private(set) var loadFailed = false
    private let store: DeviceRollStore

    public init(store: DeviceRollStore) { self.store = store }

    public func load() async {
        do {
            rolls = try await store.activeRolls()
            logger?.replaceAvailableRolls(rolls)
            loadFailed = false
        } catch { loadFailed = true }
    }

    public func createRoll(name: String, stock: String, iso: Int?, capacity: Int?) async throws -> ActiveRoll
    {
        let roll = try await store.addRoll(label: name, stock: stock, iso: iso, capacity: capacity)
        rolls.insert(roll, at: 0)
        return roll
    }

    public func select(_ roll: ActiveRoll) {
        if let logger {
            logger.replaceAvailableRolls(rolls, preferred: roll.uri)
        } else {
            logger = LoggerFeatureModel(
                activeRoll: roll,
                availableRolls: rolls,
                writer: store,
                lifecycleWriter: store,
                frameDetailStore: store
            )
        }
    }
}

public struct DeviceRollsView: View {
    let model: DeviceRollsModel
    let onOpen: () -> Void
    @State private var creating = false

    public init(model: DeviceRollsModel, onOpen: @escaping () -> Void) {
        self.model = model
        self.onOpen = onOpen
    }

    public var body: some View {
        List {
            if model.loadFailed {
                ContentUnavailableView {
                    Label("Couldn’t open rolls", systemImage: "exclamationmark.circle")
                } description: {
                    Text("Try opening the device library again.")
                } actions: {
                    Button("Retry") { Task { await model.load() } }
                }
            } else if model.rolls.isEmpty {
                ContentUnavailableView {
                    Label("No rolls on this iPhone", systemImage: "film")
                } description: {
                    Text("Add a roll to start logging exposures without an account.")
                } actions: {
                    Button("Add roll") { creating = true }.buttonStyle(.borderedProminent)
                }
            } else {
                Section {
                    ForEach(model.rolls, id: \.uri) { roll in
                        Button {
                            open(roll)
                        } label: {
                            HStack {
                                VStack(alignment: .leading, spacing: 4) {
                                    Text(roll.label).font(.headline)
                                    Text(roll.stockName).foregroundStyle(.secondary)
                                }
                                Spacer()
                                Text("\(roll.exposuresUsed)").monospacedDigit().foregroundStyle(.secondary)
                                Image(systemName: "chevron.right").font(.caption.weight(.semibold))
                            }
                            .contentShape(Rectangle())
                        }
                        .buttonStyle(.plain)
                        .accessibilityValue("\(roll.exposuresUsed) frames used")
                    }
                } footer: {
                    Text("These rolls and exposures are saved on this iPhone.")
                }
            }
        }
        .navigationTitle("On this iPhone")
        .toolbar {
            ToolbarItem(placement: .primaryAction) {
                Button("Add roll", systemImage: "plus") { creating = true }
                    .accessibilityIdentifier("device-rolls.add")
            }
        }
        .task { await model.load() }
        .refreshable { await model.load() }
        .sheet(isPresented: $creating) {
            AddDeviceRollView(model: model, onSave: open)
        }
    }

    private func open(_ roll: ActiveRoll) {
        creating = false
        model.select(roll)
        onOpen()
    }
}

private struct AddDeviceRollView: View {
    @Environment(\.dismiss) private var dismiss
    let model: DeviceRollsModel
    let onSave: (ActiveRoll) -> Void
    @State private var name = ""
    @State private var stock = ""
    @State private var iso: Int?
    @State private var capacity: Int?
    @State private var isSaving = false
    @State private var error: String?

    var body: some View {
        NavigationStack {
            Form {
                Section("Roll") {
                    TextField("Roll name", text: $name)
                    TextField("Film stock", text: $stock)
                }
                Section("Optional") {
                    TextField("ISO", value: $iso, format: .number.grouping(.never))
                    TextField("Capacity", value: $capacity, format: .number.grouping(.never))
                }
                if let error { Text(error).foregroundStyle(.red) }
            }
            .navigationTitle("Add device roll")
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("Cancel") { dismiss() }.disabled(isSaving)
                }
                ToolbarItem(placement: .confirmationAction) {
                    Button("Add roll") { Task { await save() } }
                        .disabled(
                            isSaving || name.trimmingCharacters(in: .whitespaces).isEmpty
                                || stock.trimmingCharacters(in: .whitespaces).isEmpty)
                }
            }
            .interactiveDismissDisabled(isSaving)
        }
    }

    private func save() async {
        guard !isSaving else { return }
        isSaving = true
        defer { isSaving = false }
        do {
            let roll = try await model.createRoll(name: name, stock: stock, iso: iso, capacity: capacity)
            dismiss()
            onSave(roll)
        } catch let logger as LoggerError {
            if case .write(let message) = logger { error = message } else { error = logger.message }
        } catch {
            self.error = "This roll couldn’t be saved. Try again."
        }
    }
}
