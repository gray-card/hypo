import { beforeEach, describe, expect, it, vi } from "vitest";
import { renderChemistryStatus, renderInsightsView } from "../apps/web/src/views/library/insights-view.ts";
import { instanceLabel } from "../src/graycard.js";
import {
  openDevelopmentSession,
  openLabDevelopment,
  openManualDevelopment,
  renderDarkroomActivity,
  saveCompletedDevelopmentRecords,
} from "../apps/web/src/views/library/maintenance-darkroom.ts";
import {
  createCatalogSelect,
  createChemistrySelect,
  createInstanceSelect,
  createShootSelect,
} from "../apps/web/src/views/library/maintenance-selectors.ts";
import { openFrameLinker } from "../apps/web/src/views/library/scanning-linker.ts";
import { openScanSession } from "../apps/web/src/views/library/scanning-view.ts";
import { renderRollBoard } from "../apps/web/src/views/library/workflows-board.ts";
import {
  openWorkflowTemplate,
  renderRulesView,
  renderWorkflowsView,
} from "../apps/web/src/views/library/workflows-view.ts";

const item = (uri, value) => ({ uri, value });

function emptyStore(overrides = {}) {
  return {
    catalog: {},
    instance: {},
    byUri: new Map(),
    workflowTemplates: [],
    developSessions: [],
    digitizeSessions: [],
    batchRules: [],
    photoCaptureByPhoto: new Map(),
    shoots: [],
    ...overrides,
  };
}

function createServices(store, overrides = {}) {
  return {
    collections: {
      workflowTemplate: "workflow-template",
      developSession: "develop-session",
      filmRoll: "film-roll",
      chemistry: "chemistry",
      digitizeSession: "digitize-session",
      exposure: "exposure",
    },
    stageLabels: {
      capture: "Capture",
      develop: "Develop",
      digitize: "Digitize",
      digital: "Render/export",
      print: "Print",
      edit: "Edit",
      output: "Output",
      other: "Other",
    },
    mediums: ["film", "digital"],
    getStore: () => store,
    reloadStore: vi.fn(async () => {}),
    saveRecord: vi.fn(async () => "at://saved"),
    deleteRecord: vi.fn(async () => {}),
    saveWorkflowTemplate: vi.fn(async () => "at://template"),
    instanceLabel: (_kind, value) => value?.nickname || value?.label || value?.name || "Item",
    catalogLabel: (_kind, value) => value.name || value.model || "Catalog item",
    chemistryRoles: (value) => value.roles || [],
    enumLabel: (value) => value,
    kindLabelPlural: (kind) => `${kind}s`,
    icon: (name) => document.createTextNode(name),
    isAdvanced: () => false,
    inspect: vi.fn(),
    activeDevelopment: () => null,
    openDevelopmentTimer: vi.fn(async () => {}),
    capturePhotos: vi.fn(async () => []),
    blobUrl: vi.fn(async () => "blob:photo"),
    computeLintFindings: () => [],
    reserveQuantity: (value) => Number(value.quantity) || 0,
    filmStockLabel: () => "Tri-X",
    ...overrides,
  };
}

beforeEach(() => {
  document.body.replaceChildren();
});

describe("extracted library activity views", () => {
  it("renders recent darkroom activity as neutral, wrapping ledger rows", () => {
    const roll = item("at://roll/one", { label: "Roll with a deliberately long descriptive label" });
    const chemistry = item("at://chemistry/developer", { nickname: "D-76 stock working bottle" });
    const development = item("at://development/one", {
      process: "bw",
      filmRolls: [roll.uri],
      steps: [
        {
          name: "Developer",
          kind: "chemical-bath",
          roles: ["film-developer"],
          chemistries: [chemistry.uri],
          actualTimeSeconds: 440,
          agitationMethod: "inversion",
          agitationScheme: { initialSec: 60, everySec: 60, forSec: 10 },
        },
      ],
      finishedAt: "2026-09-20T16:20:00.000Z",
      createdAt: "2026-09-20T16:00:00.000Z",
    });
    const store = emptyStore({
      developSessions: [development],
      byUri: new Map([
        [roll.uri, { layer: "instance", kind: "filmRoll", item: roll }],
        [chemistry.uri, { layer: "instance", kind: "chemistry", item: chemistry }],
      ]),
    });
    const body = document.createElement("main");

    renderDarkroomActivity(body, createServices(store));

    const list = body.querySelector(".development-activity-list");
    const row = list.querySelector("button.development-activity-row");
    expect(row.classList).not.toContain("row");
    expect(row.querySelector(".development-activity-main")).toBeInstanceOf(HTMLSpanElement);
    expect(row.querySelector(".development-activity-subject").textContent).toContain("Roll with a deliberately long");
    expect(row.querySelector(".development-activity-summary").textContent).toContain("D-76 stock working bottle");
    expect(row.querySelector("time").dateTime).toBe(development.value.finishedAt);
  });

  it("renders active workflow actions, including parallel logging and optional skipping", () => {
    const stage = item("at://stage/print", {
      $type: "app.graycard.workflow#printStage",
      optional: true,
      status: "ready",
    });
    const run = item("at://run/one", {
      templateName: "Negative to print",
      status: "ready",
      subjects: [{ kind: "film-negative", label: "Roll 12" }],
      stages: [{ stage: stage.uri, position: 0 }],
    });
    const store = emptyStore({ workflowRuns: [run], workflowStages: [stage] });
    const openWorkflowStageLogger = vi.fn();
    const skipWorkflowStage = vi.fn(async () => {});
    const services = createServices(store, {
      managePhotoLinks: vi.fn(),
      workflowActions: () => [stage],
      openWorkflowStageLogger,
      skipWorkflowStage,
      cancelWorkflowRun: vi.fn(async () => {}),
    });
    const body = document.createElement("main");
    renderWorkflowsView(body, services, vi.fn());
    expect(body.textContent).toContain("Active workflows");
    expect(body.textContent).toContain("Roll 12 · 0/1 complete");
    body.querySelector('[aria-label="Linked photos"]').click();
    expect(services.managePhotoLinks).toHaveBeenCalledWith(run.uri);
    body.querySelector('[aria-label="Log Print"]').click();
    [...body.querySelectorAll("button")].find((button) => button.textContent === "Skip Print").click();
    expect(openWorkflowStageLogger).toHaveBeenCalledWith(run, stage, expect.any(Function));
    expect(skipWorkflowStage).toHaveBeenCalledWith(run, stage, expect.any(Function));
    const menu = body.querySelector(".workflow-menu");
    expect(menu.open).toBe(false);
    menu.querySelector("summary").click();
    expect(menu.textContent).toContain("Cancel workflow");
    menu.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
    expect(menu.open).toBe(false);
  });

  it("builds catalog, instance, chemistry-role, and shoot selectors from injected store data", () => {
    const store = emptyStore({
      catalog: { lab: [item("at://lab", { name: "Praus" })] },
      instance: {
        camera: [item("at://camera", { nickname: "F3" })],
        chemistry: [item("at://fixer", { nickname: "Rapid Fixer", roles: ["fixer"] })],
      },
      shoots: [item("at://shoot", { label: "Walk" })],
    });
    const services = createServices(store);
    expect(createCatalogSelect("lab", "at://lab", services).selectedOptions[0].textContent).toBe("Praus");
    expect(createInstanceSelect("camera", "at://camera", services).selectedOptions[0].textContent).toBe("F3");
    const chemicals = createChemistrySelect("at://fixer", ["fixer"], services);
    expect(chemicals.selectedOptions[0].textContent).toBe("[fixer] Rapid Fixer");
    expect(createShootSelect("at://shoot", services).selectedOptions[0].textContent).toBe("Walk");
  });

  it("keeps film-back reference values while displaying resolved or unavailable catalog labels", () => {
    const store = emptyStore({
      catalog: { filmBackType: [item("at://back-type", { make: "Bronica", model: "SQ 120" })] },
      instance: {
        filmBack: [
          item("at://known-back", { type: "at://back-type", nickname: "Color" }),
          item("at://missing-back", { type: "at://missing-type", serialNumber: "123" }),
        ],
      },
    });
    const services = createServices(store, { instanceLabel: (kind, value) => instanceLabel(kind, value, store) });
    const select = createInstanceSelect("filmBack", "at://known-back", services);
    expect(select.selectedOptions[0].textContent).toBe("Color · Bronica SQ 120");
    select.value = "at://missing-back";
    expect(select.selectedOptions[0].textContent).toBe("Film back (details unavailable) · 123");
    expect(select.value).toBe("at://missing-back");
    expect(select.textContent).not.toContain("at://");
  });

  it("saves workflow templates with ordered stages and injected selectors", async () => {
    const store = emptyStore({
      instance: { camera: [], lens: [], filmRoll: [], chemistry: [], scanner: [] },
    });
    const services = createServices(store);
    openWorkflowTemplate(null, undefined, services);
    document.querySelector('[data-key="name"]').value = "Film workflow";
    const picker = document.querySelector('[aria-label="Stage to add to template steps"]');
    const add = [...document.querySelectorAll("button")].find((button) => button.textContent === "Add step");
    picker.value = "capture";
    add.click();
    picker.value = "develop";
    add.click();
    document.querySelector(".modal-actions button:not(.ghost)").click();
    await vi.waitFor(() => expect(services.saveWorkflowTemplate).toHaveBeenCalledTimes(1));
    expect(services.saveWorkflowTemplate.mock.calls[0][0]).toMatchObject({
      name: "Film workflow",
      medium: "film",
      steps: [
        { id: expect.any(String), kind: "capture" },
        { id: expect.any(String), kind: "develop" },
      ],
    });
    expect(services.reloadStore).toHaveBeenCalled();
  });

  it("keeps repeated template steps ordered with occurrence-level defaults", async () => {
    const chemistry = item("at://chemistry", { nickname: "D-76", roles: ["film-developer"] });
    const store = emptyStore({
      instance: { camera: [], lens: [], filmRoll: [], chemistry: [chemistry], scanner: [] },
      byUri: new Map([[chemistry.uri, { layer: "instance", kind: "chemistry", item: chemistry }]]),
    });
    const services = createServices(store);
    openWorkflowTemplate(
      item("at://template", {
        name: "Two bath",
        medium: "film",
        steps: [{ id: "develop-1", kind: "develop", processDefaults: { chemistry: chemistry.uri } }],
        createdAt: "2026-01-01T00:00:00Z",
      }),
      undefined,
      services,
    );
    document.querySelector('[aria-label="Duplicate Develop, step 1"]').click();
    expect(document.querySelectorAll(".workflow-step")).toHaveLength(2);
    expect(document.querySelector('[role="status"]').textContent).toMatch(/duplicated develop/i);
    document.querySelector(".modal-actions button:not(.ghost)").click();
    await vi.waitFor(() => expect(services.saveWorkflowTemplate).toHaveBeenCalledTimes(1));
    expect(services.saveWorkflowTemplate.mock.calls[0][0]).toMatchObject({
      steps: [
        { id: expect.any(String), kind: "develop", processDefaults: { chemistry: chemistry.uri } },
        { id: expect.any(String), kind: "develop", processDefaults: { chemistry: chemistry.uri } },
      ],
    });
  });

  it("keeps optional step cardinality consistent while configuring a workflow", () => {
    const store = emptyStore({ instance: { camera: [], lens: [], filmRoll: [], chemistry: [], scanner: [] } });
    const services = createServices(store);
    openWorkflowTemplate(
      item("at://template", {
        name: "Optional development",
        medium: "film",
        steps: [{ id: "develop-1", kind: "develop" }],
        createdAt: "2026-01-01T00:00:00Z",
      }),
      undefined,
      services,
    );
    document.querySelector('[aria-label="Configure Develop, step 1"]').click();
    const dialog = [...document.querySelectorAll(".modal")].find((modal) =>
      modal.querySelector("h2")?.textContent?.includes("Configure: Develop"),
    );
    const optional = dialog.querySelector("#workflow-step-optional");
    const minimum = [...dialog.querySelectorAll("label")]
      .find((label) => label.textContent?.includes("Minimum times"))
      .querySelector("input");

    expect(minimum.value).toBe("1");
    optional.click();
    expect(minimum.value).toBe("0");
    optional.click();
    expect(minimum.value).toBe("1");
  });

  it("authors an explicit branch between stable template step IDs", async () => {
    const store = emptyStore({ instance: { camera: [], lens: [], filmRoll: [], chemistry: [], scanner: [] } });
    const services = createServices(store);
    openWorkflowTemplate(null, undefined, services);
    document.querySelector('[data-key="name"]').value = "Two exports";
    const picker = document.querySelector('[aria-label="Stage to add to template steps"]');
    const add = [...document.querySelectorAll("button")].find((button) => button.textContent === "Add step");
    for (const kind of ["edit", "output", "output"]) {
      picker.value = kind;
      add.click();
    }
    const source = document.querySelector('[aria-label="Connection source step and port"]');
    const target = document.querySelector('[aria-label="Connection destination step and port"]');
    const connect = [...document.querySelectorAll("button")].find((button) => button.textContent === "Connect");
    source.selectedIndex = 0;
    target.selectedIndex = 1;
    connect.click();
    const sourceAgain = document.querySelector('[aria-label="Connection source step and port"]');
    const targetAgain = document.querySelector('[aria-label="Connection destination step and port"]');
    sourceAgain.selectedIndex = 0;
    targetAgain.selectedIndex = 2;
    [...document.querySelectorAll("button")].find((button) => button.textContent === "Connect").click();
    document.querySelector(".modal-actions button:not(.ghost)").click();
    await vi.waitFor(() => expect(services.saveWorkflowTemplate).toHaveBeenCalledTimes(1));
    const saved = services.saveWorkflowTemplate.mock.calls[0][0];
    expect(new Set(saved.steps.map((step) => step.id)).size).toBe(3);
    expect(saved.connections).toHaveLength(2);
    expect(saved.connections[0].fromStep).toBe(saved.connections[1].fromStep);
    expect(saved.connections[0].toStep).not.toBe(saved.connections[1].toStep);
  });

  it("logs lab development and advances every selected roll", async () => {
    const lab = item("at://lab-account", { nickname: "Praus" });
    const roll = item("at://roll", { label: "Roll 1", status: "exposed", createdAt: "2026-01-01T00:00:00Z" });
    const store = emptyStore({
      instance: { labAccount: [lab], filmRoll: [roll] },
      byUri: new Map([[lab.uri, { layer: "instance", kind: "labAccount", item: lab }]]),
    });
    const services = createServices(store);
    openLabDevelopment(undefined, services);
    const modal = document.querySelector(".modal");
    [...modal.querySelectorAll("label")]
      .find((label) => label.querySelector("span")?.textContent === "Lab")
      ?.querySelector("select")
      .setAttribute("data-lab", "");
    modal.querySelector('[data-lab=""]').value = lab.uri;
    modal.querySelector(`input[value="${roll.uri}"]`).checked = true;
    [...modal.querySelectorAll("label")]
      .find((label) => label.querySelector("span")?.textContent === "Push / pull")
      ?.querySelector("select")
      .setAttribute("data-push", "");
    modal.querySelector('[data-push=""]').value = "+1";
    modal.querySelector(".modal-actions button:not(.ghost)").click();
    await vi.waitFor(() => expect(services.saveRecord).toHaveBeenCalledTimes(2));
    expect(services.saveRecord.mock.calls[0][0]).toBe("develop-session");
    expect(services.saveRecord.mock.calls[0][1]).toMatchObject({
      lab: lab.uri,
      labService: "Praus",
      filmRolls: [roll.uri],
      pushPull: { unit: "stop", value: 1, scale: 1 },
      finishedAt: expect.any(String),
    });
    expect(services.saveRecord.mock.calls[0][1]).not.toHaveProperty("startedAt");
    expect(services.saveRecord.mock.calls[1]).toEqual([
      "film-roll",
      expect.objectContaining({
        status: "developed",
        lab: lab.uri,
        developedAt: expect.any(String),
        developmentLocation: "lab",
      }),
      roll,
    ]);
  });

  it("logs completed development with roll, chemistry, time, and structured agitation", async () => {
    const chemistry = item("at://chemistry", {
      nickname: "D-76 1+1",
      roles: ["film-developer"],
      rollsProcessed: 2,
      sessionsUsed: 1,
    });
    const fixer = item("at://fixer", { nickname: "Rapid Fixer", roles: ["fixer"], rollsProcessed: 4 });
    const roll = item("at://roll", { label: "Roll 1", status: "exposed", createdAt: "2026-01-01T00:00:00Z" });
    const store = emptyStore({
      instance: { chemistry: [chemistry, fixer], filmRoll: [roll] },
      byUri: new Map([
        [chemistry.uri, { layer: "instance", kind: "chemistry", item: chemistry }],
        [fixer.uri, { layer: "instance", kind: "chemistry", item: fixer }],
      ]),
    });
    const advanceWorkflowStage = vi.fn(async () => 1);
    const services = createServices(store, { advanceWorkflowStage });
    openManualDevelopment(undefined, services, { selectedRolls: [roll.uri] });
    const modal = document.querySelector(".modal");
    const fieldControl = (root, label) =>
      [...root.querySelectorAll("label.field")]
        .find((candidate) => candidate.querySelector(":scope > span")?.textContent === label)
        .querySelector("input,select,textarea");
    expect(fieldControl(modal, "Session started (optional)").value).toBe("");
    expect(fieldControl(modal, "Session finished").value).not.toBe("");
    const developerStage = modal.querySelector(".development-stage-card");
    developerStage.querySelector('[aria-label="Primary chemistry for stage"]').value = chemistry.uri;
    fieldControl(developerStage, "Actual minutes").value = "9";
    fieldControl(developerStage, "Actual seconds").value = "30";
    fieldControl(developerStage, "Agitation method").value = "inversion";
    fieldControl(developerStage, "Initial agitation (seconds)").value = "30";
    fieldControl(developerStage, "Agitate every (seconds)").value = "60";
    fieldControl(developerStage, "Agitate for (seconds)").value = "10";
    fieldControl(developerStage, "Inversions per cycle").value = "4";

    modal.querySelector('[aria-label="Development stage to add"]').value = "fixer";
    [...modal.querySelectorAll("button")].find((button) => button.textContent === "+ Add stage").click();
    const fixerStage = modal.querySelectorAll(".development-stage-card")[1];
    fixerStage.querySelector('[aria-label="Primary chemistry for stage"]').value = fixer.uri;
    fieldControl(fixerStage, "Actual minutes").value = "5";
    modal.querySelector(".modal-actions button:not(.ghost)").click();

    await vi.waitFor(() => expect(services.saveRecord).toHaveBeenCalledTimes(4));
    expect(services.saveRecord.mock.calls[0]).toEqual([
      "develop-session",
      expect.objectContaining({
        filmRolls: [roll.uri],
        tankType: "tank",
        steps: [
          expect.objectContaining({
            roles: ["film-developer"],
            chemistries: [chemistry.uri],
            actualTimeSeconds: 570,
            agitationMethod: "inversion",
            agitationScheme: {
              initialSec: 30,
              everySec: 60,
              forSec: 10,
              inversions: 4,
              continuous: undefined,
              note: undefined,
            },
          }),
          expect.objectContaining({
            roles: ["fixer"],
            chemistries: [fixer.uri],
            actualTimeSeconds: 300,
          }),
        ],
      }),
      null,
    ]);
    const development = services.saveRecord.mock.calls[0][1];
    expect(Date.parse(development.finishedAt)).toBeGreaterThan(Date.parse(development.startedAt));
    expect(services.saveRecord.mock.calls[1]).toEqual([
      "film-roll",
      expect.objectContaining({
        status: "developed",
        developedWith: chemistry.uri,
        developmentLocation: "home",
        developedAt: expect.any(String),
      }),
      roll,
    ]);
    expect(services.saveRecord.mock.calls[2]).toEqual([
      "chemistry",
      expect.objectContaining({ rollsProcessed: 3, sessionsUsed: 2, lastUsedAt: expect.any(String) }),
      chemistry,
    ]);
    expect(services.saveRecord.mock.calls[3]).toEqual([
      "chemistry",
      expect.objectContaining({ rollsProcessed: 5, sessionsUsed: 1, lastUsedAt: expect.any(String) }),
      fixer,
    ]);
    expect(advanceWorkflowStage).toHaveBeenCalledWith("develop", [roll.uri], "at://saved");
  });

  it("edits a legacy step-less home development in the full process editor", () => {
    const chemistry = item("at://chemistry", { nickname: "D-76", roles: ["film-developer"] });
    const roll = item("at://roll", { label: "Roll 1", status: "developed" });
    const development = item("at://development", {
      process: "bw",
      filmRolls: [roll.uri],
      createdAt: "2026-01-01T10:00:00Z",
      finishedAt: "2026-01-01T10:10:00Z",
    });
    const store = emptyStore({
      instance: { chemistry: [chemistry], filmRoll: [roll] },
      developSessions: [development],
      byUri: new Map([
        [chemistry.uri, { layer: "instance", kind: "chemistry", item: chemistry }],
        [roll.uri, { layer: "instance", kind: "filmRoll", item: roll }],
      ]),
    });

    openDevelopmentSession(development, undefined, createServices(store));

    const modal = document.querySelector(".modal");
    expect(modal.querySelector("h2").textContent).toBe("Edit development");
    expect(modal.textContent).toContain("Ordered process stages");
    expect(modal.querySelector(`input[value="${roll.uri}"]`).checked).toBe(true);
  });

  it("reconciles linked rolls and chemistry when a development is edited in place", async () => {
    const oldDeveloper = item("at://chemistry/old", {
      nickname: "D-76",
      roles: ["film-developer"],
      rollsProcessed: 3,
      sessionsUsed: 2,
      lastUsedAt: "2026-01-02T10:10:00Z",
    });
    const newDeveloper = item("at://chemistry/new", {
      nickname: "HC-110",
      roles: ["film-developer"],
      rollsProcessed: 4,
      sessionsUsed: 4,
    });
    const oldRoll = item("at://roll/old", {
      label: "Old roll",
      status: "developed",
      developedWith: oldDeveloper.uri,
      developmentLocation: "home",
      developmentStartedAt: "2026-01-02T10:00:00Z",
      developedAt: "2026-01-02T10:10:00Z",
    });
    const newRoll = item("at://roll/new", { label: "New roll", status: "exposed" });
    const existing = item("at://development", {
      process: "bw",
      filmRolls: [oldRoll.uri],
      steps: [{ name: "Developer", kind: "chemical-bath", roles: ["film-developer"], chemistries: [oldDeveloper.uri] }],
      startedAt: "2026-01-02T10:00:00Z",
      finishedAt: "2026-01-02T10:10:00Z",
      createdAt: "2026-01-02T10:00:00Z",
    });
    const replacement = {
      process: "bw",
      filmRolls: [newRoll.uri],
      steps: [{ name: "Developer", kind: "chemical-bath", roles: ["film-developer"], chemistries: [newDeveloper.uri] }],
      startedAt: "2026-02-03T14:00:00Z",
      finishedAt: "2026-02-03T14:09:00Z",
      createdAt: existing.value.createdAt,
    };
    const store = emptyStore({
      instance: { chemistry: [oldDeveloper, newDeveloper], filmRoll: [oldRoll, newRoll] },
      developSessions: [existing],
    });
    const services = createServices(store);

    await saveCompletedDevelopmentRecords(services, replacement, "home", existing);

    expect(services.saveRecord.mock.calls[0]).toEqual([
      "develop-session",
      expect.objectContaining({ filmRolls: [newRoll.uri], developmentLocation: "home" }),
      existing,
    ]);
    expect(services.saveRecord).toHaveBeenCalledWith(
      "film-roll",
      expect.objectContaining({ status: "exposed" }),
      oldRoll,
    );
    const oldRollUpdate = services.saveRecord.mock.calls.find(
      ([kind, , record]) => kind === "film-roll" && record === oldRoll,
    )[1];
    expect(oldRollUpdate).not.toHaveProperty("developedAt");
    expect(oldRollUpdate).not.toHaveProperty("developedWith");
    expect(services.saveRecord).toHaveBeenCalledWith(
      "film-roll",
      expect.objectContaining({
        status: "developed",
        developedWith: newDeveloper.uri,
        developedAt: replacement.finishedAt,
      }),
      newRoll,
    );
    expect(services.saveRecord).toHaveBeenCalledWith(
      "chemistry",
      expect.objectContaining({ rollsProcessed: 2, sessionsUsed: 1 }),
      oldDeveloper,
    );
    expect(services.saveRecord).toHaveBeenCalledWith(
      "chemistry",
      expect.objectContaining({ rollsProcessed: 5, sessionsUsed: 5, lastUsedAt: replacement.finishedAt }),
      newDeveloper,
    );
  });

  it("writes schema-shaped scan sessions", async () => {
    const roll = item("at://roll", { label: "Roll 1" });
    const scanner = item("at://scanner", { nickname: "V850" });
    const store = emptyStore({ instance: { filmRoll: [roll], scanner: [scanner] } });
    const services = createServices(store);
    openScanSession(undefined, services);
    const modal = document.querySelector(".modal");
    const fields = Object.fromEntries(
      [...modal.querySelectorAll("label.field")].map((label) => [
        label.querySelector("span").textContent,
        label.querySelector("input,select"),
      ]),
    );
    modal.querySelector('.scan-roll-list input[type="checkbox"]').click();
    fields.Scanner.value = scanner.uri;
    fields.Software.value = "VueScan";
    fields["Resolution (dpi)"].value = "3200";
    fields["File format"].value = "TIFF";
    fields.Started.value = "2026-09-20T11:00";
    fields.Finished.value = "2026-09-20T12:00";
    modal.querySelector(".modal-actions button:not(.ghost)").click();
    await vi.waitFor(() => expect(services.saveRecord).toHaveBeenCalledTimes(2));
    expect(services.saveRecord.mock.calls[0]).toEqual([
      "digitize-session",
      expect.objectContaining({
        scanner: scanner.uri,
        software: "VueScan",
        fileFormat: "TIFF",
        resolution: { unit: "dpi", value: 3200, scale: 1 },
        filmRolls: [roll.uri],
        startedAt: new Date("2026-09-20T11:00").toISOString(),
        finishedAt: new Date("2026-09-20T12:00").toISOString(),
      }),
      null,
    ]);
    expect(services.saveRecord.mock.calls[1]).toEqual([
      "film-roll",
      expect.objectContaining({ status: "scanned", scannedAt: new Date("2026-09-20T12:00").toISOString() }),
      roll,
    ]);
  });

  it.each([
    ["reversed", "2026-09-20T11:59"],
    ["equal", "2026-09-20T12:00"],
  ])("keeps scan values and shows an inline error for a %s interval", async (_case, finished) => {
    const services = createServices(emptyStore({ instance: { filmRoll: [], scanner: [] } }));
    openScanSession(undefined, services);
    const modal = document.querySelector(".modal");
    const fields = Object.fromEntries(
      [...modal.querySelectorAll("label.field")].map((label) => [
        label.querySelector("span").textContent,
        label.querySelector("input,select"),
      ]),
    );
    fields.Started.value = "2026-09-20T12:00";
    fields.Finished.value = finished;

    modal.querySelector(".modal-actions button:not(.ghost)").click();
    await vi.waitFor(() => expect(modal.querySelector(".field-error:not(.hidden)")?.textContent).toContain("later"));
    expect(services.saveRecord).not.toHaveBeenCalled();
    expect(fields.Started.value).toBe("2026-09-20T12:00");
    expect(fields.Finished.value).toBe(finished);
    expect(fields.Finished.getAttribute("aria-invalid")).toBe("true");
  });

  it("allows a finish-only scan without inventing a start time", async () => {
    const services = createServices(emptyStore({ instance: { filmRoll: [], scanner: [] } }));
    openScanSession(undefined, services);
    const modal = document.querySelector(".modal");
    const fields = Object.fromEntries(
      [...modal.querySelectorAll("label.field")].map((label) => [
        label.querySelector("span").textContent,
        label.querySelector("input,select"),
      ]),
    );
    fields.Started.value = "";
    fields.Finished.value = "2026-09-20T12:00";

    modal.querySelector(".modal-actions button:not(.ghost)").click();
    await vi.waitFor(() => expect(services.saveRecord).toHaveBeenCalledOnce());
    expect(services.saveRecord.mock.calls[0][1]).toMatchObject({
      finishedAt: new Date("2026-09-20T12:00").toISOString(),
    });
    expect(services.saveRecord.mock.calls[0][1]).not.toHaveProperty("startedAt");
  });

  it("only stages photos for the selected roll when the gallery spans several dates", async () => {
    const rolls = ["01", "02", "03"].map((day) =>
      item("roll-" + day, { label: day, loadedAt: "2026-01-" + day, exposedAt: "2026-01-" + day }),
    );
    const exposure = rolls.map(({ uri }) => item("shot-" + uri, { roll: uri, frameNumber: 1 }));
    const services = createServices(emptyStore({ instance: { filmRoll: rolls, exposure } }));
    const galleryPhotos = ["03", "01"].map((day) => ({
      photo: item("p-" + day, { photo: {} }),
      exif: item("exif-" + day, { dateTimeOriginal: "2026-01-" + day }),
    }));
    const { modal } = openFrameLinker(undefined, services, { galleryPhotos });
    const select = modal.querySelector("select");
    expect([...select.options].map((o) => o.value)).toEqual(["", "roll-01", "roll-03"]);
    expect(select.value).toBe("");
    const action = (label) => [...modal.querySelectorAll("button")].find((b) => b.textContent === label).click();
    for (const day of ["01", "03"]) {
      select.value = "roll-" + day;
      select.dispatchEvent(new Event("change"));
      action("Auto-match in order");
    }
    expect(services.saveRecord).not.toHaveBeenCalled();
    action("Save links");
    await vi.waitFor(() => expect(services.saveRecord).toHaveBeenCalledTimes(2));
    expect(services.saveRecord.mock.calls.map(([, value]) => value.photo)).toEqual(["p-01", "p-03"]);
  });

  it("keeps matches across rolls, protects links outside a gallery and cancels picker changes", async () => {
    const rolls = ["A", "B"].map((label) => item("at://roll/" + label, { label }));
    const exposures = rolls.map(({ uri }, index) => item("at://frame/" + index, { roll: uri, frameNumber: 1 }));
    const external = item("at://linked", { roll: rolls[0].uri, frameNumber: 2, photo: "at://outside" });
    const services = createServices(emptyStore({ instance: { filmRoll: rolls, exposure: [...exposures, external] } }));
    const galleryPhotos = ["One", "Two"].map((alt) => ({ photo: item("at://photo/" + alt, { alt, photo: {} }) }));
    const { modal } = openFrameLinker(undefined, services, { galleryPhotos });
    const select = modal.querySelector("select");
    const button = (label) => [...document.querySelectorAll(".modal button")].find((b) => b.textContent === label);
    select.value = rolls[0].uri;
    select.dispatchEvent(new Event("change"));
    expect(modal.textContent).toContain("Linked to another photo");
    button("Link photo").click();
    document.querySelector(".photo-pick").click();
    button("Done").click();
    await vi.waitFor(() => expect(document.querySelector(".photo-pick")).toBeNull());
    select.value = rolls[1].uri;
    select.dispatchEvent(new Event("change"));
    button("Auto-match in order").click();
    expect(modal.textContent).toContain("2 pending links");
    button("Change").click();
    document.querySelector(".photo-pick").click();
    document.querySelector('.modal[aria-label="Pick the scanned photo"] .modal-actions .ghost').click();
    expect(services.capturePhotos).not.toHaveBeenCalled();
    expect(services.saveRecord).not.toHaveBeenCalled();
    button("Save links").click();
    await vi.waitFor(() => expect(services.saveRecord).toHaveBeenCalledTimes(2));
    expect(services.saveRecord.mock.calls.map(([, value]) => value.photo)).toEqual(
      galleryPhotos.map(({ photo }) => photo.uri),
    );
  });

  it("can unlink even the last deleted scan without losing the logged exposure", async () => {
    const roll = item("at://roll", { label: "Test roll" });
    const shot = item("at://shot", { roll: roll.uri, frameNumber: 4, aperture: "8", photo: "at://gone" });
    const services = createServices(emptyStore({ instance: { filmRoll: [roll], exposure: [shot] } }));
    const { modal } = openFrameLinker(undefined, services);
    const button = (label) => [...modal.querySelectorAll("button")].find((b) => b.textContent === label);
    await vi.waitFor(() => expect(modal.textContent).toContain("Photo unavailable"));
    button("Unlink").click();
    expect(modal.textContent).toContain("Link will be removed");
    expect(services.saveRecord).not.toHaveBeenCalled();
    button("Save links").click();
    await vi.waitFor(() => expect(services.saveRecord).toHaveBeenCalledOnce());
    const [, value, existing] = services.saveRecord.mock.calls[0];
    expect(value).toMatchObject({ roll: roll.uri, frameNumber: 4, aperture: "8" });
    expect(value).not.toHaveProperty("photo");
    expect(existing).toBe(shot);
  });

  it("does not offer the finish shortcut when all the session's frames are linked", async () => {
    const roll = item("at://roll", { label: "Roll 1", status: "developed" });
    const exposure = item("at://frame", { roll: roll.uri, frameNumber: 1, photo: "at://photo" });
    const existing = item("at://scan", { filmRolls: [roll.uri], startedAt: "2025-01-01T10:00:00Z" });
    const services = createServices(emptyStore({ instance: { filmRoll: [roll], exposure: [exposure] } }));
    openScanSession(undefined, services, { mode: "finish", existing });
    document.querySelector(".modal-actions button:not(.ghost)").click();
    await vi.waitFor(() => expect(document.body.textContent).toContain("Digitization finished"));
    expect(document.querySelector(".toast-action")).toBeNull();
  });

  it("offers the nearest EXIF matches first and keeps older and undated photos available", async () => {
    const roll = item("at://roll", { label: "Roll 1" });
    const exposure = item("at://exposure", { roll: roll.uri, frameNumber: 1, takenAt: "2026-02-07T15:00:00Z" });
    const photos = Array.from({ length: 82 }, (_, i) => item("at://photo/" + i, { alt: "Photo " + i, photo: {} }));
    const store = emptyStore({ instance: { filmRoll: [roll], exposure: [exposure] } });
    const services = createServices(store, {
      capturePhotos: async () => photos,
      captureDates: async () =>
        new Map([
          [photos[0].uri, "2026-02-07T15:04:30Z"],
          [photos[81].uri, "2026-02-07T15:00:00Z"],
        ]),
    });
    openFrameLinker(undefined, services);
    expect(document.querySelector(".framelink-roll").textContent).toBe("Roll 1");
    const button = (text) =>
      [...document.querySelectorAll(".modal button")].find((b) => b.textContent === text && !b.disabled);
    await vi.waitFor(() => expect(button("Link photo")).toBeTruthy());
    button("Link photo").click();
    const choices = () => [...document.querySelectorAll(".photo-pick")].map((b) => b.getAttribute("aria-label"));
    expect(choices()).toEqual(["Photo 81", "Photo 0"]);
    button("Show all photos").click();
    expect(choices()).toHaveLength(80);
    button("Show more photos").click();
    expect(choices()).toHaveLength(82);
    expect(services.saveRecord).not.toHaveBeenCalled();
  });

  it("auto-links frame records to loaded photos through injected persistence", async () => {
    const roll = item("at://roll", { label: "Roll 1" });
    const exposure = item("at://exposure", { roll: roll.uri, frameNumber: 1 });
    const photo = item("at://photo", { alt: "Scan one", photo: { ref: { $link: "blob" } } });
    const store = emptyStore({ instance: { filmRoll: [roll], exposure: [exposure] } });
    const services = createServices(store, { capturePhotos: vi.fn(async () => [photo]) });
    openFrameLinker(undefined, services);
    const modal = document.querySelector(".modal");
    expect(modal.querySelector(".framelink-roll").textContent).toBe("Roll 1");
    await vi.waitFor(() =>
      expect(
        [...modal.querySelectorAll("button")].some(
          (button) => button.textContent === "Auto-match in order" && !button.disabled,
        ),
      ).toBe(true),
    );
    [...modal.querySelectorAll("button")].find((button) => button.textContent === "Auto-match in order").click();
    [...modal.querySelectorAll("button")].find((button) => button.textContent === "Save links").click();
    await vi.waitFor(() => expect(services.saveRecord).toHaveBeenCalledTimes(1));
    expect(services.saveRecord).toHaveBeenCalledWith(
      "exposure",
      expect.objectContaining({ photo: photo.uri }),
      exposure,
    );
  });

  it("renders rule findings, roll-board reserve totals, and insights from one store snapshot", () => {
    const camera = item("at://camera", { nickname: "F3" });
    const chemistry = item("at://chemistry", {
      nickname: "Fixer",
      volumeMl: 1000,
      volumeRemainingMl: 500,
      rollsProcessed: 2,
    });
    const roll = item("at://roll", { label: "Roll 1", status: "developed" });
    const reserve = item("at://reserve", { stock: "at://stock", quantity: 3 });
    const capture = item("at://capture", { camera: camera.uri });
    const store = emptyStore({
      catalog: { filmStock: [item("at://stock", { name: "Tri-X" })] },
      instance: { camera: [camera], lens: [], filmRoll: [roll], filmStockpile: [reserve], chemistry: [chemistry] },
      byUri: new Map([[camera.uri, { layer: "instance", kind: "camera", item: camera }]]),
      batchRules: [item("at://rule", { name: "Normalize dates" })],
      photoCaptureByPhoto: new Map([["at://photo", capture]]),
    });
    const services = createServices(store, {
      computeLintFindings: () => [{ title: "Review", detail: "One issue", severity: "info", count: 1 }],
    });
    const body = document.createElement("div");
    renderRulesView(body, services);
    renderRollBoard(body, services);
    renderInsightsView(body, services);
    expect(body.textContent).toContain("Review");
    expect(body.textContent).toContain("Normalize dates");
    expect(body.textContent).toContain("3 in reserve");
    expect(body.textContent).toContain("Chemistry status");
    expect(body.textContent).toContain("Most used");
  });

  it("keeps volume and roll usage separate, with a quantity meter only for recorded volume", () => {
    const store = emptyStore({
      instance: {
        chemistry: [
          item("at://both", { volumeMl: 1000, volumeRemainingMl: 625, rollsProcessed: 5, maxRollsRecommended: 16 }),
          item("at://count", { rollsProcessed: 10, maxRollsRecommended: 10 }),
          item("at://unknown", {}),
        ],
      },
    });
    const body = document.createElement("div");
    renderChemistryStatus(body, createServices(store));
    const rows = body.querySelectorAll(".chemistry-status-row");
    const meter = rows[0].querySelector('[role="meter"]');
    expect(meter.getAttribute("aria-valuenow")).toBe("625");
    expect(meter.getAttribute("aria-valuemax")).toBe("1000");
    expect(meter.getAttribute("aria-valuetext")).toBe("625 of 1000 mL remaining");
    expect(meter.firstElementChild.style.width).toBe("62.5%");
    expect(rows[0].textContent).toContain("5 of 16 recommended rolls used");
    expect(rows[1].querySelector('[role="meter"]')).toBeNull();
    expect(rows[1].textContent).toContain("Recommended limit reached");
    expect(rows[2].querySelector('[role="meter"]')).toBeNull();
    expect(rows[2].textContent).toContain("Volume remainingNot recordedRoll usageNot recorded");
    expect(body.querySelector('[role="progressbar"]')).toBeNull();
  });

  it("shows multi-role chips separately from chemistry names and keeps selector categories once", () => {
    const product = item("at://type", { brand: "CineStill", name: "Df96", roles: ["film-developer", "fixer"] });
    const store = emptyStore({
      catalog: { chemistryType: [product] },
      instance: { chemistry: [item("at://bottle", { type: product.uri })] },
    });
    const deps = createServices(store, {
      instanceLabel: (kind, value, options) => instanceLabel(kind, value, store, options),
      chemistryRoles: () => product.value.roles,
    });
    const body = document.createElement("div");
    renderChemistryStatus(body, deps);
    expect(body.querySelector("strong").textContent).toBe("CineStill Df96");
    expect([...body.querySelectorAll(".chemistry-role-chip")].map((chip) => chip.textContent)).toEqual([
      "Film developer",
      "Fixer",
    ]);
    const select = createChemistrySelect("", undefined, deps);
    expect(select.options[1].textContent.match(/fixer/gi)).toHaveLength(1);
    expect(select.options[1].textContent).toContain("CineStill Df96");
  });

  it.each([
    [{ volumeMl: 1000, volumeRemainingMl: 0 }, "0 of 1000 mL remaining", "0%"],
    [{ volumeMl: 1000, volumeRemainingMl: 1000 }, "1000 of 1000 mL remaining", "100%"],
    [{ volumeMl: 1000, volumeRemainingMl: 1200 }, "1200 of 1000 mL remaining", "100%"],
    [{ volumeMl: 0, volumeRemainingMl: 50 }, "50 mL remaining · total not recorded", null],
    [{ volumeMl: 1000 }, "Remaining not recorded · 1000 mL total", null],
    [{ rollsProcessed: 0, maxRollsRecommended: 10 }, "0 of 10 recommended rolls used", null],
    [{ rollsProcessed: 11, maxRollsRecommended: 10 }, "Recommended limit exceeded", null],
    [{ maxRollsRecommended: 10 }, "Usage not recorded · 10 rolls recommended", null],
  ])("preserves recorded chemistry quantities without inventing missing capacity: %j", (value, label, width) => {
    const body = document.createElement("div");
    renderChemistryStatus(
      body,
      createServices(emptyStore({ instance: { chemistry: [item("at://chemistry", value)] } })),
    );
    expect(body.textContent).toContain(label);
    const fill = body.querySelector(".chemistry-capacity-fill");
    expect(fill?.style.width ?? null).toBe(width);
  });

  it("renders workflow completion and next action on a roll", () => {
    const roll = item("at://roll", { label: "Roll 9", status: "developed" });
    const capture = item("at://stage/capture", {
      $type: "app.graycard.workflow#captureStage",
      filmRoll: roll.uri,
    });
    const develop = item("at://stage/develop", {
      $type: "app.graycard.workflow#developStage",
      session: "at://session/develop",
    });
    const digitize = item("at://stage/digitize", {
      $type: "app.graycard.workflow#digitizeStage",
      session: "at://session/digitize",
    });
    const developSession = item("at://session/develop", { finishedAt: "2026-01-02T00:00:00Z" });
    const digitizeSession = item("at://session/digitize", { filmRolls: [roll.uri] });
    const run = item("at://run", {
      stages: [
        { stage: capture.uri, position: 0 },
        { stage: develop.uri, position: 1 },
        { stage: digitize.uri, position: 2 },
      ],
    });
    const store = emptyStore({
      instance: { filmRoll: [roll], filmStockpile: [] },
      workflowRuns: [run],
      workflowStages: [capture, develop, digitize],
      byUri: new Map([
        [developSession.uri, { layer: "other", item: developSession }],
        [digitizeSession.uri, { layer: "other", item: digitizeSession }],
      ]),
    });
    const body = document.createElement("div");
    renderRollBoard(body, createServices(store));
    expect(body.textContent).toContain("2/3 · Next: Digitize");
    const progress = body.querySelector('[role="progressbar"]');
    expect(progress.getAttribute("aria-valuenow")).toBe("2");
    expect(progress.getAttribute("aria-valuemax")).toBe("3");
  });
});
