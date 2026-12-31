import { sharedSetup } from "../sharedSetup.js";
// library.js: graycard types, instances, workflows UI
import { openRepositoryRecordCache } from "@hypo/store";
import { loadPhase } from "@hypo/ui";
import { photoLinkRecordKey } from "@hypo/domain";
import {
  NS,
  loadStore,
  prepareRecordWrite,
  saveRecord,
  deleteRecord,
  catalogLabel,
  instanceLabel,
  displayToScaled,
  displayToMeasure,
  scaledToDisplay,
  measureToDisplay,
  chemistryRoles,
  matchGear,
  saveWorkflowTemplate,
} from "../graycard.js";
import { validateSchemaRecordForWrite } from "../schemaRuntime.js";
import { splitRollFromStockpile } from "../filmReserve.js";
import { el, toast, isAdvanced, autocomplete, openModal, showView } from "./dom.js";
import { locationField } from "./mapView.js";
import { blobUrl, COLLECTIONS, flushRecordOperation, getPhotos, listRecords, recordStore } from "../grain.js";
import {
  STAGE_LABELS,
  STAGE_PROCESS_KIND,
  cancelWorkflowRun,
  MEDIUMS,
  completeWorkflowStageAndAdvance,
  findNextActionableStage,
  getActionableWorkflowStages,
  instantiateWorkflowTemplate,
  skipWorkflowStageAndAdvance,
} from "../workflow.js";
import {
  PRESETS,
  MANUFACTURERS,
  FIELD_ENUMS,
  ENUMS,
  loadCatalogPresets,
  presetCatalogStatus,
} from "../data/presets.js";
import { loadDevRecipes } from "../devRecipes.js";
import { catalogImageUrl } from "../data/catalogImage.js";
import { openInspector } from "./inspect.js";
import { instanceImageUrl } from "../data/gearImage.js";
import { kindLabel, kindLabelPlural, enumLabel, technicalFieldLabel as techLabel } from "./labels.js";
import { icon } from "./icons.js";
import { fuzzyMatches } from "./fuzzy.js";
import { lensIssueUrl } from "../data/lensSuggest.js";
import { captureGeolocation } from "../geo.js";
import { repoClient } from "../pds.js";
import * as outbox from "../outbox.js";
import { activeDevRun } from "./devTimerState.js";
import { openRuleBuilder } from "./ruleBuilder.js";
import { applyProcessBatch, previewProcessBatch } from "../processBatch.js";
import { loadShotLoggerState, saveShotLoggerState } from "./shotLoggerState.js";
import { renderFilmReserveView, renderRollLibraryView } from "../../apps/web/src/views/library/film-view.ts";
import { maybeRemoveDepletedStockpile, openRollDetail } from "../../apps/web/src/views/library/film-roll.ts";
import { createLibraryRecordRouteController } from "../../apps/web/src/views/library/library-record-route.ts";
import {
  consumeGearRouteFocus,
  rememberGearRouteFocus,
  restorePendingGearRouteFocus,
} from "../../apps/web/src/routes/library-record-focus.ts";
import {
  filmStockLabel as filmStockLabelForStore,
  framesForRoll as framesForRollInStore,
  reserveQuantity,
} from "../../apps/web/src/views/library/film-helpers.ts";
import { GEAR_TABS, countTypeReferences } from "../../apps/web/src/views/library/gear-config.ts";
import { openGearEditor, openGearForm } from "../../apps/web/src/views/library/gear-form.ts";
import { resolveGearTypeForSave } from "../../apps/web/src/views/library/gear-save.ts";
import { openGearMaintenance } from "../../apps/web/src/views/library/gear-maintenance.ts";
import { createGearThumb, renderGearTabView } from "../../apps/web/src/views/library/gear-tab.ts";
import { openShootEditor as openShootEditorView } from "../../apps/web/src/views/library/shoots-editor.ts";
import {
  effectiveShootGear as effectiveShootGearFromServices,
  openShootLogger,
} from "../../apps/web/src/views/library/shoots-logger.ts";
import {
  createCatalogSelect,
  createChemistrySelect,
  createInstanceSelect,
  createShootSelect,
} from "../../apps/web/src/views/library/maintenance-selectors.ts";
import {
  openManualDevelopment,
  openLabDevelopment,
  openDevelopmentSession,
  saveCompletedDevelopmentRecords,
} from "../../apps/web/src/views/library/maintenance-darkroom.ts";
import {
  renderBatchRulesView,
  renderDataQualityView,
  renderWorkflowTemplatesView,
} from "../../apps/web/src/views/library/workflows-view.ts";
import { openScanSession } from "../../apps/web/src/views/library/scanning-view.ts";
import { openFrameLinker } from "../../apps/web/src/views/library/scanning-linker.ts";
import { renderLibraryOverview } from "../../apps/web/src/views/library/insights-view.ts";
import { renderLibraryShell } from "../../apps/web/src/views/library/maintenance-shell.ts";
import {
  findSession,
  renderSessionDetail,
  renderSessionsView,
} from "../../apps/web/src/views/sessions/session-view.ts";
import { computeLintFindings } from "../lint.js";
import cameraTypeLexicon from "../../lexicons/app/graycard/catalog/cameraType.json";
import lensTypeLexicon from "../../lexicons/app/graycard/catalog/lensType.json";
import filmStockLexicon from "../../lexicons/app/graycard/catalog/filmStock.json";
import chemistryTypeLexicon from "../../lexicons/app/graycard/catalog/chemistryType.json";
import {
  buildApertureOptions,
  buildShutterOptions,
  STOP_FRACTIONS,
  usesExactApertureSteps,
  usesExactShutterSteps,
  parseScaledList,
  formatScaledList,
  shutterScaledToDisplay,
  displayToShutterScaled,
} from "../exposureDials.js";
import "./shotLogger.css";

async function openDevTimerLazy(ctx, opts) {
  const loading = toast("Loading manufacturer development recipes…", "info", 60_000);
  try {
    await loadDevRecipes();
    loading();
    const { openDevTimer } = await import("./devTimer.js");
    return openDevTimer(ctx, opts);
  } catch (error) {
    loading();
    toast(
      `Could not load development recipes: ${error?.message || error}. Check your connection and try again.`,
      "err",
      6000,
    );
    return null;
  }
}

const LIBRARY_NAVIGATION = [
  { label: "Library", items: [{ id: "overview", label: "Overview" }] },
  {
    label: "Equipment",
    items: [
      { id: "cameras", label: "Cameras" },
      { id: "lenses", label: "Lenses" },
      { id: "filters", label: "Filters" },
      { id: "darkroom", label: "Darkroom" },
      { id: "scanning", label: "Scanning" },
    ],
  },
  {
    label: "Materials",
    items: [
      { id: "rolls", label: "Rolls", navigate: () => ctx.navigateRolls() },
      { id: "film", label: "Film reserve" },
      { id: "chemistry", label: "Chemistry" },
    ],
  },
  {
    label: "Services and places",
    items: [
      { id: "labs", label: "Labs" },
      { id: "storage", label: "Storage" },
    ],
  },
  {
    label: "Presets",
    items: [
      { id: "workflows", label: "Workflows" },
      { id: "rules", label: "Batch rules" },
    ],
  },
  { label: "Maintenance", items: [{ id: "quality", label: "Data quality" }] },
];

let ctx = null;
const readyViews = new WeakMap();
const viewLoads = new WeakMap();

export function initLibrary(context) {
  recordRouteController.close();
  ctx = context;
}

function ensureLibraryStore({ refresh = false } = {}) {
  if (ctx?.store && !refresh) return Promise.resolve(ctx.store);
  if (!ctx?.agent || !ctx?.did) return Promise.resolve(null);
  const context = ctx;
  if (context.storeLoad) {
    if (!refresh || context.storeLoad.refresh) return context.storeLoad.promise;
    return context.storeLoad.promise.then(() => (ctx === context ? ensureLibraryStore({ refresh }) : null));
  }
  const promise = loadStore(context.agent, context.did, { refresh })
    .then((store) => {
      if (ctx === context) {
        if (!context.store || !sameStoreRecords(context.store, store)) context.store = store;
        return context.store;
      }
      return store;
    })
    .finally(() => {
      if (context.storeLoad?.promise === promise) context.storeLoad = null;
    });
  context.storeLoad = { refresh, promise };
  return promise;
}

export function readLibraryStore({ refreshIfCold = false } = {}) {
  return ensureLibraryStore({ refresh: refreshIfCold && !ctx?.store });
}

export async function reloadLibraryStore() {
  const context = ctx;
  const store = await loadStore(context.agent, context.did);
  if (ctx === context) context.store = store;
  return store;
}

function sameStoreRecords(previous, next) {
  if (previous === next) return true;
  if (!previous.byUri || !next.byUri || previous.byUri.size !== next.byUri.size) return false;
  for (const [uri, { item }] of previous.byUri) {
    const updated = next.byUri.get(uri)?.item;
    if (!updated || updated.cid !== item.cid) return false;
    if (updated.value !== item.value && JSON.stringify(updated.value) !== JSON.stringify(item.value)) return false;
  }
  return true;
}

async function renderStoreView(body, render, refresh, key = "", manual = false) {
  const context = ctx;
  const load = {};
  viewLoads.set(body, load);
  const isCurrent = () => ctx === context && viewLoads.get(body) === load;
  const subject = body.id === "rolls-body" ? "rolls" : body.id === "sessions-body" ? "sessions" : "library";
  const previous = context?.store;
  const phase = loadPhase(previous ? "Checking for updates…" : "Loading your " + subject + "…", previous ? 700 : 120);
  if (!previous) {
    body.replaceChildren(phase.node);
    body.setAttribute("aria-busy", "true");
  } else body.append(phase.node);
  const paint = async () => {
    const store = context.store;
    await render();
    if (isCurrent()) readyViews.set(body, { context, store, key });
  };
  try {
    // A request already in flight may predate changes made on another device.
    // Finish it before a manual reload so the click gets a fresh snapshot.
    if (manual && context?.storeLoad) {
      await Promise.allSettled([context.storeLoad.promise]);
      if (!isCurrent()) return;
    }
    // A prior snapshot can be shown while the server catches up. A first
    // visit without one should fetch each collection just once.
    const cached =
      refresh &&
      !previous &&
      context?.did &&
      (await (await openRepositoryRecordCache()).hasSnapshot(context.did, NS.instance.exposure));
    if (!isCurrent() || !(await ensureSessionStore({ refresh: refresh && !previous && !cached })) || !isCurrent())
      return;
    const ready = readyViews.get(body);
    if (ready?.context !== context || ready.store !== context.store || ready.key !== key) await paint();
    if (!isCurrent()) return;
    body.removeAttribute("aria-busy");
    if (!refresh || (!previous && !cached)) return;
    phase.node.classList.add("refresh-status");
    body.prepend(phase.node);
    phase.set("Checking for updates…");
    const shown = context.store;
    if (!(await ensureSessionStore({ refresh: true })) || !isCurrent() || shown === context.store) return;
    const focused = document.activeElement;
    if (!body.contains(focused) || focused.matches("summary")) await paint();
  } catch (error) {
    if (!isCurrent()) return;
    const retry = el(
      "button",
      {
        type: "button",
        class: "ghost small-btn",
        onclick: () => {
          notice.remove();
          void renderStoreView(body, render, true, key).catch(() => {
            /* Retry is offered inline. */
          });
        },
      },
      "Try again",
    );
    const notice = el("div", { class: "row", role: "alert" }, ["Couldn’t load " + subject + ". ", retry]);
    body.prepend(notice);
    throw error;
  } finally {
    phase.clear();
    phase.node.remove();
    if (isCurrent()) body.removeAttribute("aria-busy");
  }
}

export function hasReadySection(section) {
  const body = document.querySelector(section === "rolls" ? "#rolls-body" : "#library-body");
  const content = section === "rolls" ? ".gear-section" : ".library-shell:not(.library-shell-loading)";
  return Boolean(ctx && body?.querySelector(content) && readyViews.get(body)?.context === ctx);
}

const TECH_SCHEMA_KEYS = Object.fromEntries(
  Object.entries({
    cameraType: cameraTypeLexicon,
    lensType: lensTypeLexicon,
    filmStock: filmStockLexicon,
    chemistryType: chemistryTypeLexicon,
  }).map(([kind, lexicon]) => [kind, new Set(Object.keys(lexicon.defs.main.record.properties))]),
);

function activityAccount() {
  const setup = sharedSetup(ctx.agent, ctx.did);
  return setup?.activity ? setup : ctx;
}

async function uploadRecordBlob(file, fallbackMime, account = activityAccount()) {
  const bytes = new Uint8Array(await file.arrayBuffer());
  return repoClient(account.agent).uploadBlob({ bytes, mimeType: file.type || fallbackMime });
}

function gearServices() {
  const setup = sharedSetup(ctx.agent, ctx.did) || ctx;
  return {
    collections: {
      catalog: NS.catalog,
      instance: NS.instance,
      maintenanceSession: NS.process.maintenanceSession,
    },
    technicalSchemaKeys: TECH_SCHEMA_KEYS,
    getStore: () => ctx.store,
    reloadStore: async () => {
      ctx.store = await loadStore(ctx.agent, ctx.did);
    },
    saveRecord: (collection, value, existing) => saveRecord(ctx.agent, ctx.did, collection, value, existing),
    uploadBlob: (file, mime) => uploadRecordBlob(file, mime, setup),
    deleteRecord: (uri) => deleteRecord(ctx.agent, ctx.did, uri),
    catalogImageUrl: (kind, value) =>
      catalogImageUrl(kind, value, { blobUrl: (blob) => blobUrl(setup.agent, setup.did, blob) }),
    instanceImageUrl: (kind, value) => instanceImageUrl(ctx.agent, ctx.did, ctx.store, kind, value),
    catalogLabel,
    instanceLabel: (kind, value, options = {}) => instanceLabel(kind, value, ctx.store, options),
    kindLabel,
    kindLabelPlural,
    enumLabel,
    technicalFieldLabel: techLabel,
    icon,
    isAdvanced,
    inspect: openInspector,
    autocomplete,
    instanceSelect,
    locationField,
    lensIssueUrl,
    getPreset: (typeKind) => PRESETS[typeKind] || null,
    manufacturers: () => MANUFACTURERS,
    enumOptions: (key) => FIELD_ENUMS[key] || ENUMS[key] || [],
    loadCatalogPresets,
    presetCatalogStatus,
    displayToScaled,
    scaledToDisplay,
    displayToShutterScaled,
    shutterScaledToDisplay,
    parseScaledList,
    formatScaledList,
    displayToMeasure,
    measureToDisplay,
    confirmDepletedStockpile: (existing) => maybeRemoveDepletedStockpile(existing, filmViewServices(null)),
  };
}

export function countTypeRefs(typeKind, typeUri, exceptUri) {
  return countTypeReferences(ctx.store, typeKind, typeUri, exceptUri);
}

export function resolveTypeForSave(typeKind, typeRec, wikidata, kind, existing) {
  return resolveGearTypeForSave(typeKind, typeRec, wikidata, kind, existing, gearServices());
}

export function openAddGear(kind, onDone, prefill = {}, existing = null, opts = {}) {
  return openGearForm(kind, onDone, prefill, existing, opts, gearServices());
}

export const openCreateInstanceModal = (kind, onDone) => openAddGear(kind, onDone);

export function openEditGear(kind, item, onDone, opts = {}) {
  return openGearEditor(kind, item, onDone, opts, gearServices());
}

const recordRkey = (item) => item.rkey || item.uri?.split("/").filter(Boolean).at(-1);

function openEditGearRoute(kind, item, onDone) {
  const rkey = recordRkey(item);
  if (!rkey || !ctx?.navigateRecordRoute) return openEditGear(kind, item, onDone);
  rememberGearRouteFocus({ kind, rkey });
  return ctx.navigateRecordRoute({ type: "gear", kind, rkey });
}

function openRollRoute(roll) {
  const rkey = recordRkey(roll);
  if (!rkey || !ctx?.navigateRecordRoute) return openRollDetail(roll, filmViewServices(null));
  return ctx.navigateRecordRoute({ type: "roll", rkey });
}

function instanceThumb(kind, value) {
  return createGearThumb(kind, value, gearServices());
}

function openMaintenanceModal(subjectUri, onDone) {
  return openGearMaintenance(subjectUri, onDone, gearServices());
}

function renderGearTab(body, kinds) {
  const services = gearServices();
  renderGearTabView(body, kinds, services, {
    addGear: openAddGear,
    editGear: openEditGearRoute,
    maintain: openMaintenanceModal,
    render: () => renderLibrary(),
  });
}

// -- Film: compatibility wiring for the extracted Film view -------------------

function filmStockLabel(stockUri) {
  return filmStockLabelForStore(ctx.store, stockUri, catalogLabel);
}

function framesForRoll(rollUri) {
  return framesForRollInStore(ctx.store, rollUri);
}

async function advanceWorkflowStageForSubjects(kind, subjectUris, sessionUri) {
  let advanced = 0;
  for (const subjectUri of new Set(subjectUris.filter(Boolean))) {
    const next = findNextActionableStage(ctx.store, subjectUri, { kind });
    if (!next) continue;
    await completeWorkflowStageAndAdvance(ctx.agent, ctx.did, {
      store: ctx.store,
      ...next,
      sessionUri,
    });
    advanced += 1;
    ctx.store = await loadStore(ctx.agent, ctx.did);
  }
  return advanced;
}

async function managePhotoLinks(subject) {
  const context = ctx;
  const { openPhotoLinks } = await import("./photoLinks.js");
  if (ctx !== context) return;
  const collection = NS.photo.link;
  const links = () => context.store.recordsByCollection[collection] || [];
  const reload = async () => {
    context.store = await loadStore(context.agent, context.did, { refreshCollections: [collection] });
  };
  openPhotoLinks(subject, {
    actor: context.did,
    links: (uri) => links().filter((link) => link.value.subject === uri),
    refresh: reload,
    save: async (value, existing) => {
      const rkey = await photoLinkRecordKey(value.target, subject);
      const written = !existing && links().some((link) => link.uri.endsWith(`/${rkey}`));
      if (written) return;
      const pending = !existing && outbox.pending(context.did, collection).find((op) => op.rkey === rkey);
      try {
        if (pending) await flushRecordOperation(context.agent, context.did, pending);
        else await saveRecord(context.agent, context.did, collection, value, existing, { rkey });
      } catch (error) {
        if (error.name === "AuthError") {
          throw new Error("Sign in again to grant Hypo permission to save photo links.", { cause: error });
        }
        throw error;
      }
    },
    relink: async (link, target) => {
      const client = repoClient(context.agent);
      const repo = context.did;
      const rkey = await photoLinkRecordKey(target, subject);
      // Changing the occurrence changes the deterministic key. Create and
      // delete under one repo commit so neither half can succeed alone.
      const latest = await client.getLatestCommit({ did: repo });
      const current = await client.get({ repo, collection, rkey: link.rkey });
      if (current.cid !== link.cid) throw new Error("This link changed. Refresh the library before relinking.");
      const value = await prepareRecordWrite(
        collection,
        {
          ...link.value,
          target,
          updatedAt: new Date().toISOString(),
        },
        link,
      );
      await client.applyWrites({
        repo,
        swapCommit: latest.cid,
        validate: false,
        writes: [
          {
            $type: "com.atproto.repo.applyWrites#create",
            collection,
            rkey,
            value: validateSchemaRecordForWrite(collection, value),
          },
          { $type: "com.atproto.repo.applyWrites#delete", collection, rkey: link.rkey },
        ],
      });
    },
    remove: (link) => deleteRecord(context.agent, context.did, link.uri, link.cid),
  });
}

function filmViewServices(render = renderLibrary) {
  return {
    managePhotoLinks,
    stageLabels: STAGE_LABELS,
    collections: {
      filmStockpile: NS.instance.filmStockpile,
      filmRoll: NS.instance.filmRoll,
      exposure: NS.instance.exposure,
      capture: NS.session.capture,
    },
    getStore: () => ctx.store,
    reloadStore: async ({ refreshReserveLoad = false } = {}) => {
      ctx.store = await loadStore(ctx.agent, ctx.did, {
        refreshCollections: refreshReserveLoad
          ? [NS.instance.filmStockpile, NS.instance.filmRoll, NS.workflow.run, NS.workflow.stage]
          : [],
      });
    },
    renderLibrary: () => render?.(),
    saveRecord: (collection, value, existing) => saveRecord(ctx.agent, ctx.did, collection, value, existing),
    uploadBlob: uploadRecordBlob,
    deleteRecord: (uri, swapRecord) => deleteRecord(ctx.agent, ctx.did, uri, swapRecord),
    splitRoll: (stockpile, options) =>
      splitRollFromStockpile(activityAccount().agent, activityAccount().did, stockpile, options),
    instantiateWorkflow: (template, subjects, processDefaults, occurrences) =>
      instantiateWorkflowTemplate(ctx.agent, ctx.did, {
        template,
        templateUri: template.uri,
        templateCid: template.cid,
        subjects,
        processDefaults,
        occurrences,
        store: ctx.store,
      }),
    advanceWorkflowStage: advanceWorkflowStageForSubjects,
    addGear: (kind, onDone, prefill) => openAddGear(kind, onDone, prefill),
    editGear: openEditGearRoute,
    openRoll: openRollRoute,
    openCompletedDevelopment: (roll, onDone) =>
      openManualDevelopment(onDone, activityServices(), { selectedRolls: [roll.uri] }),
    editDevelopment: (session, onDone) => openDevelopmentSession(session, onDone, activityServices()),
    openScanSession: (roll, onDone) => openScanSession(onDone, activityServices(), { selectedRoll: roll.uri }),
    linkFrames: (roll, onDone) => openFrameLinker(onDone, activityServices(), { rollUris: [roll.uri] }),
    instanceSelect,
    instanceThumb,
    instanceLabel: (kind, value, options = {}) => instanceLabel(kind, value, ctx.store, options),
    catalogLabel,
    enumLabel,
    icon,
    isAdvanced,
    inspect: openInspector,
    matchGear: (exif) => matchGear(exif, ctx.store),
    getPhotos: (options) => getPhotos(ctx.agent, ctx.did, options),
    blobUrl: (blob) => blobUrl(ctx.agent, ctx.did, blob),
    rollStatuses: ENUMS.rollStatus,
    cassetteTypes: ENUMS.cassetteType,
    captureFormats: ENUMS.format,
  };
}

function renderFilmTab(body) {
  renderFilmReserveView(body, filmViewServices());
}

function renderRolls() {
  const body = document.querySelector("#rolls-body");
  if (!body) return;
  body.replaceChildren();
  renderRollLibraryView(body, filmViewServices(renderRolls));
  readyViews.set(body, { context: ctx, store: ctx.store, key: "" });
}

export async function openRolls({ refresh = true } = {}) {
  const body = document.querySelector("#rolls-body");
  if (body) await renderStoreView(body, renderRolls, refresh);
}

// -- Shoots: typed view + logger wiring behind application services ------------

function shootServices() {
  return {
    managePhotoLinks,
    stageLabels: STAGE_LABELS,
    collections: {
      capture: NS.session.capture,
      exposure: NS.instance.exposure,
      meterReading: NS.meter.reading,
    },
    getStore: () => ctx.store,
    reloadStore: async () => {
      ctx.store = await loadStore(ctx.agent, ctx.did);
    },
    loadStore: () => loadStore(ctx.agent, ctx.did),
    setStore: (store) => {
      ctx.store = store;
    },
    saveRecord: (collection, value, existing) => saveRecord(ctx.agent, ctx.did, collection, value, existing),
    instantiateWorkflow: (template, subjects, processDefaults, occurrences) =>
      instantiateWorkflowTemplate(ctx.agent, ctx.did, {
        template,
        templateUri: template.uri,
        templateCid: template.cid,
        subjects,
        processDefaults,
        occurrences,
        store: ctx.store,
      }),
    advanceWorkflowStage: advanceWorkflowStageForSubjects,
    deleteRecord: (uri) => deleteRecord(ctx.agent, ctx.did, uri),
    pendingExposures: () => outbox.pending(activityAccount().did, NS.instance.exposure),
    subscribePendingAcknowledgements: (listener) =>
      outbox.subscribeAcknowledgements(activityAccount().did, (ack) =>
        ack.operation.collection === NS.instance.exposure ? listener() : undefined,
      ),
    pendingCount: () => outbox.pendingCount(activityAccount().did),
    pendingMeterReadingCount: () => outbox.pending(activityAccount().did, NS.meter.reading).length,
    enqueueExposure: (record) => outbox.enqueue(activityAccount().did, NS.instance.exposure, record),
    flushOutbox: () => outbox.flush(activityAccount().agent, activityAccount().did),
    isOnline: () => outbox.isOnline(),
    loadMeterReadings: () =>
      repoClient(activityAccount().agent).listAll({
        repo: activityAccount().did,
        collection: NS.meter.reading,
        limit: 100,
      }),
    loadSticky: (shootUri) => loadShotLoggerState(activityAccount().did, shootUri),
    saveSticky: (shootUri, state) => saveShotLoggerState(activityAccount().did, shootUri, state),
    captureLocation: captureGeolocation,
    framesForRoll,
    filmStockLabel,
    instanceLabel: (kind, value, options = {}) => instanceLabel(kind, value, ctx.store, options),
    kindLabelPlural,
    enumLabel,
    icon,
    isAdvanced,
    inspect: openInspector,
    meteringModes: ENUMS.meteringMode,
    stopFractions: STOP_FRACTIONS,
    buildApertureOptions,
    buildShutterOptions,
    usesExactApertureSteps,
    usesExactShutterSteps,
  };
}

function openShootEditor(existing, onDone) {
  return openShootEditorView(existing, onDone, shootServices());
}

export function effectiveShootGear(shoot, kind) {
  return [...effectiveShootGearFromServices(shoot, kind, shootServices())];
}

export function openShotLogger(shoot, body) {
  return openShootLogger(shoot, shootServices(), body ? () => renderLibrary() : undefined);
}

async function openPrintSessionEditor(record, onDone) {
  const { buildProcessSessionForm } = await import("./processForms.ts");
  const photos = await getPhotos(ctx.agent, ctx.did).catch(() => []);
  const form = buildProcessSessionForm("printSession", { ...ctx.store, photos }, record?.value || {});
  return openModal(
    record ? "Edit print session" : "Log print session",
    form.nodes,
    async () => {
      const values = form.read();
      const now = new Date().toISOString();
      const next = {
        ...(record?.value || {}),
        ...values,
        createdAt: record?.value.createdAt || now,
        ...(record ? { updatedAt: now } : {}),
        provenance: record?.value.provenance || { source: "manual", assertedAt: now },
      };
      for (const [key, value] of Object.entries(values)) if (value === undefined) delete next[key];
      await saveRecord(ctx.agent, ctx.did, NS.process.printSession, next, record || null);
      ctx.store = await loadStore(ctx.agent, ctx.did, { refresh: true });
      toast(record ? "Print session updated" : "Print session logged", "ok");
      onDone?.();
    },
    { wide: true, saveLabel: record ? "Save changes" : "Log print", onClose: () => form.dispose?.() },
  );
}

function activityServices() {
  const workflowDefaults = (kind, subjectUris) => {
    const stages = [...new Set(subjectUris.filter(Boolean))]
      .map((uri) => findNextActionableStage(ctx.store, uri, { kind })?.stage)
      .filter(Boolean);
    if (!stages.length) return {};
    const defaults = stages[0].value.processDefaults || {};
    return stages.every((stage) => JSON.stringify(stage.value.processDefaults || {}) === JSON.stringify(defaults))
      ? { ...defaults }
      : {};
  };
  const openWorkflowStageLogger = async (run, stage, onDone) => {
    const variant =
      String(stage.value.$type || "")
        .split("#")[1]
        ?.replace(/Stage$/, "") || "other";
    const kind = variant === "other" ? stage.value.kind || "other" : variant;
    const processKind = STAGE_PROCESS_KIND[kind];
    const defaults = {
      ...(stage.value.processDefaults || {}),
      ...(stage.value.processDefaults?.filmRoll ? { filmRolls: [stage.value.processDefaults.filmRoll] } : {}),
    };
    const form = processKind
      ? (await import("./processForms.ts")).buildProcessSessionForm(
          processKind,
          {
            ...ctx.store,
            ...(processKind === "printSession" ? { photos: await getPhotos(ctx.agent, ctx.did).catch(() => []) } : {}),
          },
          defaults,
          {
            signals: recordStore(sharedSetup(ctx.agent, ctx.did)?.did ?? ctx.did),
          },
        )
      : null;
    const title = processKind ? `Log ${STAGE_LABELS[kind] || kind}` : `Complete ${STAGE_LABELS[kind] || kind}`;
    openModal(
      title,
      form?.nodes?.length
        ? form.nodes
        : [
            el(
              "p",
              { class: "muted" },
              "This step does not require a separate process-session record. Completing it advances every dependent branch.",
            ),
          ],
      async () => {
        const completedAt = new Date().toISOString();
        const sessionValue = processKind ? form.read() : undefined;
        const sessionUri = processKind
          ? processKind === "developSession"
            ? await saveCompletedDevelopmentRecords(activityServices(), sessionValue, "home")
            : await saveRecord(ctx.agent, ctx.did, NS.process[processKind], sessionValue, null)
          : undefined;
        await completeWorkflowStageAndAdvance(ctx.agent, ctx.did, {
          store: ctx.store,
          run,
          stage,
          sessionUri,
          completedAt,
        });
        ctx.store = await loadStore(ctx.agent, ctx.did);
        onDone?.();
      },
      { onClose: () => form?.dispose?.() },
    );
  };
  return {
    collections: {
      workflowTemplate: NS.workflow.template,
      developSession: NS.process.developSession,
      filmRoll: NS.instance.filmRoll,
      chemistry: NS.instance.chemistry,
      digitizeSession: NS.process.digitizeSession,
      exposure: NS.instance.exposure,
    },
    stageLabels: STAGE_LABELS,
    mediums: MEDIUMS,
    getStore: () => ctx.store,
    reloadStore: async () => {
      ctx.store = await loadStore(ctx.agent, ctx.did);
    },
    saveRecord: (collection, value, existing) => saveRecord(ctx.agent, ctx.did, collection, value, existing),
    deleteRecord: (uri) => deleteRecord(ctx.agent, ctx.did, uri),
    saveWorkflowTemplate: (value, existing) => saveWorkflowTemplate(ctx.agent, ctx.did, value, existing),
    instanceLabel: (kind, value, options = {}) => instanceLabel(kind, value, ctx.store, options),
    catalogLabel,
    chemistryRoles: (value) => chemistryRoles(value, ctx.store),
    enumLabel,
    kindLabelPlural,
    icon,
    isAdvanced,
    inspect: openInspector,
    openBatchRule: (record, onDone) =>
      openRuleBuilder(
        { agent: ctx.agent, did: ctx.did, store: ctx.store, detail: null },
        null,
        record?.value || null,
        async () => {
          ctx.store = await loadStore(ctx.agent, ctx.did, { refresh: true });
          onDone?.();
        },
        { existing: record },
      ),
    previewProcessBatch: (rule) => previewProcessBatch(ctx.store, rule),
    applyProcessBatch: async (rule) => {
      const result = await applyProcessBatch(ctx.store, rule, (collection, value, existing) =>
        saveRecord(ctx.agent, ctx.did, collection, value, existing),
      );
      ctx.store = await loadStore(ctx.agent, ctx.did, { refresh: true });
      return result.matched.length;
    },
    navigateSessions: (scope) => ctx?.navigateSessions?.(scope),
    navigateSession: (kind, rkey) => ctx?.navigateSession?.({ kind, rkey }),
    editSession: (kind, record, onDone) => {
      if (kind === "develop") return openDevelopmentSession(record, onDone, activityServices());
      if (kind === "digitize") return openScanSession(onDone, activityServices(), { existing: record });
      if (kind === "print") return openPrintSessionEditor(record, onDone);
      return openInspector(record);
    },
    activeDevelopment: () => activeDevRun(activityAccount().did),
    openDevelopmentTimer: (options) =>
      openDevTimerLazy(
        { ...ctx, agent: activityAccount().agent, did: activityAccount().did },
        {
          ...options,
          onSessionLogged: async (event) => {
            await advanceWorkflowStageForSubjects("develop", event.rollUris || [], event.sessionUri);
            await options.onSessionLogged?.(event);
          },
        },
      ),
    advanceWorkflowStage: advanceWorkflowStageForSubjects,
    workflowDefaults,
    managePhotoLinks,
    workflowActions: (run) => getActionableWorkflowStages(ctx.store, run),
    openWorkflowStageLogger,
    skipWorkflowStage: async (run, stage, onDone) => {
      await skipWorkflowStageAndAdvance(ctx.agent, ctx.did, { store: ctx.store, run, stage });
      ctx.store = await loadStore(ctx.agent, ctx.did);
      onDone?.();
    },
    cancelWorkflowRun: async (run, onDone) => {
      await cancelWorkflowRun(ctx.agent, ctx.did, { store: ctx.store, run });
      ctx.store = await loadStore(ctx.agent, ctx.did);
      onDone?.();
    },
    capturePhotos: () => getPhotos(ctx.agent, ctx.did),
    captureDates: async () => {
      const exif = await listRecords(ctx.agent, ctx.did, COLLECTIONS.exif, { refresh: true });
      return new Map(exif.map(({ value }) => [value.photo, value.dateTimeOriginal]));
    },
    blobUrl: (blob) => blobUrl(ctx.agent, ctx.did, blob),
    computeLintFindings: () => computeLintFindings(ctx.store),
    reserveQuantity,
    filmStockLabel,
  };
}

export function linkGalleryFrames(galleryPhotos, onDone, photosByUri) {
  return openFrameLinker(onDone, activityServices(), { galleryPhotos, photosByUri });
}

function sessionViewServices() {
  const services = activityServices();
  const refresh = async (onDone) => {
    await services.reloadStore();
    onDone?.();
  };
  return {
    ...services,
    navigateSessions: (scope) => ctx?.navigateSessions?.(scope),
    navigateSession: (kind, rkey) => ctx?.navigateSession?.({ kind, rkey }),
    editSession: (kind, record, onDone) => {
      const done = () => refresh(onDone);
      if (kind === "capture") return openShootEditor(record, done);
      if (kind === "develop") return openDevelopmentSession(record, done, services);
      if (kind === "digitize") return openScanSession(done, services, { existing: record });
      if (kind === "print") return openPrintSessionEditor(record, onDone);
      return services.inspect(record);
    },
    duplicateSession: (kind, record, onDone) => {
      const done = () => refresh(onDone);
      if (kind === "develop") return openManualDevelopment(done, services, { initial: record.value });
      if (kind === "digitize") return openScanSession(done, services, { initial: record.value });
      if (kind === "print") return openPrintSessionEditor(null, onDone);
      return undefined;
    },
    createSession: (kind, onDone) => {
      const done = () => refresh(onDone);
      if (kind === "capture") return openShootEditor(null, done);
      if (kind === "develop") return openManualDevelopment(done, services);
      if (kind === "print") return openPrintSessionEditor(null, onDone);
      return openScanSession(done, services);
    },
    logFrames: (record, onDone) => openShootLogger(record, shootServices(), () => refresh(onDone)),
    startDigitization: (onDone) => openScanSession(onDone, services, { mode: "start" }),
    finishDigitization: (record, onDone) => openScanSession(onDone, services, { mode: "finish", existing: record }),
    startDevelopment: (onDone) =>
      services.openDevelopmentTimer({
        ...(services.activeDevelopment() ? {} : { allowResume: false }),
        onDone: () => refresh(onDone),
      }),
  };
}

export function catalogSelect(catalogKind, value = "") {
  return createCatalogSelect(catalogKind, value, activityServices());
}

export function chemistrySelect(value = "", { roles } = {}) {
  return createChemistrySelect(value, roles, activityServices());
}

function renderOverviewTab(body, open) {
  renderLibraryOverview(body, activityServices(), open);
  const source = sharedSetup(ctx.agent, ctx.did);
  if (source)
    body.prepend(
      el(
        "p",
        { class: "small muted" },
        (source.activity ? "Equipment, workflows and activity" : "Equipment and workflows") +
          " saved to " +
          source.label +
          ". Change in Accounts.",
      ),
    );
}

function renderWorkflowTemplatesTab(body) {
  renderWorkflowTemplatesView(body, activityServices(), () => renderLibrary());
}

function renderBatchRulesTab(body) {
  renderBatchRulesView(body, activityServices());
}

function renderDataQualityTab(body) {
  renderDataQualityView(body, activityServices());
}

export async function renderLibrary(bodyElement) {
  await renderLibraryShell(bodyElement, {
    navigationGroups: LIBRARY_NAVIGATION,
    gearTabs: GEAR_TABS,
    defaultTab: "overview",
    hasStore: () => Boolean(ctx?.store),
    loadStore: async () => {
      await ensureLibraryStore();
    },
    matches: fuzzyMatches,
    renderOverview: renderOverviewTab,
    renderFilmReserve: renderFilmTab,
    renderGear: renderGearTab,
    renderWorkflowTemplates: renderWorkflowTemplatesTab,
    renderBatchRules: renderBatchRulesTab,
    renderDataQuality: renderDataQualityTab,
  });
  restorePendingGearRouteFocus();
}

export async function openLibrary({ refresh = true, manual = false } = {}) {
  const body = document.querySelector("#library-body");
  if (body) await renderStoreView(body, () => renderLibrary(body), refresh, body.dataset.tab || "overview", manual);
}

async function ensureSessionStore(options = {}) {
  if (!ctx?.agent || !ctx?.did) {
    showView("login-view");
    return false;
  }
  const store = await ensureLibraryStore(options);
  return Boolean(store && ctx?.store === store);
}

export async function openSessions(scope = "all", { refresh = true } = {}) {
  const body = document.querySelector("#sessions-body");
  if (body) await renderStoreView(body, () => renderSessionsView(body, sessionViewServices(), scope), refresh, scope);
}

export async function openSessionRecordRoute(target) {
  const body = document.querySelector("#sessions-body");
  const context = ctx;
  const load = {};
  if (body) {
    viewLoads.set(body, load);
    readyViews.delete(body);
  }
  if (!(await ensureSessionStore())) return;
  let entry = findSession(ctx.store, target.kind, target.rkey);
  if (!entry && (await ensureSessionStore({ refresh: true }))) entry = findSession(ctx.store, target.kind, target.rkey);
  if (ctx !== context || (body && viewLoads.get(body) !== load)) return;
  if (!entry) throw new Error(`Could not find ${target.kind} session “${target.rkey}”.`);
  if (body) renderSessionDetail(body, entry, sessionViewServices());
}

export async function openSessionAction(action) {
  if (!(await ensureSessionStore())) return;
  const services = sessionViewServices();
  const done = () => ctx?.navigateSessions?.();
  if (action === "find") return ctx?.navigateSessions?.();
  if (action === "capture") return services.createSession("capture", done);
  if (action === "develop") return services.createSession("develop", done);
  if (action === "lab-develop") return openLabDevelopment(done, services);
  if (action === "digitize") return services.createSession("digitize", done);
  if (action === "resume-development") return services.openDevelopmentTimer({ onDone: done });
}

export function instanceSelect(kind, value = "", onChange = () => {}) {
  return createInstanceSelect(kind, value, activityServices(), onChange);
}

export function shootSelect(value = "", onChange = () => {}) {
  return createShootSelect(value, activityServices(), onChange);
}

export function getStore() {
  return ctx?.store;
}

export function refreshStore() {
  return ensureLibraryStore({ refresh: true });
}

const recordRouteController = createLibraryRecordRouteController({
  getStore,
  refreshStore,
  openRoll: (roll, onClose) => openRollDetail(roll, filmViewServices(renderRolls), { onClose }),
  openGear: (kind, item, onClose) => {
    const rkey = recordRkey(item);
    const restoreFocus = consumeGearRouteFocus(kind, rkey);
    return openEditGear(kind, item, () => renderLibrary(), {
      onClose,
      restoreFocus,
    });
  },
  onRouteModalClosed: (target) => ctx?.closeRecordRoute?.(target),
});

export const openLibraryRecordRoute = (target) => recordRouteController.open(target);
export const closeLibraryRecordRoute = () => recordRouteController.close();
