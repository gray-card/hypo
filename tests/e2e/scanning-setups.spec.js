import { expect, test } from "@playwright/test";

const PDS_ORIGIN = "http://127.0.0.1:2584";
const REPO = "did:plc:alice";

async function listRecords(request, collection) {
  const response = await request.get(`${PDS_ORIGIN}/xrpc/com.atproto.repo.listRecords`, {
    params: { repo: REPO, collection, limit: "100" },
  });
  expect(response.ok()).toBe(true);
  return (await response.json()).records;
}

test.beforeEach(async ({ request }) => {
  const response = await request.post(`${PDS_ORIGIN}/__fixture__/reset`);
  expect(response.ok()).toBe(true);
});

test("start a digitization, resume after reload and finish the same session", async ({ page, request }) => {
  const create = async (collection, rkey, value) => {
    const response = await request.post(`${PDS_ORIGIN}/xrpc/com.atproto.repo.createRecord`, {
      data: {
        repo: REPO,
        collection,
        rkey,
        record: { $type: collection, createdAt: "2026-01-01T00:00:00Z", ...value },
      },
    });
    expect(response.ok()).toBe(true);
    return (await response.json()).uri;
  };
  const stock = await create("app.graycard.catalog.filmStock", "stock", { brand: "Kodak", name: "Tri-X 400" });
  for (const label of ["Winter", "Summer"]) {
    const roll = await create("app.graycard.instance.filmRoll", label, { label, stock, status: "developed" });
    await create("app.graycard.instance.exposure", label, { roll, frameNumber: 7 });
  }
  await page.route("https://public.api.bsky.app/**", (route) =>
    route.fulfill({ json: { did: REPO, handle: "alice.test" } }),
  );
  await page.goto("/");
  await page.getByRole("combobox").fill("alice.test");
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page.getByRole("heading", { name: "Library" })).toBeVisible();
  await page.locator('nav[aria-label="Primary"]:visible [data-section="sessions"]').click();
  await expect(page.getByRole("button", { name: /Link frames/ })).toHaveCount(0);
  await page.getByRole("button", { name: "Digitize", exact: true }).click();
  const start = page.getByRole("dialog", { name: "Start digitization" });
  await start.getByLabel("Method").selectOption("file-import");
  await start.getByRole("checkbox", { name: /Winter/ }).check();
  await start.getByText("Process details", { exact: true }).click();
  await start.getByRole("textbox", { name: "Software" }).fill("Fixture importer");
  await expect(start.getByLabel("Finished")).toHaveCount(0);
  for (const width of [1280, 390]) {
    await page.setViewportSize({ width, height: 844 });
    const input = await start.getByRole("textbox", { name: "Software" }).boundingBox();
    expect(input.width).toBeGreaterThan(225);
    expect(await start.evaluate((node) => node.scrollWidth <= node.clientWidth + 1)).toBe(true);
  }
  await start.getByRole("button", { name: "Start digitization" }).click();
  await expect(page.getByText("Digitization in progress")).toBeVisible();
  await expect(page.getByRole("button", { name: /Link frames/ })).toHaveCount(0);
  const collection = "app.graycard.process.digitizeSession";
  const [active] = await listRecords(request, collection);
  expect(active.value.startedAt).toBeTruthy();
  expect(active.value.finishedAt).toBeUndefined();
  await page.reload();
  await page.getByRole("button", { name: "Finish digitization" }).click();
  const finish = page.getByRole("dialog", { name: "Finish digitization" });
  await expect(finish.getByRole("textbox", { name: "Software" })).toHaveValue("Fixture importer");
  await finish.getByRole("button", { name: "Finish digitization" }).click();
  await expect(finish).toBeHidden();
  await expect(page.getByText("Digitization in progress")).toHaveCount(0);
  await page.getByRole("button", { name: "Link frames", exact: true }).click();
  const linker = page.getByRole("dialog", { name: "Link frames to photos" });
  await expect(linker).toContainText("Winter");
  await expect(linker).not.toContainText("Summer");
  await expect(linker).toContainText("Frame 7");
  const saved = await listRecords(request, collection);
  expect(saved).toHaveLength(1);
  expect(saved[0].uri).toBe(active.uri);
  expect(saved[0].value).toMatchObject({
    method: "file-import",
    startedAt: active.value.startedAt,
    finishedAt: expect.any(String),
  });
});

test("a saved camera-scanning assembly is linked to owned gear and snapshotted in its session", async ({
  page,
  request,
}) => {
  await page.route("https://public.api.bsky.app/**", (route) =>
    route.fulfill({ contentType: "application/json", body: JSON.stringify({ did: REPO, handle: "alice.test" }) }),
  );
  await page.goto("/");
  await page.getByRole("combobox").fill("alice.test");
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page.getByRole("heading", { name: "Library" })).toBeVisible();
  await page.getByRole("button", { name: "Sessions", exact: true }).click();
  await page.getByRole("button", { name: /Digitization/ }).click();
  await page.getByRole("button", { name: "New setup" }).click();

  const camera = (await listRecords(request, "app.graycard.instance.camera"))[0];
  expect(camera).toBeTruthy();
  const setupDialog = page.getByRole("dialog", { name: "New scanning setup" });
  await setupDialog.getByLabel("Setup name *").fill("120 copy stand");
  await setupDialog.getByRole("button", { name: "Add component" }).click();
  await setupDialog.getByLabel("Role").nth(0).fill("capture-camera");
  await setupDialog.getByLabel("Owned equipment").nth(0).selectOption(camera.uri);
  await setupDialog.getByRole("button", { name: "Add component" }).click();
  await setupDialog.getByLabel("Role").nth(1).fill("film-carrier");
  await setupDialog.getByLabel("Name or borrowed item").nth(1).fill("Borrowed 120 carrier");
  await setupDialog.getByRole("button", { name: "Add connection" }).click();
  await setupDialog.getByLabel("From").selectOption({ index: 0 });
  await setupDialog.getByLabel("To").selectOption({ index: 1 });
  await setupDialog.getByLabel("Relation").fill("mounted-over");
  await setupDialog.getByRole("button", { name: "Create setup" }).click();
  await expect(setupDialog).toBeHidden();

  const setup = (await listRecords(request, "app.graycard.instance.scanSetup"))[0];
  expect(setup?.value.components).toHaveLength(2);
  expect(setup.value.components[0].ref).toBe(camera.uri);
  expect(setup.value.connections).toHaveLength(1);

  await page.getByText("Log past work").click();
  await page.getByRole("button", { name: "Log digitization" }).click();
  const sessionDialog = page.getByRole("dialog", { name: "Log digitization session" });
  await sessionDialog.getByText("Process details", { exact: true }).click();
  await sessionDialog.getByLabel("Reusable scanning setup").selectOption(setup.uri);
  await sessionDialog.getByRole("button", { name: "Log digitization" }).click();
  await expect(sessionDialog).toBeHidden();

  const session = (await listRecords(request, "app.graycard.process.digitizeSession"))[0];
  expect(session.value.scanSetup).toBe(setup.uri);
  expect(session.value.camera).toBe(camera.uri);
  expect(session.value.setupSnapshot.components).toHaveLength(2);
  expect(session.value.setupSnapshot.connections).toHaveLength(1);
});
