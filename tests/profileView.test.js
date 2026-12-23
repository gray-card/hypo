import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as facade from "../src/ui/profileView.js";
import * as implementation from "../src/ui/profileView.ts";

const mocks = vi.hoisted(() => ({
  hasGraycard: vi.fn(async (did) => did === "did:plc:graycard"),
  loadSetup: vi.fn(),
  loadDiscover: vi.fn(),
  mountHeatmap: vi.fn(async () => undefined),
  rankScenes: vi.fn(async () => []),
}));

vi.mock("../src/profile.js", () => ({
  clearGraycardCache: vi.fn(),
  getFollows: vi.fn(async () => []),
  getGrainFollows: vi.fn(async () => []),
  hasGraycard: mocks.hasGraycard,
  loadSetup: mocks.loadSetup,
  publicBlobUrl: vi.fn(() => null),
}));

vi.mock("../src/ui/mapView.js", () => ({
  mountHeatmap: mocks.mountHeatmap,
}));

vi.mock("../src/sceneSearch.js", async (importOriginal) => ({
  ...(await importOriginal()),
  rankScenes: mocks.rankScenes,
}));

vi.mock("../src/data/captionIdf.js", () => ({
  loadCaptionIdf: vi.fn(async () => null),
}));

vi.mock("../src/data/tokenizerModel.js", () => ({
  loadPhraseModel: vi.fn(async () => null),
}));

vi.mock("../src/discover.js", () => ({
  loadDiscover: mocks.loadDiscover,
}));

const PHOTO = "at://did:plc:graycard/social.grain.photo/photo";
const PHOTO_WITHOUT_ALT = "at://did:plc:graycard/social.grain.photo/photo-without-alt";

function setupFixture() {
  return {
    repo: {
      pds: "https://pds.example",
      did: "did:plc:graycard",
      handle: "gray.example",
      displayName: "Gray Example",
      avatar: "https://cdn.example/avatar.jpg",
    },
    store: {
      catalog: { filmStock: [] },
      instance: { camera: [], lens: [], filter: [], exposure: [] },
      byUri: new Map(),
    },
    templates: [],
    shoots: [],
    galleries: [],
    photos: [
      { uri: PHOTO, value: { alt: "A gray card" } },
      { uri: PHOTO_WITHOUT_ALT, value: { alt: "  " } },
    ],
    galleryItems: [],
    captures: [
      {
        uri: "at://did:plc:graycard/app.graycard.photo.capture/capture",
        value: {
          photo: PHOTO,
          location: {
            latitude: 430_000_000,
            longitude: -770_000_000,
            placemark: { name: "Rochester" },
          },
        },
      },
    ],
    photoWorkflows: [],
    scenes: [
      { uri: "at://did:plc:graycard/app.graycard.scene.graph/one", value: { subject: PHOTO } },
      { uri: "at://did:plc:graycard/app.graycard.scene.graph/two", value: { subject: PHOTO_WITHOUT_ALT } },
    ],
    sceneNodes: [
      {
        uri: "at://did:plc:graycard/app.graycard.scene.node/one",
        value: { scene: "at://did:plc:graycard/app.graycard.scene.graph/one", type: { label: "gray card" } },
      },
      {
        uri: "at://did:plc:graycard/app.graycard.scene.node/two",
        value: { scene: "at://did:plc:graycard/app.graycard.scene.graph/two", type: { label: "portrait" } },
      },
    ],
    sceneEdges: [],
    exif: [],
    galleryDefaults: [],
  };
}

function withCameras(data, copiesByModel) {
  const cameraTypes = [];
  const cameras = [];
  for (const [model, copies] of Object.entries(copiesByModel)) {
    const typeUri = `at://did:plc:graycard/app.graycard.catalog.cameraType/${model.toLowerCase()}`;
    const type = { uri: typeUri, value: { make: "Nikon", model } };
    cameraTypes.push(type);
    data.store.byUri.set(typeUri, { layer: "catalog", kind: "cameraType", item: type });
    for (let copy = 1; copy <= copies; copy += 1) {
      const uri = `at://did:plc:graycard/app.graycard.instance.camera/${model.toLowerCase()}-${copy}`;
      const camera = { uri, value: { type: typeUri, serialNumber: `${model}-${copy}` } };
      cameras.push(camera);
      data.store.byUri.set(uri, { layer: "instance", kind: "camera", item: camera });
    }
  }
  data.store.catalog.cameraType = cameraTypes;
  data.store.instance.camera = cameras;
  return data;
}

function withLenses(data, copiesByModel) {
  const lensTypes = [];
  const lenses = [];
  for (const [model, copies] of Object.entries(copiesByModel)) {
    const slug = model.toLowerCase().replaceAll(/[^a-z0-9]+/g, "-");
    const typeUri = `at://did:plc:graycard/app.graycard.catalog.lensType/${slug}`;
    const type = { uri: typeUri, value: { make: "Nikon", model } };
    lensTypes.push(type);
    data.store.byUri.set(typeUri, { layer: "catalog", kind: "lensType", item: type });
    for (let copy = 1; copy <= copies; copy += 1) {
      const uri = `at://did:plc:graycard/app.graycard.instance.lens/${slug}-${copy}`;
      const lens = { uri, value: { type: typeUri, serialNumber: `${slug}-${copy}` } };
      lenses.push(lens);
      data.store.byUri.set(uri, { layer: "instance", kind: "lens", item: lens });
    }
  }
  data.store.catalog.lensType = lensTypes;
  data.store.instance.lens = lenses;
  return data;
}

function filterGroup(title) {
  const heading = [...document.querySelectorAll(".profile-gear h4")].find(
    (candidate) => candidate.textContent === title,
  );
  return heading?.nextElementSibling || null;
}

function modelLabels(group) {
  return [...group.querySelectorAll(".profile-model")].map((chip) => chip.querySelector("span")?.textContent);
}

beforeEach(() => {
  document.body.innerHTML = `
    <main id="profile-view">
      <div id="profile-search"></div>
      <div id="profile-body"></div>
    </main>
  `;
  vi.stubGlobal("requestAnimationFrame", (callback) => {
    callback(0);
    return 1;
  });
  vi.spyOn(window, "scrollTo").mockImplementation(() => {});
  mocks.loadSetup.mockResolvedValue(setupFixture());
  mocks.loadDiscover.mockResolvedValue({ setups: [], hasMore: false });
  mocks.rankScenes.mockResolvedValue([]);
  facade.setViewer(null);
  vi.clearAllMocks();
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("profile view TypeScript compatibility facade", () => {
  it("re-exports the strict implementation through the established JS path", () => {
    expect(facade.openProfile).toBe(implementation.openProfile);
    expect(facade.buildHandleSearch).toBe(implementation.buildHandleSearch);
    expect(facade.destroyProfileMap).toBe(implementation.destroyProfileMap);
  });

  it("renders actor suggestions and promotes profiles with graycard records", async () => {
    vi.useFakeTimers();
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => ({
        json: async () => ({
          actors: [
            { did: "did:plc:plain", handle: "plain.example", displayName: "Plain" },
            { did: "did:plc:graycard", handle: "gray.example", displayName: "Gray" },
          ],
        }),
      })),
    );

    const search = facade.buildHandleSearch();
    document.body.append(search);
    const input = search.querySelector("input");
    input.value = "gr";
    input.dispatchEvent(new Event("input"));
    await vi.advanceTimersByTimeAsync(220);
    await Promise.resolve();

    const options = [...search.querySelectorAll(".term-opt")];
    expect(options).toHaveLength(2);
    expect(options[0].textContent).toContain("@gray.example");
    expect(options[0].classList.contains("gc-user")).toBe(true);
    expect(options[0].querySelector(".gc-badge").classList.contains("hidden")).toBe(false);
  });

  it("keeps the profile heatmap lazy until the Refine card opens", async () => {
    await facade.openProfile("@gray.example");

    expect(document.querySelector(".profile-name").textContent).toBe("Gray Example");
    expect(mocks.mountHeatmap).not.toHaveBeenCalled();

    const refine = [...document.querySelectorAll("details")].find((card) =>
      card.querySelector("summary")?.textContent.includes("Refine"),
    );
    refine.open = true;
    refine.dispatchEvent(new Event("toggle"));

    expect(mocks.mountHeatmap).toHaveBeenCalledOnce();
    expect(mocks.mountHeatmap.mock.calls[0][2]).toEqual([
      expect.objectContaining({ key: "860,-1540", label: "Rochester", count: 1 }),
    ]);
  });

  it("keeps Discover focused on other photographers' published setups", async () => {
    mocks.loadDiscover.mockResolvedValue({
      hasMore: false,
      setups: [
        {
          uri: "at://did:plc:graycard/app.graycard.setup/self",
          did: "did:plc:graycard",
          author: { did: "did:plc:graycard", handle: "gray.example", displayName: "Gray Example" },
          value: { name: "My setup" },
        },
        {
          uri: "at://did:plc:other/app.graycard.setup/other",
          did: "did:plc:other",
          author: { did: "did:plc:other", handle: "other.example", displayName: "Other Photographer" },
          value: { name: "Other setup" },
        },
      ],
    });
    facade.setViewer("did:plc:graycard", {});

    facade.openProfileSearch();

    await vi.waitFor(() => expect(document.querySelectorAll(".setup-card")).toHaveLength(1));
    expect(document.querySelector(".setup-card").textContent).toContain("Other setup");
    expect(document.querySelector("#profile-body").textContent).not.toContain("My setup");
    expect(document.querySelector("#profile-body").textContent).not.toContain("people you follow");
  });

  it("keeps the camera-model filter hidden when every model has only one owned copy", async () => {
    mocks.loadSetup.mockResolvedValue(withCameras(setupFixture(), { F2: 1, F3: 1 }));

    await facade.openProfile("@gray.example");

    expect(filterGroup("Camera models")).toBeNull();
    expect(modelLabels(filterGroup("Cameras"))).toEqual(["Nikon F2", "Nikon F3"]);
  });

  it("only uses serial numbers to distinguish unnamed copies of a model", async () => {
    const data = withCameras(setupFixture(), { F2: 3, F3: 1 });
    const [first, , third, single] = data.store.instance.camera;
    first.value.nickname = "Travel";
    delete third.value.serialNumber;
    single.value.nickname = "Studio";
    mocks.loadSetup.mockResolvedValue(data);
    await facade.openProfile("@gray.example");
    const cameras = filterGroup("Cameras");
    expect(modelLabels(cameras)).toEqual(["Nikon F2", "Studio · Nikon F3"]);
    expect([...cameras.querySelectorAll(".profile-copy .option-label")].map((el) => el.textContent)).toEqual([
      "Copy 3",
      "F2-2",
      "Travel",
    ]);
    expect(cameras.textContent).not.toContain("F2-1");
    expect(cameras.textContent).not.toContain("F3-1");
  });

  it("ranks models and their copies by matching photos and updates the order across filters", async () => {
    const data = withLenses(withCameras(setupFixture(), { F2: 1, F3: 1, F4: 2 }), { Wide: 1, Zoom: 1 });
    const [f2, , , f4] = data.store.instance.camera;
    const [wide, zoom] = data.store.instance.lens;
    data.store.instance.exposure = [
      { uri: "e1", value: { photo: PHOTO, camera: f4.uri, lens: zoom.uri } },
      { uri: "e2", value: { photo: PHOTO_WITHOUT_ALT, camera: f2.uri, lens: wide.uri } },
    ];
    data.photos.push({ uri: "third", value: {} });
    data.exif = [{ value: { photo: "third", make: "Nikon", model: "F4", lensMake: "Nikon", lensModel: "Zoom" } }];
    mocks.loadSetup.mockResolvedValue(data);
    await facade.openProfile("@gray.example");
    expect(modelLabels(filterGroup("Cameras"))).toEqual(["Nikon F4", "Nikon F2", "Nikon F3"]);
    expect(filterGroup("Cameras").querySelector(".profile-copy .option-label").textContent).toBe("F4-2");
    expect(modelLabels(filterGroup("Lenses"))).toEqual(["Nikon Zoom", "Nikon Wide"]);
    document.querySelector('[data-focus="' + wide.uri + '"]').click();
    expect(modelLabels(filterGroup("Cameras"))).toEqual(["Nikon F2", "Nikon F3", "Nikon F4"]);
    expect(modelLabels(filterGroup("Lenses"))).toEqual(["Nikon Zoom", "Nikon Wide"]);
  });

  it("shows every owned camera model once any model has multiple copies", async () => {
    mocks.loadSetup.mockResolvedValue(withCameras(setupFixture(), { F2: 2, F3: 1, F4: 1 }));

    await facade.openProfile("@gray.example");

    expect(modelLabels(filterGroup("Cameras"))).toEqual(["Nikon F2", "Nikon F3", "Nikon F4"]);
    const cameras = () => filterGroup("Cameras");
    const model = () => cameras().querySelector(".profile-model");
    expect(cameras().querySelector("input")).toBeNull();
    model().focus();
    model().click();
    expect(document.activeElement).toBe(model());
    expect(cameras().querySelectorAll('.profile-copy[aria-pressed="true"]')).toHaveLength(2);
    cameras().querySelector(".profile-copy").click();
    expect(model().getAttribute("aria-pressed")).toBe("mixed");
    model().click();
    expect(model().getAttribute("aria-pressed")).toBe("true");
    model().click();
    expect(cameras().querySelectorAll('[aria-pressed="true"]')).toHaveLength(0);
  });

  it("shows every owned lens model once any lens model has multiple copies", async () => {
    mocks.loadSetup.mockResolvedValue(withLenses(setupFixture(), { "Nikkor 50mm f/1.4": 2, "Nikkor 105mm f/2.5": 1 }));

    await facade.openProfile("@gray.example");

    expect(modelLabels(filterGroup("Lenses"))).toEqual(["Nikon Nikkor 105mm f/2.5", "Nikon Nikkor 50mm f/1.4"]);
  });

  it("retains shutter speed filters when switching between the chart and the list", async () => {
    const data = setupFixture();
    data.photos = Array.from({ length: 9 }, (_, i) => ({ uri: "photo-" + i, value: {} }));
    data.exif = data.photos.map(({ uri }, i) => ({
      value: { photo: uri, exposureTime: 1000 * (i + 1), iSO: (i + 1) * 100e6 },
    }));
    mocks.loadSetup.mockResolvedValue(data);
    await facade.openProfile("gray.example");
    const charts = () => document.querySelector(".profile-charts");
    const isoWidth = () => charts().querySelector(".histogram-iso").style.getPropertyValue("--scale-width");
    const before = parseFloat(isoWidth());
    expect([...charts().querySelectorAll("h4")].map((h) => h.textContent)).toEqual([
      "Aperture",
      "ISO",
      "Shutter speed",
    ]);
    const toggle = () => charts().querySelector('[data-focus="shutter-view"]');
    toggle().click();
    const entries = charts().querySelectorAll(".shutter-list button");
    expect(entries.length).toBe(9);
    const label = entries[0].getAttribute("aria-label");
    entries[0].click();
    expect(parseFloat(isoWidth())).toBeLessThan(before);
    toggle().click();
    const selected = charts().querySelector('.histogram-shutter .profile-bars [aria-pressed="true"]');
    expect(selected.getAttribute("aria-label")).toBe(label);
    expect(charts().querySelector(".shutter-selection").textContent).toContain("1/1000");
    selected.click();
    expect(parseFloat(isoWidth())).toBe(before);
  });

  it("links dates, chart axes, workflow, map and filtered galleries across layout changes", async () => {
    const data = setupFixture();
    data.galleries = [
      { uri: "at://a/gallery/1", value: { title: "First" } },
      { uri: "at://a/gallery/2", value: { title: "Second" } },
    ];
    data.galleryItems = data.photos.map(({ uri }, i) => ({ value: { gallery: data.galleries[i].uri, item: uri } }));
    data.exif = data.photos.map(({ uri }, i) => ({
      value: {
        photo: uri,
        dateTimeOriginal: "2025-01-0" + (i + 1) + "T12:00:00Z",
        fNumber: (2 + 2 * i) * 1e6,
        iSO: (100 + 100 * i) * 1e6,
        exposureTime: 10000,
      },
    }));
    data.templates = [{ uri: "template", value: { name: "Print", steps: [{ kind: "print" }] } }];
    data.photoWorkflows = [{ value: { photo: PHOTO, run: "run" } }];
    data.workflowRuns = [{ uri: "run", value: { template: "template" } }];
    mocks.loadSetup.mockResolvedValue(data);
    await facade.openProfile("gray.example");
    const named = (label) => document.querySelector('[aria-label="' + label + '"]');
    const change = (node, value) => {
      node.value = value;
      node.dispatchEvent(new Event("change"));
    };
    const shows = () => [...document.querySelectorAll(".teaser-title")].map((node) => node.textContent);
    const refine = document.querySelector("#profile-body details.collapse-card");
    refine.open = true;
    refine.dispatchEvent(new Event("toggle"));
    expect(shows()).toEqual(["First", "Second"]);
    const start = named("Start date");
    start.value = start.max;
    start.dispatchEvent(new Event("input"));
    start.dispatchEvent(new Event("change"));
    expect(named("From").value).toBe("2025-01-02");
    expect(shows()).toEqual(["Second"]);
    expect(named("ISO 100, 1 photo")).toBeNull();
    change(named("From"), "");
    change(named("Exposure chart"), "Scatterplot");
    expect(named("Point size").value).toBe("uniform");
    change(named("Point size"), "iso");
    change(named("X axis"), "iso");
    expect(named("Point size").value).toBe("aperture");
    expect(document.querySelectorAll(".profile-scatter button")).toHaveLength(2);
    document.querySelector('[data-focus="template"]').click();
    expect(shows()).toEqual(["First"]);
    expect(named("Copy layout link").closest(".profile-links")).toBeTruthy();
    named("Galleries only").click();
    expect(document.querySelector(".profile-exposure").closest("[hidden]")).toBeTruthy();
    expect(shows()).toEqual(["First"]);
    named("Show setup").click();
    expect(named("X axis").value).toBe("iso");
  });

  it("filters galleries using caption search even when no scene graphs exist", async () => {
    const data = setupFixture();
    data.loadScenes = vi.fn(async () => ({ scenes: [], sceneNodes: [], sceneEdges: [] }));
    data.scenes = [];
    data.sceneNodes = [];
    data.galleries = [{ uri: "at://a/gallery/1", value: { title: "Cards" } }];
    data.galleryItems = [{ value: { gallery: data.galleries[0].uri, item: PHOTO } }];
    mocks.loadSetup.mockResolvedValue(data);
    mocks.rankScenes.mockResolvedValue([]);
    await facade.openProfile("gray.example");
    expect(data.loadScenes).not.toHaveBeenCalled();
    expect(document.querySelector(".teaser-title").textContent).toBe("Cards");
    const input = document.querySelector("#profile-body input[type=search]");
    input.value = "boat";
    input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter" }));
    await vi.waitFor(() => expect(document.querySelector(".teaser")).toBeNull());
    expect(data.loadScenes).toHaveBeenCalledOnce();
    input.value = "";
    input.dispatchEvent(new Event("input"));
    expect(document.querySelector(".teaser-title").textContent).toBe("Cards");
  });

  it("names photo search links from alt text with a numbered fallback", async () => {
    mocks.rankScenes.mockResolvedValue([
      { uri: PHOTO, band: "match", score: 1, reason: "caption" },
      { uri: PHOTO_WITHOUT_ALT, band: "match", score: 0.9, reason: "scene" },
    ]);
    await facade.openProfile("@gray.example");

    const avatar = document.querySelector(".profile-avatar");
    expect(avatar.getAttribute("alt")).toBe("");

    const input = document.querySelector('input[aria-label="Search this photographer\'s photos"]');
    input.value = "gray";
    input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));

    await vi.waitFor(() => expect(document.querySelectorAll(".search-hit")).toHaveLength(2));
    const links = [...document.querySelectorAll(".search-hit")];
    expect(links.map((link) => link.getAttribute("aria-label"))).toEqual([
      "View A gray card on Grain",
      "View Photo 2 on Grain",
    ]);
    expect(links.every((link) => link.querySelector(".search-cell").getAttribute("aria-hidden") === "true")).toBe(true);
  });
});
