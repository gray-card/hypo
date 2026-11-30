import DesignSystem
import Foundation
import SwiftUI
import TimerEngine

public struct PrintTimerStage: Identifiable, Sendable {
    public let id = UUID()
    public let name: String
    public let milliseconds: Int
    public let detail: String?
    public let cues: [Cue]

    public init(name: String, milliseconds: Int, detail: String? = nil, cues: [Cue] = []) {
        self.name = name
        self.milliseconds = milliseconds
        self.detail = detail
        self.cues = cues.sorted { $0.milliseconds < $1.milliseconds }
    }

    public struct Cue: Sendable {
        public let milliseconds: Int
        public let instruction: String

        public init(milliseconds: Int, instruction: String) {
            self.milliseconds = milliseconds
            self.instruction = instruction
        }
    }
}

public struct PrintTimerView: View {
    private let sequence: [PrintTimerStage]
    private let trayProcessing: Bool
    @State private var baths: [PrintBath] = ["Developer", "Stop bath", "Fixer", "Wash"].map {
        .init(name: $0)
    }
    @State private var mode: TimingMode = .seconds
    @State private var baseSeconds = 10.0
    @State private var adjustment = 0.0
    @State private var stripCount = 5
    @State private var secondsPerPatch = 2.0
    @State private var stopsPerPatch = 1.0 / 3
    @State private var testStrip = false
    @State private var display: PrintTimerDisplay = .red
    @State private var sound = true
    @State private var vibration = true
    @State private var armed = false
    @State private var cuePreview: PrintTimerFeedback?

    public init(sequence: [PrintTimerStage] = [], trayProcessing: Bool = false) {
        self.sequence = sequence
        self.trayProcessing = trayProcessing
    }

    public var body: some View {
        Form {
            if trayProcessing {
                traySetup
            } else if sequence.isEmpty {
                exposureSetup
                NavigationLink("Tray processing timer") { PrintTimerView(trayProcessing: true) }
            } else {
                Section("Exposure sequence") {
                    ForEach(sequence) { stage in
                        DisclosureGroup {
                            ForEach(Array(stage.cues.enumerated()), id: \.offset) { _, cue in
                                LabeledContent(cue.instruction, value: formattedTime(cue.milliseconds))
                            }
                            if let detail = stage.detail { Text(detail).foregroundStyle(.secondary) }
                            if stage.cues.isEmpty && stage.detail == nil {
                                Text("No cues during this step.").foregroundStyle(.secondary)
                            }
                        } label: {
                            LabeledContent(stage.name, value: formattedTime(stage.milliseconds))
                        }
                    }
                }
            }
            Section {
                Picker("Display", selection: $display) {
                    Text("Dim red timer").tag(PrintTimerDisplay.red)
                    Text("Black (cues only)").tag(PrintTimerDisplay.black)
                }
                .accessibilityIdentifier("print.timer.display")
                Toggle("Audible cues", isOn: $sound)
                Toggle("Haptic cues", isOn: $vibration)
                Button("Try cues", systemImage: "waveform") {
                    let preview = PrintTimerFeedback(sound: sound, vibration: vibration)
                    cuePreview = preview
                    preview.play(.finish)
                }
                .disabled(!sound && !vibration)
                Text(
                    display == .red
                        ? "Cover the paper before entering. Use dim red only with B&W paper you’ve fog-tested with this phone."
                        : "The screen stays black. Try the cues with the paper covered before entering."
                )
                .font(.footnote)
                Button("Enter darkroom", systemImage: "moon.fill") { armed = true }
                    .disabled(stages.isEmpty || (display == .black && !sound && !vibration))
            } header: {
                Text("Darkroom")
            } footer: {
                Text(
                    "Keep paper covered during setup and before holding the bottom of the dark screen to exit. "
                        + "Tap the center to begin each step. A short cue marks a change. A long cue marks the end. "
                        + (trayProcessing
                            ? "Move the print between baths yourself."
                            : "Switch the enlarger yourself and test your cues before exposing paper."))
            }
            Section("Protect your paper") {
                Text(
                    "A phone is not a safelight. For B&W, follow the paper maker’s guidance and test for fogging "
                        + "in your actual setup before using dim red. For RA-4 or other materials that require total "
                        + "darkness, keep the phone out of the darkroom or use a light-tight enclosure. iOS can "
                        + "display system alerts even while the timer is black."
                )
                .font(.footnote)
            }
        }
        .navigationTitle(trayProcessing ? "Tray processing timer" : "Print timer")
        .scrollDismissesKeyboard(.interactively)
        .accessibilityHidden(armed)
        #if os(iOS)
            .fullScreenCover(isPresented: $armed) {
                PrintTimerRunView(
                    stages: stages, timingLabel: timingLabel, display: display, sound: sound,
                    vibration: vibration)
            }
        #else
            .sheet(isPresented: $armed) {
                PrintTimerRunView(
                    stages: stages, timingLabel: timingLabel, display: display, sound: sound,
                    vibration: vibration)
            }
        #endif
    }

    private var timingLabel: String {
        if trayProcessing { return "Tray processing" }
        if !sequence.isEmpty { return "Exposure sequence" }
        return mode == .stops ? "F-stop timing" : "Seconds timing"
    }

    private var traySetup: some View {
        Section {
            ForEach($baths) { $bath in
                DisclosureGroup(bath.name.isEmpty ? "Unnamed bath" : bath.name) {
                    TextField("Bath name", text: $bath.name)
                    TextField("Seconds", text: $bath.seconds).printDecimalKeyboard()
                }
            }
            .onDelete { baths.remove(atOffsets: $0) }
            Button("Add bath", systemImage: "plus.circle") { baths.append(.init(name: "")) }
                .disabled(baths.count >= 16)
        } header: {
            Text("Baths")
        } footer: {
            Text("Enter the times from your paper and chemistry instructions. Blank baths are skipped.")
        }
    }

    private var exposureSetup: some View {
        Section("Exposure") {
            Picker("Timing", selection: $mode) {
                Text("Seconds").tag(TimingMode.seconds)
                Text("F-stop").tag(TimingMode.stops)
            }
            .pickerStyle(.segmented)
            .accessibilityIdentifier("print.timer.mode")
            TextField("Base exposure (seconds)", value: $baseSeconds, format: .number)
                .printDecimalKeyboard()
            if mode == .stops {
                PrintStopPicker(stops: $adjustment)
            }
            DisclosureGroup("Test strip", isExpanded: $testStrip) {
                Stepper("Patches: \(stripCount)", value: $stripCount, in: 2...16)
                if mode == .seconds {
                    TextField("Seconds between patches", value: $secondsPerPatch, format: .number)
                        .printDecimalKeyboard()
                } else {
                    Picker("Stops between patches", selection: $stopsPerPatch) {
                        Text("⅙ stop").tag(1.0 / 6)
                        Text("⅓ stop").tag(1.0 / 3)
                        Text("½ stop").tag(0.5)
                        Text("1 stop").tag(1.0)
                    }
                }
            }
            if let times {
                let label = testStrip ? "Patch exposures" : "Exposure time"
                let preview = times.map(formattedTime).joined(separator: ", ")
                LabeledContent(label, value: preview)
                    .accessibilityElement(children: .ignore)
                    .accessibilityLabel(label)
                    .accessibilityValue(preview)
                    .accessibilityIdentifier("print.timer.preview")
            } else {
                Text("Choose increasing exposure times between 0.05 seconds and one hour.")
                    .foregroundStyle(.secondary)
            }
        }
    }

    private var times: [Int]? {
        guard mode == .seconds || PrintTiming.adjusted(baseSeconds: baseSeconds, stops: adjustment) != nil
        else {
            return nil
        }
        return PrintTiming.exposures(
            baseSeconds: mode == .seconds ? baseSeconds : baseSeconds * pow(2, adjustment),
            count: testStrip ? stripCount : 1,
            increment: !testStrip
                ? .seconds(1) : (mode == .seconds ? .seconds(secondsPerPatch) : .stops(stopsPerPatch)))
    }

    private var stages: [PrintTimerStage] {
        if trayProcessing {
            let active = baths.filter { !$0.seconds.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty }
            let result = active.compactMap { bath -> PrintTimerStage? in
                guard !bath.name.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty,
                    let time = try? Double(bath.seconds, format: .number),
                    time.isFinite, (1...3_600).contains(time)
                else { return nil }
                return .init(name: bath.name, milliseconds: Int((time * 1_000).rounded()))
            }
            return result.count == active.count ? result : []
        }
        if !sequence.isEmpty { return sequence }
        guard let times, let duration = times.last else { return [] }
        let cues =
            testStrip
            ? times.dropLast().enumerated().map { index, time in
                PrintTimerStage.Cue(milliseconds: time, instruction: "Cover patch \(index + 1)")
            } : []
        return [.init(name: testStrip ? "Test strip" : "Exposure", milliseconds: duration, cues: cues)]
    }

    private struct PrintBath: Identifiable {
        let id = UUID()
        var name: String
        var seconds = ""
    }

    private enum TimingMode { case seconds, stops }
}

public struct PrintStopAdjustment: View {
    @Binding private var milliseconds: Int
    @State private var stops = 0.0

    public init(milliseconds: Binding<Int>) { _milliseconds = milliseconds }

    public var body: some View {
        DisclosureGroup("F-stop adjustment") {
            PrintStopPicker(stops: $stops)
            if let result = PrintTiming.adjusted(baseSeconds: Double(milliseconds) / 1_000, stops: stops) {
                Button("Apply \(formattedTime(result))") {
                    milliseconds = result
                    stops = 0
                }
                .disabled(result == milliseconds)
            }
        }
    }
}

private struct PrintStopPicker: View {
    @Binding var stops: Double

    var body: some View {
        Picker("Exposure adjustment", selection: $stops) {
            ForEach(-12...12, id: \.self) { thirds in
                let value = Double(thirds) / 3
                Text(
                    "\(value.formatted(.number.sign(strategy: .always()).precision(.fractionLength(0...2)))) stops"
                )
                .tag(value)
            }
        }
        .accessibilityIdentifier("print.timer.stop-adjustment")
    }
}

enum PrintTimerDisplay { case black, red }

func formattedTime(_ milliseconds: Int) -> String {
    "\((Double(milliseconds) / 1_000).formatted(.number.precision(.fractionLength(0...3)))) s"
}

private extension View {
    @ViewBuilder func printDecimalKeyboard() -> some View {
        #if os(iOS)
            keyboardType(.decimalPad)
        #else
            self
        #endif
    }
}
