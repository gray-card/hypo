import Foundation
import HypoLexicon
import TimerEngine

extension DevelopmentRecipeSelection {
    /// Converts a synced processing sequence while retaining the original stage data for the log.
    public init(sequence: AppGraycardProcessDevelopmentPlanMain, uri: ATURI) throws {
        let stages = try sequence.steps.enumerated().map { index, step in
            let id = TimerStageID(rawValue: "sequence-\(index)")
            let roles = step.roles.map(\.rawValue)
            let fallback = roles.first ?? step.kind?.rawValue ?? "Stage \(index + 1)"
            let name = step.name ?? fallback.replacingOccurrences(of: "-", with: " ").capitalized
            let setpoint = step.temperatureSetpoint
            let celsius = setpoint.flatMap { point -> Double? in
                guard ["celsius", "degC"].contains(point.unit), (point.scale ?? 1) > 0 else { return nil }
                return Double(point.value) / Double(point.scale ?? 1)
            }
            let chemistry = step.chemistries?.first
            guard let seconds = step.publishedTimeSeconds, seconds > 0 else {
                return DevelopmentRecipeStage(
                    manualID: id, name: name, chemistryRoles: roles, chemistry: chemistry,
                    dilution: step.dilution, targetTemperatureCelsius: celsius,
                    selectedAgitationDescription: step.agitationScheme?.note)
            }
            let agitation = Self.schedule(step.agitationScheme, seconds: seconds)
            let timer = try TimerStage(id: id, name: name, duration: Double(seconds), agitation: agitation)
            return DevelopmentRecipeStage(
                timerStage: timer, chemistryRoles: roles, chemistry: chemistry, dilution: step.dilution,
                targetTemperatureCelsius: celsius, hasSelectedAgitationSchedule: step.agitationScheme != nil,
                selectedAgitationDescription: step.agitationScheme?.note)
        }
        try self.init(
            plan: TimerPlan(id: uri.rawValue, name: sequence.name, stages: stages.compactMap(\.timerStage)),
            process: sequence.process.rawValue, stages: stages,
            provenance: .init(
                origin: .personalDataServer, sourceLabel: "Saved development sequence", sourceURI: uri))
        sequenceSnapshot = .init(
            name: sequence.name, process: sequence.process, steps: sequence.steps,
            tankType: sequence.tankType, notes: sequence.notes)
    }

    private static func schedule(_ agitation: AppGraycardCatalogDevRecipeAgitation?, seconds: Int)
        -> AgitationSchedule
    {
        if agitation?.continuous == true { return .continuous }
        let initial = Double(agitation?.initialSec ?? 0)
        if let every = agitation?.everySec, let duration = agitation?.forSec, every > 0, duration > 0,
            duration <= every
        {
            return .periodic(initial: initial, every: Double(every), for: Double(duration))
        }
        if initial >= Double(seconds) { return .continuous }
        if initial > 0 { return .periodic(initial: initial, every: Double(seconds), for: initial) }
        return .none
    }
}
