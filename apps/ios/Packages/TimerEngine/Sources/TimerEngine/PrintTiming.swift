import Foundation

/// Exposure times are cumulative. A test strip cue marks the point to cover the next patch.
public enum PrintTiming {
    public static let maximumMilliseconds = 3_600_000

    public static func exposures(
        baseSeconds: Double, count: Int, increment: Increment
    ) -> [Int]? {
        guard baseSeconds.isFinite, (0.05...3_600).contains(baseSeconds), (1...16).contains(count),
            increment.magnitude.isFinite, increment.magnitude > 0
        else { return nil }
        var result: [Int] = []
        for index in 0..<count {
            let time: Double
            switch increment {
            case .seconds(let seconds): time = baseSeconds + Double(index) * seconds
            case .stops(let stops): time = baseSeconds * pow(2, Double(index) * stops)
            }
            guard time <= 3_600 else { return nil }
            let rounded = Int((time * 1_000).rounded())
            guard rounded > (result.last ?? 0) else { return nil }
            result.append(rounded)
        }
        return result
    }

    public static func adjusted(baseSeconds: Double, stops: Double) -> Int? {
        let exposure = baseSeconds * pow(2, stops)
        guard exposure.isFinite, (0.05...3_600).contains(exposure) else { return nil }
        return Int((exposure * 1_000).rounded())
    }

    public enum Increment: Equatable, Sendable {
        case seconds(Double)
        case stops(Double)

        fileprivate var magnitude: Double {
            switch self {
            case .seconds(let value), .stops(let value): value
            }
        }
    }
}
