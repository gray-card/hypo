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

@Test func framesShootPlannerUsesSharedGapAndLocationRules() throws {
    let roll = ActiveRoll(
        uri: try ATURI("at://did:example:test/app.graycard.instance.filmRoll/roll"),
        label: "Day trip", stockName: "HP5 Plus"
    )
    let data = Data(
        """
        {"frames":[
         {"number":3,"createdAt":"2026-11-29T16:01:00Z","latitude":42,"longitude":-77},
         {"number":2,"createdAt":"2026-11-29T16:00:00Z","latitude":43,"longitude":-77},
         {"number":1,"createdAt":"2026-11-28T16:00:00Z","latitude":43,"longitude":-77},
         {"number":4,"createdAt":"2026-11-29T16:02:00Z","latitude":42,"longitude":-77},
         {"number":5,"createdAt":"2026-11-29T16:03:00Z","latitude":42,"longitude":-77},
         {"number":6,"createdAt":"2026-11-29T16:04:00Z","latitude":42,"longitude":-77}
        ]}
        """.utf8
    )
    let source = try ExposureImport(framesData: data, roll: roll)
    let timed = try FramesShootPlanner.propose(for: source, sensitivity: .balanced, useLocation: false)
    #expect(timed.map { $0.rows.map(\.draft.frameNumber) } == [[1], [2, 3, 4, 5, 6]])
    #expect(timed.last?.boundaryBefore?.distanceKm == nil)

    let spatial = try FramesShootPlanner.propose(for: source, sensitivity: .balanced, useLocation: true)
    #expect(spatial.map { $0.rows.map(\.draft.frameNumber) } == [[1], [2], [3, 4, 5, 6]])
    #expect((spatial.last?.boundaryBefore?.distanceKm ?? 0) > 100)
    let last = try #require(spatial.last)
    let record = try last.record(rows: last.rows, roll: roll, createdAt: ATProtoDate(Date()))
    let shoot = try JSONDecoder().decode(AppGraycardSessionCaptureMain.self, from: record)
    #expect(shoot.rolls == [roll.uri])
    #expect(shoot.startedAt?.rawValue == "2026-11-29T16:01:00Z")
    #expect(shoot.endedAt?.rawValue == "2026-11-29T16:04:00Z")
    #expect(shoot.places == nil)
}

@MainActor
@Test func framesImportQueuesShootsWithStableExposureReferences() async throws {
    let roll = ActiveRoll(
        uri: try ATURI("at://did:example:test/app.graycard.instance.filmRoll/roll"),
        label: "Walk", stockName: "HP5 Plus"
    )
    let source = try ExposureImport(
        framesData: Data(#"{"frames":[{"number":3,"id":"existing"},{"number":4,"id":"new"}]}"#.utf8),
        roll: roll
    )
    let store = ImportCaptureStore(
        existing: ExposureDetail(
            uri: try ATURI("at://did:example:test/app.graycard.instance.exposure/existing"),
            draft: source.rows[0].draft, createdAt: ATProtoDate(Date()), sourceIdentifier: "frames:existing"
        ))
    let model = LoggerFeatureModel(activeRoll: roll, writer: store, frameDetailStore: store)
    let proposal = FramesShootProposal(rows: source.rows, label: "Morning walk")
    #expect(try await model.importExposures(source, shoots: [proposal]) == 1)
    let batches = await store.batches
    #expect(batches.count == 1)
    let batch = try #require(batches.first)
    let (key, payload) = try #require(batch.shoots.first)
    let shoot = try JSONDecoder().decode(AppGraycardSessionCaptureMain.self, from: payload)
    let exposure = try JSONDecoder().decode(
        AppGraycardInstanceExposureMain.self, from: #require(batch.exposures.first))
    #expect(shoot.label == "Morning walk")
    #expect(exposure.shoot?.recordKey == key)
    #expect(exposure.shoot?.authority == roll.uri.authority)
    #expect(exposure.frameNumber == 4)
    #expect(exposure.sourceIdentifier == "frames:new")
}

private actor ImportCaptureStore: ShootImportWriting, FrameDetailStoring {
    typealias Batch = (shoots: [(key: String, data: Data)], exposures: [Data])
    private let existing: ExposureDetail
    private(set) var batches: [Batch] = []

    init(existing: ExposureDetail) { self.existing = existing }

    func createImportedShoots(shoots: [(key: String, data: Data)], exposures: [Data]) {
        batches.append((shoots, exposures))
    }

    func createExposure(record _: Data) throws { throw LoggerError.frameDetailsUnavailable }
    func updateExposure(uri _: ATURI, record _: Data) throws { throw LoggerError.frameDetailsUnavailable }
    func exposures(roll _: ATURI) -> [ExposureDetail] { [existing] }
    func exposures(roll _: ATURI, frameNumber _: Int) -> [ExposureDetail] { [existing] }
}

@Test func framesImportMatchesOwnedGearByModelAndSerialWithoutGuessing() throws {
    let repo = "at://did:example:test"
    let roll = ActiveRoll(
        uri: try ATURI("\(repo)/app.graycard.instance.filmRoll/roll"),
        label: "Walk", stockName: "HP5 Plus"
    )
    let source = try ExposureImport(
        framesData: Data(
            """
            {"name":"Riverside","frames":[{
             "number":1,
             "lens":{"make":"Mamiya","model":"Sekor 80","serial":"B-10"},
             "filters":[{"name":"Yellow 8"},{"name":"Yellow 8"}]
            }]}
            """.utf8
        ),
        roll: roll
    )
    let lens = try ATURI("\(repo)/app.graycard.instance.lens/b")
    let filter = try ATURI("\(repo)/app.graycard.instance.filter/yellow")
    let back = try ATURI("\(repo)/app.graycard.instance.filmBack/back")
    let equipment = FramesImportEquipment(
        owned: [
            .init(
                uri: try ATURI("\(repo)/app.graycard.instance.lens/a"),
                kind: .lens, label: "Lens A", make: "Mamiya", model: "Sekor 80", serial: "A"),
            .init(uri: lens, kind: .lens, label: "Lens B", make: "Mamiya", model: "Sekor 80", serial: "B 10"),
            .init(uri: filter, kind: .filter, label: "Yellow", make: "Tiffen", model: "Yellow 8", serial: ""),
        ],
        filmBack: back
    )
    let ambiguous = FramesGearDescription(value: ["make": "Mamiya", "model": "Sekor 80"])
    #expect(equipment.match(ambiguous, kind: .lens) == nil)
    let row = try #require(source.rows.first)
    let imported = equipment.applied(to: row)
    let now = ATProtoDate(Date())
    let exposure = try JSONDecoder().decode(
        AppGraycardInstanceExposureMain.self, from: imported.record(createdAt: now, includesLocation: false))
    #expect(exposure.lens == lens)
    #expect(exposure.filters == [filter])
    #expect(exposure.filmBack == back)
    #expect(source.archiveName == "Riverside")

    let proposal = FramesShootProposal(rows: [row], label: "Riverside")
    let shoot = try JSONDecoder().decode(
        AppGraycardSessionCaptureMain.self,
        from: proposal.record(rows: [imported], roll: roll, createdAt: now))
    #expect(shoot.lenses == [lens])
    #expect(shoot.filters == [filter])
    #expect(shoot.filmBacks == [back])
}

@Test func shotLogFilesKeepTheirDestinationsAndReadExternalDelimitedExports() throws {
    let directory = FileManager.default.temporaryDirectory.appending(path: UUID().uuidString)
    try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
    defer { try? FileManager.default.removeItem(at: directory) }
    let first = ActiveRoll(
        uri: try ATURI("at://did:example:test/app.graycard.instance.filmRoll/first"),
        label: "First roll", stockName: "Tri-X")
    let second = ActiveRoll(
        uri: try ATURI("at://did:example:test/app.graycard.instance.filmRoll/second"),
        label: "Second roll", stockName: "HP5")
    let firstFile = directory.appending(path: "first.frames")
    let secondFile = directory.appending(path: "second.frames")
    let shots = directory.appending(path: "transfer.tsv")
    let exported = directory.appending(path: "export.csv")
    try Data(#"{"frames":[{"number":1,"aperture":8,"shutterSpeed":0.008}]}"#.utf8).write(to: firstFile)
    try Data(#"{"frames":[{"number":1,"aperture":11,"shutterSpeed":0.004}]}"#.utf8).write(to: secondFile)
    try Data(
        "Shot Number\tF-number\tExposure time\tLatitude\tLongitude\n2\tƒ/5.6\t1/60\t43.15\t-77.60\n".utf8
    )
    .write(to: shots)
    try Data("Exposure Number;f-stop;shutter;EV compensation\n9;5,6;0,5 seconds;+1\n".utf8).write(
        to: exported)

    #expect(try ShotLogFile.read(firstFile, roll: first).rows.first?.draft.roll == first.uri)
    #expect(try ShotLogFile.read(secondFile, roll: second).rows.first?.draft.roll == second.uri)
    let row = try #require(ShotLogFile.read(shots, roll: second).rows.first)
    #expect(row.draft.frameNumber == 2)
    #expect(row.draft.aperture == "5.6")
    #expect(row.draft.location?.longitude == -776_000_000)
    let time = ATProtoDate(Date())
    let serialized = try row.record(createdAt: time, includesLocation: false)
    #expect(try JSONDecoder().decode(AppGraycardInstanceExposureMain.self, from: serialized).location == nil)
    let semicolonRow = try #require(ShotLogFile.read(exported, roll: first).rows.first)
    #expect(semicolonRow.draft.frameExposureIndex == nil)
    #expect(semicolonRow.draft.shutterSpeed == "0.5s")
    #expect(semicolonRow.archiveFields["exposureCompensation"] == .string("+1"))
}

@Test func filmLogbookTemplateHeadersPreserveLocalShotTime() throws {
    let roll = ActiveRoll(
        uri: try ATURI("at://did:example:test/app.graycard.instance.filmRoll/transfer"),
        label: "Transfer", stockName: "HP5")
    let csv = """
        Roll,Camera,Lens,Film Stock,ISO/EI,Format,Frame,Date,Time,Aperture,Shutter,Exposure Comp,Focal Length,Location,Tag,Notes
        Evening,Nikon,Nikkor,HP5,400,35mm,4,2026-11-27,16:30,f8,1/60,+1,50mm,,Keep,Bridge
        """
    let zone = try #require(TimeZone(identifier: "America/New_York"))
    let row = try #require(ExposureImport(data: Data(csv.utf8), roll: roll, sourceTimeZone: zone).rows.first)
    #expect(row.draft.shotAtISO == 400)
    #expect(row.draft.aperture == "8")
    #expect(row.takenAt?.date == (try ATProtoDate("2026-11-27T21:30:00Z")).date)
    #expect(row.archiveFields["focalLength"] == .number(50))
}
