import { expect, test } from "@playwright/test";

const PDS_ORIGIN = "http://127.0.0.1:2584";
const REPO = "did:plc:alice";

async function resetFixture(request) {
  const response = await request.post(`${PDS_ORIGIN}/__fixture__/reset`);
  expect(response.ok()).toBe(true);
}

async function createRecord(request, collection, rkey, record) {
  const response = await request.post(`${PDS_ORIGIN}/xrpc/com.atproto.repo.createRecord`, {
    data: { repo: REPO, collection, rkey, record },
  });
  expect(response.ok()).toBe(true);
  return (await response.json()).uri;
}

async function listRecords(request, collection) {
  const response = await request.get(`${PDS_ORIGIN}/xrpc/com.atproto.repo.listRecords`, {
    params: { repo: REPO, collection },
  });
  expect(response.ok()).toBe(true);
  return (await response.json()).records;
}

async function login(page) {
  await page.route("https://public.api.bsky.app/**", (route) =>
    route.fulfill({
      contentType: "application/json",
      body: JSON.stringify({ did: REPO, handle: "alice.test" }),
    }),
  );
  await page.goto("/");
  await page.getByRole("combobox").fill("alice.test");
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page.getByRole("heading", { name: "Library" })).toBeVisible();
}

test.beforeEach(async ({ request }) => {
  await resetFixture(request);
});

test("Rolls stays accessible from Library without a primary shortcut until a roll exists", async ({
  page,
  request,
}) => {
  await login(page);
  const primary = page.locator('nav[aria-label="Primary"]:visible');
  const shortcut = primary.locator('[data-section="rolls"]');
  await expect(page.getByRole("heading", { name: "Library at a glance" })).toBeVisible();
  await expect(shortcut).toBeHidden();
  const menu = page.locator(".library-navigation-mobile summary");
  if (await menu.isVisible()) await menu.click();
  await page.locator("#library-body").getByRole("button", { name: "Rolls", exact: true }).click();
  await expect(page).toHaveURL(/\/rolls$/);
  await expect(page.getByRole("button", { name: "New roll" })).toBeVisible();
  await expect(primary.locator('[aria-current="page"]')).toHaveText("Library");
  await page.goBack();
  await expect(page.getByRole("heading", { name: "Library at a glance" })).toBeVisible();

  const collection = "app.graycard.instance.filmRoll";
  await createRecord(request, collection, "archived", {
    $type: collection,
    stock: `at://${REPO}/app.graycard.catalog.filmStock/stock`,
    status: "archived",
    createdAt: "2026-01-08T00:00:00.000Z",
  });
  await page.locator("#library-reload").click();
  await expect(shortcut).toBeVisible();
  // Hold a snapshot from before the deletion until after the manual refresh.
  const captured = Promise.withResolvers();
  const release = Promise.withResolvers();
  await page.route(
    (url) =>
      url.pathname.endsWith("/com.atproto.repo.listRecords") && url.searchParams.get("collection") === collection,
    async (route) => {
      const response = await route.fetch();
      captured.resolve();
      await release.promise;
      await route.fulfill({ response });
    },
    { times: 1 },
  );
  await shortcut.click();
  await expect(shortcut).toHaveAttribute("aria-current", "page");
  await primary.locator('[data-section="setup"]').click();
  await expect(page.getByRole("heading", { name: "Library at a glance" })).toBeVisible();
  try {
    await page.locator("#library-reload").click();
    await captured.promise;
    await resetFixture(request);
    await page.locator("#library-reload").click();
  } finally {
    release.resolve();
  }
  await expect(shortcut).toBeHidden();
});

test("a rejected reserve load keeps the roll, quantity, and workflow consistent through retry", async ({
  page,
  request,
}) => {
  const createdAt = "2026-01-08T00:00:00.000Z";
  const stock = await createRecord(request, "app.graycard.catalog.filmStock", "tri-x", {
    $type: "app.graycard.catalog.filmStock",
    brand: "Kodak",
    name: "Tri-X 400",
    iso: 400,
    createdAt,
  });
  const reserveCollection = "app.graycard.instance.filmStockpile";
  const reserve = await createRecord(request, reserveCollection, "tri-x-reserve", {
    $type: reserveCollection,
    stock,
    quantity: 10,
    format: "135",
    emulsionBatch: "2241",
    createdAt,
  });
  const template = await createRecord(request, "app.graycard.workflow.template", "black-and-white", {
    $type: "app.graycard.workflow.template",
    name: "Black and white",
    medium: "film",
    steps: [
      { id: "capture", kind: "capture" },
      { id: "develop", kind: "develop" },
    ],
    createdAt,
  });
  const rollCollection = "app.graycard.instance.filmRoll";
  const runCollection = "app.graycard.workflow.run";
  const stageCollection = "app.graycard.workflow.stage";
  await login(page);
  await page.goto("/library/film");

  const row = page.locator("#library-body .gear-row").filter({ hasText: "batch 2241" });
  await expect(row.locator(".qty-badge")).toHaveText("×10");
  const shortcut = page.locator('nav[aria-label="Primary"]:visible [data-section="rolls"]');
  await expect(shortcut).toBeHidden();
  // Reject the roll transaction only after startup migrations have finished.
  await page.route(
    "**/xrpc/com.atproto.repo.applyWrites",
    async (route) => {
      const input = route.request().postDataJSON();
      input.writes.push({
        $type: "com.atproto.repo.applyWrites#delete",
        collection: stageCollection,
        rkey: "missing-stage",
      });
      const response = await route.fetch({ postData: JSON.stringify(input) });
      await route.fulfill({ response });
    },
    { times: 1 },
  );
  await row.getByRole("button", { name: "Load", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: /Load .*Tri-X 400/ });
  const camera = `at://${REPO}/app.graycard.instance.camera/camera-a`;
  await dialog.getByRole("combobox", { name: "Into camera", exact: true }).selectOption(camera);
  await dialog.getByRole("combobox", { name: "Start a workflow", exact: true }).selectOption(template);
  await dialog.getByRole("button", { name: "Save", exact: true }).click();
  await expect(dialog.getByText(/Could not save the roll, reserve, and selected workflow/)).toBeVisible();
  await expect(shortcut).toBeHidden();
  await expect(dialog.getByRole("combobox", { name: "Start a workflow", exact: true })).toHaveValue(template);
  await expect(row.locator(".qty-badge")).toHaveText("×10");
  expect((await listRecords(request, reserveCollection)).find((entry) => entry.uri === reserve).value.quantity).toBe(
    10,
  );
  for (const collection of [rollCollection, runCollection, stageCollection]) {
    expect(await listRecords(request, collection)).toEqual([]);
  }

  await dialog.getByRole("button", { name: "Save", exact: true }).click();
  await expect(dialog).toBeHidden();
  await expect(row.locator(".qty-badge")).toHaveText("×9");
  await expect(shortcut).toBeVisible();
  const rolls = await listRecords(request, rollCollection);
  expect(rolls).toHaveLength(1);
  expect(rolls[0].value).toMatchObject({ stockpile: reserve, camera, status: "loaded" });
  const runs = await listRecords(request, runCollection);
  expect(runs).toHaveLength(1);
  expect(runs[0].value).toMatchObject({ template, subjects: [{ ref: rolls[0].uri }] });
  expect(await listRecords(request, stageCollection)).toHaveLength(2);
});

test("session routes stay first-class across list, detail, history, and mobile navigation", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await login(page);

  await page.getByRole("button", { name: "Sessions", exact: true }).click();
  await expect(page).toHaveURL(/\/sessions$/);
  await expect(page.getByRole("heading", { name: "Sessions", exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: "More", exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: /Capture .*Fixture photo walk/ })).toBeVisible();
  expect(await page.evaluate(() => document.body.scrollWidth <= document.body.clientWidth)).toBe(true);

  await page.getByRole("button", { name: "View", exact: true }).click();
  await expect(page).toHaveURL(/\/session\/capture\/shoot-a$/);
  await expect(page.getByRole("heading", { name: "Capture session" })).toBeVisible();
  const timing = page.getByRole("heading", { name: "Timing" }).locator("..", { hasText: "Finished" });
  await expect(timing).toContainText("FinishedNot recorded");

  await page.getByRole("button", { name: "← All sessions", exact: true }).click();
  await expect(page).toHaveURL(/\/sessions$/);
  await expect(page.getByRole("heading", { name: "Sessions", exact: true })).toBeVisible();
});

test("gear deep links preserve Library context across close, Back, Forward, and record changes", async ({ page }) => {
  await login(page);
  await page.goto("/gear/camera/camera-a");

  let dialog = page.getByRole("dialog", { name: "Edit camera" });
  await expect(dialog.getByLabel(/Nickname/)).toHaveValue("black body");
  await expect(page.locator("#library-body")).toHaveAttribute("data-tab", "cameras");

  await dialog.getByRole("button", { name: "Cancel", exact: true }).click();
  await expect(page).toHaveURL(/\/library\/cameras$/);
  await expect(dialog).toBeHidden();
  const blackBody = page.locator("#library-body .gear-row").filter({ hasText: "black body" });
  await blackBody.getByRole("button", { name: "Edit", exact: true }).click();
  await expect(page).toHaveURL(/\/gear\/camera\/camera-a$/);

  await page.goBack();
  await expect(page).toHaveURL(/\/library\/cameras$/);
  await expect(dialog).toBeHidden();
  await page.goForward();
  await expect(dialog.getByLabel(/Nickname/)).toHaveValue("black body");

  await page.evaluate(() => {
    history.pushState({ libraryRecordModal: true }, "", "/gear/camera/camera-b");
    dispatchEvent(new PopStateEvent("popstate", { state: history.state }));
  });
  dialog = page.getByRole("dialog", { name: "Edit camera" });
  await expect(dialog.getByLabel(/Nickname/)).toHaveValue("silver body");
  await page.goBack();
  await expect(dialog.getByLabel(/Nickname/)).toHaveValue("black body");
});

test("roll deep links target the requested roll and replay through browser history", async ({ page, request }) => {
  const stock = await createRecord(request, "app.graycard.catalog.filmStock", "stock-a", {
    $type: "app.graycard.catalog.filmStock",
    brand: "Fixture",
    name: "Route 400",
    iso: 400,
    format: "135",
    createdAt: "2026-01-08T00:00:00.000Z",
  });
  await createRecord(request, "app.graycard.instance.filmRoll", "roll-a", {
    $type: "app.graycard.instance.filmRoll",
    stock,
    label: "Deep-link roll",
    status: "loaded",
    createdAt: "2026-01-09T00:00:00.000Z",
  });
  await login(page);
  await page.goto("/roll/roll-a");

  const dialog = page.getByRole("dialog", { name: /Roll · Fixture Route 400/ });
  await expect(dialog).toBeVisible();
  await expect(page.locator("#rolls-body")).toContainText("Deep-link roll");
  await dialog.getByRole("button", { name: "Cancel", exact: true }).click();
  await expect(page).toHaveURL(/\/rolls$/);

  const rollRow = page.locator("#rolls-body .roll-ledger-row").filter({ hasText: "Deep-link roll" });
  await rollRow.getByRole("button", { name: "Manage", exact: true }).click();
  await expect(page).toHaveURL(/\/roll\/roll-a$/);
  await page.goBack();
  await expect(dialog).toBeHidden();
  await expect(page).toHaveURL(/\/rolls$/);
  await page.goForward();
  await expect(dialog).toBeVisible();
});

test("editing a film roll uploads its photo through the production record services", async ({ page, request }) => {
  const stock = await createRecord(request, "app.graycard.catalog.filmStock", "stock-photo", {
    $type: "app.graycard.catalog.filmStock",
    brand: "Fixture",
    name: "Photo 400",
    iso: 400,
    format: "135",
    createdAt: "2026-01-08T00:00:00.000Z",
  });
  await createRecord(request, "app.graycard.instance.filmRoll", "roll-photo", {
    $type: "app.graycard.instance.filmRoll",
    stock,
    label: "Photo upload roll",
    status: "loaded",
    createdAt: "2026-01-09T00:00:00.000Z",
  });

  await login(page);
  await page.goto("/roll/roll-photo");

  const dialog = page.getByRole("dialog", { name: /Roll · Fixture Photo 400/ });
  await dialog.getByLabel("Photo (optional)").setInputFiles({
    name: "roll.jpg",
    mimeType: "image/jpeg",
    buffer: Buffer.from([0xff, 0xd8, 0xff, 0xd9]),
  });
  await dialog.getByRole("button", { name: "Save", exact: true }).click();
  await expect(dialog).toBeHidden();

  await expect
    .poll(async () => {
      const records = await listRecords(request, "app.graycard.instance.filmRoll");
      return records.find((record) => record.uri.endsWith("/roll-photo"))?.value.image;
    })
    .toEqual(
      expect.objectContaining({
        $type: "blob",
        mimeType: "image/jpeg",
        size: 4,
        ref: expect.objectContaining({ $link: expect.stringMatching(/^baf/) }),
      }),
    );
});

test("rolls show processing history and open preselected completed-session forms", async ({ page, request }) => {
  const stock = await createRecord(request, "app.graycard.catalog.filmStock", "stock-processing", {
    $type: "app.graycard.catalog.filmStock",
    brand: "Fixture",
    name: "Process 400",
    iso: 400,
    format: "135",
    createdAt: "2026-01-08T00:00:00.000Z",
  });
  const chemistryType = await createRecord(request, "app.graycard.catalog.chemistryType", "chemistry-type", {
    $type: "app.graycard.catalog.chemistryType",
    name: "Fixture Developer",
    roles: ["film-developer"],
    createdAt: "2026-01-08T00:00:00.000Z",
  });
  const chemistry = await createRecord(request, "app.graycard.instance.chemistry", "chemistry-working", {
    $type: "app.graycard.instance.chemistry",
    type: chemistryType,
    nickname: "Fixture Developer 1+1",
    createdAt: "2026-01-09T00:00:00.000Z",
  });
  const scannerType = await createRecord(request, "app.graycard.catalog.scannerType", "scanner-type", {
    $type: "app.graycard.catalog.scannerType",
    make: "Fixture",
    model: "Scan 9000",
    scannerKind: "dedicated-film-scanner",
    createdAt: "2026-01-08T00:00:00.000Z",
  });
  const scanner = await createRecord(request, "app.graycard.instance.scanner", "scanner-owned", {
    $type: "app.graycard.instance.scanner",
    type: scannerType,
    nickname: "My Scan 9000",
    createdAt: "2026-01-09T00:00:00.000Z",
  });
  const roll = await createRecord(request, "app.graycard.instance.filmRoll", "roll-processing", {
    $type: "app.graycard.instance.filmRoll",
    stock,
    label: "Processed fixture roll",
    status: "scanned",
    developedAt: "2026-01-10T10:00:00.000Z",
    scannedAt: "2026-01-11T10:00:00.000Z",
    createdAt: "2026-01-09T00:00:00.000Z",
  });
  await createRecord(request, "app.graycard.process.developSession", "development-processing", {
    $type: "app.graycard.process.developSession",
    process: "bw",
    filmRolls: [roll],
    steps: [
      {
        name: "Developer",
        kind: "chemical-bath",
        roles: ["film-developer"],
        chemistries: [chemistry],
        actualTimeSeconds: 570,
        agitationMethod: "inversion",
        agitationScheme: { initialSec: 30, everySec: 60, forSec: 10, inversions: 4 },
      },
    ],
    startedAt: "2026-01-10T09:50:30.000Z",
    finishedAt: "2026-01-10T10:00:00.000Z",
    createdAt: "2026-01-10T10:00:00.000Z",
  });
  await createRecord(request, "app.graycard.process.digitizeSession", "scan-processing", {
    $type: "app.graycard.process.digitizeSession",
    method: "dedicated-film-scanner",
    scanner,
    filmRolls: [roll],
    resolution: { unit: "dpi", value: 4000, scale: 1 },
    startedAt: "2026-01-11T10:00:00.000Z",
    finishedAt: "2026-01-11T10:00:00.000Z",
    createdAt: "2026-01-11T10:00:00.000Z",
  });

  await login(page);
  await page.goto("/roll/roll-processing");

  const rollDialog = page.getByRole("dialog", { name: /Roll · Fixture Process 400/ });
  await expect(rollDialog.getByRole("heading", { name: "Processing history" })).toBeVisible();
  await expect(rollDialog).toContainText("Fixture Developer 1+1 · 9:30");
  await expect(rollDialog).toContainText("every 60s for 10s · 4 inversions");
  await expect(rollDialog).toContainText("My Scan 9000 · Dedicated film scanner · 4000 dpi");

  await rollDialog.getByTitle("Edit development session").click();
  const editDevelopmentDialog = page.getByRole("dialog", { name: "Edit development" });
  await expect(editDevelopmentDialog.getByRole("checkbox", { name: /Processed fixture roll/ })).toBeChecked();
  await expect(editDevelopmentDialog.getByLabel("Actual minutes").first()).toHaveValue("9");
  await editDevelopmentDialog.getByLabel("Actual minutes").first().fill("10");
  await editDevelopmentDialog.getByRole("button", { name: "Save changes" }).click();
  await expect(editDevelopmentDialog).toBeHidden();
  await expect
    .poll(async () => {
      const records = await listRecords(request, "app.graycard.process.developSession");
      return records.find((record) => record.uri.endsWith("/development-processing"))?.value.steps?.[0]
        ?.actualTimeSeconds;
    })
    .toBe(630);

  await rollDialog.getByRole("button", { name: "Log development" }).click();
  const developmentDialog = page.getByRole("dialog", { name: "Log completed development" });
  await expect(developmentDialog.getByText(/same session record as the timer/)).toBeVisible();
  await expect(developmentDialog.getByRole("checkbox", { name: /Processed fixture roll/ })).toBeChecked();
  await expect(developmentDialog.getByLabel("Actual minutes").first()).toBeVisible();
  await developmentDialog.getByText("Dates, targets, agitation, and bath details").click();
  await expect(developmentDialog.getByText("Inversions per cycle")).toBeVisible();
  const developmentEditor = developmentDialog.locator(".development-stage-editor");
  const overflowingDevelopmentControls = await developmentEditor.evaluate((node) => {
    const editorRight = node.getBoundingClientRect().right;
    return [...node.querySelectorAll("*")]
      .filter((child) => child.getBoundingClientRect().right > editorRight + 1)
      .map((child) => ({
        tag: child.tagName,
        className: child.className,
        right: Math.ceil(child.getBoundingClientRect().right),
        editorRight: Math.ceil(editorRight),
      }));
  });
  expect(overflowingDevelopmentControls).toEqual([]);
  await developmentDialog.getByRole("button", { name: "Cancel", exact: true }).click();

  await rollDialog.getByRole("button", { name: "Log scan" }).click();
  const scanDialog = page.getByRole("dialog", { name: "Log digitization session" });
  await expect(scanDialog.getByRole("checkbox", { name: /Processed fixture roll/ })).toBeChecked();
  await expect(scanDialog.getByText(/Choose any rolls that were digitized together/)).toBeVisible();
  expect(await scanDialog.evaluate((node) => node.scrollWidth <= node.clientWidth)).toBe(true);
  await scanDialog.getByRole("button", { name: "Cancel", exact: true }).click();
});

test("batch .frames import links rolls, proposes shoots, and keeps coordinates private by default", async ({
  page,
  request,
}) => {
  const stock = await createRecord(request, "app.graycard.catalog.filmStock", "stock-frames", {
    $type: "app.graycard.catalog.filmStock",
    brand: "Fixture",
    name: "Import 100",
    iso: 100,
    format: "135",
    createdAt: "2026-08-16T00:00:00.000Z",
  });
  const firstRoll = await createRecord(request, "app.graycard.instance.filmRoll", "roll-frames-a", {
    $type: "app.graycard.instance.filmRoll",
    stock,
    label: "Roll A",
    status: "exposed",
    createdAt: "2026-08-16T00:00:00.000Z",
  });
  const secondRoll = await createRecord(request, "app.graycard.instance.filmRoll", "roll-frames-b", {
    $type: "app.graycard.instance.filmRoll",
    stock,
    label: "Roll B",
    status: "exposed",
    createdAt: "2026-08-16T00:00:00.000Z",
  });
  const archive = (name, prefix, hour) => ({
    name,
    iso: 100,
    frames: [
      {
        id: `${prefix}-1`,
        number: 1,
        createdAt: `2026-08-16T${hour}:00:00.000Z`,
        latitude: 43.15,
        longitude: -77.61,
        aperture: 5.6,
        shutterSpeed: 0.008,
      },
      {
        id: `${prefix}-2`,
        number: 2,
        createdAt: `2026-08-16T${hour}:02:00.000Z`,
        latitude: 43.151,
        longitude: -77.611,
        aperture: 8,
        shutterSpeed: 0.004,
      },
    ],
  });

  await login(page);
  await page.goto("/rolls");
  const chooseFiles = page.waitForEvent("filechooser");
  await page.getByRole("button", { name: "Import .frames" }).click();
  await (
    await chooseFiles
  ).setFiles([
    {
      name: "Roll-A.frames",
      mimeType: "application/json",
      buffer: Buffer.from(JSON.stringify(archive("Roll A", "a", "10"))),
    },
    {
      name: "Roll-B.frames",
      mimeType: "application/json",
      buffer: Buffer.from(JSON.stringify(archive("Roll B", "b", "14"))),
    },
  ]);

  const dialog = page.getByRole("dialog", { name: "Import 2 .frames files" });
  await expect(dialog.getByLabel("Roll for Roll A")).toHaveValue(firstRoll);
  await expect(dialog.getByLabel("Roll for Roll B")).toHaveValue(secondRoll);
  await expect(dialog.getByText("Use location to refine shoot boundaries").first()).toBeVisible();
  await expect(dialog.getByRole("checkbox", { name: /Publish frame locations/ })).not.toBeChecked();
  await dialog.getByRole("button", { name: "Import 4 frames" }).click();
  await expect(dialog).toBeHidden();

  await expect
    .poll(
      async () =>
        (await listRecords(request, "app.graycard.instance.exposure")).filter((record) =>
          record.value.sourceIdentifier?.startsWith("frames:"),
        ).length,
    )
    .toBe(4);
  const exposures = (await listRecords(request, "app.graycard.instance.exposure")).filter((record) =>
    record.value.sourceIdentifier?.startsWith("frames:"),
  );
  expect(exposures.map((record) => record.value.roll).sort()).toEqual([firstRoll, firstRoll, secondRoll, secondRoll]);
  expect(exposures.every((record) => record.value.location === undefined)).toBe(true);
  expect(await listRecords(request, "app.graycard.session.capture")).toEqual(
    expect.arrayContaining([
      expect.objectContaining({ value: expect.objectContaining({ label: "Roll A", rolls: [firstRoll] }) }),
      expect.objectContaining({ value: expect.objectContaining({ label: "Roll B", rolls: [secondRoll] }) }),
    ]),
  );

  const chooseDuplicate = page.waitForEvent("filechooser");
  await page.getByRole("button", { name: "Import .frames" }).click();
  await (
    await chooseDuplicate
  ).setFiles({
    name: "Roll-A.frames",
    mimeType: "application/json",
    buffer: Buffer.from(JSON.stringify(archive("Roll A", "a", "10"))),
  });
  const duplicateDialog = page.getByRole("dialog", { name: "Import Roll A" });
  await expect(duplicateDialog).toContainText("2 frames already imported will be skipped");
  await duplicateDialog.getByRole("button", { name: "Import 0 frames" }).click();
  await expect(duplicateDialog).toBeHidden();
  await expect
    .poll(
      async () =>
        (await listRecords(request, "app.graycard.session.capture")).filter((record) => record.value.label === "Roll A")
          .length,
    )
    .toBe(1);
});

test("links one Bluesky image and reviews its metadata without uploading to Grain", async ({ page, request }) => {
  await login(page);
  const source = `at://${REPO}/app.bsky.feed.post/linked-photo`;
  const revision = "bafyreiazi3lcpaynnoyx62y6xgt7ky5bgcnhfzz2soay3mkcpdjy6ffexm";
  const cid = "bafyreierd2eq5owemvib74jdkeaddukq6du3lmjlxurvdmrmesr2xsoyhu";
  const blob = ($link) => ({ $type: "blob", ref: { $link }, mimeType: "image/jpeg", size: 42 });
  const post = {
    uri: source,
    cid: revision,
    author: { did: REPO },
    record: {
      text: "Developer: D-76\nLatitude: 51.501",
      embed: {
        $type: "app.bsky.embed.images",
        images: [
          { alt: "First negative", image: blob(revision) },
          { alt: "Second negative", image: blob(cid) },
        ],
      },
    },
    embed: {
      images: [{ thumb: "https://cdn.bsky.app/test/first.svg" }, { thumb: "https://cdn.bsky.app/test/second.svg" }],
    },
  };
  let posts = [post];
  await page.route("https://public.api.bsky.app/**", (route) => {
    const path = new URL(route.request().url()).pathname;
    return route.fulfill({
      json: path.endsWith("getAuthorFeed")
        ? { feed: posts.map((post) => ({ post })) }
        : path.endsWith("getPosts")
          ? { posts }
          : { did: REPO, handle: "alice.test" },
    });
  });
  await page.route("https://cdn.bsky.app/test/**", (route) =>
    route.fulfill({
      contentType: "image/svg+xml",
      body: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10"><rect width="10" height="10"/></svg>',
    }),
  );
  await page.route(`https://plc.directory/${REPO}`, (route) =>
    route.fulfill({
      json: { service: [{ id: "#atproto_pds", serviceEndpoint: PDS_ORIGIN }] },
    }),
  );
  await page.getByRole("button", { name: "Sessions", exact: true }).click();
  await page.getByRole("button", { name: "View", exact: true }).click();
  await page.getByRole("button", { name: "Linked photos", exact: true }).click();
  const picker = page.getByRole("dialog", { name: "Linked photos", exact: true });
  await picker.getByRole("button", { name: "Browse my Bluesky posts" }).click();
  await expect(picker.getByRole("img", { name: "Second negative" })).toBeVisible();
  await picker.getByRole("textbox").fill("https://bsky.app/profile/alice.test/post/linked-photo");
  await Promise.all([
    page.waitForResponse((response) => response.url().includes("app.bsky.feed.getPosts")),
    picker.getByRole("button", { name: "Find photos" }).click(),
  ]);
  const second = picker.getByRole("checkbox", { name: "Second negative" });
  await second.focus();
  await second.press("Space");
  await expect(second).toBeChecked();
  await page.screenshot({ path: test.info().outputPath("linked-photos.png") });
  await expect(picker.getByText(REPO, { exact: true })).toHaveCount(2);
  expect(await picker.evaluate((node) => node.scrollWidth <= node.clientWidth + 1)).toBe(true);
  await picker.getByRole("button", { name: "Link selected photos" }).click();
  await expect(picker).toBeHidden();
  const records = await listRecords(request, "app.graycard.photo.link");
  expect(records).toHaveLength(1);
  expect(records[0].value).toMatchObject({
    subject: `at://${REPO}/app.graycard.session.capture/shoot-a`,
    target: { source, selector: "/embed/images/1/image", blobCid: cid },
  });
  expect(await listRecords(request, "social.grain.photo")).toHaveLength(0);

  await page.getByRole("button", { name: "Linked photos", exact: true }).click();
  await picker.getByRole("button", { name: "Show image" }).click();
  await expect(picker.getByRole("img", { name: "Second negative" })).toBeVisible();
  await picker.getByRole("button", { name: "Review metadata" }).click();
  const review = page.getByRole("dialog", { name: "Review photo metadata" });
  await review.getByRole("button", { name: "Use D-76" }).click();
  await review.getByRole("button", { name: "Save", exact: true }).click();
  await expect(review).toBeHidden();
  const reviewed = await listRecords(request, "app.graycard.photo.link");
  expect(reviewed[0].value.metadata).toEqual({ developer: "D-76" });
  expect(reviewed[0].value.fieldProvenance[0]).toMatchObject({
    field: "/metadata/developer",
    provenance: { source: "reconciled", method: "caption (Entire post)", evidence: [{ record: source }] },
  });
  expect(JSON.stringify(reviewed)).not.toContain("51.501");

  await picker.getByRole("button", { name: "Browse my Bluesky posts" }).click();
  await expect(picker.getByRole("checkbox", { name: "Second negative" })).toBeDisabled();
  post.record.text = "Developer: XTOL";
  await picker.getByRole("button", { name: "Review metadata" }).click();
  await expect(review.getByText(/The source evidence changed/)).toBeVisible();
  await expect(review.getByRole("textbox", { name: "Developer" })).toHaveValue("D-76");
  await review.getByRole("textbox", { name: "Developer" }).fill("HC-110");
  await review.getByRole("button", { name: "Save", exact: true }).click();
  await expect(review).toBeHidden();
  const corrected = await listRecords(request, "app.graycard.photo.link");
  expect(corrected[0].value.metadata.developer).toBe("HC-110");
  expect(corrected[0].value.fieldProvenance.map(({ provenance }) => provenance.source)).toEqual([
    "reconciled",
    "manual",
  ]);

  await picker.getByRole("button", { name: "Review metadata" }).click();
  await expect(review.getByRole("textbox", { name: "Developer" })).toHaveValue("HC-110");
  await expect(review.getByText(/Conflicting values/)).toBeVisible();
  await page.screenshot({ path: test.info().outputPath("metadata-review.png") });
  await review.getByRole("button", { name: "Cancel" }).click();
  posts = [];
  await picker.getByRole("button", { name: "Show image" }).click();
  await expect(picker.getByText("This image is unavailable at its source.")).toBeVisible();
  await picker.getByRole("button", { name: "Relink", exact: true }).click();
  const relink = page.getByRole("dialog", { name: "Relink photo", exact: true });
  posts = [{ ...post, uri: source + "-replacement" }];
  await relink.getByRole("textbox").fill(source + "-replacement");
  await relink.getByRole("textbox").press("Enter");
  await relink.getByRole("radio", { name: "First negative" }).check();
  await relink.getByRole("button", { name: "Confirm replacement" }).click();
  await expect(relink).toBeHidden();
  const replaced = await listRecords(request, "app.graycard.photo.link");
  expect(replaced).toHaveLength(1);
  expect(replaced[0].value).toMatchObject({
    target: { source: source + "-replacement", selector: "/embed/images/0/image" },
    metadata: { developer: "HC-110" },
    fieldProvenance: corrected[0].value.fieldProvenance,
  });
  await picker.getByRole("button", { name: "Close", exact: true }).click();
  await page.getByRole("button", { name: "← All sessions", exact: true }).click();
  await page.getByRole("searchbox", { name: "Search sessions" }).fill("HC-110");
  await expect(page.getByRole("button", { name: /Capture .*Fixture photo walk/ })).toBeVisible();
  await page.getByRole("button", { name: "View", exact: true }).click();
  await page.getByRole("button", { name: "Linked photos", exact: true }).click();
  await picker.getByRole("button", { name: "Remove link" }).click();
  await page
    .getByRole("alertdialog", { name: "Remove this photo link?" })
    .getByRole("button", { name: "Remove link" })
    .click();
  await expect(picker.getByRole("link", { name: "Open source" })).toHaveCount(0);
  expect(await listRecords(request, "app.graycard.photo.link")).toHaveLength(0);
});

test("reviews Zeens metadata, preserves Grain records, and finds the linked shoot by camera", async ({
  page,
  request,
}) => {
  const blob = {
    $type: "blob",
    ref: { $link: "bafyreierd2eq5owemvib74jdkeaddukq6du3lmjlxurvdmrmesr2xsoyhu" },
    mimeType: "image/jpeg",
    size: 42,
  };
  const createdAt = "2026-09-20T14:00:00.000Z";
  const grain = { $type: "social.grain.photo", photo: blob, alt: "Previous photo", createdAt };
  const grainUri = await createRecord(request, grain.$type, "previous", grain);
  const capture = { $type: "app.graycard.photo.capture", photo: grainUri, createdAt };
  await createRecord(request, capture.$type, "original", capture);
  const original = await listRecords(request, capture.$type);
  const post = {
    $type: "app.zeens.post",
    createdAt,
    "app.zeens.v": 1,
    embed: { $type: "app.bsky.embed.images", images: [{ image: blob, alt: "Zeens print" }] },
  };
  const source = await createRecord(request, post.$type, "print", post);
  await createRecord(request, "app.zeens.postMeta", "print", {
    $type: "app.zeens.postMeta",
    post: source,
    createdAt,
    film: { camera: "Konica IIIA", stockName: "HP5" },
    exif: { model: "Copy stand" },
    locationLat: 515010000,
    location: "Private location",
  });
  await page.route("https://plc.directory/" + REPO, (route) =>
    route.fulfill({ json: { service: [{ id: "#atproto_pds", serviceEndpoint: PDS_ORIGIN }] } }),
  );
  await login(page);
  await page.getByRole("button", { name: "Sessions", exact: true }).click();
  await page.getByRole("button", { name: "View", exact: true }).first().click();
  await page.getByRole("button", { name: "Linked photos", exact: true }).click();
  const picker = page.getByRole("dialog", { name: "Linked photos", exact: true });
  await picker.getByRole("textbox").fill(source);
  await picker.getByRole("textbox").press("Enter");
  await picker.getByRole("checkbox", { name: "Zeens print" }).check();
  await picker.getByRole("button", { name: "Link selected photos" }).click();
  await expect(picker).toBeHidden();
  await page.getByRole("button", { name: "Linked photos", exact: true }).click();
  await picker.getByRole("button", { name: "Review metadata" }).click();
  const review = page.getByRole("dialog", { name: "Review photo metadata" });
  await expect(review.getByRole("textbox", { name: "Camera", exact: true })).toHaveValue("");
  await expect(review.getByText(/Entire post · Zeens film metadata/).first()).toBeVisible();
  await review.getByRole("button", { name: "Use Konica IIIA" }).click();
  await review.getByRole("button", { name: "Save", exact: true }).click();
  await expect(review).toBeHidden();
  const [link] = await listRecords(request, "app.graycard.photo.link");
  expect(link.value.metadata).toEqual({ camera: "Konica IIIA" });
  expect(JSON.stringify(link)).not.toMatch(/515010000|Private location|Copy stand|HP5/);
  expect(await listRecords(request, capture.$type)).toEqual(original);
  await picker.getByRole("button", { name: "Close", exact: true }).click();
  await page.getByRole("button", { name: "← All sessions", exact: true }).click();
  await page.getByRole("searchbox", { name: "Search sessions" }).fill("Konica IIIA");
  await expect(page.getByRole("button", { name: /Capture .*Fixture photo walk/ })).toBeVisible();
});
