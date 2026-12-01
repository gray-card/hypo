import AVFoundation
import Foundation
import SwiftUI
#if os(iOS)
    import UIKit
#endif

struct PrintTimerRunView: View {
    let stages: [PrintTimerStage]
    let timingLabel: String
    let display: PrintTimerDisplay
    let sound: Bool
    let vibration: Bool
    @Environment(\.dismiss) private var dismiss
    @Environment(\.scenePhase) private var scenePhase
    @State private var feedback: PrintTimerFeedback?
    @State private var stepIndex = 0
    @State private var started: ContinuousClock.Instant?
    @State private var remaining = 0
    @State private var nextCue = 0
    @State private var instruction = ""
    @State private var interrupted = false
    @State private var exitArmed = false
    #if os(iOS)
        @State private var brightness: CGFloat?
        @State private var idleWasDisabled: Bool?
        @State private var dimmedScreen: UIScreen?
    #endif

    var body: some View {
        GeometryReader { geometry in
            VStack(spacing: 0) {
                ZStack {
                    Button(action: start) {
                        Color.black.contentShape(Rectangle())
                    }
                    .buttonStyle(.plain)
                    .accessibilityLabel(startLabel)
                    .accessibilityIdentifier("print.timer.start")
                    if display == .red {
                        redDisplay.allowsHitTesting(false)
                    }
                }
                Color.black
                    .frame(height: max(88, geometry.size.height * 0.15))
                    .contentShape(Rectangle())
                    .onLongPressGesture(minimumDuration: 1.5) { prepareExit() }
                    .onTapGesture { if exitArmed { dismiss() } }
                    .overlay(alignment: .center) {
                        if display == .red {
                            Text(exitArmed ? "Tap to exit" : "Hold to prepare exit")
                                .font(.footnote).foregroundStyle(red)
                                .allowsHitTesting(false)
                                .accessibilityHidden(true)
                        }
                    }
                    .accessibilityElement(children: .ignore)
                    .accessibilityLabel(exitArmed ? "Exit darkroom" : "Prepare to exit darkroom")
                    .accessibilityAddTraits(.isButton)
                    .accessibilityAction { if exitArmed { dismiss() } else { prepareExit() } }
                    .accessibilityIdentifier("print.timer.exit")
            }
        }
        .ignoresSafeArea()
        .background(.black)
        .preferredColorScheme(.dark)
        .statusBarHiddenForPrint()
        .interactiveDismissDisabled()
        .onAppear {
            feedback = PrintTimerFeedback(sound: sound, vibration: vibration)
            dim()
        }
        .onDisappear { restoreDisplay() }
        .onChange(of: scenePhase) { _, phase in
            if phase != .active {
                if started != nil { interrupted = true }
                started = nil
            }
            if phase == .background { restoreDisplay() }
            if phase == .active {
                dim()
                if interrupted { feedback?.play(.interruption) }
            }
        }
        .task(id: started) {
            guard let onset = started, let step else { return }
            while !Task.isCancelled, started == onset {
                tick(now: .now, onset: onset, step: step)
                do { try await Task.sleep(for: .milliseconds(20)) } catch { return }
            }
        }
    }

    private var step: PrintTimerStage? { stages.indices.contains(stepIndex) ? stages[stepIndex] : nil }
    private var red: Color { Color(.sRGB, red: 0.65, green: 0, blue: 0, opacity: 1) }

    private var startLabel: String {
        if exitArmed { return "Cancel exit" }
        guard let step else { return "Sequence complete" }
        if interrupted { return "Interrupted. Restart \(step.name)" }
        if started != nil { return step.name }
        return "Start \(step.name)"
    }

    private var redDisplay: some View {
        VStack(spacing: 16) {
            Text(timingLabel).font(.subheadline)
            Text(startLabel).font(.headline)
                .accessibilityHidden(true)
            if !exitArmed {
                Text(formattedTime(displayedMilliseconds))
                    .font(.system(size: 68, weight: .medium, design: .monospaced))
                    .minimumScaleFactor(0.45)
                    .lineLimit(1)
                    .accessibilityIdentifier("print.timer.countdown")
                if started == nil, step != nil {
                    Text("Tap to start").font(.subheadline)
                }
                if !instruction.isEmpty {
                    Text(instruction).font(.headline)
                }
                if let step, step.cues.indices.contains(nextCue), started != nil {
                    Text("Next: \(step.cues[nextCue].instruction)").font(.subheadline)
                }
            }
        }
        .multilineTextAlignment(.center)
        .padding()
        .foregroundStyle(red)
    }

    private var displayedMilliseconds: Int {
        guard let step else { return 0 }
        return started == nil ? step.milliseconds : remaining
    }

    private func start() {
        if exitArmed { exitArmed = false; return }
        guard started == nil, scenePhase == .active, let step else { return }
        interrupted = false
        remaining = step.milliseconds
        nextCue = 0
        instruction = ""
        feedback?.prepare()
        started = .now
    }

    private func tick(now: ContinuousClock.Instant, onset: ContinuousClock.Instant, step: PrintTimerStage) {
        let elapsed = onset.duration(to: now)
        if elapsed >= .milliseconds(step.milliseconds) {
            started = nil
            stepIndex += 1
            remaining = 0
            instruction = ""
            nextCue = 0
            feedback?.play(.finish)
            return
        }
        if display == .red {
            let approximate =
                Double(elapsed.components.seconds) * 1_000
                + Double(elapsed.components.attoseconds) / 1e15
            remaining = min(step.milliseconds, ((step.milliseconds - Int(approximate) + 99) / 100) * 100)
        }
        let firstCue = nextCue
        while nextCue < step.cues.count, elapsed >= .milliseconds(step.cues[nextCue].milliseconds) {
            nextCue += 1
        }
        if nextCue > firstCue {
            instruction = step.cues[firstCue..<nextCue].map(\.instruction).joined(separator: " • ")
            feedback?.play(.change)
        }
    }

    private func prepareExit() {
        if started != nil { interrupted = true }
        started = nil
        exitArmed = true
        feedback?.play(.interruption)
    }

    private func dim() {
        #if os(iOS)
            guard brightness == nil,
                let scene = UIApplication.shared.connectedScenes
                    .compactMap({ $0 as? UIWindowScene }).first(where: {
                        $0.activationState == .foregroundActive
                    })
            else { return }
            let screen = scene.screen
            dimmedScreen = screen
            brightness = screen.brightness
            idleWasDisabled = UIApplication.shared.isIdleTimerDisabled
            screen.brightness = 0
            UIApplication.shared.isIdleTimerDisabled = true
        #endif
    }

    private func restoreDisplay() {
        #if os(iOS)
            if let brightness { dimmedScreen?.brightness = brightness }
            if let idleWasDisabled { UIApplication.shared.isIdleTimerDisabled = idleWasDisabled }
            brightness = nil
            idleWasDisabled = nil
            dimmedScreen = nil
        #endif
    }
}

@MainActor
final class PrintTimerFeedback {
    enum Cue: CaseIterable { case change, finish, interruption }

    private var players: [Cue: AVAudioPlayer] = [:]
    private let vibration: Bool
    #if os(iOS)
        private let impact = UIImpactFeedbackGenerator(style: .rigid)
        private let completion = UINotificationFeedbackGenerator()
    #endif

    init(sound: Bool, vibration: Bool) {
        self.vibration = vibration
        if sound {
            for cue in Cue.allCases {
                players[cue] = try? AVAudioPlayer(data: Self.tone(cue))
            }
        }
        prepare()
    }

    func prepare() {
        for player in players.values { player.prepareToPlay() }
        #if os(iOS)
            if vibration { impact.prepare(); completion.prepare() }
        #endif
    }

    func play(_ cue: Cue) {
        for player in players.values where player.isPlaying { player.stop(); player.currentTime = 0 }
        if let player = players[cue] {
            player.currentTime = 0
            player.play()
        }
        #if os(iOS)
            if vibration {
                switch cue {
                case .change: impact.impactOccurred()
                case .finish: completion.notificationOccurred(.success)
                case .interruption: completion.notificationOccurred(.warning)
                }
            }
        #endif
    }

    private static func tone(_ cue: Cue) -> Data {
        let rate = 16_000
        let count = cue == .change ? 1_120 : 4_800
        let pitch = cue == .interruption ? 320.0 : (cue == .finish ? 740.0 : 980.0)
        var wave = Data("RIFF".utf8)
        func append<T: FixedWidthInteger>(_ value: T) {
            var value = value.littleEndian
            withUnsafeBytes(of: &value) { wave.append(contentsOf: $0) }
        }
        append(UInt32(36 + count * 2))
        wave.append(contentsOf: "WAVEfmt ".utf8)
        append(UInt32(16))
        append(UInt16(1))
        append(UInt16(1))
        append(UInt32(rate))
        append(UInt32(rate * 2))
        append(UInt16(2))
        append(UInt16(16))
        wave.append(contentsOf: "data".utf8)
        append(UInt32(count * 2))
        for index in 0..<count {
            let envelope = Double(min(128, index, count - index)) / 128
            let sample = sin(2 * .pi * pitch * Double(index) / Double(rate)) * envelope
            append(Int16(sample * 12_000))
        }
        return wave
    }
}

private extension View {
    @ViewBuilder func statusBarHiddenForPrint() -> some View {
        #if os(iOS)
            statusBarHidden().persistentSystemOverlays(.hidden)
        #else
            self
        #endif
    }
}
