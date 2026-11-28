import Foundation
import HypoLexicon
import Testing

@testable import LoggerFeature

@Test func framesArchivePreservesExposureMetadataAndKeepsGPSOptIn() throws {
    let roll = ActiveRoll(
        uri: try ATURI("at://did:example:test/app.graycard.instance.filmRoll/roll"),
        label: "Test roll", stockName: "HP5 Plus"
    )
    let data = Data(
        """
        {"iso":400,"frames":[{"id":"local-1","number":1,"createdAt":"2026-11-28T16:40:00Z",
         "shutterSpeed":0.008,"focal":50,"latitude":43.15,"longitude":-77.60,"altitude":98.5}]}
        """.utf8)
    let source = try ExposureImport(framesData: data, roll: roll)
    let row = try #require(source.rows.first)
    let timestamp = ATProtoDate(Date())
    let privateData = try row.record(createdAt: timestamp, includesLocation: false)
    let privateRecord = try JSONDecoder().decode(AppGraycardInstanceExposureMain.self, from: privateData)
    #expect(privateRecord.aperture == nil)
    #expect(privateRecord.shutterSpeed == "1/125")
    #expect(privateRecord.focalLength == 50)
    #expect(privateRecord.sourceIdentifier == "frames:local-1")
    #expect(privateRecord.location == nil)
    #expect(try GeneratedLexiconValidator.validate(privateData, as: GraycardNSID.exposure).isEmpty)

    let optInData = try row.record(createdAt: timestamp, includesLocation: true)
    let optInRecord = try JSONDecoder().decode(AppGraycardInstanceExposureMain.self, from: optInData)
    #expect(optInRecord.location?.latitude == 431_500_000)
    #expect(optInRecord.location?.altitude == 98_500)

    var edited = row.draft
    edited.location = nil
    edited.note = "Updated note"
    let merged = try ExposureDetail.mergeEdits(edited.record(createdAt: timestamp), into: privateData)
    let updated = try JSONDecoder().decode(AppGraycardInstanceExposureMain.self, from: merged)
    #expect(updated.note == "Updated note")
    #expect(updated.focalLength == 50)
    #expect(updated.sourceIdentifier == "frames:local-1")
}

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
    let source = try ExposureImport(data: data, roll: roll)
    #expect(try await logger.importExposures(source) == 2)
    #expect(try await logger.importExposures(source) == 0)
    #expect(logger.draft.frameNumber == 3)

    let reopened = DeviceRollStore(fileURL: path)
    let exposures = try await reopened.exposures(roll: roll.uri)
    #expect(exposures.map(\.draft.frameExposureIndex) == [1, 2])
    #expect(exposures.first?.draft.note == "Window, \"left\"\r\nSecond line")
    #expect(exposures.first?.draft.shotAtISO == 800)
    #expect(try await reopened.activeRolls().first?.exposuresUsed == 2)

    let collision = try ExposureImport(
        data: Data("Frame,Aperture,Shutter\n3,4,1/60\n2,1.4,1/60\n".utf8), roll: roll
    )
    await #expect(throws: ExposureImport.Failure.self) { try await logger.importExposures(collision) }
    #expect(try await store.exposures(roll: roll.uri).count == 2)
}
