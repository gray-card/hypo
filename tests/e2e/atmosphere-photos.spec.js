import { readFileSync } from "node:fs";
import { expect, test } from "@playwright/test";

const owner = "did:plc:alice";
const pds = "http://127.0.0.1:2584";
const entry = "app.graycard.photo.entry";
const post = "app.bsky.feed.post";
const records = async (request, collection) =>
  (
    await (
      await request.get(pds + "/xrpc/com.atproto.repo.listRecords", { params: { repo: owner, collection } })
    ).json()
  ).records;

async function checkFieldAction(page, field, action) {
  const viewport = page.viewportSize();
  for (const width of [320, 390, 768]) {
    await page.setViewportSize({ width, height: 800 });
    const search = await page.getByLabel(field, { exact: true }).boundingBox();
    const refresh = await page.getByRole("button", { name: action }).boundingBox();
    expect(Math.abs(search.y + search.height / 2 - refresh.y - refresh.height / 2)).toBeLessThan(2);
    expect(refresh.x).toBeGreaterThanOrEqual(search.x + search.width);
    expect(refresh.width).toBeGreaterThanOrEqual(44);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  }
  await page.setViewportSize(viewport);
}

async function fixture(request) {
  expect((await request.post(pds + "/__fixture__/reset")).ok()).toBeTruthy();
  const image = readFileSync("public/apple-touch-icon.png");
  const { blob } = await (
    await request.post(pds + "/xrpc/com.atproto.repo.uploadBlob", {
      data: image,
      headers: { "content-type": "image/png" },
    })
  ).json();
  async function seed(collection, value) {
    const response = await request.post(pds + "/xrpc/com.atproto.repo.createRecord", {
      data: {
        repo: owner,
        collection,
        rkey: "original",
        record: { $type: collection, createdAt: "2026-01-01T00:00:00.000Z", ...value },
      },
    });
    expect(response.ok()).toBeTruthy();
    return (await records(request, collection))[0];
  }
  return { seed, image, blob };
}

test("a listed photographer can edit their profile with the pencil", async ({ page, request }) => {
  const { seed } = await fixture(request);
  await seed("app.graycard.setup", {
    name: "Alice’s photographs",
    registry: "https://hypo.graycard.app/ns/registry/1",
  });
  await page.route("https://public.api.bsky.app/**", (route) =>
    route.fulfill({ json: { did: owner, handle: "alice.test" } }),
  );
  await page.route("https://plc.directory/**", (route) =>
    route.fulfill({ json: { service: [{ id: "#atproto_pds", serviceEndpoint: pds }] } }),
  );
  await page.goto("/");
  await page.getByRole("combobox").fill("alice.test");
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page.getByRole("heading", { name: "Library" })).toBeVisible();
  await page.goto("/?profile=alice.test");
  const edit = page.getByRole("button", { name: "Edit profile", exact: true });
  await expect(edit.locator("svg")).toBeVisible();
  await expect(edit).toHaveText("");
  await expect(edit).toHaveAttribute("title", "Edit profile");
  if (page.viewportSize().width < 500) {
    const { width, height } = await edit.boundingBox();
    expect(Math.min(width, height)).toBeGreaterThanOrEqual(44);
  }
  await edit.click();
  const dialog = page.getByRole("dialog", { name: "Edit profile" });
  await expect(dialog.getByLabel("Name")).toHaveValue("Alice’s photographs");
  page.once("dialog", (prompt) => prompt.accept());
  await dialog.getByRole("button", { name: "Remove from Discover" }).click();
  await expect(page.locator(".profile-links").getByRole("button", { name: "Publish to Discover" })).toBeVisible();
});

test("a photographer without Grain edits a nested image and posts process notes without images", async ({
  page,
  request,
}, testInfo) => {
  const { seed, image, blob } = await fixture(request);
  const source = await seed("org.example.portfolio.work", {
    assets: [{ alt: "Frost", original: blob }],
    title: "Winter",
  });
  await seed("app.graycard.process.digitizeSession", {
    method: "raw-export",
    software: "darktable",
    fileFormat: "TIFF",
  });
  await page.route("https://public.api.bsky.app/**", (route) =>
    route.fulfill({ json: { did: owner, handle: "alice.test" } }),
  );
  await page.route("https://plc.directory/**", (route) =>
    route.fulfill({ json: { service: [{ id: "#atproto_pds", serviceEndpoint: pds }] } }),
  );
  await page.route(pds + "/xrpc/com.atproto.sync.getBlob**", (route) =>
    route.fulfill({ contentType: "image/png", body: image }),
  );
  await page.goto("/");
  await page.getByRole("combobox").fill("alice.test");
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page.getByRole("heading", { name: "Library" })).toBeVisible();
  await page.locator('nav[aria-label="Primary"]:visible [data-section="galleries"]').click();
  await page.locator('[data-browser="sources"]').click();
  await expect(page.getByRole("button", { name: /Frost/ })).toBeVisible();
  await expect(page.getByLabel("Browse my records")).toHaveCount(0);
  await page.getByText("Find photos by link", { exact: true }).click();
  await page.getByLabel("Publication link").fill(source.uri);
  await page.getByRole("button", { name: "Find photos" }).click();
  await page.locator(".photo-link-search").getByRole("button", { name: /Frost/ }).click();
  await page.getByRole("button", { name: "Add and edit" }).click();
  await expect(page.locator("#photo-inspector").getByLabel("Alt text")).toHaveValue("Frost");
  expect((await records(request, entry))[0].value.target.selector).toBe("/assets/0/original");
  await page
    .getByRole("button", { name: /Back to (library )?photos/ })
    .first()
    .click();
  await page.getByRole("button", { name: "Add or share photos", exact: true }).click();
  await page.getByRole("button", { name: "Write a post without photos" }).click();
  const composer = page.locator(".composer");
  await composer.getByLabel("Filter metadata records").fill("darktable");
  await composer.getByLabel("Add process or shoot").selectOption({ index: 1 });
  await composer.getByRole("button", { name: "Bluesky", exact: true }).click();
  await composer.getByLabel("Bluesky text").fill("Export settings");
  await expect(composer.locator(".post-preview")).toContainText("darktable TIFF");
  await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await testInfo.attach("process-composer", { body: await composer.screenshot(), contentType: "image/png" });
  page.once("dialog", (dialog) => dialog.accept());
  await composer.getByRole("button", { name: "Publish", exact: true }).click();
  await expect(composer).toContainText("Published to Bluesky");
  const [publication] = await records(request, post);
  expect(publication.value.text).toBe("Export settings\n\ndarktable TIFF");
  expect(publication.value.embed).toBeUndefined();
  expect(await records(request, "social.grain.photo")).toHaveLength(0);
  await page.goto("/?profile=alice.test");
  await expect(page.locator(".teaser")).toHaveCount(1);
  await page.locator(".teaser").click();
  await expect(page.getByRole("dialog").locator("img")).toHaveAttribute("alt", "Frost");
});

test("two images in a post have independent edits, mixed galleries and a public viewer", async ({
  page,
  request,
}, testInfo) => {
  const { seed, image, blob } = await fixture(request);
  await seed("social.grain.photo", {
    photo: blob,
    alt: "Third photo",
    caption: "A long view across the river toward the far shore, with a boathouse and a stand of trees on the bank.",
  });
  const original = await seed(post, {
    text: "Waterfront",
    embed: {
      $type: "app.bsky.embed.images",
      images: [
        { image: blob, alt: "First view" },
        { image: blob, alt: "Second view" },
      ],
    },
  });
  const actor = { did: owner, handle: "alice.test" };
  const publication = { ...original, record: original.value, author: actor, embed: { images: [{}, {}] } };
  await page.route("https://public.api.bsky.app/**", (route) =>
    route.fulfill({
      json: route.request().url().includes("getAuthorFeed") ? { feed: [{ post: publication }] } : actor,
    }),
  );
  await page.route("https://plc.directory/**", (route) =>
    route.fulfill({ json: { service: [{ id: "#atproto_pds", serviceEndpoint: pds }] } }),
  );
  await page.route(pds + "/xrpc/com.atproto.sync.getBlob**", (route) =>
    route.fulfill({ contentType: "image/png", body: image }),
  );
  await page.goto("/");
  await page.getByRole("combobox").fill("alice.test");
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page.getByRole("heading", { name: "Library" })).toBeVisible();
  await page.locator('nav[aria-label="Primary"]:visible [data-section="galleries"]').click();
  const tab = (name) => page.locator('[data-browser="' + name + '"]').click();
  const tile = (label) => page.locator(".photo-tile").and(page.getByRole("button", { name: new RegExp(label) }));
  for (const label of ["First view", "Second view"]) {
    if (label === "Second view") {
      await tab("sources");
      await expect(tile("First view")).toHaveCount(0);
      await expect(tile("Second view")).toBeVisible();
      await checkFieldAction(page, "Find a photo", "Refresh photos");
    } else {
      await expect(page.getByRole("button", { name: "Add or share photos", exact: true }).locator("svg")).toBeVisible();
      await page.getByLabel("Photo source", { exact: true }).selectOption("Bluesky");
      await expect(tile("Third photo")).toHaveCount(0);
      await tile(label).click();
      await page.getByRole("dialog").getByRole("button", { name: "Cancel" }).click();
    }
    await expect(tile(label)).toBeVisible();
    expect(await records(request, entry)).toHaveLength(label === "First view" ? 0 : 1);
    await tile(label).click();
    await page.getByRole("button", { name: "Add and edit" }).click();
    const fields = page.locator("#photo-inspector .photo-fields:not([hidden])");
    await expect(fields.getByLabel("Alt text")).toHaveValue(label);
    for (const name of ["Add workflow", "Scene graph", "Replace image"]) {
      await expect(
        page.locator("#photo-inspector").getByRole("button", { name, exact: true }).locator("svg"),
      ).toBeVisible();
    }
    await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    if (label === "First view") {
      await fields.getByLabel("Alt text").fill("Riverbank");
      await fields.locator("summary", { hasText: "Exposure and EXIF" }).click();
      await fields.getByLabel("Aperture", { exact: true }).fill("5.6");
      await page.getByRole("button", { name: "Save changes", exact: true }).click();
      await expect
        .poll(async () => (await records(request, "app.graycard.photo.exif"))[0]?.value.fNumber)
        .toBe(5600000);
    }
    await page
      .getByRole("button", { name: /Back to (library )?photos/ })
      .first()
      .click();
  }
  expect(await records(request, post)).toEqual([original]);
  const saved = await records(request, entry);
  expect(saved).toHaveLength(2);
  expect(saved.map((r) => r.value.target.selector).sort()).toEqual(["/embed/images/0/image", "/embed/images/1/image"]);
  expect(saved.every((r) => !r.value.photo && !r.value.image)).toBeTruthy();
  await page.getByRole("button", { name: "Select photos", exact: true }).click();
  await tile("Riverbank").click();
  await tile("Third photo").click();
  await page.getByRole("button", { name: "Add to gallery (2)" }).click();
  await page.getByPlaceholder("Gallery title").fill("Mixed sources");
  await page.getByRole("button", { name: "Add photos", exact: true }).click();
  await expect(page.locator(".gallery-title")).toHaveText("Mixed sources");
  await expect(page.locator("#photos .photo-card")).toHaveCount(2);
  await page.getByRole("button", { name: "Back to galleries" }).click();
  await tab("photos");
  await page.getByRole("button", { name: "Select photos", exact: true }).click();
  await tile("Riverbank").click();
  await expect(page.getByRole("button", { name: "Add to gallery (1)" })).toBeVisible();
  await expect
    .poll(() =>
      page
        .locator(".photo-tile")
        .evaluateAll((nodes) => nodes.every((node) => node.scrollWidth <= node.clientWidth + 1)),
    )
    .toBeTruthy();
  await page.getByRole("button", { name: "Post selected" }).click();
  await expect(page.locator(".composer")).toBeVisible();
  const postUI = page.locator(".composer");
  for (const service of ["Bluesky", "Grain", "Zeens"])
    await postUI.getByRole("button", { name: service, exact: true }).click();
  await checkFieldAction(page, "Metadata format", "Save template on this device");
  await postUI.getByLabel("Grain gallery title").fill("Windows");
  await postUI.getByLabel("Liquid template").fill("{{ alt }} · {{ aperture }}");
  await postUI.getByRole("checkbox", { name: /Include camera/ }).check();
  await postUI.getByLabel("Bluesky text").fill("x".repeat(300));
  const publish = postUI.getByRole("button", { name: "Publish", exact: true });
  await expect(publish).toBeDisabled();
  await postUI.getByLabel("Bluesky text").fill("Reflections #believeinfilm");
  await expect(publish).toBeEnabled();
  page.once("dialog", (dialog) => dialog.accept());
  await publish.click();
  await expect(postUI).toContainText("Published to");
  expect((await records(request, "app.zeens.post"))[0].value.text).toBe("Riverbank · 5.6");
  expect((await records(request, "blue.flashes.photo.exif"))[0].value.fNumber).toBe("5.6");
  expect((await records(request, "app.zeens.postMeta"))[0].value.images[0].exif.aperture).toBe("5.6");
  expect(await records(request, "app.graycard.photo.identity")).toHaveLength(3);
  await expect(page.locator(".photo-tile")).toHaveCount(3);
  await page.getByRole("button", { name: "Review duplicate photos" }).click();
  await expect(page.locator(".match-pair")).toHaveCount(2);
  await page.getByRole("button", { name: "Accept all", exact: true }).click();
  await expect(page.locator(".photo-tile")).toHaveCount(1);
  await page.getByRole("button", { name: "Review duplicate photos" }).click();
  await page.getByText("Linked copies", { exact: true }).click();
  for (let count = 2; count <= 3; count++) {
    const manual = page.locator(
      '.composer details .row:is([data-alternate*="app.graycard.photo.entry"],[data-alternate$="/social.grain.photo/original"])',
    );
    await manual.first().getByRole("button", { name: "Unlink" }).click();
    await expect(page.locator(".photo-tile")).toHaveCount(count);
  }
  await page.goto("/?profile=alice.test");
  await expect(page.locator(".teaser")).toHaveCount(3);
  if (page.viewportSize().width < 500) await page.setViewportSize({ width: 320, height: 680 });
  const sections = page.getByRole("group", { name: "Visible sections" });
  const gear = sections.getByRole("button", { name: "Gear" });
  const refine = sections.getByRole("button", { name: "Refine" });
  await expect(gear).toBeVisible();
  await expect(sections.getByRole("button")).toHaveCount(4);
  expect((await gear.boundingBox()).y).toBeCloseTo((await refine.boundingBox()).y, 0);
  await expect(sections.locator("summary")).toHaveCount(0);
  expect(
    await sections
      .getByRole("button")
      .evaluateAll((nodes) => new Set(nodes.map((n) => n.getBoundingClientRect().y)).size),
  ).toBe(1);
  await gear.click();
  await expect(gear).toHaveAttribute("title", "Show Gear");
  expect(await gear.evaluate((node) => getComputedStyle(node, "::after").transform)).not.toBe("none");
  await expect(gear).toHaveAttribute("aria-pressed", "false");
  await page.locator(".profile-visibility").screenshot({ path: testInfo.outputPath("visibility.png"), scale: "css" });
  await gear.click();
  await page.locator(".teaser").filter({ hasText: "Mixed sources" }).click();
  const viewer = page.getByRole("dialog", { name: "Mixed sources" });
  await expect(viewer.locator("img")).toHaveAttribute("alt", "Riverbank");
  await viewer.getByRole("button", { name: "Next photo" }).click();
  await expect(viewer.locator("img")).toHaveAttribute("alt", "Third photo");
  const grain = viewer.getByRole("link", { name: "Grain" });
  await expect(grain).toHaveCSS("white-space", "nowrap");
  await expect(grain).toBeInViewport();
  expect(await viewer.evaluate((node) => node.scrollWidth <= node.clientWidth)).toBe(true);
  await page.keyboard.press("Escape");
  await expect(viewer).toHaveCount(0);
  await expect(page.locator("body")).toHaveJSProperty(
    "scrollWidth",
    await page.evaluate(() => document.documentElement.clientWidth),
  );
});
test("personal space creation, upload and editing issue no public record writes", async ({ page, request }) => {
  await request.post(pds + "/__fixture__/reset");
  const space = "at:space/" + owner + "/app.graycard.gallery.space/personal";
  const uploads = [];
  const calls = [];
  const types = ["app.graycard.gallery.space", "social.grain.actor.private", "social.grain.group.pool"];
  const requested = new Set();
  let denied = true;
  await page.route("https://public.api.bsky.app/**", (r) => r.fulfill({ json: { did: owner, handle: "alice.test" } }));
  await page.route(pds + "/xrpc/com.atproto.space.**", async (route) => {
    const url = new URL(route.request().url());
    const method = url.pathname.split(".").pop();
    if (method === "getSpace") return route.fulfill({ status: 400, json: { error: "SpaceNotFound" } });
    if (method === "getBlob")
      return route.fulfill({ contentType: "image/png", body: readFileSync("public/apple-touch-icon.png") });
    if (route.request().method() === "OPTIONS") return route.fulfill({ status: 204 });
    if (method === "listSpaces") {
      const type = url.searchParams.get("spaceType");
      const authority = url.searchParams.get("spaceDid");
      requested.add(type);
      if (denied || !types.includes(type) || authority !== (type === types[2] ? null : owner))
        return route.fulfill({ status: 403, json: { error: "InsufficientScope" } });
      if (uploads.length && type === types[2])
        return route.fulfill({ status: 403, json: { error: "InsufficientScope" } });
      return route.fulfill({ json: { spaces: uploads.length && type === types[0] ? [{ space }] : [] } });
    }
    if (method === "listRecords")
      return route.fulfill({
        json: { records: uploads.filter((w) => w.collection === url.searchParams.get("collection")) },
      });
    const input = route.request().postDataJSON();
    calls.push(input);
    if (method === "createSpace") return route.fulfill({ json: { space } });
    if (method === "applyWrites") {
      for (const w of input.writes) {
        const existing = uploads.find((r) => r.rkey === w.rkey);
        if (existing) existing.value = w.value;
        else uploads.push({ ...w, cid: "revision" });
      }
      return route.fulfill({ json: { results: [] } });
    }
    return route.fulfill({ status: 403 });
  });
  await page.goto("/");
  await page.getByRole("combobox").fill("alice.test");
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page.getByRole("heading", { name: "Library" })).toBeVisible();
  await page.locator('nav[aria-label="Primary"]:visible [data-section="galleries"]').click();
  await page.locator('[data-browser="spaces"]').click();
  const tabs = page.getByRole("navigation", { name: "Photo library" });
  await expect(tabs).toHaveCSS("border-bottom-width", "0px");
  await expect(tabs.locator('[aria-current="page"]')).toHaveText("Spaces");
  await expect(tabs.locator('[aria-current="page"]')).toHaveCSS("border-bottom-width", "2px");
  await expect(tabs.locator('[data-browser="photos"]')).toHaveCSS("border-top-width", "0px");
  await expect(tabs.locator('[data-browser="photos"]')).toHaveCSS("border-bottom-width", "0px");
  await expect(page.getByText(/denied access to Spaces/)).toBeVisible();
  await expect(page.locator('select[aria-label="Space"]')).toBeHidden();
  await expect(page.getByRole("button", { name: "Upload to space" })).toBeHidden();
  denied = false;
  requested.clear();
  await page.getByRole("button", { name: "Retry", exact: true }).click();
  await expect(page.getByText("No photo spaces found.")).toBeVisible();
  expect(requested).toEqual(new Set(types));
  await expect(page.locator('select[aria-label="Space"]')).toBeHidden();
  page.once("dialog", (d) => d.accept());
  await page.getByRole("button", { name: "Create personal space" }).click();
  await expect(page.getByRole("button", { name: "Upload to space" })).toBeEnabled();
  await checkFieldAction(page, "Space", "Upload to space");
  // One little-endian TIFF Make tag in a JPEG APP1 segment.
  const jpeg = await page.evaluate(() => document.createElement("canvas").toDataURL("image/jpeg").split(",")[1]);
  const raw = Buffer.from(jpeg, "base64");
  const make = Buffer.from(
    "ffe1002845786966000049492a000800000001000f010200060000001a000000000000004e696b6f6e00",
    "hex",
  );
  await page.locator("#photo-browser input[type=file]").setInputFiles({
    name: "private.jpg",
    mimeType: "image/jpeg",
    buffer: Buffer.concat([raw.subarray(0, 2), make, raw.subarray(2)]),
  });
  await page.locator(".composer input[placeholder='Gallery title']").fill("Private");
  await page.getByLabel("Image 1 alt text").fill("Darkroom");
  await page.getByLabel("Liquid template").fill("{{ alt }} · {{ camera }}");
  await expect(page.locator(".post-preview")).toHaveText("Darkroom · Nikon");
  const optIn = page.getByRole("checkbox", { name: /Include camera/ });
  await expect(optIn).not.toBeChecked();
  await optIn.check();
  page.once("dialog", (d) => d.accept());
  await page.getByRole("button", { name: "Publish in this space" }).click();
  await page.locator(".photo-tile").filter({ hasText: "Darkroom" }).click();
  await expect(page.getByRole("textbox", { name: "Camera make", exact: true })).toHaveValue("Nikon");
  await page.getByRole("textbox", { name: "Alt text", exact: true }).fill("Print test");
  await page.getByRole("textbox", { name: "Aperture", exact: true }).fill("11");
  await page.getByRole("button", { name: "Save in space" }).click();
  await expect(page.locator(".photo-tile")).toContainText("Print test");
  await tabs.locator('[data-browser="photos"]').click();
  await expect(tabs.locator('[aria-current="page"]')).toHaveText("Photos");
  await tabs.locator('[data-browser="spaces"]').click();
  await expect(page.getByText("Couldn’t load Grain groups.")).toBeVisible();
  await expect(page.locator('select[aria-label="Space"]')).toHaveValue(space);
  await expect(page.locator(".photo-tile")).toContainText("Print test");
  await expect(page.getByRole("button", { name: "Upload to space" })).toBeEnabled();
  expect(calls[0].policy.$type).toBe("com.atproto.personalspace.policy");
  expect(calls.slice(1).every((call) => call.space === space)).toBe(true);
  expect(uploads.find((r) => r.collection === "app.graycard.photo.exif").value.fNumber).toBe(11000000);
  for (const ns of [
    entry,
    "app.graycard.photo.exif",
    "app.graycard.photo.identity",
    "app.graycard.gallery.album",
    "social.grain.photo",
    post,
  ])
    expect(await records(request, ns)).toHaveLength(0);
});

test("one photo can be posted to separate accounts and a failed account retried independently", async ({
  page,
  request,
}) => {
  const { seed, blob, image } = await fixture(request);
  await page.route(pds + "/xrpc/com.atproto.sync.getBlob**", (route) =>
    route.fulfill({ contentType: "image/png", body: image }),
  );
  await seed("social.grain.photo", { photo: blob, alt: "Lake at dusk" });
  await page.route("https://public.api.bsky.app/**", (r) => r.fulfill({ json: { did: owner, handle: "alice.test" } }));
  await page.goto("/");
  await page.getByRole("combobox").fill("alice.test");
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page.getByRole("heading", { name: "Library" })).toBeVisible();
  await page.locator('nav[aria-label="Primary"]:visible [data-section="galleries"]').click();
  await page.getByRole("button", { name: /Lake at dusk/ }).click();
  await expect(page.locator("#photo-inspector .photo-publications")).toContainText("Grain");
  await page.getByRole("button", { name: "Share photo" }).click();
  const editor = page.locator(".composer");
  for (const service of ["Grain", "Bluesky"]) await editor.getByRole("button", { name: service, exact: true }).click();
  await editor.getByLabel("Grain gallery title").fill("Dusk");
  await editor.getByLabel("Bluesky text").fill("Last light");
  await editor.getByRole("button", { name: "Add another account" }).click();
  await page.route("**/app.bsky.actor.searchActorsTypeahead**", (route) =>
    route.fulfill({ json: { actors: [{ handle: "photo.test" }] } }),
  );
  const handle = editor.getByRole("combobox", { name: "Account handle" });
  await handle.fill("pho");
  await expect(handle).toHaveAttribute("aria-expanded", "true");
  await handle.press("ArrowDown");
  await handle.press("Enter");
  await expect(handle).toHaveValue("photo.test");
  await expect(handle).toHaveAttribute("aria-expanded", "false");
  await editor.getByRole("button", { name: "Sign in", exact: true }).click();
  const bluesky = editor.getByRole("group", { name: "Post to Bluesky as" });
  await bluesky.getByRole("button", { name: "All accounts" }).click();
  for (const handle of ["@alice.test", "@photo.test"])
    await expect(bluesky.getByRole("button", { name: handle })).toHaveAttribute("aria-pressed", "true");
  await bluesky.getByRole("button", { name: "@alice.test" }).click();
  await bluesky.getByRole("button", { name: "Use by default" }).click();
  await expect(editor.getByLabel("Bluesky text")).toHaveValue("Last light");
  await editor
    .locator(".destination-accounts")
    .screenshot({ path: test.info().outputPath("post-as.png"), scale: "css" });
  let fail = true;
  const writes = [];
  await page.route("**/xrpc/com.atproto.repo.applyWrites", async (route) => {
    const body = route.request().postDataJSON();
    if (body.repo === "did:plc:photo") {
      writes.push(body);
      if (fail) {
        fail = false;
        return route.fulfill({ status: 503, json: { error: "Unavailable", message: "Try again" } });
      }
    }
    return route.continue();
  });
  const confirmations = [];
  page.on("dialog", async (d) => {
    confirmations.push(d.message());
    await d.accept();
  });
  const collection = "app.graycard.photo.destination";
  const space = "at:space/" + owner + "/app.graycard.photo.destinations/self";
  const privateRecords = [];
  let available = false,
    created = false;
  await page.route(pds + "/xrpc/com.atproto.space.**", async (route) => {
    if (route.request().method() === "OPTIONS") return route.fulfill({ status: 204 });
    if (!available) return route.fulfill({ status: 501, json: { error: "MethodNotImplemented" } });
    const url = new URL(route.request().url());
    const method = url.pathname.split(".").pop();
    const policy = { $type: "com.atproto.personalspace.policy" };
    if (method === "getSpace") {
      expect(url.searchParams.get("space")).toBe(space);
      return created
        ? route.fulfill({ json: { space, policy } })
        : route.fulfill({ status: 400, json: { error: "SpaceNotFound" } });
    }
    if (method === "listRecords") {
      expect(url.searchParams.get("collection")).toBe(collection);
      return route.fulfill({ json: { records: privateRecords } });
    }
    const body = route.request().postDataJSON();
    if (method === "createSpace") {
      expect(body).toEqual({ spaceType: "app.graycard.photo.destinations", skey: "self", policy });
      created = true;
      return route.fulfill({ json: { space } });
    }
    expect(method).toBe("applyWrites");
    expect(body.space).toBe(space);
    expect(body.repo).toBe(owner);
    privateRecords.push(...body.writes);
    return route.fulfill({ json: { results: [] } });
  });
  await editor.getByRole("button", { name: "Publish", exact: true }).click();
  await editor.getByRole("button", { name: "Retry unconfirmed posts" }).click();
  await expect(editor.getByRole("heading", { level: 2 })).toContainText("Published to");
  expect(confirmations[0]).toContain("Grain · @alice.test");
  expect(confirmations[0]).toContain("Bluesky · @photo.test");
  expect(confirmations[1]).not.toContain("alice.test");
  expect(writes).toHaveLength(2);
  expect(writes[0]).toEqual(writes[1]);
  expect(JSON.stringify(writes)).not.toContain(owner);
  expect(await records(request, post)).toHaveLength(0);
  expect(await records(request, "social.grain.gallery")).toHaveLength(1);
  const second = await request.get(pds + "/xrpc/com.atproto.repo.listRecords", {
    params: { repo: "did:plc:photo", collection: post },
  });
  expect((await second.json()).records[0].value.text).toContain("Last light");
  await page.getByRole("button", { name: "Close composer" }).click();
  const visibility = page.locator(".photo-link-visibility");
  await expect(visibility).toContainText("Bluesky");
  await expect(visibility).toContainText("Only on this device");
  expect(await records(request, collection)).toHaveLength(0);
  available = true;
  await page.reload();
  await expect(visibility).toContainText("Private");
  expect(privateRecords).toHaveLength(1);
  expect(privateRecords[0].value).toMatchObject({
    $type: collection,
    photo: "at://" + owner + "/social.grain.photo/original",
    service: post,
    account: "did:plc:photo",
    selector: "/embed/images/0/image",
  });
  expect(privateRecords[0].value.publication).toContain("at://did:plc:photo/app.bsky.feed.post/");
  await page.evaluate((did) => localStorage.removeItem("hypo:destinations:" + did), owner);
  await page.reload();
  await expect(visibility).toContainText("Private");
  expect(privateRecords).toHaveLength(1);
  expect(await records(request, collection)).toHaveLength(0);
  await visibility.getByRole("button", { name: "Make public" }).click();
  await expect(visibility).toContainText("Public link");
  expect((await records(request, collection)).map((r) => r.value)).toEqual([privateRecords[0].value]);
  await visibility.getByRole("button", { name: "Remove public link" }).click();
  await expect(visibility).toContainText("Private");
  expect(await records(request, collection)).toHaveLength(0);
  await page
    .getByRole("button", { name: /Back to (library )?photos/ })
    .first()
    .click();
  await expect(page.getByRole("button", { name: /Lake at dusk|Dusk/ }).first()).toBeVisible();
  await page.getByRole("button", { name: "Add or share photos", exact: true }).click();
  await page.getByRole("button", { name: "Write a post without photos" }).click();
  await editor.getByRole("button", { name: "Bluesky", exact: true }).click();
  await expect(bluesky.getByRole("button", { name: "@photo.test" })).toHaveAttribute("aria-pressed", "true");
  await expect(bluesky.getByRole("button", { name: "@alice.test" })).toHaveAttribute("aria-pressed", "false");
});

test("guided setup can start with photos, preview metadata and remember different accounts", async ({
  page,
  request,
}, testInfo) => {
  await fixture(request);
  await page.route("https://public.api.bsky.app/**", (r) => r.fulfill({ json: { did: owner, handle: "alice.test" } }));
  await page.goto("/");
  await page.getByRole("combobox").fill("alice.test");
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page.getByRole("heading", { name: "Library" })).toBeVisible();
  await page.locator("#account-btn:visible, #bottom-account:visible").first().click();
  await page.getByRole("menuitem", { name: "Guided setup" }).click();
  const wizard = page.getByRole("dialog", { name: "Set up Hypo" });
  await expect(wizard).toBeVisible();
  const equipment = wizard.getByRole("button", { name: "Set up equipment" });
  await equipment.hover();
  const row = await equipment.boundingBox();
  const label = await equipment.locator("strong").boundingBox();
  const title = await wizard.locator(".wizard-title").boundingBox();
  expect(label.x - row.x).toBeGreaterThanOrEqual(8);
  expect(label.x).toBeCloseTo(title.x, 0);
  expect(await wizard.evaluate((node) => node.scrollWidth <= node.clientWidth)).toBe(true);
  await wizard.screenshot({ path: testInfo.outputPath("setup-start.png"), scale: "css" });
  await wizard.getByRole("button", { name: /Start with photos/ }).click();
  const guide = page.locator(".wizard");
  await guide.getByRole("button", { name: "Next" }).click();
  await guide.getByRole("button", { name: "Add another account" }).click();
  await page.route("**/app.bsky.actor.searchActorsTypeahead**", (route) =>
    route.fulfill({ json: { actors: [{ handle: "photo.test" }] } }),
  );
  const handle = guide.getByRole("combobox", { name: "Account handle" });
  await expect(handle).toBeFocused();
  await handle.fill("@pho");
  const suggestion = guide.getByRole("option", { name: "photo.test" });
  await expect(suggestion).toBeVisible();
  if (testInfo.project.use.hasTouch) await suggestion.tap();
  else await suggestion.click();
  await expect(handle).toHaveValue("photo.test");
  await guide.getByRole("button", { name: "Sign in" }).click();
  const bsky = guide.getByRole("group", { name: "Bluesky" });
  await bsky.getByRole("button", { name: "@photo.test" }).click();
  await bsky.getByRole("button", { name: "@alice.test" }).click();
  await expect(guide).toBeVisible();
  await guide.screenshot({ path: testInfo.outputPath("posting-accounts.png"), scale: "css" });
  await guide.getByText("Try a caption with sample data").click();
  await guide.getByLabel("Sample caption").fill("Still water");
  await expect(guide.locator(".sample-caption")).toContainText("Still water");
  await guide.getByLabel("Sample format").selectOption("Film and processing");
  await expect(guide.locator(".sample-caption")).toContainText("Tri-X");
  expect(await guide.evaluate((el) => el.scrollWidth <= el.clientWidth + 1)).toBe(true);
  await guide.getByRole("button", { name: "Continue" }).click();
  await guide.getByRole("button", { name: "Review" }).click();
  await expect(guide.locator(".wizard-post-summary").filter({ hasText: "Bluesky" })).toContainText("@photo.test");
  await guide.getByRole("button", { name: "Open photos" }).click();
  await expect(page.getByRole("button", { name: "Add or share photos", exact: true })).toBeVisible();
  expect(await records(request, post)).toHaveLength(0);
});

test("a photographer can set up a digital library without film gear or publishing workflows", async ({
  page,
  request,
}) => {
  await fixture(request);
  await page.route("https://public.api.bsky.app/**", (r) => r.fulfill({ json: { did: owner, handle: "alice.test" } }));
  await page.goto("/");
  await page.getByRole("combobox").fill("alice.test");
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page.getByRole("heading", { name: "Library" })).toBeVisible();
  await page.locator("#account-btn:visible,#bottom-account:visible").first().click();
  await page.getByRole("menuitem", { name: "Guided setup" }).click();
  const guide = page.locator(".wizard");
  await guide.getByRole("button", { name: "Set up equipment" }).click();
  await guide.locator(".wizard-practice").filter({ hasText: "Digital" }).click();
  const next = guide.getByRole("button", { name: "Next", exact: true });
  for (const heading of ["Add your cameras", "Add your lenses", "Add useful extras", "Choose reusable workflows"]) {
    await next.click();
    await expect(guide.locator(".wizard-title")).toHaveText(heading);
  }
  await expect(guide.locator(".wizard-choice input:checked")).toHaveCount(0);
  await guide.locator(".wizard-choice").first().click();
  await guide.locator(".wizard-choice").first().click();
  await next.click();
  await guide.getByRole("button", { name: "Back" }).click();
  await expect(guide.locator(".wizard-choice input:checked")).toHaveCount(0);
  await page.keyboard.press("Escape");
  await expect(guide).toHaveCount(0);
});

test("account suggestions float and a Grain photo can be matched to an unsaved Bluesky image", async ({
  page,
  request,
}) => {
  const { seed, blob } = await fixture(request);
  const grain = await seed("social.grain.photo", { photo: blob, alt: "" });
  const gallery = await seed("social.grain.gallery", { title: "Ford" });
  await seed("social.grain.gallery.item", { gallery: gallery.uri, item: grain.uri, position: 0 });
  await seed(post, {
    text: "Truck",
    embed: { $type: "app.bsky.embed.images", images: [{ image: blob, alt: "Ford grille" }] },
  });
  await page.route("https://public.api.bsky.app/**", (r) => r.fulfill({ json: { did: owner, handle: "alice.test" } }));
  await page.goto("/");
  await page.getByRole("combobox").fill("alice.test");
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page.getByRole("heading", { name: "Library" })).toBeVisible();
  await page.locator("#account-btn:visible, #bottom-account:visible").first().click();
  await page.getByRole("menuitem", { name: "Accounts" }).click();
  const dialog = page.getByRole("dialog", { name: "Accounts" });
  await dialog.getByRole("button", { name: "Add another account" }).click();
  await page.route("**/app.bsky.actor.searchActorsTypeahead**", (r) =>
    r.fulfill({ json: { actors: [{ handle: "photo.test" }] } }),
  );
  const input = dialog.getByRole("combobox", { name: "Account handle" });
  await input.focus();
  const before = await dialog.boundingBox();
  await input.fill("pho");
  const option = dialog.getByRole("option", { name: "photo.test" });
  await expect(option).toBeVisible();
  expect((await dialog.boundingBox()).height).toBeCloseTo(before.height, 0);
  await option.click();
  await expect(input).toHaveValue("photo.test");
  await dialog.getByRole("button", { name: "Done" }).click();
  await page.locator('nav[aria-label="Primary"]:visible [data-section="galleries"]').click();
  await expect(page.locator(".photo-tile")).toHaveCount(2);
  const ford = page.getByRole("button", { name: /Ford · Posted on Grain/ });
  await expect(ford).toBeVisible();
  await expect(ford).toHaveText("");
  await page.getByRole("button", { name: "Review duplicate photos" }).click();
  const pair = page.locator(".match-pair");
  await expect(pair).toContainText("Bluesky");
  await expect(pair).toContainText("Grain");
  expect(await records(request, entry)).toHaveLength(0);
  await pair.getByRole("button", { name: "Link these photos" }).click();
  await expect(page.locator(".photo-tile")).toHaveCount(1);
  await ford.click();
  await expect(page.locator(".photo-publications")).toContainText("Grain");
  await expect(page.locator(".photo-publications")).toContainText("Bluesky");
});

test("two accounts can share a setup without changing the active account or publishing", async ({ page, request }) => {
  await fixture(request);
  const other = "did:plc:photo";
  const collection = "app.graycard.catalog.filmStock";
  const result = await request.post(pds + "/xrpc/com.atproto.repo.createRecord", {
    data: {
      repo: other,
      collection,
      record: { $type: collection, brand: "Kodak", name: "Gold 200", iso: 200, createdAt: new Date().toISOString() },
    },
  });
  expect(result.ok()).toBeTruthy();
  await page.route("https://public.api.bsky.app/**", (r) => r.fulfill({ json: { did: owner, handle: "alice.test" } }));
  await page.goto("/");
  await page.evaluate(
    (did) => localStorage.setItem("hypo:onboarding:v2:" + did, JSON.stringify({ version: 2, status: "dismissed" })),
    owner,
  );
  await page.getByRole("combobox").fill("alice.test");
  await page.getByRole("button", { name: "Sign in" }).click();
  async function openAccounts() {
    await expect(page.locator(".library-inventory")).toBeVisible();
    await page.locator("#account-btn:visible,#bottom-account:visible").first().click();
    await page.getByRole("menuitem", { name: "Accounts" }).click();
  }
  await openAccounts();
  const inventory = await page.locator(".library-inventory").textContent();
  const dialog = page.getByRole("dialog", { name: "Accounts" });
  await dialog.getByRole("button", { name: "Add another account" }).click();
  await dialog.getByLabel("Account handle").fill("photo.test");
  await dialog.getByRole("button", { name: "Sign in" }).click();
  const selector = dialog.getByLabel("Setup for @alice.test");
  await selector.selectOption(other);
  await expect(dialog.getByLabel(/Include rolls/)).not.toBeChecked();
  expect(await dialog.evaluate((el) => el.scrollWidth <= el.clientWidth + 1)).toBe(true);
  await dialog.screenshot({ path: test.info().outputPath("share-setup.png"), scale: "css" });
  await dialog.getByRole("button", { name: "Use shared setup" }).click();
  await expect(page.getByText(/Equipment and workflows saved to @photo.test/)).toBeVisible();
  await expect(page.locator(".library-inventory")).toContainText("Film stocks");
  await openAccounts();
  await expect(selector).toHaveValue(other);
  await dialog.getByRole("button", { name: "Public profile settings" }).click();
  const listing = page.getByRole("dialog", { name: "Publish to Discover" });
  const publicSetup = listing.getByLabel("Public equipment and workflows");
  await expect(publicSetup).toHaveValue("");
  await publicSetup.selectOption(other);
  await listing.getByRole("button", { name: "Cancel" }).click();
  await openAccounts();
  await dialog.getByLabel(/Include rolls/).check();
  await dialog.getByRole("button", { name: "Use shared setup" }).click();
  await expect(page.getByText(/workflows and activity saved to @photo.test/)).toBeVisible();
  await openAccounts();
  await selector.selectOption(owner);
  await dialog.getByRole("button", { name: "Use my own setup" }).click();
  await expect(page.locator(".library-inventory")).toHaveText(inventory);
  expect(await records(request, "app.graycard.setup")).toHaveLength(0);
  expect(await records(request, collection)).toHaveLength(0);
  expect(await page.evaluate(() => localStorage.getItem("hypo:library-account"))).toBe(owner);
});
