import Foundation
import HypoLexicon
import Testing

@testable import LoggerFeature

@MainActor
@Test func deviceRollCSVImportIsAtomicAndSurvivesReopening() async throws {
    let directory = FileManager.default.temporaryDirectory.appending(
        path: UUID().uuidString, directoryHint: .isDirectory)
    defer { try? FileManager.default.removeItem(at: directory) }
    let path = directory.appending(path: "Rolls.json")
    let store = DeviceRollStore(fileURL: path)
    let roll = try await store.addRoll(label: "Evening walk", stock: "HP5 Plus", iso: 400, capacity: 36)
    let logger = LoggerFeatureModel(activeRoll: roll, writer: store, frameDetailStore: store)
    let data = Data(
        ("Frame,F-stop,Shutter,Date,EI,Notes\r\n"
            + "2,f/8,1/60,2026-11-28T16:40:00Z,800,\"Window, \"\"left\"\"\r\nSecond line\"\r\n"
            + "2,5.6,1/250,,,\r\n").utf8)
    let source = try ExposureCSVImport(data: data, roll: roll)
    #expect(try await logger.importExposures(source) == 2)
    #expect(try await logger.importExposures(source) == 0)
    #expect(logger.draft.frameNumber == 3)

    let reopened = DeviceRollStore(fileURL: path)
    let exposures = try await reopened.exposures(roll: roll.uri)
    #expect(exposures.map(\.draft.frameExposureIndex) == [1, 2])
    #expect(exposures.first?.draft.note == "Window, \"left\"\r\nSecond line")
    #expect(exposures.first?.draft.shotAtISO == 800)
    #expect(try await reopened.activeRolls().first?.exposuresUsed == 2)

    let collision = try ExposureCSVImport(
        data: Data("Frame,Aperture,Shutter\n3,4,1/60\n2,1.4,1/60\n".utf8), roll: roll
    )
    await #expect(throws: ExposureCSVImport.Failure.self) { try await logger.importExposures(collision) }
    #expect(try await store.exposures(roll: roll.uri).count == 2)
}
