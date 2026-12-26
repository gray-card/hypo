import { Buffer } from "node:buffer";
import { expect, test } from "@playwright/test";

const PDS = "http://127.0.0.1:2584";
const REPO = "did:plc:alice";
const GALLERY = `at://${REPO}/social.grain.gallery/disclosure`;
const PHOTO = "social.grain.photo";
const ITEM = "social.grain.gallery.item";
const png = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
  "base64",
);

async function record(request, collection, rkey) {
  const response = await request.get(`${PDS}/xrpc/com.atproto.repo.getRecord`, {
    params: { repo: REPO, collection, rkey },
  });
  expect(response.ok()).toBe(true);
  return (await response.json()).value;
}

test.beforeEach(async ({ page, request }) => {
  expect((await request.post(`${PDS}/__fixture__/reset`)).ok()).toBe(true);
  const upload = await request.post(`${PDS}/xrpc/com.atproto.repo.uploadBlob`, {
    data: png,
    headers: { "content-type": "image/png" },
  });
  const { blob } = await upload.json();
  const create = async (collection, rkey, value) => {
    const response = await request.post(`${PDS}/xrpc/com.atproto.repo.createRecord`, {
      data: {
        repo: REPO,
        collection,
        rkey,
        record: { $type: collection, createdAt: "2026-01-01T00:00:00.000Z", ...value },
      },
    });
    expect(response.ok()).toBe(true);
  };
  await create("social.grain.gallery", "disclosure", {
    title: "Contact sheet",
    description: "Gallery editing fixture",
  });
  for (const [index, alt] of ["First frame", "", "Third frame"].entries()) {
    await create(PHOTO, `photo-${index + 1}`, { photo: blob, alt, aspectRatio: { width: 1, height: 1 } });
    await create(ITEM, `item-${index + 1}`, {
      gallery: GALLERY,
      item: `at://${REPO}/${PHOTO}/photo-${index + 1}`,
      position: index,
    });
  }
  await create("social.grain.gallery", "solo", { title: "One frame", description: "Ilford FP4 Plus" });
  await create(ITEM, "solo-item", {
    gallery: `at://${REPO}/social.grain.gallery/solo`,
    item: `at://${REPO}/${PHOTO}/photo-1`,
    position: 0,
  });
  await page.route("https://public.api.bsky.app/**", (route) =>
    route.fulfill({ contentType: "application/json", body: JSON.stringify({ did: REPO, handle: "alice.test" }) }),
  );
  await page.goto("/");
  await page.getByRole("combobox").fill("alice.test");
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page.getByRole("heading", { name: "Library" })).toBeVisible();
  await page.locator('nav[aria-label="Primary"]:visible [data-section="galleries"]').click();
  await page.locator('[data-browser="galleries"]').click();
  await page.locator("#gallery-list .gallery-row").filter({ hasText: "Contact sheet" }).click();
  await expect(page.getByRole("heading", { name: "Photos (3)" })).toBeVisible();
});

async function seedTimedRoll(page, request) {
  const create = async (collection, rkey, value) => {
    const response = await request.post(PDS + "/xrpc/com.atproto.repo.createRecord", {
      data: {
        repo: REPO,
        collection,
        rkey,
        record: { $type: collection, createdAt: "2026-01-01T00:00:00.000Z", ...value },
      },
    });
    expect(response.ok()).toBe(true);
    return (await response.json()).uri;
  };
  const photo = `at://${REPO}/${PHOTO}/photo-1`;
  const stock = await create("app.graycard.catalog.filmStock", "test", { brand: "Kodak", name: "Tri-X 400" });
  const when = "2026-01-08T12:01:00.000Z";
  await create("social.grain.photo.exif", "timed", { photo, dateTimeOriginal: when });
  for (const day of ["08", "12"]) {
    const start = "2026-01-" + day + "T12:00:00.000Z";
    const end = "2026-01-" + day + "T14:00:00.000Z";
    const roll = await create("app.graycard.instance.filmRoll", "roll-" + day, {
      stock,
      status: "exposed",
      label: "Roll " + day,
      loadedAt: start,
      exposedAt: end,
    });
    const shoot = await create("app.graycard.session.capture", "shoot-" + day, {
      label: "Shoot " + day,
      startedAt: start,
      endedAt: end,
      rolls: [roll],
    });
    if (day === "08")
      await create("app.graycard.instance.exposure", "shot", { roll, shoot, takenAt: when, frameNumber: 7 });
  }
  await page.reload();
  return photo;
}

test("Link frames and Shared gear narrow rolls by EXIF without an exact shot time", async ({ page, request }) => {
  await seedTimedRoll(page, request);
  for (const day of ["08", "12"]) {
    const collection = "app.graycard.instance.exposure";
    const response = await request.post(PDS + "/xrpc/com.atproto.repo.putRecord", {
      data: {
        repo: REPO,
        collection,
        rkey: day === "08" ? "shot" : "later",
        record: {
          $type: collection,
          roll: `at://${REPO}/app.graycard.instance.filmRoll/roll-${day}`,
          frameNumber: 7,
          takenAt: `2026-01-${day}T13:00:00.000Z`,
          createdAt: "2026-01-01T00:00:00.000Z",
        },
      },
    });
    expect(response.ok()).toBe(true);
  }
  await page.reload();
  await page.locator("#photos .photo-select").first().check();
  await page.getByRole("button", { name: "Link frames (1)" }).click();
  const linker = page.getByRole("dialog", { name: "Link frames to photos" });
  const roll = linker.getByRole("combobox", { name: "Roll" });
  await expect(roll).toHaveValue(/roll-08$/);
  await expect(roll.locator("option")).toHaveCount(2);
  await linker.getByRole("button", { name: "Show all rolls" }).click();
  await expect(roll.locator("option")).toHaveCount(3);
  await roll.selectOption({ index: 2 });
  await linker.getByRole("button", { name: "Cancel" }).click();
  await page.getByRole("button", { name: "Shared gear", exact: true }).click();
  const shared = page.getByRole("dialog", { name: "Shared gear" });
  await expect(shared.getByRole("combobox", { name: "Film roll", exact: true }).locator("option")).toHaveCount(2);
  await expect(shared.getByRole("combobox", { name: "Shoot", exact: true }).locator("option")).toHaveCount(2);
  await shared.getByRole("button", { name: "Cancel" }).click();
  expect((await record(request, "app.graycard.instance.exposure", "shot")).photo).toBeUndefined();
});

test("gallery frame linking respects the selection and saves only reviewed links", async ({ page, request }) => {
  await expect(page.getByRole("button", { name: "Link frames" })).toHaveCount(0);
  const photo = await seedTimedRoll(page, request);
  const linker = page.getByRole("dialog", { name: "Link frames to photos" });
  await page.getByRole("button", { name: "Link frames", exact: true }).click();
  await expect(linker).toContainText("Roll 08");
  await expect(linker).toContainText("3 photos in gallery order");
  await linker.getByRole("button", { name: "Match by time" }).click();
  await expect(linker).toContainText("1 pending link");
  await linker.getByRole("button", { name: "Cancel" }).click();
  const exposure = "app.graycard.instance.exposure";
  expect((await record(request, exposure, "shot")).photo).toBeUndefined();

  await page.locator("#photos .photo-select").first().check();
  await page.getByRole("button", { name: "Link frames (1)" }).click();
  await linker.getByRole("button", { name: "Link photo" }).click();
  const picker = page.getByRole("dialog", { name: "Pick the scanned photo" });
  await expect(picker.locator(".photo-pick")).toHaveCount(1);
  await picker.getByRole("button", { name: "First frame" }).click();
  await picker.getByRole("button", { name: "Done" }).click();
  await linker.getByRole("button", { name: "Save links" }).click();
  await expect(linker).toBeHidden();
  expect((await record(request, exposure, "shot")).photo).toBe(photo);
  await page.goto("/roll/roll-08");
  const rollDialog = page.getByRole("dialog", { name: /Roll ·/ });
  await expect(rollDialog).toContainText("First frame");
  await rollDialog.getByRole("button", { name: "Link frames to photos" }).click();
  await expect(linker).toContainText("Roll 08");
  await expect(linker.getByRole("combobox")).toHaveCount(0);
  await expect(linker.getByRole("button", { name: "Change" })).toBeEnabled();
});

test("a deleted scan can be replaced on its original shot from the photo editor", async ({ page, request }) => {
  const exposure = "app.graycard.instance.exposure";
  const replacement = await seedTimedRoll(page, request);
  const original = await record(request, PHOTO, "photo-1");
  const previous = `at://${REPO}/${PHOTO}/old-scan`;
  async function write(method, data) {
    const response = await request.post(PDS + "/xrpc/com.atproto.repo." + method, { data: { repo: REPO, ...data } });
    expect(response.ok()).toBe(true);
  }
  await write("createRecord", { collection: PHOTO, rkey: "old-scan", record: original });
  const shot = await record(request, exposure, "shot");
  await write("putRecord", {
    collection: exposure,
    rkey: "shot",
    record: { ...shot, aperture: "5.6", photo: previous },
  });
  await write("deleteRecord", { collection: PHOTO, rkey: "old-scan" });
  await page.reload();
  const linker = page.getByRole("dialog", { name: "Link frames to photos" });
  await page.getByRole("button", { name: "Link frames", exact: true }).click();
  await expect(linker).toContainText("Photo unavailable");
  await linker.getByRole("button", { name: "Auto-match in order" }).click();
  await expect(linker).not.toContainText("pending link");
  await linker.getByRole("button", { name: "Replace link", exact: true }).click();
  const picker = page.getByRole("dialog", { name: "Replace photo link" });
  await picker.getByRole("button", { name: "First frame" }).click();
  await picker.getByRole("button", { name: "Replace link", exact: true }).click();
  await expect(linker).toContainText("Replacement pending");
  await linker.getByRole("button", { name: "Undo" }).click();
  await expect(linker).toContainText("Photo unavailable");
  await linker.getByRole("button", { name: "Cancel" }).click();
  await page.getByRole("button", { name: "Edit First frame", exact: true }).click();
  const fields = page.locator("#photo-inspector .photo-fields:not([hidden])");
  await fields.locator('[data-photo-section="gear"] > summary').click();
  await expect(fields).toContainText("previous photo is unavailable");
  await fields.getByRole("button", { name: "Replace link on save" }).click();
  await expect(fields.getByLabel("Frame # on roll")).toHaveValue("7");
  expect((await record(request, exposure, "shot")).photo).toBe(previous);
  await page.getByRole("button", { name: "Save changes", exact: true }).click();
  await expect
    .poll(async () => await record(request, exposure, "shot"))
    .toMatchObject({ ...shot, photo: replacement, aperture: "5.6" });
});

test("Grain descriptions are editable from a gallery or Photos without touching alt text", async ({
  page,
  request,
}) => {
  await page.getByRole("button", { name: "Edit First frame", exact: true }).click();
  const edit = page.getByRole("button", { name: "Edit Grain description" });
  await expect(edit).toBeVisible();
  const origin = await page.locator(".photo-origins").boundingBox();
  const action = await edit.boundingBox();
  expect(action.x).toBeGreaterThanOrEqual(origin.x + origin.width);
  expect(action.y).toBeLessThan(origin.y + origin.height);
  expect(action.y + action.height).toBeGreaterThan(origin.y);
  if (page.viewportSize().width < 500) {
    await page.setViewportSize({ width: 320, height: 640 });
    await expect(edit.locator("span")).toBeHidden();
    await expect(edit).toBeInViewport();
  }
  await edit.click();
  const description = page.getByRole("dialog", { name: "Gallery details" }).getByLabel("Description");
  await expect(description).toBeFocused();
  await description.fill("Morning light");
  await page.getByRole("button", { name: "Save gallery details" }).click();
  await expect
    .poll(async () => (await record(request, "social.grain.gallery", "disclosure")).description)
    .toBe("Morning light");
  await page.getByRole("button", { name: "Back to photos" }).click();
  await page.getByRole("button", { name: "Back to galleries" }).click();
  await page.locator('[data-browser="photos"]').click();
  await page.getByRole("button", { name: "One frame · Posted on Grain" }).click();
  await page.getByRole("button", { name: "Edit Grain description" }).click();
  const modal = page.getByRole("dialog", { name: "Edit Grain description" });
  await modal.getByRole("combobox", { name: "Grain gallery" }).selectOption({ label: "One frame" });
  await expect(modal.getByLabel("Gallery description")).toHaveValue("Ilford FP4 Plus");
  await modal.getByLabel("Gallery description").fill("Café #Sunset");
  await modal.getByRole("button", { name: "Save description" }).click();
  await expect(modal).toBeHidden();
  expect(await record(request, "social.grain.gallery", "solo")).toMatchObject({
    description: "Café #Sunset",
    facets: [{ index: { byteStart: 6, byteEnd: 13 }, features: [{ tag: "Sunset" }] }],
  });
  expect((await record(request, "social.grain.gallery", "disclosure")).description).toBe("Morning light");
  expect((await record(request, PHOTO, "photo-1")).alt).toBe("First frame");
});

test("photo dates narrow rolls and shoots and a chosen frame links only on save", async ({ page, request }) => {
  const photo = await seedTimedRoll(page, request);
  await page.getByRole("button", { name: "Edit First frame", exact: true }).click();
  const fields = page.locator("#photo-inspector .photo-fields:not([hidden])");
  await fields.locator('[data-photo-section="gear"] > summary').click();
  const roll = fields.getByRole("combobox", { name: "Film roll", exact: true });
  const shoot = fields.getByRole("combobox", { name: "Shoot", exact: true });
  await expect(roll.locator("option")).toHaveCount(2);
  await expect(shoot.locator("option")).toHaveCount(2);
  await fields.getByRole("button", { name: "Show all rolls" }).click();
  await fields.getByRole("button", { name: "Show all shoots" }).click();
  await expect(roll.locator("option")).toHaveCount(3);
  await expect(shoot.locator("option")).toHaveCount(4);
  await expect(shoot.locator('option[value$="/shoot-12"]')).toHaveCount(1);
  await fields.getByLabel("Shots within 5 minutes").selectOption({ index: 1 });
  await fields.getByRole("button", { name: "Use shot and link on save" }).click();
  await expect(roll).toHaveValue(/roll-08$/);
  await expect(shoot).toHaveValue(/shoot-08$/);
  await expect(fields.getByLabel("Frame # on roll")).toHaveValue("7");
  const exposure = "app.graycard.instance.exposure";
  expect((await record(request, exposure, "shot")).photo).toBeUndefined();
  await page.getByRole("button", { name: "Save changes", exact: true }).click();
  await expect.poll(async () => (await record(request, exposure, "shot")).photo).toBe(photo);
  const list = await request.get(PDS + "/xrpc/com.atproto.repo.listRecords", {
    params: { repo: REPO, collection: "app.graycard.photo.capture" },
  });
  expect((await list.json()).records[0].value).toMatchObject({
    photo,
    frameIndex: 7,
    filmRoll: expect.stringMatching(/roll-08$/),
    shoot: expect.stringMatching(/shoot-08$/),
  });
});

test("gallery details persist only when saved in the dialog", async ({ page, request }) => {
  const writes = [];
  page.on("request", (req) => {
    if (/repo\.(putRecord|createRecord)$/.test(new URL(req.url()).pathname)) writes.push(req.postDataJSON());
  });
  const details = page.getByRole("button", { name: "Gallery details" });
  await details.click();
  const dialog = page.getByRole("dialog", { name: "Gallery details" });
  await dialog.getByLabel("Title").fill("Discarded draft");
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
  await details.click();
  await expect(dialog.getByLabel("Title")).toHaveValue("Contact sheet");
  await page.getByLabel("Title", { exact: true }).fill("Revised contact sheet");
  await dialog.getByLabel("Description").focus();
  expect(writes).toHaveLength(0);
  expect((await record(request, "social.grain.gallery", "disclosure")).title).toBe("Contact sheet");
  await dialog.getByRole("button", { name: "Save gallery details" }).click();
  await expect(page.locator(".gallery-title")).toHaveText("Revised contact sheet");
  await expect
    .poll(async () => (await record(request, "social.grain.gallery", "disclosure")).title)
    .toBe("Revised contact sheet");
  expect(writes).toHaveLength(1);
  expect(writes[0].swapRecord).toBeTruthy();
  await page.reload();
  await expect(page.locator(".gallery-title")).toHaveText("Revised contact sheet");
});

test("photo drafts and disclosures survive navigation, closing, saving, and reload", async ({ page, request }) => {
  const firstPhoto = page.getByRole("button", { name: "Edit First frame", exact: true });
  // Measure after Playwright's automatic click scrolling, at the user's action.
  await firstPhoto.evaluate((control) =>
    control.addEventListener(
      "click",
      () => {
        control.dataset.scrollBeforeOpen = String(window.scrollY);
      },
      { capture: true, once: true },
    ),
  );
  await firstPhoto.click();
  const gridScroll = Number(await page.locator("[data-scroll-before-open]").getAttribute("data-scroll-before-open"));
  const inspector = page.locator("#photo-inspector");
  await inspector.locator(".photo-fields:not([hidden])").getByLabel("Alt text").fill("Light across the lake");
  await inspector.locator(".photo-fields:not([hidden]) summary", { hasText: "Exposure and EXIF" }).click();
  await inspector.getByRole("button", { name: "Next photo" }).click();
  await expect(inspector.locator(".photo-fields:not([hidden])").getByLabel("Aperture", { exact: true })).toBeVisible();
  await inspector.locator(".photo-fields:not([hidden])").getByLabel("Alt text").fill("Second frame description");
  await inspector.getByRole("button", { name: "Previous photo" }).click();
  await expect(inspector.locator(".photo-fields:not([hidden])").getByLabel("Alt text")).toHaveValue(
    "Light across the lake",
  );
  expect((await record(request, PHOTO, "photo-1")).alt).toBe("First frame");
  await inspector.getByRole("button", { name: "Back to photos" }).click();
  await expect(page.getByRole("button", { name: "Edit First frame", exact: true })).toBeFocused();
  await expect.poll(() => page.evaluate(() => window.scrollY)).toBe(gridScroll);
  await page.getByRole("button", { name: "Save changes", exact: true }).click();
  await expect(page.locator(".save-bar")).toBeHidden();
  await expect.poll(async () => (await record(request, PHOTO, "photo-2")).alt).toBe("Second frame description");
  await page.reload();
  await page.getByRole("button", { name: "Edit Light across the lake", exact: true }).click();
  await expect(inspector.locator(".photo-fields:not([hidden])").getByLabel("Alt text")).toHaveValue(
    "Light across the lake",
  );
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
});

test("validation reveals a different photo's collapsed invalid field", async ({ page }) => {
  await page.getByRole("button", { name: "Edit First frame", exact: true }).click();
  const inspector = page.locator("#photo-inspector");
  await inspector.locator(".photo-fields:not([hidden]) summary", { hasText: "Exposure and EXIF" }).click();
  await inspector.locator(".photo-fields:not([hidden])").getByLabel("Aperture", { exact: true }).fill("invalid");
  await inspector.locator(".photo-fields:not([hidden]) summary", { hasText: "Exposure and EXIF" }).click();
  await inspector.getByRole("button", { name: "Next photo" }).click();
  await page.getByRole("button", { name: "Save changes", exact: true }).click();
  await expect(page.locator("#photo-inspector-title")).toHaveText("Photo 1");
  await expect(inspector.locator(".photo-fields:not([hidden])").getByLabel("Aperture", { exact: true })).toBeFocused();
  await inspector.locator(".photo-fields:not([hidden])").getByLabel("Aperture", { exact: true }).fill("2.8");
  await page.getByRole("button", { name: "Save changes", exact: true }).click();
  await expect(page.locator(".save-bar")).toBeHidden();
});

test("selection-scoped batch rules retain gallery frame numbers and require confirmation", async ({
  page,
  request,
}) => {
  await expect(page.locator(".select-bar")).toBeHidden();
  await page.getByRole("checkbox", { name: "Select Photo 2", exact: true }).check();
  await expect(page.locator("#photo-inspector")).toBeHidden();
  await page.getByRole("button", { name: "Use a rule…" }).click();
  const batch = page.locator("#gallery-batch-rules");
  await batch.getByRole("combobox", { name: /^Rule/ }).selectOption("empty-alt");
  await batch.getByRole("button", { name: "Preview", exact: true }).click();
  await expect(batch.locator(".batch-preview")).toContainText("#2:");
  expect((await record(request, PHOTO, "photo-2")).alt).toBe("");
  await batch.getByRole("button", { name: "Apply and save", exact: true }).click();
  const dialog = page.getByRole("alertdialog");
  await expect(dialog).toContainText("1 selected");
  await dialog.getByRole("button", { name: "Apply and save", exact: true }).click();
  await expect.poll(async () => (await record(request, PHOTO, "photo-2")).alt).toBe("Contact sheet #2");
  expect((await record(request, PHOTO, "photo-1")).alt).toBe("First frame");
  expect((await record(request, PHOTO, "photo-3")).alt).toBe("Third frame");
});

test("reordering is staged and can be saved repeatedly", async ({ page, request }) => {
  await page.getByRole("button", { name: "Reorder", exact: true }).click();
  await page.locator("#photos .photo-card").first().getByRole("button", { name: "Move down", exact: true }).click();
  await expect(page.locator("#photo-inspector")).toBeHidden();
  expect((await record(request, ITEM, "item-1")).position).toBe(0);
  await page.getByRole("button", { name: "Save changes", exact: true }).click();
  await expect(page.locator(".save-bar")).toBeHidden();
  await expect.poll(async () => (await record(request, ITEM, "item-1")).position).toBe(1);
  await page.locator("#photos .photo-card").first().getByRole("button", { name: "Move down", exact: true }).click();
  await page.getByRole("button", { name: "Save changes", exact: true }).click();
  await expect(page.locator(".save-bar")).toBeHidden();
  await expect.poll(async () => (await record(request, ITEM, "item-1")).position).toBe(0);
});

test("gallery gear coverage includes shared gear and retains photo overrides", async ({ page, request }, testInfo) => {
  const galleryRow = page.locator("#gallery-list .gallery-row").filter({ hasText: "Contact sheet" });
  const shared = page.getByRole("dialog", { name: "Shared gear" });
  await page.getByRole("button", { name: "Back to galleries" }).click();
  await expect(galleryRow).toContainText("gear 0/3");
  await galleryRow.click();
  await page.getByRole("button", { name: "Shared gear", exact: true }).click();
  await shared
    .getByRole("combobox", { name: "Camera", exact: true })
    .selectOption(`at://${REPO}/app.graycard.instance.camera/camera-a`);
  await shared.getByRole("button", { name: "Save shared gear" }).click();
  await expect(shared).toBeHidden();
  await expect(page.locator(".save-bar")).toBeHidden();
  const captures = await request.get(`${PDS}/xrpc/com.atproto.repo.listRecords`, {
    params: { repo: REPO, collection: "app.graycard.photo.capture" },
  });
  expect((await captures.json()).records).toHaveLength(0);
  await page.getByRole("button", { name: "Back to galleries" }).click();
  await expect(galleryRow).toContainText("gear 3/3");
  await page.reload();
  await expect(galleryRow).toContainText("gear 3/3");
  const screenshot = testInfo.outputPath("shared-gear-coverage.png");
  await page.screenshot({ path: screenshot });
  await testInfo.attach("shared-gear-coverage", { path: screenshot, contentType: "image/png" });

  await galleryRow.click();
  await page.getByRole("button", { name: "Edit First frame", exact: true }).click();
  const fields = page.locator(".photo-fields:not([hidden])");
  await fields.locator("summary", { hasText: "Capture and gear" }).click();
  await fields
    .getByRole("combobox", { name: "Camera", exact: true })
    .selectOption(`at://${REPO}/app.graycard.instance.camera/camera-b`);
  await page.getByRole("button", { name: "Save changes", exact: true }).click();
  await expect(page.locator(".save-bar")).toBeHidden();
  await page.getByRole("button", { name: "Back to photos" }).click();
  await page.getByRole("button", { name: "Shared gear", exact: true }).click();
  await shared.getByRole("combobox", { name: "Camera", exact: true }).selectOption("");
  await shared.getByRole("button", { name: "Save shared gear" }).click();
  await expect(shared).toBeHidden();
  await expect(page.locator(".save-bar")).toBeHidden();
  await page.getByRole("button", { name: "Back to galleries" }).click();
  await expect(galleryRow).toContainText("gear 1/3");
});

test("shared gear saves explicitly and individual overrides preserve inheritance", async ({ page, request }) => {
  const shared = page.getByRole("dialog", { name: "Shared gear" });
  await page.getByRole("button", { name: "Shared gear", exact: true }).click();
  const cameraA = `at://${REPO}/app.graycard.instance.camera/camera-a`;
  const cameraB = `at://${REPO}/app.graycard.instance.camera/camera-b`;
  const lens = `at://${REPO}/app.graycard.instance.lens/lens-a`;
  await shared.getByRole("combobox", { name: "Camera", exact: true }).selectOption(cameraA);
  await shared.getByRole("combobox", { name: "Lens", exact: true }).selectOption(lens);
  await shared.getByRole("button", { name: "Save shared gear" }).click();
  await expect(shared).toBeHidden();
  await expect(page.locator(".save-bar")).toBeHidden();
  await page.getByRole("button", { name: "Edit First frame", exact: true }).click();
  const fields = page.locator(".photo-fields:not([hidden])");
  await fields.locator("summary", { hasText: "Capture and gear" }).click();
  const camera = fields.getByRole("combobox", { name: "Camera", exact: true });
  await expect(camera).toHaveValue(cameraA);
  await camera.selectOption(cameraB);
  await page.getByRole("button", { name: "Save changes", exact: true }).click();
  await expect(page.locator(".save-bar")).toBeHidden();
  const response = await request.get(`${PDS}/xrpc/com.atproto.repo.listRecords`, {
    params: { repo: REPO, collection: "app.graycard.photo.capture" },
  });
  const [capture] = (await response.json()).records;
  expect(capture.value.camera).toBe(cameraB);
  expect(capture.value).not.toHaveProperty("lens");
  await fields.getByRole("button", { name: "Use shared gear", exact: true }).click();
  await page.getByRole("button", { name: "Save changes", exact: true }).click();
  await expect(page.locator(".save-bar")).toBeHidden();
  await expect(camera).toHaveValue(cameraA);
  expect(await record(request, "app.graycard.photo.capture", capture.uri.split("/").at(-1))).not.toHaveProperty(
    "camera",
  );
});

test("film-back labels stay readable in shared gear and inherited photo gear", async ({ page, request }, testInfo) => {
  const typeUri = `at://${REPO}/app.graycard.catalog.filmBackType/sq-120`;
  for (const [collection, rkey, value] of [
    [
      "app.graycard.catalog.filmBackType",
      "sq-120",
      { make: "Bronica", model: "SQ 120 Film Back", backInterface: "Bronica SQ" },
    ],
    ["app.graycard.instance.filmBack", "color", { type: typeUri, nickname: "Color", serialNumber: "123" }],
    ["app.graycard.instance.filmBack", "spare", { type: `${typeUri}-missing`, nickname: "Spare" }],
  ]) {
    const response = await request.post(`${PDS}/xrpc/com.atproto.repo.createRecord`, {
      data: {
        repo: REPO,
        collection,
        rkey,
        record: { $type: collection, createdAt: "2026-01-01T00:00:00.000Z", ...value },
      },
    });
    expect(response.ok()).toBe(true);
  }
  await page.reload();
  await expect(page.getByRole("heading", { name: "Photos (3)" })).toBeVisible();
  const shared = page.getByRole("dialog", { name: "Shared gear" });
  const fields = page.locator(".photo-fields:not([hidden])");
  const inherited = fields.getByRole("combobox", { name: "Film back", exact: true });
  for (const [rkey, label] of [
    ["color", "Color · Bronica SQ 120 Film Back · 123"],
    ["spare", "Spare · Film back (details unavailable)"],
  ]) {
    const uri = `at://${REPO}/app.graycard.instance.filmBack/${rkey}`;
    await page.getByRole("button", { name: "Shared gear", exact: true }).click();
    const picker = shared.getByRole("combobox", { name: "Film back", exact: true });
    await picker.selectOption(uri);
    await expect(picker.locator("option:checked")).toHaveText(label);
    await shared.getByRole("button", { name: "Save shared gear" }).click();
    await expect(shared).toBeHidden();
    await expect(page.locator(".save-bar")).toBeHidden();
    await page.reload();
    await page.getByRole("button", { name: "Edit First frame", exact: true }).click();
    await fields.locator("summary", { hasText: "Capture and gear" }).click();
    await expect(inherited).toHaveValue(uri);
    await expect(inherited.locator("option:checked")).toHaveText(label);
    await expect(inherited).toHaveAccessibleDescription("From shared gear");
    await inherited.evaluate((control) => control.scrollIntoView({ block: "center", behavior: "instant" }));
    const screenshot = testInfo.outputPath(`film-back-${rkey}.png`);
    await page.screenshot({ path: screenshot });
    await testInfo.attach(`film-back-${rkey}`, { path: screenshot, contentType: "image/png" });
    await page.getByRole("button", { name: "Back to photos" }).click();
    await page.reload();
  }
});

test("contact sheet and inspector fit the viewport", async ({ page }) => {
  await expect.soft(page).toHaveScreenshot("gallery-contact-sheet.png");
  const mobile = page.viewportSize().width < 720;
  if (mobile) {
    const current = page.locator('#bottom-nav [aria-current="page"]');
    await expect(current).toHaveCSS("box-shadow", "none");
    await expect(current).toHaveAccessibleName("Photos");
  }
  await page.getByRole("button", { name: "Edit First frame", exact: true }).click();
  await settleInspectorCapture(page);
  await expect(page).toHaveScreenshot("gallery-photo-inspector.png");
  const header = page.locator(".inspector-heading");
  const heading = await header.getByRole("heading").boundingBox();
  for (const name of ["Previous photo", "Next photo", "Back to photos"]) {
    const button = header.getByRole("button", { name, exact: true });
    await expect(button).toHaveAttribute("title", name);
    const box = await button.boundingBox();
    expect(Math.abs(box.y + box.height / 2 - heading.y - heading.height / 2)).toBeLessThan(1);
    if (mobile) expect(Math.min(box.height, box.width)).toBeGreaterThanOrEqual(44);
  }
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
});

async function settleInspectorCapture(page) {
  await expect(page.locator("#photo-inspector-title")).toBeFocused();
  // Desktop captures include the page header; mobile captures follow inspector focus.
  // Settle layout before fixing the viewport so scroll anchoring cannot change the crop.
  if (page.viewportSize().width >= 900) {
    await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(resolve)));
    await page.evaluate(() => window.scrollTo({ top: 0, left: 0, behavior: "instant" }));
  }
}

async function visualStyle(locator) {
  return locator.evaluate((element) => {
    const style = getComputedStyle(element);
    return {
      font: style.fontFamily,
      size: style.fontSize,
      weight: style.fontWeight,
      color: style.color,
    };
  });
}

for (const theme of ["dark", "light"]) {
  test(`${theme} theme keeps page framing, headings, and disclosures consistent across views`, async ({ page }) => {
    await page.evaluate((value) => {
      document.documentElement.dataset.theme = value;
      localStorage.setItem("hypo:theme", value);
    }, theme);
    const frame = async () =>
      page.locator("main").evaluate((element) => {
        const box = element.getBoundingClientRect();
        const style = getComputedStyle(element);
        return { left: box.left, width: box.width, gutter: parseFloat(style.paddingLeft) };
      });
    const galleryFrame = await frame();
    let standardFrame;
    const headingStyle = await visualStyle(page.locator(".gallery-title"));
    await expect(page.locator(".gallery-header .view-sub")).toContainText("save");
    const nav = page.locator('nav[aria-label="Primary"]:visible');
    for (const [section, title, view] of [
      ["setup", "Library", "#library-view"],
      ["rolls", "Rolls", "#rolls-view"],
      ["sessions", "Sessions", "#sessions-view"],
      ["galleries", "Your galleries", "#list-view"],
    ]) {
      if (section === "rolls") {
        await expect(page.locator("#library-body .library-content")).toBeVisible();
        const menu = page.locator(".library-navigation-mobile summary");
        if (await menu.isVisible()) await menu.click();
        await page.locator("#library-body").getByRole("button", { name: "Rolls", exact: true }).click();
      } else {
        await nav.locator(`[data-section="${section}"]`).click();
      }
      if (section === "galleries") await page.locator('[data-browser="galleries"]').click();
      const heading = page.getByRole("heading", { name: title, exact: true, level: 2 });
      await expect(heading).toBeVisible();
      const current = await frame();
      standardFrame ??= current;
      expect(current).toEqual(standardFrame);
      expect(current.gutter).toBe(galleryFrame.gutter);
      expect(galleryFrame.width).toBeGreaterThanOrEqual(current.width);
      expect(galleryFrame.left + galleryFrame.width / 2).toBeCloseTo(current.left + current.width / 2, 0);
      expect(await visualStyle(heading)).toEqual(headingStyle);
      await expect(page.locator(`${view} .view-head .view-sub`)).toHaveCount(0);
      expect((await heading.boundingBox()).x).toBeCloseTo(current.left + current.gutter, 0);
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    }
    await page.locator("#gallery-list .gallery-row").filter({ hasText: "Contact sheet" }).click();
    if (theme === "light") await expect.soft(page).toHaveScreenshot("gallery-contact-sheet-light.png");
    await page.getByRole("button", { name: "Edit First frame", exact: true }).click();
    const fields = page.locator(".photo-fields:not([hidden])");
    if (theme === "light") {
      await settleInspectorCapture(page);
      await expect(page).toHaveScreenshot("gallery-photo-inspector-light.png");
    }
    const summary = fields.locator('[data-photo-section="exif"] > summary');
    await summary.focus();
    await page.keyboard.press("Enter");
    await expect(fields.getByLabel("Aperture", { exact: true })).toBeVisible();
    const disclosureStyle = await visualStyle(summary);
    await fields.getByLabel("Alt text").fill("Draft for save bar alignment");
    const saveEdges = await page.locator(".save-bar > .save-bar-inner").evaluate((element) => {
      const box = element.getBoundingClientRect();
      return { left: box.left, right: box.right };
    });
    expect(saveEdges.left).toBeCloseTo(galleryFrame.left + galleryFrame.gutter, 0);
    expect(saveEdges.right).toBeCloseTo(galleryFrame.left + galleryFrame.width - galleryFrame.gutter, 0);
    await page.getByRole("button", { name: "Save changes", exact: true }).click();
    await expect(page.locator(".save-bar")).toBeHidden();

    await page.goto("/library/chemistry");
    await page.getByRole("button", { name: "Add chemistry", exact: true }).click();
    const dialog = page.getByRole("dialog", { name: "Add chemistry" });
    const more = dialog.locator(".resource-editor-more > summary").first();
    await more.focus();
    await page.keyboard.press("Enter");
    await expect(dialog.locator(".resource-editor-more").first()).toHaveAttribute("open", "");
    expect(await visualStyle(more)).toEqual(disclosureStyle);
    await dialog.getByRole("button", { name: "Cancel", exact: true }).click();
    await page.goto("/session/capture/shoot-a");
    const evidence = page.locator(".session-evidence > summary");
    await evidence.focus();
    await page.keyboard.press("Enter");
    await expect(page.locator(".session-evidence")).toHaveAttribute("open", "");
    expect(await visualStyle(evidence)).toEqual(disclosureStyle);
  });
}

test("gallery panels respect shared density and remain contained at phone, tablet, and desktop widths", async ({
  page,
}) => {
  for (const width of [320, 768, 900, 1280]) {
    await page.setViewportSize({ width, height: 844 });
    for (const density of ["comfortable", "compact"]) {
      await page.evaluate((value) => {
        document.documentElement.dataset.density = value;
      }, density);
      const tools = page.locator(".gallery-tools > button");
      await expect(tools).toHaveCount(2);
      const [first, second] = await tools.evaluateAll((buttons) => buttons.map((b) => b.getBoundingClientRect()));
      expect(first.y).toBe(second.y);
      expect(second.right).toBeLessThanOrEqual(width);
      await tools.first().click();
      const dialog = page.getByRole("dialog", { name: "Gallery details" });
      const panelPadding = await dialog.evaluate((element) => getComputedStyle(element).paddingLeft);
      if (density === "compact") expect(panelPadding).toBe("14px");
      await dialog.getByRole("button", { name: "Cancel" }).click();
      const toolbar = await page.locator("#editor-body > .section-head").boundingBox();
      const gridBox = await page.locator("#photos").boundingBox();
      expect(gridBox.y - (toolbar.y + toolbar.height)).toBeGreaterThanOrEqual(16);
      await page.getByRole("button", { name: "Edit First frame", exact: true }).click();
      const inspector = page.locator("#photo-inspector");
      await expect(inspector).toHaveCSS("padding-left", panelPadding);
      await inspector.locator('.photo-fields:not([hidden]) [data-photo-section="gear"] > summary').click();
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
      const bounds = await inspector.boundingBox();
      expect(bounds.x).toBeGreaterThanOrEqual(0);
      expect(bounds.x + bounds.width).toBeLessThanOrEqual(width);
      if (width >= 900) {
        const grid = await page.locator("#photos").boundingBox();
        expect(grid.x + grid.width).toBeLessThan(bounds.x);
      }
      await inspector.getByRole("button", { name: "Back to photos" }).click();
    }
  }
});

test("image-only grid stays aligned after editing and list view retains metadata", async ({ page }) => {
  await page.getByRole("button", { name: "Edit Third frame", exact: true }).click();
  const fields = page.locator(".photo-fields:not([hidden])");
  await fields
    .getByLabel("Alt text")
    .fill("Evening light on the hillside, with a long caption that wraps across several lines in a small photo card.");
  await fields.locator('[data-photo-section="exif"] > summary').click();
  await fields.getByLabel("Aperture", { exact: true }).fill("22");
  await fields.getByLabel("ISO", { exact: true }).fill("12800");
  await fields.getByLabel("Exposure", { exact: true }).fill("1/8000");
  await page.getByRole("button", { name: "Save changes", exact: true }).click();
  await expect(page.locator(".save-bar")).toBeHidden();
  await page.getByRole("button", { name: "Back to photos", exact: true }).click();
  const checkAlignment = async () => {
    const cards = page.locator("#photos .photo-card");
    await expect(page.locator("#photos .photo-meta:visible")).toHaveCount(0);
    const sizes = await cards.evaluateAll((nodes) =>
      nodes.map((card) => ({
        height: card.querySelector(".thumb").getBoundingClientRect().height,
        overflow: card.scrollWidth - card.clientWidth,
      })),
    );
    for (const { height, overflow } of sizes) {
      expect(height).toBeGreaterThan(0);
      expect(Math.abs(height - sizes[0].height)).toBeLessThanOrEqual(1);
      expect(overflow).toBeLessThanOrEqual(1);
    }
  };
  await checkAlignment();
  await expect(page.locator('#photos .photo-card[data-frame="2"] .badge')).toHaveCount(0);
  await expect(page.locator('#photos .photo-card[data-frame="3"] .badge')).toHaveText(["exif", "alt"]);
  for (const toast of await page.locator(".toast").all()) await toast.click();
  await expect(page.locator(".toast")).toHaveCount(0);
  await expect(page.locator("#photos")).toHaveScreenshot("gallery-mixed-metadata.png");
  await page.getByRole("button", { name: "Edit Photo 2", exact: true }).click();
  await fields.getByLabel("Alt text").fill("Now described");
  await page.getByRole("button", { name: "Save changes", exact: true }).click();
  await expect(page.locator(".save-bar")).toBeHidden();
  await page.getByRole("button", { name: "Back to photos", exact: true }).click();
  await expect(page.locator('#photos .photo-card[data-frame="2"] .badge')).toHaveText(["alt"]);
  await checkAlignment();
  await expect(page.locator("#gallery-coverage-summary")).toContainText("3 with alt text");
  await page.getByRole("button", { name: "List view" }).click();
  await page.locator('#photos .photo-card[data-frame="3"] .exif-readout').click();
  await expect(fields.getByLabel("Alt text")).toHaveValue(/^Evening light/);
});

test("gallery covers are square and a single photo opens for editing on desktop", async ({ page }) => {
  await page.route("**/com.atproto.sync.getBlob**", (route) =>
    route.fulfill({ contentType: "image/png", body: png, headers: { "access-control-allow-origin": "*" } }),
  );
  await page.getByRole("button", { name: /Back to galleries/ }).click();
  // The first visit in beforeEach cached covers before the blob route was installed.
  await expect(page.getByRole("heading", { name: "Your galleries" })).toBeVisible();
  await page.reload();
  const rows = page.locator("#gallery-list .gallery-row[data-gallery-uri]");
  await expect(rows).toHaveCount(2);
  const solo = rows.filter({ hasText: "One frame" });
  await expect(solo.locator(".cov-row")).toContainText("1 photo");
  const covers = rows.locator(".gallery-thumb");
  const [first, second] = await covers.evaluateAll((nodes) =>
    nodes.map((node) => node.getBoundingClientRect().toJSON()),
  );
  expect(first.width).toBeCloseTo(first.height, 0);
  expect(second.width).toBeCloseTo(second.height, 0);
  if (page.viewportSize().width >= 600) {
    expect(second.top).toBeCloseTo(first.top, 0);
    expect(second.left).toBeGreaterThan(first.right);
  } else {
    expect(second.top).toBeGreaterThan(first.bottom);
    expect(second.width).toBeGreaterThan(page.viewportSize().width * 0.8);
  }
  const cover = solo.locator(".gallery-thumb");
  await expect(cover.locator("img")).toHaveCSS("object-fit", "cover");
  await cover.locator("img").evaluate((image) => image.decode());
  const box = await cover.boundingBox();
  expect((await solo.locator(".gallery-rowtext").boundingBox()).y).toBeGreaterThanOrEqual(box.y + box.height);
  await cover.click();
  await expect(page.getByRole("heading", { name: "Photos (1)" })).toBeVisible();
  const sheet = page.locator("#photos");
  const card = sheet.locator(".photo-card");
  const editor = page.locator("#photo-inspector");
  await expect(card.locator(".thumb img")).toHaveCSS("object-fit", "contain");
  if (page.viewportSize().width >= 900) {
    await expect(editor).toBeVisible();
    await expect(editor.locator("h2")).toBeInViewport();
    await editor.getByRole("button", { name: "Back to photos" }).click();
  }
  await expect(editor).toBeHidden();
  await expect(sheet).toHaveCSS("background-color", "rgba(0, 0, 0, 0)");
  expect((await card.boundingBox()).width).toBeCloseTo((await sheet.boundingBox()).width, 0);
  await card.locator(".thumb").click();
  await expect(editor).toBeVisible();
  await editor.locator('[data-photo-section="gear"] > summary').click();
  await editor.locator('[data-photo-section="exif"] > summary').click();
  expect(await editor.evaluate((node) => node.scrollHeight <= node.clientHeight + 1)).toBe(true);
  if (page.viewportSize().width >= 900) {
    expect((await editor.boundingBox()).width).toBeGreaterThan(380);
    expect((await card.boundingBox()).width).toBeCloseTo((await sheet.boundingBox()).width, 0);
    await editor.getByLabel("Aperture", { exact: true }).scrollIntoViewIfNeeded();
    await expect(card.locator(".thumb")).toBeInViewport();
  }
  await editor.getByRole("button", { name: "Back to photos" }).click();
  await page.getByRole("button", { name: "List view" }).click();
  await expect(card.locator(".exif-readout")).toBeHidden();
  await card.locator(".photo-caption").click();
  await expect(editor).toBeVisible();
});

test("share and build a workflow for the active photo without losing its draft", async ({ page }) => {
  await page.getByRole("button", { name: "Edit Third frame", exact: true }).click();
  const editor = page.locator("#photo-inspector");
  await expect(editor.locator(".photo-publications")).toContainText("Grain");
  await editor.getByLabel("Alt text").fill("Evening");
  await editor.locator('[data-photo-section="exif"] > summary').click();
  await editor.getByLabel("Aperture", { exact: true }).fill("8");
  await editor.getByRole("button", { name: "Share photo" }).click();
  const post = page.getByRole("dialog", { name: "Share photo" });
  await post.getByRole("button", { name: "Bluesky", exact: true }).click();
  await post.getByLabel("Liquid template").fill("{{ alt }} at f/{{ aperture }}");
  await expect(post.locator(".post-preview")).toContainText("Evening at f/8");
  await post.getByRole("button", { name: "Close composer" }).click();
  await editor.getByRole("button", { name: "Add workflow" }).click();
  const builder = page.getByRole("dialog", { name: "Workflow builder" });
  await expect(builder.getByRole("button", { name: "Save for photo #3" })).toBeVisible();
  await builder.getByRole("button", { name: "Close", exact: true }).click();
  await expect(editor.getByLabel("Alt text")).toHaveValue("Evening");
});

test("digital edit sequence exports locally before explicit publication", async ({ page, request }) => {
  await page.getByRole("button", { name: "Edit First frame", exact: true }).click();
  await page.getByRole("button", { name: "Digital edit sequence" }).click();
  const modal = page.getByRole("dialog", { name: "Digital edit sequence" });
  await modal.getByRole("button", { name: "Add adjustment" }).click();
  await expect(modal.getByRole("listitem")).toHaveCount(1);
  const pending = page.waitForEvent("download");
  await modal.getByRole("button", { name: "Download sequence" }).click();
  const file = await pending;
  const fs = await import("node:fs/promises");
  const value = JSON.parse(await fs.readFile(await file.path(), "utf8"));
  expect(value.subject).toBe("at://did:plc:alice/social.grain.photo/photo-1");
  expect(value.steps[0].kind).toBe("exposure");
  const list = async () =>
    (
      await (
        await request.get(PDS + "/xrpc/com.atproto.repo.listRecords", {
          params: { repo: REPO, collection: "app.graycard.edit.sequence" },
        })
      ).json()
    ).records;
  expect(await list()).toHaveLength(0);
  await modal.getByRole("button", { name: "Publish sequence" }).click();
  await expect(modal).toBeHidden();
  await expect.poll(async () => (await list()).length).toBe(1);
  expect((await list())[0].value.steps).toEqual(value.steps);
});
