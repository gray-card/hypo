import Testing

@testable import TimerEngine

@Test func linearAndFStopStripsUseCumulativeTimes() {
    #expect(
        PrintTiming.exposures(baseSeconds: 8, count: 4, increment: .seconds(2)) == [
            8_000, 10_000, 12_000, 14_000,
        ])
    #expect(
        PrintTiming.exposures(baseSeconds: 8, count: 4, increment: .stops(1.0 / 3)) == [
            8_000, 10_079, 12_699, 16_000,
        ])
    #expect(PrintTiming.adjusted(baseSeconds: 8, stops: -1) == 4_000)
    #expect(PrintTiming.adjusted(baseSeconds: 8, stops: 1) == 16_000)
}

@Test func printTimingRejectsInvalidOrIndistinguishableTimes() {
    #expect(PrintTiming.exposures(baseSeconds: .nan, count: 3, increment: .seconds(1)) == nil)
    #expect(PrintTiming.exposures(baseSeconds: 3_600, count: 2, increment: .stops(1)) == nil)
    #expect(PrintTiming.exposures(baseSeconds: 1, count: 2, increment: .seconds(0.0001)) == nil)
    #expect(PrintTiming.adjusted(baseSeconds: 1, stops: .infinity) == nil)
}
