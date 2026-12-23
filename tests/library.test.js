import { describe, it, expect, beforeEach, vi } from "vitest";
import {
  initLibrary,
  getStore,
  refreshStore,
  openLibrary,
  openAddGear,
  openEditGear,
  renderLibrary,
  openRolls,
  openSessions,
  effectiveShootGear,
} from "../src/ui/library.js";
import { NS } from "../src/graycard.js";
import { PRESETS } from "../src/data/presets.js";
import { mockAgent } from "./setup.js";

let agent;
beforeEach(async () => {
  document.body.innerHTML = "";
  agent = mockAgent();
  initLibrary({ agent, did: "did:plc:test" });
  await refreshStore(); // empty store from the mock agent
});

const labelInput = (root, prefix) => {
  const lab = [...root.querySelectorAll("label.field")].find((l) =>
    l.querySelector("span")?.textContent.startsWith(prefix),
  );
  return lab?.querySelector("input, select, textarea");
};

describe("Library PDS refresh", () => {
  it("rechecks remote collections when Library is reopened", async () => {
    const did = "did:plc:library-reopen-refresh";
    const stockUri = `at://${did}/${NS.catalog.filmStock}/trix`;
    const stockpileUri = `at://${did}/${NS.instance.filmStockpile}/batch-2241`;
    const remote = new Map();
    agent.com.atproto.repo.listRecords = vi.fn(async ({ collection }) => ({
      data: { records: remote.get(collection) || [] },
    }));
    initLibrary({ agent, did });
    await refreshStore();

    remote.set(NS.catalog.filmStock, [
      {
        uri: stockUri,
        cid: "cid-stock",
        value: {
          $type: NS.catalog.filmStock,
          brand: "Kodak",
          name: "Tri-X 400",
          createdAt: "2026-10-24T18:15:48.446Z",
        },
      },
    ]);
    remote.set(NS.instance.filmStockpile, [
      {
        uri: stockpileUri,
        cid: "cid-stockpile",
        value: {
          $type: NS.instance.filmStockpile,
          stock: stockUri,
          quantity: 11,
          createdAt: "2026-10-24T18:15:48.966Z",
        },
      },
    ]);
    remote.set(NS.catalog.devRecipe, [
      {
        uri: `at://${did}/${NS.catalog.devRecipe}/d76-trix`,
        cid: "cid-recipe",
        value: {
          filmMake: "Kodak",
          filmName: "Tri-X 400",
          developerName: "D-76",
          createdAt: "2026-10-24T18:15:49.000Z",
        },
      },
    ]);
    const body = document.createElement("div");
    body.id = "library-body";
    body.dataset.tab = "film";
    document.body.append(body);

    await openLibrary();

    expect(body.textContent).toContain("Kodak Tri-X 400");
    expect(body.textContent).toContain("×11");
    expect(getStore().catalog.devRecipe).toHaveLength(1);
  });

  it("shows cached rolls while a new library context checks for remote changes", async () => {
    const did = "did:plc:rolls-snapshot";
    const collection = NS.instance.filmRoll;
    let release;
    const paused = new Promise((resolve) => {
      release = resolve;
    });
    let slow = false;
    agent.com.atproto.repo.listRecords = vi.fn(async ({ collection: requested }) => {
      if (slow && requested === collection) await paused;
      return {
        data: {
          records:
            requested === collection
              ? [
                  {
                    uri: "at://" + did + "/" + collection + "/1",
                    cid: slow ? "new" : "old",
                    value: {
                      label: slow ? "New roll" : "Saved roll",
                      status: "loaded",
                      createdAt: "2026-10-25T12:00:00.000Z",
                    },
                  },
                ]
              : [],
        },
      };
    });
    initLibrary({ agent, did });
    await refreshStore();
    initLibrary({ agent, did });
    const body = document.createElement("div");
    body.id = "rolls-body";
    document.body.append(body);
    slow = true;
    const opening = openRolls();
    expect(body.getAttribute("aria-busy")).toBe("true");
    try {
      await vi.waitFor(() => expect(body.textContent).toContain("Saved roll"));
    } finally {
      release();
    }
    await opening;
    expect(body.textContent).toContain("New roll");
    expect(body.hasAttribute("aria-busy")).toBe(false);
    expect(body.querySelector(".load-phase")).toBeNull();
  });

  it("refreshes the shared store before opening Rolls", async () => {
    const did = "did:plc:rollsreopenrefresh000001";
    const collection = NS.instance.filmRoll;
    const remote = new Map();
    agent.com.atproto.repo.listRecords = vi.fn(async ({ collection: requested }) => ({
      data: { records: remote.get(requested) || [] },
    }));
    initLibrary({ agent, did });
    await refreshStore();
    remote.set(collection, [
      {
        uri: `at://${did}/${collection}/new-roll`,
        cid: "cid-new-roll",
        value: { label: "New remote roll", createdAt: "2026-10-25T12:00:00.000Z" },
      },
    ]);
    const body = document.createElement("div");
    body.id = "rolls-body";
    document.body.append(body);

    await openRolls();

    expect(getStore().instance.filmRoll.map((record) => record.value.label)).toContain("New remote roll");
  });

  it("refreshes the shared store before opening Sessions", async () => {
    const did = "did:plc:sessionsreopenrefresh0001";
    const collection = NS.session.capture;
    const remote = new Map();
    agent.com.atproto.repo.listRecords = vi.fn(async ({ collection: requested }) => ({
      data: { records: remote.get(requested) || [] },
    }));
    initLibrary({ agent, did });
    await refreshStore();
    remote.set(collection, [
      {
        uri: `at://${did}/${collection}/new-session`,
        cid: "cid-new-session",
        value: { name: "New remote session", createdAt: "2026-10-25T12:00:00.000Z" },
      },
    ]);
    const body = document.createElement("div");
    body.id = "sessions-body";
    document.body.append(body);

    await openSessions();

    expect(getStore().shoots.map((record) => record.value.name)).toContain("New remote session");
  });
});

describe("openAddGear — the add-gear form (types hidden)", () => {
  it("offers enlarger makers only from the sourced catalog and saves Omega B-22", async () => {
    openAddGear("enlarger", () => {});
    const modal = document.querySelector(".modal");
    const make = labelInput(modal, "Make");
    make.value = "Ome";
    make.dispatchEvent(new Event("input", { bubbles: true }));
    expect(modal.querySelector(".ac-menu")?.textContent).toContain("Omega");
    expect(modal.querySelector(".ac-menu")?.textContent).not.toContain("Nikon");
    make.value = "Omega";
    const model = labelInput(modal, "Model");
    model.value = "B-22";
    model.dispatchEvent(new Event("input", { bubbles: true }));
    expect(labelInput(modal, "Max negative format").value).toBe("6x6");
    expect(labelInput(modal, "Head / light source").value).toBe("condenser");
    [...modal.querySelectorAll("button")].find((button) => button.textContent === "Save").click();
    await vi.waitFor(() => expect(agent.created).toHaveLength(2));
    expect(agent.created[0].record).toMatchObject({ make: "Omega", model: "B-22", maxFormat: "6x6" });
    expect(agent.created[0].record.datasheet?.url).toMatch(/01787\.pdf$/);
    expect(agent.created[0].record.documents).toHaveLength(1);
    expect(agent.created[1].record.type).toBe("at://did:plc:test/app.graycard.catalog.enlargerType/rk1");
  });

  it("saves an enlarging lens with a schema-native aperture measure", async () => {
    openAddGear("enlargingLens", () => {});
    const modal = document.querySelector(".modal");
    labelInput(modal, "Make").value = "Rodenstock";
    const model = labelInput(modal, "Model");
    model.value = "Rodagon 80mm f/4";
    model.dispatchEvent(new Event("input", { bubbles: true }));
    expect(labelInput(modal, "Max aperture").value).toBe("4");
    expect(labelInput(modal, "Covers format").value).toBe("6x7");
    [...modal.querySelectorAll("button")].find((button) => button.textContent === "Save").click();
    await vi.waitFor(() => expect(agent.created).toHaveLength(2));
    expect(agent.created[0].record).toMatchObject({
      make: "Rodenstock",
      model: "Rodagon 80mm f/4",
      maxAperture: { value: 4_000_000, unit: "f-number", scale: 1_000_000 },
    });
    expect(agent.created[0].record.documents).toHaveLength(1);
    expect(agent.created[1].record.type).toBe("at://did:plc:test/app.graycard.catalog.enlargingLensType/rk1");
  });

  it("keeps sourced darkroom specifications when guided setup hides technical fields", async () => {
    openAddGear("enlargingLens", () => {}, {}, null, { guided: true });
    const modal = document.querySelector(".modal");
    expect(modal.querySelector(".technical-specs")).toBeNull();
    labelInput(modal, "Make").value = "Rodenstock";
    const model = labelInput(modal, "Model");
    model.value = "Rodagon 80mm f/4";
    model.dispatchEvent(new Event("input", { bubbles: true }));
    [...modal.querySelectorAll("button")].find((button) => button.textContent === "Save").click();
    await vi.waitFor(() => expect(agent.created).toHaveLength(2));
    expect(agent.created[0].record.maxAperture).toEqual({
      value: 4_000_000,
      unit: "f-number",
      scale: 1_000_000,
    });
    expect(agent.created[0].record.documents).toHaveLength(1);
    expect(agent.created[0].record.specSources).toHaveLength(1);
  });

  it("round-trips an existing enlarging lens aperture without changing its unit or scale", async () => {
    const typeUri = "at://did:plc:test/app.graycard.catalog.enlargingLensType/lens-type";
    const instanceUri = "at://did:plc:test/app.graycard.instance.enlargingLens/lens-copy";
    initLibrary({
      agent,
      did: "did:plc:test",
      store: {
        catalog: {
          enlargingLensType: [
            {
              uri: typeUri,
              rkey: "lens-type",
              cid: "type-cid",
              value: {
                make: "Rodenstock",
                model: "Rodagon 80mm f/4",
                maxAperture: { value: 4_000_000, unit: "f-number", scale: 1_000_000 },
                createdAt: "2026-10-30T00:00:00.000Z",
              },
            },
          ],
        },
        instance: { enlargingLens: [] },
      },
    });
    openEditGear(
      "enlargingLens",
      {
        uri: instanceUri,
        rkey: "lens-copy",
        cid: "instance-cid",
        value: { type: typeUri, nickname: "My Rodagon", createdAt: "2026-10-30T00:00:00.000Z" },
      },
      () => {},
    );
    const modal = document.querySelector(".modal");
    expect(labelInput(modal, "Max aperture").value).toBe("4");
    labelInput(modal, "Covers format").value = "6x7";
    labelInput(modal, "Nickname").value = "My 80mm Rodagon";
    [...modal.querySelectorAll("button")].find((button) => button.textContent === "Save").click();
    await vi.waitFor(() => expect(agent.put.length).toBeGreaterThan(0));
    const typeWrite = agent.put.find((entry) => entry.collection === NS.catalog.enlargingLensType);
    expect(typeWrite.record.maxAperture).toEqual({ value: 4_000_000, unit: "f-number", scale: 1_000_000 });
    expect(agent.put.find((entry) => entry.collection === NS.instance.enlargingLens)?.record.nickname).toBe(
      "My 80mm Rodagon",
    );
  });

  it("splits camera into 'which camera' identity and 'your copy', never says 'type'", () => {
    openAddGear("camera", () => {});
    const modal = document.querySelector(".modal");
    const subs = [...modal.querySelectorAll(".modal-sub")].map((s) => s.textContent);
    expect(subs[0]).toMatch(/which camera/i);
    // identity first, your copy after; the model's shared picture/datasheet
    // section sits between them, so assert order rather than exact position.
    const mine = subs.findIndex((s) => /your copy/i.test(s));
    expect(mine).toBeGreaterThan(0);
    expect(modal.textContent).not.toMatch(/\btype\b/i);
    // identity fields present
    expect(labelInput(modal, "Make")).toBeTruthy();
    expect(labelInput(modal, "Model")).toBeTruthy();
    // custom (not native datalist) autocomplete wired on make + preset field
    expect(modal.querySelector("input[list]")).toBeFalsy();
    expect(modal.querySelectorAll(".ac-menu").length).toBeGreaterThanOrEqual(2);
  });

  it("renders human-labelled enum menus (mount names keep proper casing)", () => {
    openAddGear("camera", () => {});
    const mount = labelInput(document.querySelector(".modal"), "Mount");
    const opts = [...mount.options].map((o) => o.textContent);
    expect(opts).toContain("Nikon F");
    expect(opts).not.toContain("nikon f");
  });

  it("puts the reserve count on the stockpile, and shot fields on the roll", () => {
    openAddGear("filmStockpile", () => {});
    let modal = document.querySelector(".modal");
    expect(labelInput(modal, "How many rolls in reserve")).toBeTruthy();
    [...modal.querySelectorAll("button")].find((b) => b.textContent === "Cancel")?.click();

    openAddGear("filmRoll", () => {});
    modal = document.querySelector(".modal");
    expect(labelInput(modal, "Status")).toBeTruthy();
    expect(labelInput(modal, "Shot at ISO (push/pull)")).toBeTruthy();
    expect(labelInput(modal, "Lab")).toBeTruthy();
    expect(labelInput(modal, "How many rolls in reserve")).toBeFalsy(); // reserve lives on the stockpile now
  });

  it("treats a lab as a service provider with an optional account, not an owned copy", () => {
    openAddGear("labAccount", () => {});
    const modal = document.querySelector(".modal");
    const subs = [...modal.querySelectorAll(".modal-sub")].map((section) => section.textContent);

    expect(subs).toContain("Which lab?");
    expect(subs).toContain("My account (optional)");
    expect(subs).not.toContain("Picture and datasheet");
    expect(subs.some((section) => /your copy/i.test(section))).toBe(false);
    expect(labelInput(modal, "Account ID")).toBeTruthy();
    expect(labelInput(modal, "Datasheet")).toBeFalsy();
    expect(labelInput(modal, "Photo")).toBeFalsy();
    expect(modal.textContent).not.toContain("Technical specifications");
  });

  it("autofills mount + format from the picked model (make-conditioned)", () => {
    openAddGear("camera", () => {});
    const modal = document.querySelector(".modal");
    const make = labelInput(modal, "Make");
    const model = labelInput(modal, "Model");
    const mount = labelInput(modal, "Mount");
    const format = labelInput(modal, "Format");
    make.value = "Nikon";
    make.dispatchEvent(new Event("input"));
    model.value = "Z6 II";
    model.dispatchEvent(new Event("input"));
    expect(mount.value).toBe("Nikon Z");
    expect(format.value).toBe("full-frame-digital");
  });

  it("round-trips schema-scaled shutter specifications through display controls", async () => {
    const preset = PRESETS.cameraType.items.find((item) => item.make === "Canon" && item.model === "F-1");
    expect(preset.minShutterSpeed).toBe(500);
    expect(preset.shutterSpeedSteps?.length).toBeGreaterThan(2);
    openAddGear("camera", () => {});
    const modal = document.querySelector(".modal");
    labelInput(modal, "Make").value = "Canon";
    const model = labelInput(modal, "Model");
    model.value = "F-1";
    model.dispatchEvent(new Event("input", { bubbles: true }));
    expect(labelInput(modal, "Fastest shutter").value).toBe("1/2000");
    expect(labelInput(modal, "Shutter steps").value).toContain("1/2000");
    [...modal.querySelectorAll("button")].find((b) => b.textContent === "Save").click();
    await vi.waitFor(() => expect(agent.created.length).toBe(2));
    const type = agent.created.find((entry) => entry.collection === NS.catalog.cameraType);
    expect(type.record.minShutterSpeed).toBe(500);
    expect(type.record.shutterSpeedSteps).toEqual(preset.shutterSpeedSteps);
  });

  it("auto-creates the catalog type behind the instance on save", async () => {
    const onDone = vi.fn();
    openAddGear("camera", onDone);
    const modal = document.querySelector(".modal");
    labelInput(modal, "Make").value = "Leica";
    labelInput(modal, "Model").value = "M6";
    [...modal.querySelectorAll("button")].find((b) => b.textContent === "Save").click();

    await vi.waitFor(() => expect(agent.created.length).toBe(2));
    expect(agent.created[0].collection).toBe(NS.catalog.cameraType);
    expect(agent.created[1].collection).toBe(NS.instance.camera);
    // the instance points at the freshly-created type
    const typeUri = "at://did:plc:test/app.graycard.catalog.cameraType/rk1";
    expect(agent.created[1].record.type).toBe(typeUri);
    await vi.waitFor(() => expect(onDone).toHaveBeenCalled());
  });

  it("stores camera alternative names as a deduplicated string array", async () => {
    openAddGear("camera", () => {});
    const modal = document.querySelector(".modal");
    labelInput(modal, "Make").value = "Leica";
    labelInput(modal, "Model").value = "M6";
    labelInput(modal, "Alternative names").value = "M6 Classic\nLeica M6 Classic, M6 Classic";
    [...modal.querySelectorAll("button")].find((button) => button.textContent === "Save").click();

    await vi.waitFor(() => expect(agent.created.length).toBe(2));
    const type = agent.created.find((entry) => entry.collection === NS.catalog.cameraType);
    expect(type.record.alternativeNames).toEqual(["M6 Classic", "Leica M6 Classic"]);
  });

  it("saves a picture and datasheet link onto the catalog type, not the copy", async () => {
    openAddGear("camera", () => {});
    const modal = document.querySelector(".modal");
    labelInput(modal, "Make").value = "Leica";
    labelInput(modal, "Model").value = "M6";
    labelInput(modal, "Picture link").value = "https://leica.example/m6-box.jpg";
    labelInput(modal, "Datasheet link").value = "https://leica.example/m6.pdf";
    [...modal.querySelectorAll("button")].find((b) => b.textContent === "Save").click();

    await vi.waitFor(() => expect(agent.created.length).toBe(2));
    const type = agent.created[0];
    expect(type.collection).toBe(NS.catalog.cameraType);
    expect(type.record.image).toEqual({ url: "https://leica.example/m6-box.jpg" });
    expect(type.record.datasheet).toEqual({ url: "https://leica.example/m6.pdf" });
    // the model's assets must not leak onto the user's own copy
    expect(agent.created[1].record.image).toBeUndefined();
    expect(agent.created[1].record.datasheet).toBeUndefined();
  });

  it.each([
    ["camera", "cameraType", "Make", "Nikon", "Model", "F3"],
    ["lens", "lensType", "Make", "Canon", "Model", "Canon EF 50mm f/1.8 STM"],
    ["chemistry", "chemistryType", "Brand", "Kodak", "Name", "D-76"],
    ["chemistry", "chemistryType", "Brand", "Ilford", "Name", "Ilfostop"],
    ["filmRoll", "filmStock", "Brand", "Kodak", "Name", "Portra 400"],
  ])(
    "persists the selected %s preset's manufacturer datasheet as an assetRef",
    async (kind, typeKind, makeLabel, make, primaryLabel, primary) => {
      const preset = PRESETS[typeKind].items.find(
        (item) => (item.make || item.brand) === make && (item.model || item.name) === primary,
      );
      expect(preset?.datasheetUrl).toMatch(/^https:\/\//);

      openAddGear(kind, () => {});
      const modal = document.querySelector(".modal");
      labelInput(modal, makeLabel).value = make;
      const primaryInput = labelInput(modal, primaryLabel);
      primaryInput.value = primary;
      primaryInput.dispatchEvent(new Event("input", { bubbles: true }));
      [...modal.querySelectorAll("button")].find((b) => b.textContent === "Save").click();

      await vi.waitFor(() => expect(agent.created.length).toBe(2));
      const type = agent.created.find((c) => c.collection === NS.catalog[typeKind]);
      expect(type?.record.datasheet).toEqual({ url: preset.datasheetUrl });
    },
  );

  it("lets an explicit datasheet link override the selected preset link", async () => {
    openAddGear("camera", () => {});
    const modal = document.querySelector(".modal");
    labelInput(modal, "Make").value = "Nikon";
    const model = labelInput(modal, "Model");
    model.value = "F3";
    model.dispatchEvent(new Event("input", { bubbles: true }));
    labelInput(modal, "Datasheet link").value = "https://example.test/my-f3-notes.pdf";
    [...modal.querySelectorAll("button")].find((b) => b.textContent === "Save").click();

    await vi.waitFor(() => expect(agent.created.length).toBe(2));
    const type = agent.created.find((c) => c.collection === NS.catalog.cameraType);
    expect(type.record.datasheet).toEqual({ url: "https://example.test/my-f3-notes.pdf" });
  });

  it.each([
    ["camera", "cameraType", "Make", "Nikon", "Model", "F3", "batteryTypes", ["LR44", "SR44"], /Battery types/i],
    [
      "lens",
      "lensType",
      "Make",
      "Canon",
      "Model",
      "Canon EF 50mm f/1.8 STM",
      "opticalElements",
      6,
      /Optical elements/i,
    ],
    [
      "chemistry",
      "chemistryType",
      "Brand",
      "Kodak",
      "Name",
      "D-76",
      "dilutions",
      [{ label: "1+1" }],
      /Supported dilutions/i,
    ],
    [
      "chemistry",
      "chemistryType",
      "Brand",
      "Ilford",
      "Name",
      "Ilfostop",
      "kitBathSequence",
      [{ order: 1, roles: ["stop"] }],
      /Kit bath sequence/i,
    ],
    [
      "filmRoll",
      "filmStock",
      "Brand",
      "Kodak",
      "Name",
      "Portra 400",
      "reciprocityPoints",
      [{ meteredSeconds: 10, correctionStops: { value: 5, unit: "stop", scale: 10 } }],
      /Reciprocity correction/i,
    ],
  ])(
    "surfaces and persists structured technical fields from a selected %s preset",
    async (kind, typeKind, makeLabel, make, primaryLabel, primary, technicalKey, technicalValue, visibleLabel) => {
      const preset = PRESETS[typeKind].items.find(
        (item) => (item.make || item.brand) === make && (item.model || item.name) === primary,
      );
      const prior = preset[technicalKey];
      preset[technicalKey] = technicalValue;
      try {
        openAddGear(kind, () => {});
        const modal = document.querySelector(".modal");
        labelInput(modal, makeLabel).value = make;
        const primaryInput = labelInput(modal, primaryLabel);
        primaryInput.value = primary;
        primaryInput.dispatchEvent(new Event("input", { bubbles: true }));

        const disclosure = modal.querySelector("details.technical-specs");
        expect(disclosure).toBeTruthy();
        expect(disclosure.textContent).toMatch(visibleLabel);
        expect(disclosure.querySelector(".technical-spec-json").value).toContain(technicalKey);

        [...modal.querySelectorAll("button")].find((b) => b.textContent === "Save").click();
        await vi.waitFor(() => expect(agent.created.length).toBe(2));
        const type = agent.created.find((c) => c.collection === NS.catalog[typeKind]);
        expect(type.record[technicalKey]).toEqual(technicalValue);
        expect(type.record.datasheet).toEqual({ url: preset.datasheetUrl });
      } finally {
        if (prior === undefined) delete preset[technicalKey];
        else preset[technicalKey] = prior;
      }
    },
  );

  it("shows nonempty nested fields from an existing catalog record in the technical disclosure", () => {
    const typeUri = "at://did:plc:test/app.graycard.catalog.cameraType/rk-spec";
    initLibrary({
      agent,
      did: "did:plc:test",
      store: {
        catalog: {
          cameraType: [
            {
              uri: typeUri,
              value: {
                make: "Nikon",
                model: "F3",
                dimensions: { widthMm: 148.5, heightMm: 96.5, depthMm: 65.5 },
                specSources: [{ page: "12", fields: ["dimensions"] }],
              },
            },
          ],
        },
        instance: { camera: [] },
      },
    });
    openEditGear("camera", { uri: "at://camera", value: { type: typeUri } }, () => {});
    const disclosure = document.querySelector("details.technical-specs");
    expect(disclosure.textContent).toMatch(/Dimensions/);
    expect(disclosure.textContent).toMatch(/148\.5/);
    expect(disclosure.textContent).toMatch(/Spec Sources/i);
    expect(disclosure.querySelector(".technical-spec-json").value).toContain('"dimensions"');
  });

  it("never presents atproto $-metadata as a technical specification", () => {
    const typeUri = "at://did:plc:test/app.graycard.catalog.lensType/rk-meta";
    initLibrary({
      agent,
      did: "did:plc:test",
      store: {
        catalog: {
          lensType: [
            {
              uri: typeUri,
              value: {
                $type: "app.graycard.catalog.lensType",
                make: "Canon",
                model: "EF 50mm f/1.8 STM",
                opticalElements: 6,
              },
            },
          ],
        },
        instance: { lens: [] },
      },
    });
    openEditGear("lens", { uri: "at://lens", value: { type: typeUri } }, () => {});
    const disclosure = document.querySelector("details.technical-specs");
    expect(disclosure.textContent).toMatch(/Optical elements/i);
    expect(disclosure.textContent).not.toContain("$type");
    expect(disclosure.querySelector(".technical-spec-json").value).not.toContain("$type");
  });

  it("carries a rebranded film's aka onto the saved stock record", async () => {
    openAddGear("filmRoll", () => {});
    const modal = document.querySelector(".modal");
    labelInput(modal, "Brand").value = "Kodak";
    const nameInput = labelInput(modal, "Name");
    nameInput.value = "Portra 400";
    nameInput.dispatchEvent(new Event("input", { bubbles: true })); // fires applyPreset
    // the "also sold as" hint appears for a rebranded stock
    const hint = modal.querySelector(".aka-hint");
    expect(hint).toBeTruthy();
    expect(hint.classList.contains("hidden")).toBe(false);
    expect(hint.textContent).toMatch(/Ektacolor Pro 400/);

    [...modal.querySelectorAll("button")].find((b) => b.textContent === "Save").click();
    await vi.waitFor(() => expect(agent.created.length).toBe(2));
    const stock = agent.created.find((c) => c.collection === NS.catalog.filmStock);
    expect(stock, "a filmStock type was created").toBeTruthy();
    expect(stock.record.aka).toContain("Ektacolor Pro 400");
    expect(stock.record.formats).toEqual(["135", "120", "4x5"]);
    expect(stock.record.base).toBe("polyester");
    expect(stock.record.variants).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ format: "135", base: "polyester" }),
        expect.objectContaining({
          format: "4x5",
          baseThickness: expect.objectContaining({ value: 190, unit: "micrometer" }),
        }),
      ]),
    );
    expect(stock.record.datasheetUrl).toMatch(/^https:\/\/kodakprofessional\.com\//);
    expect(stock.record.datasheet).toEqual({ url: stock.record.datasheetUrl });
  });

  it("leaves the type's assets unset when the picture fields are blank", async () => {
    openAddGear("camera", () => {});
    const modal = document.querySelector(".modal");
    labelInput(modal, "Make").value = "Leica";
    labelInput(modal, "Model").value = "M6";
    [...modal.querySelectorAll("button")].find((b) => b.textContent === "Save").click();

    await vi.waitFor(() => expect(agent.created.length).toBe(2));
    // blank means "keep the curated/Wikidata picture", not an empty override
    expect(agent.created[0].record.image).toBeUndefined();
    expect(agent.created[0].record.datasheet).toBeUndefined();
  });
});

describe("openEditGear — editing an existing copy", () => {
  it("prefills identity + copy and updates the same record in place", async () => {
    const typeUri = "at://did:plc:test/app.graycard.catalog.cameraType/rkT";
    initLibrary({
      agent,
      did: "did:plc:test",
      store: {
        catalog: { cameraType: [{ uri: typeUri, cid: "cidT", rkey: "rkT", value: { make: "Leica", model: "M6" } }] },
        instance: { camera: [] },
      },
    });
    const item = {
      uri: "at://did:plc:test/app.graycard.instance.camera/rkI",
      cid: "cidI",
      rkey: "rkI",
      value: {
        type: typeUri,
        nickname: "black M6",
        serialNumber: "123",
        notes: "Preserve this undisplayed field",
        createdAt: "2020-01-01T00:00:00.000Z",
      },
    };
    const onDone = vi.fn();
    openEditGear("camera", item, onDone);

    const modal = document.querySelector(".modal");
    expect(modal.textContent).toMatch(/edit camera/i);
    expect(labelInput(modal, "Make").value).toBe("Leica");
    expect(labelInput(modal, "Model").value).toBe("M6");
    expect(labelInput(modal, "Nickname").value).toBe("black M6");

    labelInput(modal, "Nickname").value = "silver M6";
    labelInput(modal, "Serial number").value = "";
    [...modal.querySelectorAll("button")].find((b) => b.textContent === "Save").click();

    await vi.waitFor(() => expect(agent.put.length).toBe(1));
    const rec = agent.put[0];
    expect(rec.collection).toBe(NS.instance.camera);
    expect(rec.rkey).toBe("rkI"); // same record, not a new one
    expect(rec.record.nickname).toBe("silver M6");
    expect(rec.record.serialNumber).toBeUndefined(); // blank visible fields are deliberately cleared
    expect(rec.record.notes).toBe("Preserve this undisplayed field");
    expect(rec.record.type).toBe(typeUri); // reused the existing type
    expect(rec.record.createdAt).toBe("2020-01-01T00:00:00.000Z"); // createdAt preserved
    expect(rec.record.updatedAt).toBeTruthy();
    expect(agent.created.length).toBe(0); // nothing new created
    await vi.waitFor(() => expect(onDone).toHaveBeenCalled());
  });
});

describe("consumable status controls", () => {
  it("uses chemical statuses rather than film-roll statuses", () => {
    const typeUri = "at://did:plc:test/app.graycard.catalog.chemistryType/type";
    initLibrary({
      agent,
      did: "did:plc:test",
      store: {
        catalog: {
          chemistryType: [{ uri: typeUri, value: { brand: "Ilford", name: "Rapid Fixer", role: "fixer" } }],
        },
        instance: { chemistry: [] },
      },
    });
    openEditGear(
      "chemistry",
      {
        uri: "at://did:plc:test/app.graycard.instance.chemistry/working",
        cid: "cid-working",
        rkey: "working",
        value: { type: typeUri, status: "active", createdAt: "2026-01-01T00:00:00Z" },
      },
      () => {},
    );
    const options = [...labelInput(document.querySelector(".modal"), "Status").options].map((option) => option.value);
    expect(options).toEqual(["", "unopened", "active", "exhausted", "discarded", "__custom__"]);
    expect(options).not.toContain("loaded");
  });
});

describe("shoots inherit gear from the photos they contain", () => {
  it("effective gear = explicitly added + gear used by the shoot's exposures", () => {
    const camA = "at://did:plc:test/app.graycard.instance.camera/rkA";
    const camB = "at://did:plc:test/app.graycard.instance.camera/rkB";
    const lensX = "at://did:plc:test/app.graycard.instance.lens/rkX";
    initLibrary({
      agent,
      did: "did:plc:test",
      store: {
        instance: {
          camera: [
            { uri: camA, value: {} },
            { uri: camB, value: {} },
          ],
          lens: [{ uri: lensX, value: {} }],
          exposure: [
            { uri: "at://e1", value: { shoot: "at://S", camera: camB, lens: lensX } }, // uses camB + lensX
            { uri: "at://e2", value: { shoot: "at://other", camera: camA } }, // a different shoot
          ],
        },
      },
    });
    const shoot = { uri: "at://S", value: { cameras: [camA] } }; // explicitly added camA only
    expect(effectiveShootGear(shoot, "camera").sort()).toEqual([camA, camB].sort()); // camB inherited
    expect(effectiveShootGear(shoot, "lens")).toEqual([lensX]); // lens inherited from the exposure
  });
});

describe("filmRoll camera assignment in the gear form", () => {
  it("exposes a camera picker on the roll form, prefills it, and saves it in place", async () => {
    const stockUri = "at://did:plc:test/app.graycard.catalog.filmStock/rkF";
    const camUri = "at://did:plc:test/app.graycard.instance.camera/rkC";
    initLibrary({
      agent,
      did: "did:plc:test",
      store: {
        catalog: {
          filmStock: [{ uri: stockUri, cid: "cidF", rkey: "rkF", value: { brand: "Kodak", name: "Portra 400" } }],
        },
        instance: { camera: [{ uri: camUri, cid: "cidC", rkey: "rkC", value: { nickname: "black M6" } }] },
      },
    });
    const item = {
      uri: "at://did:plc:test/app.graycard.instance.filmRoll/rkR",
      cid: "cidR",
      rkey: "rkR",
      value: { stock: stockUri, status: "loaded", camera: camUri, createdAt: "2026-01-01T00:00:00.000Z" },
    };
    openEditGear("filmRoll", item, () => {});
    const modal = document.querySelector(".modal");
    const camField = labelInput(modal, "Camera");
    expect(camField.tagName).toBe("SELECT"); // a body picker, not a text box
    expect(camField.value).toBe(camUri); // prefilled to the loaded camera

    [...modal.querySelectorAll("button")].find((b) => b.textContent === "Save").click();
    await vi.waitFor(() => expect(agent.put.length).toBe(1));
    expect(agent.put[0].collection).toBe(NS.instance.filmRoll);
    expect(agent.put[0].rkey).toBe("rkR"); // same record
    expect(agent.put[0].record.camera).toBe(camUri); // camera preserved
    expect(agent.created.length).toBe(0); // reused the existing stock
  });

  it("stores the selected developing lab on the film-roll instance", async () => {
    const stockUri = "at://did:plc:test/app.graycard.catalog.filmStock/rkF";
    const labUri = "at://did:plc:test/app.graycard.instance.labAccount/rkL";
    initLibrary({
      agent,
      did: "did:plc:test",
      store: {
        catalog: {
          filmStock: [{ uri: stockUri, cid: "cidF", rkey: "rkF", value: { brand: "Kodak", name: "Tri-X" } }],
        },
        instance: {
          labAccount: [{ uri: labUri, cid: "cidL", rkey: "rkL", value: { nickname: "Praus" } }],
        },
      },
    });
    const roll = {
      uri: "at://did:plc:test/app.graycard.instance.filmRoll/rkR",
      cid: "cidR",
      rkey: "rkR",
      value: { stock: stockUri, status: "exposed", createdAt: "2026-01-01T00:00:00.000Z" },
    };

    openEditGear("filmRoll", roll, () => {});
    const modal = document.querySelector(".modal");
    const labSelect = [...modal.querySelectorAll("label.field")]
      .find((label) => label.querySelector("span")?.textContent === "Lab")
      ?.querySelector("select");
    expect(labSelect).toBeTruthy();
    labSelect.value = labUri;
    [...modal.querySelectorAll("button")].find((button) => button.textContent === "Save").click();

    await vi.waitFor(() => expect(agent.put.length).toBe(1));
    expect(agent.put[0].record.lab).toBe(labUri);
  });
});

describe("renderLibrary — grouped resource library", () => {
  it("groups durable resources without mixing in session activity", async () => {
    const body = document.createElement("div");
    document.body.append(body);
    await renderLibrary(body);

    const navigation = body.querySelector(".library-shell > .library-navigation");
    const groups = [...navigation.querySelectorAll(".library-navigation-group > h3")].map(
      (heading) => heading.textContent,
    );
    const items = [...navigation.querySelectorAll(".library-navigation-item")].map((button) => button.textContent);
    expect(groups).toEqual(["Library", "Equipment", "Materials", "Services and places", "Presets", "Maintenance"]);
    expect(items).toContain("Film reserve");
    expect(items).toContain("Chemistry");
    expect(items).toContain("Labs");
    expect(items).toContain("Data quality");
    expect(items).not.toContain("Shoots");
  });

  it("defaults to the overview and opens resource sections without database vocabulary", async () => {
    const body = document.createElement("div");
    document.body.append(body);
    await renderLibrary(body);

    expect(body.querySelector(".library-content h2")?.textContent).toBe("Library at a glance");
    const cameras = [...body.querySelectorAll(".library-shell > .library-navigation .library-navigation-item")].find(
      (button) => button.textContent === "Cameras",
    );
    cameras.click();
    await vi.waitFor(() => expect(body.querySelector(".gear-section h2")?.textContent).toBe("Cameras"));
    expect(body.querySelector(".add-gear").textContent).toMatch(/add camera/i);
    expect(body.textContent).not.toMatch(/cameraType|filmStock|chemistryType|filmRoll/);
  });

  it("keeps reserve stock in Library and physical rolls in the Rolls workspace", async () => {
    const body = document.createElement("div");
    document.body.append(body);
    body.dataset.tab = "film";
    await renderLibrary(body);
    expect([...body.querySelectorAll(".gear-section h2")].map((h) => h.textContent)).toEqual(["Film in reserve"]);

    const rollsBody = document.createElement("div");
    rollsBody.id = "rolls-body";
    document.body.append(rollsBody);
    await openRolls();
    expect([...rollsBody.querySelectorAll(".gear-section h2")].map((h) => h.textContent)).toEqual(["Roll library"]);
  });
});

describe("photo picker accessibility", () => {
  const photoRecords = [
    {
      uri: "at://did:plc:test/social.grain.photo/sunset",
      cid: "cid-photo-1",
      value: {
        alt: "Sunset over Lake Ontario",
        photo: { ref: { $link: "blob-1" } },
        createdAt: "2026-02-01T00:00:00Z",
      },
    },
    {
      uri: "at://did:plc:test/social.grain.photo/unlabelled",
      cid: "cid-photo-2",
      value: { photo: { ref: { $link: "blob-2" } }, createdAt: "2026-01-01T00:00:00Z" },
    },
  ];

  function servePhotos(recordsByCollection = {}) {
    agent.com.atproto.repo.listRecords = vi.fn(async ({ collection }) => ({
      data: { records: collection === "social.grain.photo" ? photoRecords : recordsByCollection[collection] || [] },
    }));
  }

  it("names the add-frame photo buttons from alt text with a numbered fallback", async () => {
    const stockUri = "at://did:plc:test/app.graycard.catalog.filmStock/stock";
    const rollUri = "at://did:plc:test/app.graycard.instance.filmRoll/roll";
    servePhotos({
      [NS.catalog.filmStock]: [{ uri: stockUri, value: { brand: "Kodak", name: "Tri-X" } }],
      [NS.instance.filmRoll]: [{ uri: rollUri, value: { stock: stockUri } }],
    });
    initLibrary({
      agent,
      did: "did:plc:test",
      store: {
        catalog: { filmStock: [{ uri: stockUri, value: { brand: "Kodak", name: "Tri-X" } }] },
        instance: { filmStockpile: [], filmRoll: [{ uri: rollUri, value: { stock: stockUri } }], exposure: [] },
        photoCaptureByPhoto: new Map(),
      },
    });
    const body = document.createElement("div");
    body.id = "rolls-body";
    document.body.append(body);
    await openRolls();

    [...body.querySelectorAll("button")].find((button) => button.textContent.includes("Manage")).click();
    [...document.querySelectorAll(".modal button")].find((button) => button.textContent.includes("Add frame")).click();
    await vi.waitFor(() => expect(document.querySelectorAll(".photo-pick")).toHaveLength(2));

    const picks = [...document.querySelectorAll(".photo-pick")];
    expect(picks.map((button) => button.getAttribute("aria-label"))).toEqual(["Sunset over Lake Ontario", "Photo 2"]);
    expect(picks[0].getAttribute("aria-pressed")).toBe("false");
    picks[0].click();
    expect(picks[0].getAttribute("aria-pressed")).toBe("true");
    picks[0].click();
    expect(picks[0].getAttribute("aria-pressed")).toBe("false");
  });

  it("names the frame-linker photo buttons and exposes selection state", async () => {
    const rollUri = "at://did:plc:test/app.graycard.instance.filmRoll/roll";
    servePhotos({
      [NS.instance.filmRoll]: [{ uri: rollUri, value: { label: "Roll 1" } }],
      [NS.instance.exposure]: [
        { uri: "at://did:plc:test/app.graycard.instance.exposure/frame", value: { roll: rollUri, frameNumber: 1 } },
      ],
    });
    initLibrary({
      agent,
      did: "did:plc:test",
      store: {
        catalog: {},
        instance: {
          filmRoll: [{ uri: rollUri, value: { label: "Roll 1" } }],
          exposure: [
            { uri: "at://did:plc:test/app.graycard.instance.exposure/frame", value: { roll: rollUri, frameNumber: 1 } },
          ],
        },
      },
    });
    const body = document.createElement("div");
    body.id = "rolls-body";
    document.body.append(body);
    await openRolls();
    [...body.querySelectorAll("button")].find((button) => button.textContent.includes("Manage")).click();
    [...document.querySelectorAll(".modal button")]
      .find((button) => button.textContent.includes("Link frames"))
      .click();
    expect(document.querySelector(".framelink-roll").textContent).toContain("Roll 1");
    await vi.waitFor(() => {
      const button = [...document.querySelectorAll(".modal button")].find(
        (candidate) => candidate.textContent === "Link photo",
      );
      expect(button?.disabled).toBe(false);
    });
    [...document.querySelectorAll(".modal button")].find((button) => button.textContent === "Link photo").click();

    await vi.waitFor(() => expect(document.querySelectorAll(".photo-pick")).toHaveLength(2));
    const picks = [...document.querySelectorAll(".photo-pick")];
    expect(picks.map((button) => button.getAttribute("aria-label"))).toEqual(["Sunset over Lake Ontario", "Photo 2"]);
    picks[1].click();
    expect(picks[0].getAttribute("aria-pressed")).toBe("false");
    expect(picks[1].getAttribute("aria-pressed")).toBe("true");
  });
});
