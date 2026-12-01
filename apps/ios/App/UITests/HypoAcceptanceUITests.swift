import XCTest

@MainActor
final class HypoAcceptanceUITests: XCTestCase {
    override func setUpWithError() throws {
        continueAfterFailure = false
    }

    func testOfflineMutationSurvivesRelaunchAndConvergesAfterReconnect() {
        let app = makeApp(fixture: "synchronization", reset: true, network: "offline")
        app.launch()

        let sessionsTab = app.tabBars.buttons["Sessions"]
        XCTAssertTrue(sessionsTab.waitForExistence(timeout: 10))
        sessionsTab.tap()
        element("sessions.log-frames", in: app).tap()
        XCTAssertTrue(app.staticTexts["Acceptance roll"].waitForExistence(timeout: 10))
        element("logger.log-frame", in: app).tap()
        XCTAssertTrue(app.staticTexts["Frame 1 logged"].waitForExistence(timeout: 10))
        assertSyncValue("1 change waiting", in: app)

        element("sync.status", in: app).tap()
        XCTAssertTrue(app.staticTexts["New exposure"].waitForExistence(timeout: 10))
        XCTAssertTrue(app.staticTexts["Ready to sync"].exists)
        app.buttons["Done"].tap()

        app.terminate()
        app.launchEnvironment["HYPO_UI_TEST_RESET"] = "0"
        app.launch()
        assertSyncValue("1 change waiting", in: app)
        element("sync.status", in: app).tap()
        XCTAssertTrue(app.staticTexts["New exposure"].waitForExistence(timeout: 10))
        app.buttons["Done"].tap()

        app.terminate()
        app.launchEnvironment["HYPO_UI_TEST_NETWORK"] = "online"
        app.launch()
        assertSyncValue("No changes waiting", in: app)
        element("sync.status", in: app).tap()
        XCTAssertTrue(app.staticTexts["No changes are waiting."].waitForExistence(timeout: 10))
        app.buttons["Done"].tap()
        assertLabel(
            "Frame 1 · Kodak Tri-X 400",
            for: "acceptance.sync.remote-record",
            in: app
        )

        app.terminate()
        app.launch()
        assertSyncValue("No changes waiting", in: app)
        assertLabel(
            "Frame 1 · Kodak Tri-X 400",
            for: "acceptance.sync.remote-record",
            in: app
        )
    }

    func testColdStartCustomSchemeDeepLinkSelectsTimerRecipe() {
        let app = makeApp(fixture: "deep-link", reset: true)
        app.launchEnvironment["HYPO_UI_TEST_INITIAL_URL"] = "hypo://timer/ECN-2"
        app.launch()

        XCTAssertEqual(element("acceptance.deep-link.route", in: app).label, "Timer · ECN-2")
        XCTAssertEqual(
            element("acceptance.deep-link.detail", in: app).label,
            "Opened before the first screen appeared."
        )
    }

    func testColdStartUniversalLinkSelectsIncidentMeter() {
        let app = makeApp(fixture: "deep-link", reset: true)
        app.launchEnvironment["HYPO_UI_TEST_INITIAL_URL"] =
            "https://hypo.graycard.app/app/meter?mode=incident"
        app.launch()

        XCTAssertEqual(element("acceptance.deep-link.route", in: app).label, "Meter · Incident")
    }

    func testSpotReticleMovesWhenTappingAwayFromTheCenter() {
        let app = makeApp(fixture: "synchronization", reset: true)
        app.launch()
        let meter = app.tabBars.buttons["Meter"]
        XCTAssertTrue(meter.waitForExistence(timeout: 10))
        meter.tap()
        let spot = app.buttons["Spot"]
        XCTAssertTrue(spot.waitForExistence(timeout: 10))
        spot.tap()
        let reticle = app.descendants(matching: .any)["Spot meter reticle"].firstMatch
        XCTAssertTrue(reticle.waitForExistence(timeout: 10))
        let before = reticle.value as? String
        let preview = app.descendants(matching: .any)["meter.camera-preview"].firstMatch
        XCTAssertTrue(preview.waitForExistence(timeout: 10))
        preview.coordinate(withNormalizedOffset: CGVector(dx: 0.25, dy: 0.35)).tap()
        let moved = XCTNSPredicateExpectation(
            predicate: NSPredicate { _, _ in (reticle.value as? String) != before }, object: nil)
        XCTAssertEqual(XCTWaiter.wait(for: [moved], timeout: 4), .completed)
    }

    func testSharedSnapshotExposesExtensionRenderingMetadata() {
        let app = makeApp(fixture: "shared-snapshot", reset: true)
        app.launch()

        XCTAssertEqual(element("acceptance.snapshot.roll-label", in: app).label, "Roll 12")
        XCTAssertEqual(element("acceptance.snapshot.stock", in: app).label, "Tri-X 400")
        XCTAssertEqual(element("acceptance.snapshot.frames", in: app).label, "17 of 36")
        XCTAssertEqual(element("acceptance.snapshot.timer-recipe", in: app).label, "D-76 1+1")
        XCTAssertEqual(element("acceptance.snapshot.timer-stage", in: app).label, "Develop")
        XCTAssertEqual(
            element("acceptance.snapshot.reading", in: app).label,
            "EV 11, at ISO 100, f/5.6, 1/250"
        )
    }

    func testRepresentativeAccessibleFlowHasStableLabelsAndIdentifiers() {
        let app = makeApp(fixture: "accessibility", reset: true)
        app.launch()

        let heading = element("acceptance.accessibility.heading", in: app)
        XCTAssertEqual(heading.label, "Accessible logging flow")

        let action = element("acceptance.accessibility.continue", in: app)
        XCTAssertEqual(action.label, "Log frame at f/5.6 and 1/125")
        action.tap()

        XCTAssertEqual(element("acceptance.accessibility.result", in: app).label, "Frame logged")
    }

    func testSettingsSheetDismissesBackToTheCurrentWorkspace() {
        let app = makeApp(fixture: "synchronization", reset: true)
        app.launch()

        let settingsButton = element("app.settings", in: app)
        settingsButton.tap()
        XCTAssertTrue(app.navigationBars["Settings"].waitForExistence(timeout: 10))

        app.buttons["Sign out"].tap()
        let accountField = app.textFields["Account handle or DID"]
        XCTAssertTrue(accountField.waitForExistence(timeout: 10))
        accountField.tap()
        accountField.typeText("alice.example")

        element("settings.dismiss-keyboard", in: app).tap()

        app.buttons["Done"].tap()

        let meterTab = app.tabBars.buttons["Meter"]
        XCTAssertTrue(meterTab.waitForExistence(timeout: 10))
        XCTAssertTrue(meterTab.isHittable)
        meterTab.tap()
        XCTAssertTrue(app.navigationBars["Meter"].waitForExistence(timeout: 10))
        XCTAssertTrue(meterTab.isSelected)
    }

    func testFrameLoggerKeepsAdvancedDetailsCollapsedAndOpensHistory() {
        let app = makeApp(fixture: "synchronization", reset: true)
        app.launch()

        let sessionsTab = app.tabBars.buttons["Sessions"]
        XCTAssertTrue(sessionsTab.waitForExistence(timeout: 10))
        sessionsTab.tap()
        element("sessions.log-frames", in: app).tap()

        XCTAssertTrue(element("logger.log-frame", in: app).isHittable)
        XCTAssertTrue(app.buttons["Aperture"].isHittable)
        XCTAssertTrue(app.buttons["Shutter speed"].isHittable)
        XCTAssertFalse(app.switches["Multiple exposure"].exists)
        capture(app, named: "Frame logger")
        element("logger.frame-options", in: app).tap()
        XCTAssertTrue(app.switches["Multiple exposure"].waitForExistence(timeout: 4))

        element("logger.log-frame", in: app).tap()
        XCTAssertTrue(app.staticTexts["Frame 1 logged"].waitForExistence(timeout: 10))
        app.buttons["Review logged frames"].tap()
        XCTAssertTrue(app.navigationBars["Frames"].waitForExistence(timeout: 4))
        app.buttons["Import or export exposures"].tap()
        XCTAssertTrue(app.buttons["Import shot logs"].exists)
        XCTAssertTrue(app.buttons["Export CSV"].exists)
    }

    func testDeviceRollLoggingSurvivesRelaunchWithoutAnAccount() {
        let app = makeApp(fixture: "synchronization", reset: true)
        let name = "Offline roll \(UUID().uuidString.prefix(5))"
        app.launch()
        element("app.settings", in: app).tap()
        app.buttons["Sign out"].tap()
        XCTAssertTrue(app.textFields["Account handle or DID"].waitForExistence(timeout: 10))
        app.buttons["Done"].tap()

        let rolls = app.tabBars.buttons["Rolls"]
        XCTAssertTrue(rolls.waitForExistence(timeout: 10))
        rolls.tap()
        element("device-rolls.add", in: app).tap()
        let title = app.textFields["Roll name"]
        XCTAssertTrue(title.waitForExistence(timeout: 10))
        title.tap()
        title.typeText(name)
        let stock = app.textFields["Film stock"]
        stock.tap()
        stock.typeText("Tri-X 400")
        app.navigationBars["Add device roll"].buttons["Add roll"].tap()
        element("logger.log-frame", in: app).tap()
        XCTAssertTrue(app.staticTexts["Frame 1 logged"].waitForExistence(timeout: 10))

        app.terminate()
        app.launchEnvironment["HYPO_UI_TEST_RESET"] = "0"
        app.launch()
        XCTAssertTrue(rolls.waitForExistence(timeout: 10))
        rolls.tap()
        // The synchronization fixture can restore its account on a fresh launch.
        let localRolls = app.buttons["Device rolls"]
        if localRolls.waitForExistence(timeout: 3) { localRolls.tap() }
        XCTAssertTrue(app.staticTexts[name].waitForExistence(timeout: 10))
    }

    func testNativeGalleryCanBeCreatedFromTheLibrary() {
        let app = makeApp(fixture: "synchronization", reset: true)
        app.launch()
        let library = app.tabBars.buttons["Library"]
        XCTAssertTrue(library.waitForExistence(timeout: 10))
        library.tap()
        let workspace = app.descendants(matching: .any)["library.native.galleries"].firstMatch
        for _ in 0..<3 where !workspace.isHittable { app.swipeUp() }
        XCTAssertTrue(workspace.isHittable)
        workspace.tap()
        XCTAssertTrue(app.navigationBars["Galleries"].waitForExistence(timeout: 10))
        app.buttons["Galleries"].tap()
        app.buttons["Add record"].tap()
        let name = app.textFields["Name"]
        XCTAssertTrue(name.waitForExistence(timeout: 10))
        name.tap()
        name.typeText("Contact sheets")
        app.buttons["Save"].tap()
        XCTAssertTrue(app.staticTexts["Contact sheets"].waitForExistence(timeout: 10))
    }

    func testNativeFilmReserveUsesCatalogAndKeepsAdvancedFieldsCollapsed() {
        let app = makeApp(fixture: "synchronization", reset: true, network: "online")
        app.launch()
        openLibraryWorkspace("library.native.equipment and film", in: app)
        app.buttons["Film reserve"].tap()
        app.buttons["Add record"].tap()
        let quantity = app.textFields["Quantity"]
        XCTAssertTrue(quantity.waitForExistence(timeout: 10))
        XCTAssertFalse(app.buttons["Set expires at"].exists)
        app.buttons.containing(.staticText, identifier: "Film stock").firstMatch.tap()
        let stock = app.buttons.containing(.staticText, identifier: "Tri-X 400").firstMatch
        XCTAssertTrue(stock.waitForExistence(timeout: 10))
        stock.tap()
        app.navigationBars["Film stock"].buttons["BackButton"].tap()
        quantity.tap()
        quantity.typeText("6")
        app.buttons["Save"].tap()
        XCTAssertTrue(app.staticTexts["6 in reserve"].waitForExistence(timeout: 10))
    }

    func testPrintTimerShowsAdjustedFStopCountdownThroughCompletion() {
        let app = makeApp(fixture: "synchronization", reset: true)
        app.launch()
        app.tabBars.buttons["Sessions"].tap()
        element("sessions.print-timer", in: app).tap()
        let fStop = app.buttons["F-stop"]
        XCTAssertTrue(fStop.waitForExistence(timeout: 10))
        fStop.tap()
        element("print.timer.stop-adjustment", in: app).tap()
        let minusOne = app.buttons.matching(NSPredicate(format: "label MATCHES %@", "[-−]1 stops")).firstMatch
        XCTAssertTrue(minusOne.waitForExistence(timeout: 8))
        minusOne.tap()
        let enter = app.buttons["Enter darkroom"]
        for _ in 0..<3 where !enter.isHittable { app.swipeUp() }
        XCTAssertTrue(enter.isHittable)
        enter.tap()
        let run = element("print.timer.start", in: app)
        XCTAssertEqual(run.label, "Start Exposure")
        XCTAssertFalse(enter.isHittable)
        XCTAssertTrue(app.staticTexts["F-stop timing"].isHittable)
        let countdown = element("print.timer.countdown", in: app)
        XCTAssertEqual(countdown.label, "5 s")
        let screen = XCTAttachment(screenshot: app.screenshot())
        screen.name = "Dim red f-stop timer"
        screen.lifetime = .keepAlways
        add(screen)
        run.tap()
        let ticking = XCTNSPredicateExpectation(
            predicate: NSPredicate(format: "label != %@ AND label != %@", "5 s", "0 s"), object: countdown)
        XCTAssertEqual(XCTWaiter.wait(for: [ticking], timeout: 4), .completed)
        let complete = XCTNSPredicateExpectation(
            predicate: NSPredicate(format: "label == %@", "Sequence complete"), object: run)
        XCTAssertEqual(XCTWaiter.wait(for: [complete], timeout: 18), .completed)
        XCTAssertEqual(countdown.label, "0 s")
        XCTAssertFalse(enter.isHittable, "Completion must keep the dim timer in place.")
        let exit = element("print.timer.exit", in: app)
        exit.press(forDuration: 1.8)
        XCTAssertEqual(exit.label, "Exit darkroom")
        XCTAssertFalse(
            enter.isHittable, "Holding to exit must keep the darkroom screen until the confirming tap.")
        exit.tap()
        XCTAssertTrue(enter.waitForExistence(timeout: 10))
    }

    func testSecondsTestStripRunsEveryPatchCue() {
        runTestStrip(fStop: false, patchTimes: "10 s, 12 s, 14 s, 16 s, 18 s", finalExposure: "18 s")
    }

    func testFStopTestStripRunsEveryPatchCue() {
        runTestStrip(
            fStop: true, patchTimes: "10 s, 12.599 s, 15.874 s, 20 s, 25.198 s", finalExposure: "25.198 s")
    }

    private func runTestStrip(fStop: Bool, patchTimes: String, finalExposure: String) {
        let app = makeApp(fixture: "synchronization", reset: true)
        app.launch()
        app.tabBars.buttons["Sessions"].tap()
        element("sessions.print-timer", in: app).tap()
        if fStop { app.buttons["F-stop"].tap() }
        let testStrip = app.buttons["Test strip"]
        XCTAssertTrue(testStrip.waitForExistence(timeout: 10))
        testStrip.tap()
        let preview = app.descendants(matching: .any)["print.timer.preview"].firstMatch
        for _ in 0..<3 where !preview.isHittable { app.swipeUp() }
        XCTAssertEqual(preview.label, "Patch exposures")
        XCTAssertEqual(preview.value as? String, patchTimes)
        let run = enterPrintDarkroom(app)
        let countdown = element("print.timer.countdown", in: app)
        XCTAssertEqual(run.label, "Start Test strip")
        XCTAssertEqual(countdown.label, finalExposure)
        run.tap()
        for patch in 1...4 {
            let cue = app.staticTexts["Cover patch \(patch)"]
            XCTAssertTrue(cue.waitForExistence(timeout: patch == 1 ? 12 : 7), "Missing patch \(patch) cue.")
        }
        waitForPrintStage("Sequence complete", run)
        XCTAssertEqual(countdown.label, "0 s")
    }

    func testTrayProcessingShowsEachBathCountdownAndOffersCueOnlyMode() {
        let app = makeApp(fixture: "synchronization", reset: true)
        app.launch()
        app.tabBars.buttons["Sessions"].tap()
        element("sessions.print-timer", in: app).tap()
        app.buttons["Tray processing timer"].tap()
        let baths = [("Developer", "2"), ("Stop bath", "3"), ("Fixer", "4"), ("Wash", "5")]
        for (name, seconds) in baths {
            let bath = app.buttons[name]
            for _ in 0..<3 where !bath.isHittable { app.swipeDown() }
            bath.tap()
            let input = app.textFields["Seconds"].firstMatch
            input.tap()
            input.typeText(seconds)
            bath.tap()
        }

        let run = enterPrintDarkroom(app)
        let countdown = element("print.timer.countdown", in: app)
        for (name, seconds) in baths {
            waitForPrintStage("Start \(name)", run)
            XCTAssertEqual(countdown.label, "\(seconds) s")
            run.tap()
        }
        waitForPrintStage("Sequence complete", run)
        XCTAssertEqual(countdown.label, "0 s")
        let enter = app.buttons["Enter darkroom"]
        let exit = element("print.timer.exit", in: app)
        exit.press(forDuration: 1.8)
        exit.tap()
        XCTAssertTrue(enter.waitForExistence(timeout: 10))

        let display = app.descendants(matching: .any)["print.timer.display"].firstMatch
        for _ in 0..<3 where !display.isHittable { app.swipeDown() }
        display.tap()
        app.buttons["Black (cues only)"].tap()
        for _ in 0..<3 where !enter.isHittable { app.swipeUp() }
        enter.tap()
        XCTAssertEqual(element("print.timer.start", in: app).label, "Start Developer")
        XCTAssertFalse(countdown.exists)
    }

    func testNativeDevelopmentSequenceSavesWithAStage() {
        let app = makeApp(fixture: "synchronization", reset: true, network: "online")
        app.launch()
        openLibraryWorkspace("library.native.development", in: app)
        app.buttons["Development sequences"].tap()
        app.buttons["New sequence"].tap()
        let name = app.textFields["Name"]
        XCTAssertTrue(name.waitForExistence(timeout: 10))
        name.tap()
        name.typeText("Evening bath")
        let add = app.buttons["Add stage"]
        for _ in 0..<3 where !add.isHittable { app.swipeUp() }
        XCTAssertTrue(add.isHittable)
        add.tap()
        app.buttons["Chemical Bath"].tap()
        let stageName = app.textFields["Stage name"]
        stageName.tap()
        stageName.typeText("Wash")
        let time = app.textFields["Planned time (seconds)"]
        for _ in 0..<3 where !time.isHittable { app.swipeUp() }
        XCTAssertTrue(time.isHittable)
        time.tap()
        time.typeText("120")
        app.navigationBars["Wash"].buttons["BackButton"].tap()
        app.buttons["Save"].tap()
        XCTAssertTrue(app.staticTexts["Evening bath"].waitForExistence(timeout: 10))
    }

    func testSavedPrintPlanRunsDodgeAndBurnCues() {
        let app = makeApp(fixture: "synchronization", reset: true)
        app.launch()
        openLibraryWorkspace("library.native.print plans", in: app)
        let add = app.buttons["New print plan"]
        XCTAssertTrue(add.waitForExistence(timeout: 10))
        add.tap()
        let name = app.textFields["Plan name"]
        XCTAssertTrue(name.waitForExistence(timeout: 10))
        XCTAssertFalse(app.buttons["Add test strip"].exists)
        app.buttons.containing(.staticText, identifier: "Reference photo").firstMatch.tap()
        let reference = app.buttons.containing(.staticText, identifier: "Print fixture reference").firstMatch
        XCTAssertTrue(reference.waitForExistence(timeout: 10))
        reference.tap()
        app.navigationBars["Reference photo"].buttons["BackButton"].tap()
        addPrintRegion("Dodge", app)
        addPrintRegion("Burn", app)
        for _ in 0..<3 where !name.isHittable { app.swipeDown() }
        XCTAssertTrue(name.isHittable)
        name.tap()
        name.typeText("Portfolio print")
        app.buttons["Save plan"].tap()
        let savedPlan = element("print.plan.row", in: app)
        XCTAssertTrue(savedPlan.label.contains("Portfolio print"))
        XCTAssertTrue(savedPlan.label.contains("Waiting to sync"))
        XCTAssertTrue(savedPlan.isEnabled)
        savedPlan.tap()
        let runSequence = app.buttons["Run exposure sequence"]
        for _ in 0..<3 where !runSequence.isHittable { app.swipeUp() }
        XCTAssertTrue(runSequence.isHittable)
        runSequence.tap()

        let run = enterPrintDarkroom(app)
        let countdown = element("print.timer.countdown", in: app)
        XCTAssertEqual(run.label, "Start Base")
        XCTAssertEqual(countdown.label, "10 s")
        run.tap()
        XCTAssertTrue(app.staticTexts["Dodge marked region"].waitForExistence(timeout: 5))
        XCTAssertTrue(app.staticTexts["End dodge on marked region"].waitForExistence(timeout: 7))
        waitForPrintStage("Start Burn", run)
        XCTAssertEqual(countdown.label, "5 s")
        run.tap()
        waitForPrintStage("Sequence complete", run)
        XCTAssertEqual(countdown.label, "0 s")
    }

    private func addPrintRegion(_ action: String, _ app: XCUIApplication) {
        let addExposure = app.buttons["Add exposure"]
        for _ in 0..<3 where !addExposure.isHittable { app.swipeUp() }
        XCTAssertTrue(addExposure.isHittable)
        addExposure.tap()
        let add = app.buttons["Add \(action.lowercased())"]
        for _ in 0..<3 where !add.isHittable { app.swipeUp() }
        XCTAssertTrue(add.isHittable)
        add.tap()
        app.buttons.containing(.staticText, identifier: action).firstMatch.tap()
        let draw = app.buttons["Draw a region"]
        for _ in 0..<3 where !draw.isHittable { app.swipeUp() }
        XCTAssertTrue(draw.isHittable)
        let canvas = element("print.reference-canvas", in: app)
        draw.tap()
        let start = canvas.coordinate(withNormalizedOffset: CGVector(dx: 0.25, dy: 0.35))
        let end = canvas.coordinate(withNormalizedOffset: CGVector(dx: 0.65, dy: 0.55))
        start.press(forDuration: 0.2, thenDragTo: end)
        let done = app.buttons["Done drawing"]
        if !done.isHittable { app.swipeUp() }
        done.tap()
        XCTAssertTrue(app.buttons["1 region"].waitForExistence(timeout: 10))
        app.navigationBars[action].buttons["BackButton"].tap()
    }

    private func enterPrintDarkroom(_ app: XCUIApplication) -> XCUIElement {
        let enter = app.buttons["Enter darkroom"]
        for _ in 0..<5 where !enter.isHittable { app.swipeUp() }
        XCTAssertTrue(enter.isHittable)
        enter.tap()
        return element("print.timer.start", in: app)
    }

    private func waitForPrintStage(_ label: String, _ run: XCUIElement) {
        let next = XCTNSPredicateExpectation(
            predicate: NSPredicate(format: "label == %@", label), object: run)
        XCTAssertEqual(XCTWaiter.wait(for: [next], timeout: 9), .completed, "Expected \(label).")
    }

    func testNativeGalleryBatchPreviewsAndAppliesAltText() {
        let app = makeApp(fixture: "synchronization", reset: true, network: "online")
        app.launch()
        openLibraryWorkspace("library.native.galleries", in: app)
        app.buttons["Galleries"].tap()
        let gallery = app.staticTexts["Batch gallery"]
        XCTAssertTrue(gallery.waitForExistence(timeout: 10))
        gallery.tap()
        let manage = app.buttons["Manage gallery"].firstMatch
        XCTAssertTrue(manage.waitForExistence(timeout: 10))
        manage.tap()
        app.buttons["Batch edit"].tap()
        app.buttons["Preview changes"].tap()
        let apply = app.buttons["Apply changes"]
        XCTAssertTrue(apply.waitForExistence(timeout: 10))
        apply.tap()
        app.buttons["Apply and save"].tap()
        let updatedTile = app.buttons.matching(identifier: "gallery.photo")
            .matching(NSPredicate(format: "label == %@", "Batch gallery #1")).firstMatch
        XCTAssertTrue(updatedTile.waitForExistence(timeout: 10))
        XCTAssertFalse(app.staticTexts["Batch gallery #1"].exists)
    }

    func testNativePhotoInspectorEditsEXIF() {
        let app = makeApp(fixture: "synchronization", reset: true, network: "online")
        app.launch()
        openLibraryWorkspace("library.native.galleries", in: app)
        app.buttons["Galleries"].tap()
        let gallery = app.staticTexts["Batch gallery"]
        XCTAssertTrue(gallery.waitForExistence(timeout: 10))
        gallery.tap()
        let photo = app.buttons.matching(identifier: "gallery.photo").firstMatch
        XCTAssertTrue(photo.waitForExistence(timeout: 10))
        photo.tap()
        let tools = app.buttons["Photo tools"]
        XCTAssertTrue(tools.waitForExistence(timeout: 10))
        tools.tap()
        let edit = app.buttons["Edit EXIF"]
        XCTAssertTrue(edit.waitForExistence(timeout: 10))
        edit.tap()
        let make = app.textFields["photo.exif.make"]
        XCTAssertTrue(make.waitForExistence(timeout: 10))
        let editable = XCTNSPredicateExpectation(
            predicate: NSPredicate(format: "enabled == true"), object: make)
        XCTAssertEqual(XCTWaiter.wait(for: [editable], timeout: 8), .completed)
        make.tap()
        make.typeText("Fixture camera")
        app.buttons["Save"].tap()
        XCTAssertTrue(edit.waitForExistence(timeout: 10))
        edit.tap()
        let restored = XCTNSPredicateExpectation(
            predicate: NSPredicate(format: "value == %@", "Fixture camera"), object: make)
        XCTAssertEqual(XCTWaiter.wait(for: [restored], timeout: 10), .completed)
    }

    func testProfileStartsWithMapFiltersAndPhotoGrid() {
        let app = makeApp(fixture: "synchronization", reset: true, network: "online")
        app.launch()
        openLibraryWorkspace("library.native.map and filters", in: app)
        let map = element("profile.location-map", in: app)
        XCTAssertTrue(map.isHittable)
        XCTAssertFalse(app.switches["Start date"].exists)
        element("profile.filters", in: app).tap()
        XCTAssertTrue(app.switches["Start date"].waitForExistence(timeout: 10))
        app.buttons["Done"].tap()
        element("profile.areas", in: app).tap()
        XCTAssertTrue(app.navigationBars["Locations"].waitForExistence(timeout: 10))
        app.navigationBars["Locations"].buttons["BackButton"].tap()
        let tile = app.buttons.matching(identifier: "gallery.photo").firstMatch
        for _ in 0..<3 where !tile.isHittable { app.swipeUp() }
        XCTAssertTrue(tile.isHittable)
    }

    func testNativeGallerySearchOpensAMatchingPhoto() {
        let app = makeApp(fixture: "synchronization", reset: true, network: "online")
        app.launch()
        openLibraryWorkspace("library.native.galleries", in: app)
        app.buttons["Galleries"].tap()
        let gallery = app.staticTexts["Batch gallery"]
        XCTAssertTrue(gallery.waitForExistence(timeout: 10))
        gallery.tap()
        let search = app.buttons["Search this gallery"]
        XCTAssertTrue(search.waitForExistence(timeout: 10))
        search.tap()
        let query = app.textFields["photo-search.query"]
        XCTAssertTrue(query.waitForExistence(timeout: 10))
        XCTAssertFalse(app.secureTextFields["API key"].exists)
        query.tap()
        query.typeText("batch gallery")
        let match = app.buttons["Photo"]
        XCTAssertTrue(match.waitForExistence(timeout: 10))
        match.tap()
        XCTAssertTrue(app.navigationBars["Photo"].waitForExistence(timeout: 10))
    }

    func testFinishingScanAutomaticallyAdvancesItsLinkedWorkflow() {
        let app = makeApp(fixture: "synchronization", reset: true, network: "online")
        app.launch()
        openLibraryWorkspace("library.native.scanning", in: app)
        app.buttons["Scan sessions"].tap()
        let scan = app.staticTexts["flatbed-negative"]
        XCTAssertTrue(scan.waitForExistence(timeout: 10))
        scan.tap()
        let finish = app.buttons["Finish scan session"]
        XCTAssertTrue(finish.waitForExistence(timeout: 10))
        finish.tap()
        XCTAssertTrue(
            app.staticTexts.containing(NSPredicate(format: "label BEGINSWITH 'Finished'")).firstMatch
                .waitForExistence(timeout: 10))
        app.navigationBars["flatbed-negative"].buttons["BackButton"].tap()
        app.navigationBars["Scan sessions"].buttons["BackButton"].tap()
        app.navigationBars["Scanning"].buttons["BackButton"].tap()
        let workflows = app.descendants(matching: .any)["library.native.workflows"].firstMatch
        for _ in 0..<3 where !workflows.isHittable { app.swipeUp() }
        XCTAssertTrue(workflows.isHittable)
        workflows.tap()
        app.buttons["Workflow runs"].tap()
        let run = app.staticTexts["Acceptance scanning workflow"]
        XCTAssertTrue(run.waitForExistence(timeout: 10))
        run.tap()
        let stage = element("workflow.stage.0", in: app)
        stage.tap()
        assertLabel("Status, Completed", for: "workflow.stage-status", in: app)
    }

    private func openLibraryWorkspace(_ identifier: String, in app: XCUIApplication) {
        let library = app.tabBars.buttons["Library"]
        XCTAssertTrue(library.waitForExistence(timeout: 10))
        library.tap()
        let workspace = app.descendants(matching: .any)[identifier].firstMatch
        for _ in 0..<5 where !workspace.isHittable { app.swipeUp() }
        XCTAssertTrue(workspace.isHittable)
        workspace.tap()
    }

    func testNativeWorkflowTemplateStartsARun() {
        let app = makeApp(fixture: "synchronization", reset: true, network: "online")
        app.launch()
        let library = app.tabBars.buttons["Library"]
        XCTAssertTrue(library.waitForExistence(timeout: 10))
        library.tap()
        let workspace = app.descendants(matching: .any)["library.native.workflows"].firstMatch
        for _ in 0..<3 where !workspace.isHittable { app.swipeUp() }
        XCTAssertTrue(workspace.isHittable)
        workspace.tap()
        app.buttons["Templates"].tap()
        app.buttons["Add record"].tap()
        let name = app.textFields["Name"]
        XCTAssertTrue(name.waitForExistence(timeout: 10))
        name.tap()
        name.typeText("Contact print workflow")
        app.buttons["Add step"].tap()
        app.buttons["Save"].tap()
        let template = app.staticTexts["Contact print workflow"]
        XCTAssertTrue(template.waitForExistence(timeout: 10))
        template.tap()
        app.buttons["Start a run"].tap()
        app.buttons["Start run"].tap()
        XCTAssertTrue(app.staticTexts["Run added to Workflow runs."].waitForExistence(timeout: 10))
        app.navigationBars.buttons["Templates"].tap()
        app.navigationBars.buttons["Workflows"].tap()
        app.buttons["Workflow runs"].tap()
        let run = app.staticTexts["Contact print workflow"]
        XCTAssertTrue(run.waitForExistence(timeout: 10))
        run.tap()
        let stage = element("workflow.stage.0", in: app)
        XCTAssertTrue(stage.waitForExistence(timeout: 10))
        stage.tap()
        let complete = app.buttons["Complete stage"]
        XCTAssertTrue(complete.waitForExistence(timeout: 10))
        complete.tap()
        assertLabel("Status, Completed", for: "workflow.stage-status", in: app)
    }

    func testDarkroomRecipeSearchAndTimerControls() {
        let app = makeApp(fixture: "synchronization", reset: true)
        app.launch()

        let sessionsTab = app.tabBars.buttons["Sessions"]
        XCTAssertTrue(sessionsTab.waitForExistence(timeout: 10))
        sessionsTab.tap()
        element("sessions.develop-film", in: app).tap()

        element("timer.recipe-browser", in: app).tap()
        let search = app.textFields["timer.recipe-search"]
        XCTAssertTrue(search.waitForExistence(timeout: 4))
        search.tap()
        search.typeText("zzzz no matching recipe")
        XCTAssertTrue(app.staticTexts["No matching recipes"].waitForExistence(timeout: 10))
        app.buttons["Close"].tap()

        let primary = element("timer.primary-action", in: app)
        XCTAssertEqual(primary.label, "Start")
        capture(app, named: "Darkroom timer")
        primary.tap()
        XCTAssertEqual(primary.label, "Pause")
        primary.tap()
        XCTAssertEqual(primary.label, "Resume")
    }

    func testSavedFilmDevelopmentRunsAgitationAndManualWashThenDevelopsRoll() {
        let app = makeApp(fixture: "synchronization", reset: true, network: "online")
        app.launch()
        app.tabBars.buttons["Sessions"].tap()
        element("sessions.develop-film", in: app).tap()
        element("timer.recipe-browser", in: app).tap()
        let search = element("timer.recipe-search", in: app)
        search.tap()
        search.typeText("Acceptance bath sequence")
        let recipe = app.staticTexts["Acceptance bath sequence"].firstMatch
        XCTAssertTrue(recipe.waitForExistence(timeout: 15))
        recipe.tap()
        XCTAssertTrue(app.staticTexts["Saved development sequence"].waitForExistence(timeout: 10))

        let rolls = app.buttons.matching(NSPredicate(format: "label BEGINSWITH %@", "Film rolls")).firstMatch
        for _ in 0..<5 where !rolls.isHittable { app.swipeUp() }
        XCTAssertTrue(rolls.isHittable)
        rolls.tap()
        let picker = app.buttons["Film rolls for this development session"]
        for _ in 0..<4 where !picker.isHittable { app.swipeUp() }
        XCTAssertTrue(picker.isHittable)
        picker.tap()
        let roll = app.buttons.matching(NSPredicate(format: "label CONTAINS %@", "Acceptance roll"))
            .firstMatch
        XCTAssertTrue(roll.waitForExistence(timeout: 8))
        roll.tap()
        XCTAssertTrue((picker.value as? String)?.contains("Acceptance roll") == true)

        for _ in 0..<4 where !app.staticTexts["Developer"].isHittable { app.swipeDown() }
        element("timer.primary-action", in: app).tap()
        let agitate = app.staticTexts["Agitate now"]
        XCTAssertTrue(agitate.waitForExistence(timeout: 4))
        let nextAgitation = app.staticTexts.matching(
            NSPredicate(format: "label BEGINSWITH %@", "Next agitation in")
        ).firstMatch
        XCTAssertTrue(nextAgitation.waitForExistence(timeout: 7))
        XCTAssertTrue(agitate.waitForExistence(timeout: 7), "Expected the repeated agitation cue.")
        XCTAssertTrue(app.staticTexts["Fixer"].waitForExistence(timeout: 15))

        let wash = app.buttons["Complete Wash"]
        XCTAssertTrue(wash.waitForExistence(timeout: 12))
        XCTAssertTrue(app.staticTexts["Manual stage"].exists)
        let remote = element("acceptance.sync.remote-development", in: app)
        XCTAssertEqual(remote.label, "No saved development session")
        wash.tap()
        XCTAssertTrue(app.buttons["timer.new-session"].waitForExistence(timeout: 12))
        let saved = XCTNSPredicateExpectation(
            predicate: NSPredicate(format: "label == %@", "Session saved. Acceptance roll developed."),
            object: remote)
        XCTAssertEqual(
            XCTWaiter.wait(for: [saved], timeout: 18), .completed,
            "Unexpected development or roll record state: \(remote.label)")
    }

    private func capture(_ app: XCUIApplication, named name: String) {
        let attachment = XCTAttachment(screenshot: app.screenshot())
        attachment.name = name
        attachment.lifetime = .keepAlways
        add(attachment)
    }

    func testEveryFailureStateIsActionableAndContainsNoRawDiagnostics() {
        let app = makeApp(fixture: "error-states", reset: true)
        app.launch()

        XCTAssertTrue(
            element("acceptance.errors.heading", in: app).waitForExistence(timeout: 10)
        )
        let codes = [
            "auth-required", "auth-expired", "network-offline", "sync-conflict",
            "input-invalid", "camera-permission", "location-permission",
            "location-unavailable", "camera-unavailable", "meter-measure",
            "calibration-measure",
            "calibration-save", "meter-history", "meter-sign-in", "meter-save",
            "meter-logger", "private-data", "private-icloud", "library-load",
            "library-sign-in", "library-save", "logger-frames", "logger-save",
            "timer-recipes", "timer-save", "timer-sign-in", "timer-complete",
            "sync-status", "storage-unavailable", "permission-denied",
            "feature-unavailable", "unexpected", "meter-uncalibrated",
        ]

        for (index, code) in codes.enumerated() {
            XCTAssertTrue(
                element("hypo-error-\(code)", in: app).exists,
                "Failure state \(code) was not rendered."
            )
            XCTAssertEqual(
                element("acceptance.errors.position", in: app).label,
                "State \(index + 1) of \(codes.count)"
            )
            XCTAssertEqual(
                app.staticTexts.matching(
                    NSPredicate(
                        format: "label CONTAINS[c] %@ OR label CONTAINS[c] %@ OR label CONTAINS[c] %@",
                        "Error Domain", "localizedDescription", "RAW-SENTINEL"
                    )
                ).count, 0)
            if index < codes.count - 1 { app.buttons["Next failure"].tap() }
        }
    }

    private func makeApp(
        fixture: String,
        reset: Bool,
        network: String = "offline"
    ) -> XCUIApplication {
        let app = XCUIApplication()
        app.launchEnvironment = [
            "HYPO_UI_TESTING": "1",
            "HYPO_UI_TEST_FIXTURE": fixture,
            "HYPO_UI_TEST_NETWORK": network,
            "HYPO_UI_TEST_RESET": reset ? "1" : "0",
        ]
        return app
    }

    private func element(_ identifier: String, in app: XCUIApplication) -> XCUIElement {
        // SwiftUI can expose both a semantic wrapper and its interactive child with the same
        // identifier. Pin the query to one stable match so value predicates do not fail merely
        // because a newer simulator runtime retains both accessibility nodes.
        let element = app.descendants(matching: .any).matching(identifier: identifier).firstMatch
        XCTAssertTrue(element.waitForExistence(timeout: 10), "Missing accessibility identifier \(identifier)")
        return element
    }

    private func assertSyncValue(_ expected: String, in app: XCUIApplication) {
        let status = element("sync.status", in: app)
        let predicate = NSPredicate(format: "value == %@", expected)
        let expectation = XCTNSPredicateExpectation(predicate: predicate, object: status)
        XCTAssertEqual(
            XCTWaiter.wait(for: [expectation], timeout: 10),
            .completed,
            "Expected sync status \(expected), found \(String(describing: status.value))."
        )
    }

    private func assertLabel(
        _ expected: String,
        for identifier: String,
        in app: XCUIApplication
    ) {
        let value = element(identifier, in: app)
        let predicate = NSPredicate(format: "label == %@", expected)
        let expectation = XCTNSPredicateExpectation(predicate: predicate, object: value)
        XCTAssertEqual(XCTWaiter.wait(for: [expectation], timeout: 10), .completed)
    }
}
