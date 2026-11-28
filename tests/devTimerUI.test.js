import { beforeEach, describe, expect, it, vi } from "vitest";
import { allRecipes } from "../src/devRecipes.js";
import { NS } from "../src/graycard.js";
import { initLibrary } from "../src/ui/library.js";
import { openDevTimer, recipeTechnicalDetails } from "../src/ui/devTimer.js";
import { buildProcessSessionForm } from "../src/ui/processForms.js";
import { pending } from "../src/outbox.js";
import { mockAgent } from "./setup.js";

beforeEach(() => {
  document.body.innerHTML = "";
  localStorage.clear();
});

describe("development recipe progressive disclosure", () => {
  it("shows published conditions, method, agitation, recommendation, and exact source", () => {
    const node = recipeTechnicalDetails({
      ei: 800,
      pushPull: { value: 1, unit: "stop" },
      dilution: "1+1",
      temps: [
        { tempC10: 200, timeSec: 600 },
        { tempC10: 240, timeSec: 360 },
      ],
      tankType: "rotary",
      rotaryRpm: 30,
      agitation: { initialSec: 30, everySec: 60, forSec: 10, inversions: 4 },
      contrastTarget: "CI 0.58",
      gammaTarget: { value: 65, scale: 100, unit: "gamma" },
      recommendationStatus: "manufacturer-recommended",
      interpolationAllowed: true,
      interpolationMethod: "manufacturer-table",
      derived: true,
      derivationNotes: "Interpolated from the published table.",
      source: "https://manufacturer.example/sheet.pdf",
      sourceDocument: {
        asset: { url: "https://manufacturer.example/sheet.pdf" },
        publisher: "Manufacturer",
        documentNumber: "F-1",
      },
      sourcePage: "4",
      sourceTable: "Development times",
      sourceRevision: "2026-01",
    });
    document.body.append(node);
    expect(node.textContent).toMatch(/20°C — 10:00/);
    expect(node.textContent).toMatch(/rotary · 30 rpm/i);
    expect(node.textContent).toMatch(/first 30s · every 60s for 10s · 4 inversions/i);
    expect(node.textContent).toMatch(/Recommendationderived/);
    expect(node.textContent).not.toMatch(/Recommendationmanufacturer-recommended/);
    expect(node.textContent).toMatch(/F-1 · 2026-01 · p\. 4 · table Development times/);
    expect(node.textContent).toMatch(/manufacturer-table/);
    expect(node.textContent).toMatch(/Interpolated from the published table/);
    expect(node.querySelector("a").href).toBe("https://manufacturer.example/sheet.pdf");
  });
});

describe("development timer logging", () => {
  it("logs several selected rolls as one timer batch", async () => {
    const agent = mockAgent();
    const did = "did:plc:timer-batch";
    const recipe = allRecipes()[0];
    const stock = `at://${did}/app.graycard.catalog.filmStock/stock`;
    const firstRoll = `at://${did}/app.graycard.instance.filmRoll/one`;
    const secondRoll = `at://${did}/app.graycard.instance.filmRoll/two`;
    const createdAt = "2026-08-01T00:00:00.000Z";
    const store = {
      catalog: {
        filmStock: [
          {
            uri: stock,
            value: { brand: recipe.filmMake, name: recipe.filmName, iso: recipe.ei || 400 },
          },
        ],
        devRecipe: [],
      },
      instance: {
        chemistry: [],
        filmRoll: [
          {
            uri: firstRoll,
            cid: "cid-roll-one",
            rkey: "one",
            value: { label: "Tank roll one", stock, status: "exposed", createdAt },
          },
          {
            uri: secondRoll,
            cid: "cid-roll-two",
            rkey: "two",
            value: { label: "Tank roll two", stock, status: "exposed", createdAt },
          },
        ],
      },
    };
    const ctx = { agent, did, store };
    initLibrary(ctx);
    Object.defineProperty(navigator, "onLine", { configurable: true, value: false });
    try {
      openDevTimer(ctx, { allowResume: false, visualOnly: true });
      const checkboxes = document.querySelectorAll('.devtimer-roll-list input[type="checkbox"]');
      checkboxes[0].click();
      checkboxes[1].click();

      expect(document.querySelector(".devtimer-batch-summary").textContent).toContain("2 rolls will share");
      document.querySelectorAll(".devtimer-list")[1].querySelector(".devtimer-opt").click();
      [...document.querySelectorAll("button")].find((button) => button.textContent === "Start development").click();
      [...document.querySelectorAll("button")].find((button) => button.textContent === "Finish & log").click();

      await vi.waitFor(() => expect(pending(did, NS.process.developSession)).toHaveLength(1));
      expect(pending(did, NS.process.developSession)[0].record.filmRolls).toEqual([firstRoll, secondRoll]);
      await vi.waitFor(() => expect(pending(did, NS.instance.filmRoll)).toHaveLength(2));
    } finally {
      Object.defineProperty(navigator, "onLine", { configurable: true, value: true });
    }
  });

  it("persists recipe/source refs and published-vs-actual conditions", async () => {
    const agent = mockAgent();
    const recipe = allRecipes()[0];
    const saved = {
      sourceDocument: recipe.sourceDocument,
      sourcePage: recipe.sourcePage,
      sourceTable: recipe.sourceTable,
      agitation: recipe.agitation,
    };
    Object.assign(recipe, {
      sourceDocument: {
        kind: "technical-data",
        asset: { url: recipe.source },
        publisher: recipe.developerMake,
        revision: "test-revision",
      },
      sourcePage: "3",
      sourceTable: "Film development",
      agitation: { initialSec: 30, everySec: 60, forSec: 10, inversions: 4, note: "Four inversions" },
    });
    const recipeUri = "at://did:plc:test/app.graycard.catalog.devRecipe/recipe1";
    const store = {
      catalog: { devRecipe: [{ uri: recipeUri, value: recipe }] },
      instance: { chemistry: [], filmRoll: [] },
    };
    const ctx = { agent, did: "did:plc:test", store };
    initLibrary(ctx);
    Object.defineProperty(navigator, "onLine", { configurable: true, value: false });
    try {
      openDevTimer(ctx, { allowResume: false, visualOnly: true });
      const search = document.querySelector(".search-input");
      search.value = `${recipe.filmMake} ${recipe.filmName}`;
      search.dispatchEvent(new Event("input", { bubbles: true }));
      document.querySelector(".devtimer-list .devtimer-opt").click();
      const lists = document.querySelectorAll(".devtimer-list");
      lists[1].querySelector(".devtimer-opt").click();

      expect(document.querySelector(".recipe-technical").textContent).toMatch(/Published temperature\/time points/);
      const actual = [...document.querySelectorAll("label.field")]
        .find((l) => l.textContent.includes("Actual temperature"))
        ?.querySelector("input");
      actual.value = "21.5";
      actual.dispatchEvent(new Event("input", { bubbles: true }));
      [...document.querySelectorAll("button")].find((b) => b.textContent === "Start development").click();
      const cueMode = document.querySelector('button[aria-label="Use visual-only timer cues"]');
      expect(cueMode.textContent).toBe("Cues: visual only");
      expect(cueMode.getAttribute("aria-pressed")).toBe("true");
      expect(document.querySelector(".devtimer-step").getAttribute("aria-live")).toBe("polite");
      [...document.querySelectorAll("button")].find((b) => b.textContent === "Finish & log").click();

      await vi.waitFor(() => expect(pending(ctx.did, NS.process.developSession)).toHaveLength(1));
      const rec = pending(ctx.did, NS.process.developSession)[0].record;
      const develop = rec.steps[0];
      expect(develop.recipe).toBe(recipeUri);
      expect(develop.sourceDocument.revision).toBe("test-revision");
      expect(develop.sourceSpec.page).toBe("3");
      expect(develop.sourceSpec.table).toBe("Film development");
      expect(develop.sourceSpec.method).toBe("derived");
      expect(develop.temperatureSetpoint).toEqual({ unit: "celsius", value: recipe.temps[0].tempC10, scale: 10 });
      expect(develop.actualTemperature).toEqual({ unit: "celsius", value: 215, scale: 10 });
      expect(develop.publishedTimeSeconds).toBe(recipe.temps[0].timeSec);
      expect(develop.plannedTimeSeconds).toBe(recipe.temps[0].timeSec);
      expect(develop.timeBasis).toBe("published");
      expect(develop.actualTimeSeconds).toBe(0);
      expect(develop.agitationScheme).toEqual(recipe.agitation);
      expect(develop.timeSeconds).toBeUndefined();
      expect(develop.temperature).toBeUndefined();
      expect(rec.provenance.note).toMatch(/exact published recipe row \(derived\)/i);
    } finally {
      Object.assign(recipe, saved);
      for (const key of ["sourceDocument", "sourcePage", "sourceTable"])
        if (saved[key] === undefined) delete recipe[key];
    }
  });

  it("renders and persists an allowed interpolation as derived", async () => {
    const recipes = allRecipes();
    const recipe = {
      filmMake: "Test",
      filmName: "Interpolation Film",
      developerMake: "Test",
      developerName: "Developer",
      dilution: "stock",
      process: "bw",
      recommendationStatus: "manufacturer-supported",
      interpolationAllowed: true,
      interpolationMethod: "linear",
      derived: false,
      temps: [
        { tempC10: 200, timeSec: 600 },
        { tempC10: 240, timeSec: 300 },
      ],
      source: "https://manufacturer.example/interpolation.pdf",
      specSources: [
        {
          document: { kind: "processing-chart", asset: { url: "https://manufacturer.example/interpolation.pdf" } },
          fields: ["temps"],
          method: "manual-transcription",
        },
      ],
    };
    recipes.push(recipe);
    const recipeUri = "at://did:plc:test/app.graycard.catalog.devRecipe/interpolated";
    const ctx = {
      agent: mockAgent(),
      did: "did:plc:test",
      store: {
        catalog: { devRecipe: [{ uri: recipeUri, value: recipe }] },
        instance: { chemistry: [], filmRoll: [] },
      },
    };
    Object.defineProperty(navigator, "onLine", { configurable: true, value: false });
    try {
      initLibrary(ctx);
      openDevTimer(ctx, { allowResume: false });
      const search = document.querySelector(".search-input");
      search.value = "Test Interpolation Film";
      search.dispatchEvent(new Event("input", { bubbles: true }));
      document.querySelector(".devtimer-list .devtimer-opt").click();
      document.querySelectorAll(".devtimer-list")[1].querySelector(".devtimer-opt").click();
      const setpoint = [...document.querySelectorAll("label.field")]
        .find((label) => label.textContent.includes("Recipe setpoint"))
        ?.querySelector("input");
      setpoint.value = "22";
      setpoint.dispatchEvent(new Event("input", { bubbles: true }));

      expect(document.querySelector(".devtimer-devtime").textContent).toMatch(
        /7:30.*recommendation: derived.*linear interpolation/i,
      );
      expect(document.querySelector(".recipe-technical").textContent).toMatch(/Recommendationderived/);
      [...document.querySelectorAll("button")].find((button) => button.textContent === "Start development").click();
      [...document.querySelectorAll("button")].find((button) => button.textContent === "Finish & log").click();

      await vi.waitFor(() => expect(pending(ctx.did, NS.process.developSession)).toHaveLength(1));
      const rec = pending(ctx.did, NS.process.developSession)[0].record;
      const develop = rec.steps[0];
      expect(develop.publishedTimeSeconds).toBeUndefined();
      expect(develop.plannedTimeSeconds).toBe(450);
      expect(develop.timeBasis).toBe("recipe-interpolation");
      expect(develop.temperatureSetpoint).toEqual({ unit: "celsius", value: 220, scale: 10 });
      expect(develop.sourceSpec.method).toBe("derived");
      expect(develop.sourceSpec.note).toMatch(/interpolated.*20°C\/10:00.*24°C\/5:00/i);
      expect(rec.provenance).toMatchObject({ source: "manual" });
      expect(rec.provenance.note).toMatch(/derived by interpolation/i);
    } finally {
      recipes.pop();
    }
  });

  it("offers an explicit Ilford-style estimate and records it as estimated rather than published", async () => {
    const recipes = allRecipes();
    const recipe = {
      filmMake: "Test",
      filmName: "Estimate Film",
      developerMake: "Test",
      developerName: "Developer",
      dilution: "stock",
      process: "bw",
      recommendationStatus: "manufacturer-supported",
      interpolationAllowed: false,
      derived: false,
      temps: [{ tempC10: 200, timeSec: 480 }],
      source: "https://manufacturer.example/estimate.pdf",
    };
    recipes.push(recipe);
    const ctx = {
      agent: mockAgent(),
      did: "did:plc:estimate",
      store: { catalog: { devRecipe: [] }, instance: { chemistry: [], filmRoll: [] } },
    };
    Object.defineProperty(navigator, "onLine", { configurable: true, value: false });
    try {
      initLibrary(ctx);
      openDevTimer(ctx, { allowResume: false });
      const search = document.querySelector(".search-input");
      search.value = "Test Estimate Film";
      search.dispatchEvent(new Event("input", { bubbles: true }));
      document.querySelector(".devtimer-list .devtimer-opt").click();
      document.querySelectorAll(".devtimer-list")[1].querySelector(".devtimer-opt").click();

      const estimateToggle = document.querySelector(".devtimer-estimate-toggle input");
      expect(estimateToggle).not.toBeNull();
      estimateToggle.checked = true;
      estimateToggle.dispatchEvent(new Event("change", { bubbles: true }));
      const setpoint = [...document.querySelectorAll("label.field")]
        .find((label) => label.textContent.includes("Recipe setpoint"))
        ?.querySelector("input");
      setpoint.value = "24";
      setpoint.dispatchEvent(new Event("input", { bubbles: true }));

      expect(document.querySelector(".devtimer-devtime").textContent).toMatch(
        /Estimated 5:30 at 24°C from 8:00 at 20°C/i,
      );
      expect(document.querySelector(".devtimer-estimate").textContent).toMatch(
        /not a recommendation for this film and developer pair/i,
      );
      [...document.querySelectorAll("button")].find((button) => button.textContent === "Start development").click();
      [...document.querySelectorAll("button")].find((button) => button.textContent === "Finish & log").click();

      await vi.waitFor(() => expect(pending(ctx.did, NS.process.developSession)).toHaveLength(1));
      const rec = pending(ctx.did, NS.process.developSession)[0].record;
      const develop = rec.steps[0];
      expect(develop.publishedTimeSeconds).toBeUndefined();
      expect(develop.plannedTimeSeconds).toBe(330);
      expect(develop.timeBasis).toBe("general-estimate");
      expect(develop.notes).toMatch(/Ilford's general black-and-white compensation chart/i);
      expect(rec.provenance.note).toMatch(/not a recipe-specific recommendation/i);
    } finally {
      recipes.pop();
    }
  });

  it("requires a manual time when interpolation is forbidden and does not cite it as published", async () => {
    const recipes = allRecipes();
    const recipe = {
      filmMake: "Test",
      filmName: "Exact Rows Film",
      developerMake: "Test",
      developerName: "Developer",
      process: "bw",
      recommendationStatus: "manufacturer-supported",
      interpolationAllowed: false,
      interpolationMethod: "none",
      derived: false,
      temps: [
        { tempC10: 200, timeSec: 600 },
        { tempC10: 240, timeSec: 300 },
      ],
      source: "https://manufacturer.example/exact.pdf",
    };
    recipes.push(recipe);
    const ctx = {
      agent: mockAgent(),
      did: "did:plc:manual",
      store: { catalog: { devRecipe: [] }, instance: { chemistry: [], filmRoll: [] } },
    };
    Object.defineProperty(navigator, "onLine", { configurable: true, value: false });
    try {
      initLibrary(ctx);
      openDevTimer(ctx, { allowResume: false });
      const search = document.querySelector(".search-input");
      search.value = "Test Exact Rows Film";
      search.dispatchEvent(new Event("input", { bubbles: true }));
      document.querySelector(".devtimer-list .devtimer-opt").click();
      document.querySelectorAll(".devtimer-list")[1].querySelector(".devtimer-opt").click();
      const setpoint = [...document.querySelectorAll("label.field")]
        .find((label) => label.textContent.includes("Recipe setpoint"))
        ?.querySelector("input");
      setpoint.value = "22";
      setpoint.dispatchEvent(new Event("input", { bubbles: true }));
      expect(document.querySelector(".devtimer-devtime").textContent).toMatch(
        /Interpolation is not permitted.*Enter an observed\/manual time/i,
      );
      const manual = [...document.querySelectorAll("label.field")]
        .find((label) => label.textContent.includes("Your develop time"))
        ?.querySelector("input");
      manual.value = "7:30";
      manual.dispatchEvent(new Event("input", { bubbles: true }));
      [...document.querySelectorAll("button")].find((button) => button.textContent === "Start development").click();
      [...document.querySelectorAll("button")].find((button) => button.textContent === "Finish & log").click();

      await vi.waitFor(() => expect(pending(ctx.did, NS.process.developSession)).toHaveLength(1));
      const rec = pending(ctx.did, NS.process.developSession)[0].record;
      expect(rec.publishedTimeSeconds).toBeUndefined();
      expect(rec.sourceSpec).toBeUndefined();
      expect(rec.steps[0].plannedTimeSeconds).toBe(450);
      expect(rec.steps[0].timeBasis).toBe("manual");
      expect(rec.provenance.note).toMatch(/selected time was entered manually/i);
    } finally {
      recipes.pop();
    }
  });
});

describe("manual development session form", () => {
  it("stores recipe observations on the ordered developer stage", () => {
    const agent = mockAgent();
    const chemistryUri = "at://did:plc:test/app.graycard.instance.chemistry/dev1";
    const chemistryTypeUri = "at://did:plc:test/app.graycard.catalog.chemistryType/id11";
    const recipeUri = "at://did:plc:test/app.graycard.catalog.devRecipe/r1";
    const store = {
      catalog: {
        chemistryType: [{ uri: chemistryTypeUri, value: { name: "ID-11", roles: ["film-developer"] } }],
        devRecipe: [
          {
            uri: recipeUri,
            value: {
              filmMake: "Ilford",
              filmName: "HP5 Plus",
              developerMake: "Ilford",
              developerName: "ID-11",
              dilution: "1+1",
              ei: 400,
            },
          },
        ],
      },
      instance: {
        chemistry: [{ uri: chemistryUri, value: { type: chemistryTypeUri, nickname: "ID-11 working" } }],
        filmRoll: [],
      },
    };
    initLibrary({ agent, did: "did:plc:test", store });
    const form = buildProcessSessionForm("developSession", store, {
      chemistry: chemistryUri,
      recipe: recipeUri,
      process: "bw",
      temperature: { value: 20, unit: "celsius" },
      timeSeconds: 600,
      agitation: "4 inversions each minute",
      agitationScheme: { everySec: 60, inversions: 4 },
      sourceDocument: { kind: "technical-data", asset: { url: "https://manufacturer.example/id11.pdf" } },
      sourceSpec: {
        document: { kind: "technical-data", asset: { url: "https://manufacturer.example/id11.pdf" } },
        fields: ["temps"],
        page: "2",
      },
    });
    document.body.append(...form.nodes);
    expect(document.querySelector("details.process-technical").textContent).toMatch(
      /Recipe, source, and observed values/,
    );

    const rec = form.read();
    const develop = rec.steps[0];
    expect(develop.recipe).toBe(recipeUri);
    expect(develop.temperatureSetpoint).toEqual({ value: 20000000, scale: 1000000, unit: "celsius" });
    expect(develop.actualTemperature).toEqual(develop.temperatureSetpoint);
    expect(develop.publishedTimeSeconds).toBeUndefined();
    expect(develop.plannedTimeSeconds).toBe(600);
    expect(develop.timeBasis).toBe("manual");
    expect(develop.actualTimeSeconds).toBe(600);
    expect(develop.agitationScheme).toEqual({
      everySec: 60,
      inversions: 4,
      note: "4 inversions each minute",
    });
    expect(develop.sourceSpec.page).toBe("2");
  });

  it("shows and retains derived selection provenance separately from observations", () => {
    const chemistryUri = "at://did:plc:test/app.graycard.instance.chemistry/dev-derived";
    const chemistryTypeUri = "at://did:plc:test/app.graycard.catalog.chemistryType/id11-derived";
    const recipeUri = "at://did:plc:test/app.graycard.catalog.devRecipe/derived";
    const recipe = {
      filmMake: "Ilford",
      filmName: "HP5 Plus",
      developerMake: "Ilford",
      developerName: "ID-11",
      process: "bw",
      recommendationStatus: "manufacturer-supported",
      interpolationAllowed: true,
      interpolationMethod: "linear",
      derived: false,
      temps: [
        { tempC10: 200, timeSec: 600 },
        { tempC10: 240, timeSec: 300 },
      ],
      sourceDocument: { kind: "processing-chart", asset: { url: "https://manufacturer.example/id11.pdf" } },
    };
    const store = {
      catalog: {
        chemistryType: [{ uri: chemistryTypeUri, value: { name: "ID-11", roles: ["film-developer"] } }],
        devRecipe: [{ uri: recipeUri, value: recipe }],
      },
      instance: {
        chemistry: [{ uri: chemistryUri, value: { type: chemistryTypeUri, nickname: "ID-11" } }],
        filmRoll: [],
      },
    };
    initLibrary({ agent: mockAgent(), did: "did:plc:test", store });
    const form = buildProcessSessionForm("developSession", store, {
      chemistry: chemistryUri,
      recipe: recipeUri,
      process: "bw",
      temperature: { value: 22, unit: "celsius" },
      temperatureSetpoint: { value: 22, unit: "celsius" },
      actualTemperature: { value: 21.8, unit: "celsius" },
      timeSeconds: 465,
      publishedTimeSeconds: 450,
      actualTimeSeconds: 465,
    });
    document.body.append(...form.nodes);
    expect(document.querySelector(".process-recommendation-status").textContent).toMatch(
      /Selected recommendation: derived.*linear interpolation/i,
    );

    const rec = form.read();
    const develop = rec.steps[0];
    expect(develop.publishedTimeSeconds).toBe(450);
    expect(develop.plannedTimeSeconds).toBe(450);
    expect(develop.timeBasis).toBe("recipe-interpolation");
    expect(develop.actualTimeSeconds).toBe(465);
    expect(develop.timeSeconds).toBeUndefined();
    expect(develop.sourceSpec.method).toBe("derived");
    expect(rec.provenance.source).toBe("manual");
    expect(rec.provenance.note).toMatch(/derived interpolation.*observed manually/i);

    const plannedTime = document.querySelector('input[data-key="plannedTimeSeconds"]');
    const timeBasis = [...document.querySelectorAll("label.field")]
      .find((label) => label.textContent.includes("Planned-time basis"))
      .querySelector("select");
    plannedTime.value = "480";
    plannedTime.dispatchEvent(new Event("input", { bubbles: true }));
    expect(timeBasis.value).toBe("manual");
    expect(form.read().steps[0].timeBasis).toBe("manual");

    plannedTime.value = "450";
    plannedTime.dispatchEvent(new Event("input", { bubbles: true }));
    expect(timeBasis.value).toBe("recipe-interpolation");
  });
});
