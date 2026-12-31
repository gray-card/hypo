// graycard.js: app.graycard.* data layer

import {
  exifToForm,
  flushRecordOperation,
  formToExifValue,
  listRecordCollections,
  parseAtUri,
  recordRkey,
} from "./grain.js";
import { sharedSetup, usesSource } from "./sharedSetup.js";
import * as outbox from "./outbox.js";
import { prepareSchemaWrite } from "./schemaRuntime.js";
import {
  NS,
  ALL_CATALOG_KINDS,
  CATALOG_KINDS,
  INSTANCE_KINDS,
  RECORD_NSID_LIST,
} from "../packages/lexicon/src/namespaces.ts";
import { assertConsumableLifecycle, assertFilmRollCarrier, assertRecordTimeSpans } from "@hypo/domain";
import { migrateLegacyDeveloperRecords } from "./legacyDeveloperMigration.ts";
import { migrateDevelopSessions } from "./developSessionMigration.ts";
import { migrateFilterStacks } from "./filterStackMigration.ts";
import { migrateLegacyShapes } from "./legacyShapeMigration.ts";
import { kindLabel } from "./ui/labels.js";

export { NS, CATALOG_KINDS, INSTANCE_KINDS };
export { resolvePhotoCapture } from "@hypo/domain/photo-capture";

const TYPE_REF = {
  camera: "cameraType",
  filmBack: "filmBackType",
  lens: "lensType",
  filter: "filterType",
  scanner: "scannerType",
  chemistry: "chemistryType",
  filmRoll: "filmStock",
  filmStockpile: "filmStock",
  enlarger: "enlargerType",
  printer: "printerType",
  lightSource: "lightSourceType",
  enlargingLens: "enlargingLensType",
};

const SCALE = 1_000_000;

export function scaledToDisplay(n) {
  return n != null ? String(n / SCALE) : "";
}

export function displayToScaled(text) {
  const v = parseFloat(String(text).trim());
  return Number.isFinite(v) ? Math.round(v * SCALE) : null;
}

// build a self-describing app.graycard.defs#measure object from a display value.
export function displayToMeasure(text, unit, scale = SCALE) {
  const v = parseFloat(String(text).trim());
  return Number.isFinite(v) ? { value: Math.round(v * scale), unit, scale } : null;
}

export function measureToDisplay(m) {
  if (!m || m.value == null) return "";
  const scale = m.scale ?? 1;
  return String(m.value / scale);
}

// geoLocation stores lat/lon as integer degrees x 1e7 and altitude/accuracy as
// integer millimetres, so we scale the floats from the browser Geolocation API.
const GEO_SCALE = 1e7;
const ALT_SCALE = 1000;

export function geoToScaled({ latitude, longitude, altitude, accuracy } = {}) {
  const g = {};
  if (Number.isFinite(latitude)) g.latitude = Math.round(latitude * GEO_SCALE);
  if (Number.isFinite(longitude)) g.longitude = Math.round(longitude * GEO_SCALE);
  if (Number.isFinite(altitude)) g.altitude = Math.round(altitude * ALT_SCALE);
  if (Number.isFinite(accuracy)) g.accuracy = Math.round(accuracy * ALT_SCALE);
  return g;
}

export function scaledToGeo(g) {
  if (!g) return null;
  const out = {};
  if (g.latitude != null) out.latitude = g.latitude / GEO_SCALE;
  if (g.longitude != null) out.longitude = g.longitude / GEO_SCALE;
  if (g.altitude != null) out.altitude = g.altitude / ALT_SCALE;
  if (g.accuracy != null) out.accuracy = g.accuracy / ALT_SCALE;
  return out;
}

export function parseFocalLengthFromModel(model) {
  if (!model) return null;
  const m = /(\d+(?:\.\d+)?)\s*mm/i.exec(model);
  return m ? parseFloat(m[1]) : null;
}

function mapRecords(records) {
  return records
    .map((record) => ({ record, sortKey: JSON.stringify(record.value) }))
    .sort((left, right) => left.sortKey.localeCompare(right.sortKey))
    .map(({ record }) => ({
      uri: record.uri,
      cid: record.cid,
      rkey: recordRkey(record.uri),
      value: record.value,
      schemaRuntime: record.schemaRuntime,
    }));
}

// A shoot's date for ordering: when it was shot (startedAt), else when the record
// was created. Shoots are shown newest-first everywhere they appear.
export const shootDateKey = (v) => v?.startedAt || v?.createdAt || "";
export const compareShootsByDate = (a, b) => shootDateKey(b.value).localeCompare(shootDateKey(a.value));

const migrationRefreshes = new WeakMap();

function refreshMigratedCollections(agent, did) {
  let repositories = migrationRefreshes.get(agent);
  if (!repositories) {
    repositories = new Map();
    migrationRefreshes.set(agent, repositories);
  }
  if (repositories.has(did)) return repositories.get(did);
  const refresh = listRecordCollections(agent, did, RECORD_NSID_LIST, { refresh: true }).then(
    (collections) => {
      repositories.set(did, null);
      return collections;
    },
    (error) => {
      repositories.delete(did);
      throw error;
    },
  );
  repositories.set(did, refresh);
  return refresh;
}

function writeTarget(agent, did, collection, uri) {
  const source = sharedSetup(agent, did);
  const target = source && usesSource(source, collection) ? source : { agent, did };
  if (source && uri && !uri.startsWith("at://" + target.did + "/" + collection + "/"))
    throw new Error("This record belongs to a different setup. Switch accounts to edit it.");
  return target;
}

/** Assemble a store snapshot from the collection cache unless refresh is explicit. */
export async function readStoreSnapshot(agent, did, { refresh = false, refreshCollections = [] } = {}) {
  const migration = await migrateLegacyDeveloperRecords(agent, did);
  const developSessionMigration = await migrateDevelopSessions(agent, did);
  const filterStackMigration = await migrateFilterStacks(agent, did);
  const legacyShapeMigration = await migrateLegacyShapes(agent, did);
  const migrated =
    migration.migrated ||
    developSessionMigration.migrated ||
    filterStackMigration.migrated ||
    legacyShapeMigration.migrated;
  const catalog = {};
  const instance = {};
  const byUri = new Map();

  // RECORD_NSID_LIST is generated from the lexicon suite. Loading from that
  // exhaustive list prevents a newly added or less-visible record type from
  // falling outside the shared store merely because no feature-specific array
  // was updated. Every collection is independent, so fetch them concurrently.
  // Migration results stay memoized for the agent. Share the post-migration
  // refresh once instead of turning every later cached read into a full sync.
  const migrationRefresh = migrated && refreshMigratedCollections(agent, did);
  const source = sharedSetup(agent, did);
  const options = { refresh, refreshCollections };
  const shared = source ? RECORD_NSID_LIST.filter((name) => usesSource(source, name)) : [];
  const [collectionLists, setupLists] = await Promise.all([
    migrationRefresh || listRecordCollections(agent, did, RECORD_NSID_LIST, options),
    source ? listRecordCollections(source.agent, source.did, shared, options) : [],
  ]);
  const recordsByCollection = Object.fromEntries(
    RECORD_NSID_LIST.map((collection, index) => [collection, mapRecords(collectionLists[index])]),
  );

  // Keep older references resolvable without mixing the two inventories in pickers.
  shared.forEach((name, index) => {
    const [, , layer, kind] = name.split(".");
    const info = layer === "catalog" || layer === "instance" ? { layer, kind } : { layer: "other", collection: name };
    for (const item of recordsByCollection[name]) byUri.set(item.uri, { ...info, item });
    recordsByCollection[name] = mapRecords(setupLists[index]);
  });

  // Index every record, including types whose primary editor is outside the
  // Library. Catalog and instance entries below replace this generic metadata
  // with their more specific layer and kind.
  for (const [collection, records] of Object.entries(recordsByCollection)) {
    for (const item of records) byUri.set(item.uri, { layer: "other", collection, item });
  }

  ALL_CATALOG_KINDS.forEach((kind) => {
    catalog[kind] = recordsByCollection[NS.catalog[kind]];
    for (const item of catalog[kind]) byUri.set(item.uri, { layer: "catalog", kind, item });
  });
  INSTANCE_KINDS.forEach((kind) => {
    instance[kind] = recordsByCollection[NS.instance[kind]];
    for (const item of instance[kind]) byUri.set(item.uri, { layer: "instance", kind, item });
  });

  const photoCaptureRecs = recordsByCollection[NS.photo.capture];
  const photoWorkflowRecs = recordsByCollection[NS.photo.workflow];
  const sceneGraphRecs = recordsByCollection[NS.scene.graph];
  const maintenanceSessions = recordsByCollection[NS.process.maintenanceSession];
  const galleryDefaultsRecs = recordsByCollection[NS.gallery.defaults];
  const workflowRuns = recordsByCollection[NS.workflow.run];
  const workflowStages = recordsByCollection[NS.workflow.stage];
  const workflowTemplates = recordsByCollection[NS.workflow.template];
  const shoots = recordsByCollection[NS.session.capture];
  const batchRules = recordsByCollection[NS.rule.batch];
  const developSessions = recordsByCollection[NS.process.developSession];
  const digitizeSessions = recordsByCollection[NS.process.digitizeSession];
  const editSessions = recordsByCollection[NS.process.editSession];
  const printSessions = recordsByCollection[NS.process.printSession];
  const renderSessions = recordsByCollection[NS.process.renderSession];

  const photoCaptureByPhoto = new Map();
  for (const r of photoCaptureRecs) {
    photoCaptureByPhoto.set(r.value.photo, {
      uri: r.uri,
      cid: r.cid,
      rkey: recordRkey(r.uri),
      value: r.value,
      schemaRuntime: r.schemaRuntime,
    });
  }

  const photoWorkflowByPhoto = new Map();
  for (const r of photoWorkflowRecs) {
    photoWorkflowByPhoto.set(r.value.photo, {
      uri: r.uri,
      cid: r.cid,
      rkey: recordRkey(r.uri),
      value: r.value,
      schemaRuntime: r.schemaRuntime,
    });
  }

  const exposuresByRoll = new Map();
  for (const exposure of instance.exposure || []) {
    const roll = exposure.value.roll;
    if (!roll) continue;
    const frames = exposuresByRoll.get(roll) || [];
    frames.push(exposure);
    exposuresByRoll.set(roll, frames);
  }
  for (const frames of exposuresByRoll.values()) {
    frames.sort((left, right) => (left.value.frameNumber ?? 0) - (right.value.frameNumber ?? 0));
  }

  const sceneGraphByPhoto = new Map();
  for (const r of sceneGraphRecs) {
    if (r.value.subject)
      sceneGraphByPhoto.set(r.value.subject, { uri: r.uri, value: r.value, schemaRuntime: r.schemaRuntime });
  }

  const maintenanceBySubject = new Map();
  for (const r of maintenanceSessions) {
    if (!r.value.subject) continue;
    const list = maintenanceBySubject.get(r.value.subject) || [];
    list.push(r);
    maintenanceBySubject.set(r.value.subject, list);
  }

  const galleryDefaultsByGallery = new Map();
  for (const r of galleryDefaultsRecs) {
    galleryDefaultsByGallery.set(r.value.gallery, {
      uri: r.uri,
      cid: r.cid,
      rkey: recordRkey(r.uri),
      value: r.value,
      schemaRuntime: r.schemaRuntime,
    });
  }

  shoots.sort(compareShootsByDate); // newest-first, inherited by every consumer of store.shoots

  return {
    catalog,
    instance,
    byUri,
    recordsByCollection,
    photoCaptureByPhoto,
    photoWorkflowByPhoto,
    exposuresByRoll,
    sceneGraphByPhoto,
    maintenanceBySubject,
    galleryDefaultsByGallery,
    workflowRuns,
    workflowStages,
    workflowTemplates,
    shoots,
    batchRules,
    developSessions,
    digitizeSessions,
    editSessions,
    printSessions,
    renderSessions,
    maintenanceSessions,
    processSessions: [...developSessions, ...digitizeSessions, ...editSessions, ...printSessions, ...renderSessions],
  };
}

/** @deprecated Prefer readStoreSnapshot; retained for compatibility with feature modules. */
export const loadStore = readStoreSnapshot;

export function catalogLabel(kind, value, { includeRoles = true } = {}) {
  if (!value) return "(unknown)";
  switch (kind) {
    case "cameraType":
    case "filmBackType":
    case "lensType":
    case "scannerType":
    case "enlargerType":
    case "printerType":
    case "lightSourceType":
    case "enlargingLensType":
      return [value.make, value.model].filter(Boolean).join(" ") || value.model || kind;
    case "filmStock":
    case "paperType":
      return [value.brand, value.name].filter(Boolean).join(" ");
    case "filterType":
      return [value.make, value.name].filter(Boolean).join(" ") || value.name || kind;
    case "chemistryType": {
      const name = [value.brand, value.name].filter(Boolean).join(" ");
      const words = ` ${name.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ")} `;
      const roles = includeRoles
        ? [...new Set(value.roles || [])]
            .map((role) => role.replaceAll("-", " "))
            .filter((role) => !words.includes(` ${role.toLowerCase()} `))
            .join(" + ")
        : "";
      return [name, roles].filter(Boolean).join(" ") || "Chemistry";
    }
    case "lab":
    case "scanProfile":
      return value.name || kind;
    default:
      return value.name || value.model || kind;
  }
}

export function instanceLabel(kind, value, store, options = {}) {
  if (!value) return "(unknown)";
  const nick = value.nickname || value.label;
  const typeKey = TYPE_REF[kind];
  if (typeKey && value.type) {
    const t =
      store.catalog[typeKey]?.find((x) => x.uri === value.type)?.value ||
      store.catalog.filmStock?.find((x) => x.uri === value.stock)?.value;
    const base = t ? catalogLabel(typeKey, t, options) : `${kindLabel(kind)} (details unavailable)`;
    return [nick, base, value.serialNumber].filter(Boolean).join(" · ");
  }
  if (kind === "filmRoll" && value.stock) {
    const t = store.catalog.filmStock.find((x) => x.uri === value.stock)?.value;
    const qty = value.quantity > 1 ? `${value.quantity} on hand` : null;
    return [value.label, t && catalogLabel("filmStock", t), qty].filter(Boolean).join(" · ") || "Roll";
  }
  if (kind === "filmStockpile" && value.stock) {
    const t = store.catalog.filmStock?.find((x) => x.uri === value.stock)?.value;
    return (
      [t && catalogLabel("filmStock", t), value.quantity != null ? `×${value.quantity}` : null]
        .filter(Boolean)
        .join(" · ") || "Film reserve"
    );
  }
  if (kind === "exposure") return value.frameNumber != null ? `Frame #${value.frameNumber}` : "Exposure";
  if (kind === "filter") {
    const t = store.catalog.filterType?.find((x) => x.uri === value.type)?.value;
    return [value.nickname, t && catalogLabel("filterType", t)].filter(Boolean).join(" · ") || "Filter";
  }
  if (kind === "storageLocation") return value.name;
  if (kind === "scanSetup") return value.name || "Scanning setup";
  if (kind === "intermediate") return value.label || value.kind;
  if (kind === "labAccount") return value.nickname || value.accountId || "Lab account";
  if (kind === "enlarger") return [value.nickname, value.make, value.model].filter(Boolean).join(" · ");
  return nick || kind;
}

export async function prepareRecordWrite(collection, record, existing) {
  const prepared = await prepareSchemaWrite(collection, record, existing);
  // Workflow stages are a discriminated union, so their variant $type must
  // survive the generic record writer. Other records default to the collection.
  const value = { ...prepared, $type: prepared.$type || collection };
  assertConsumableLifecycle(collection, value);
  assertFilmRollCarrier(collection, value);
  assertRecordTimeSpans(collection, value);
  return value;
}

export async function saveRecord(agent, did, collection, record, existing, options) {
  ({ agent, did } = writeTarget(agent, did, collection, existing?.uri));
  const value = await prepareRecordWrite(collection, record, existing);
  if (existing) {
    const operation = outbox.enqueuePut(did, {
      uri: existing.uri,
      collection,
      rkey: existing.rkey,
      record: value,
      swapRecord: existing.cid,
    });
    await flushRecordOperation(agent, did, operation);
    return existing.uri;
  }
  const operation = outbox.enqueue(did, collection, value, options);
  const settled = await flushRecordOperation(agent, did, operation);
  return settled.acknowledgement?.uri || operation.tempUri;
}

export async function deleteRecord(agent, did, uri, swapRecord) {
  if (sharedSetup(agent, did)) ({ agent, did } = writeTarget(agent, did, parseAtUri(uri).collection, uri));
  const operation = outbox.enqueueDelete(did, uri, swapRecord);
  await flushRecordOperation(agent, did, operation);
}

function resolveTypeValue(store, kind, uri) {
  if (!uri) return null;
  const entry = store.byUri.get(uri);
  if (entry?.layer === "catalog") return entry.item.value;
  if (entry?.layer === "instance") {
    const inst = entry.item.value;
    const tk = TYPE_REF[entry.kind];
    if (tk && inst.type) {
      return store.catalog[tk]?.find((x) => x.uri === inst.type)?.value ?? null;
    }
    if (entry.kind === "filmRoll" && inst.stock) {
      return store.catalog.filmStock.find((x) => x.uri === inst.stock)?.value ?? null;
    }
  }
  return null;
}

export function projectCaptureToExif(form, refs, store, { mode = "fill" } = {}) {
  const out = { ...form };
  const canWrite = (k) => mode === "overwrite" || !(out[k] ?? "").trim();

  const camType = resolveTypeValue(store, "camera", refs.camera);
  const lensType = resolveTypeValue(store, "lens", refs.lens);
  let stock = null;
  if (refs.filmRoll) {
    const roll = store.instance.filmRoll.find((x) => x.uri === refs.filmRoll)?.value;
    if (roll?.stock) stock = store.catalog.filmStock.find((x) => x.uri === roll.stock)?.value;
  }

  if (camType) {
    if (canWrite("make") && camType.make) out.make = camType.make;
    if (canWrite("model") && camType.model) out.model = camType.model;
  }
  if (lensType) {
    if (canWrite("lensMake") && lensType.make) out.lensMake = lensType.make;
    if (canWrite("lensModel") && lensType.model) out.lensModel = lensType.model;
    const focal =
      lensType.focalLength35mm != null
        ? scaledToDisplay(lensType.focalLength35mm)
        : lensType.focalLengthMin != null
          ? scaledToDisplay(lensType.focalLengthMin)
          : parseFocalLengthFromModel(lensType.model);
    if (canWrite("focalLengthIn35mmFormat") && focal) {
      out.focalLengthIn35mmFormat = String(Math.round(parseFloat(focal)));
    }
    if (canWrite("fNumber") && lensType.maxAperture != null) {
      out.fNumber = scaledToDisplay(lensType.maxAperture);
    }
  }
  if (stock?.iso != null && canWrite("iSO")) {
    out.iSO = String(Math.round(stock.iso));
  }
  return out;
}

export async function savePhotoCapture(agent, did, photoUri, fields, existing) {
  const value = {
    ...(existing?.value || {}),
    photo: photoUri,
    createdAt: existing?.value?.createdAt || new Date().toISOString(),
    ...fields,
  };
  const prepared = await prepareSchemaWrite(NS.photo.capture, value, existing);
  const record = { ...prepared, $type: NS.photo.capture };

  if (existing) {
    const operation = outbox.enqueuePut(did, {
      uri: existing.uri,
      collection: NS.photo.capture,
      rkey: existing.rkey,
      record,
      swapRecord: existing.cid,
    });
    const settled = await flushRecordOperation(agent, did, operation);
    return {
      uri: existing.uri,
      cid: settled.acknowledgement?.cid || existing.cid,
      rkey: existing.rkey,
      value,
      schemaRuntime: existing.schemaRuntime,
      pending: Boolean(settled.operation),
    };
  }

  const operation = outbox.enqueue(did, NS.photo.capture, record);
  const settled = await flushRecordOperation(agent, did, operation);
  const uri = settled.acknowledgement?.uri || operation.tempUri;
  const rkey = uri.startsWith("at://") ? parseAtUri(uri).rkey : operation.id;
  return {
    uri,
    cid: settled.acknowledgement?.cid,
    rkey,
    value,
    pending: Boolean(settled.operation),
  };
}

export async function saveGalleryDefaults(agent, did, galleryUri, fields, existing) {
  const value = {
    gallery: galleryUri,
    createdAt: existing?.value?.createdAt || new Date().toISOString(),
    ...fields,
  };
  return saveRecord(agent, did, NS.gallery.defaults, value, existing);
}

export function chemistryRoles(value, store) {
  if (!value?.type) return [];
  const t = store.catalog.chemistryType.find((x) => x.uri === value.type)?.value;
  return Array.isArray(t?.roles) ? t.roles : [];
}

export function uriLayer(uri, store) {
  const entry = store.byUri.get(uri);
  return entry?.layer === "instance" ? entry.kind : entry?.layer === "catalog" ? entry.kind : null;
}

export async function saveWorkflowTemplate(agent, did, value, existing) {
  return saveRecord(agent, did, NS.workflow.template, value, existing);
}

const norm = (s) =>
  String(s || "")
    .normalize("NFKD")
    .toLowerCase()
    .replace(/[^a-z0-9]/g, "");

const gearTokenSignature = (s) =>
  String(s || "")
    .normalize("NFKD")
    .toLowerCase()
    .match(/[a-z]+|\d+(?:\.\d+)?/g)
    ?.sort()
    .join("|") || "";

// fuzzy match one gear label against a normalized exif key
function gearMatches(typeLabel, exifLabel) {
  const a = norm(typeLabel);
  const b = norm(exifLabel);
  if (!a || !b) return false;
  if (a === b || (a.length >= 6 && b.includes(a)) || (b.length >= 6 && a.includes(b))) return true;
  const aTokens = gearTokenSignature(typeLabel);
  const bTokens = gearTokenSignature(exifLabel);
  return aTokens.split("|").length >= 3 && aTokens === bTokens;
}

function gearTypeLabels(value) {
  const make = value.make || "";
  const aliases = [
    ...(Array.isArray(value.alternativeNames) ? value.alternativeNames : []),
    ...(value.exifModel ? [value.exifModel] : []),
  ].filter((name) => typeof name === "string" && name.trim());
  return [
    [make, value.model].filter(Boolean).join(" "),
    value.model || "",
    ...aliases.flatMap((alias) => [alias, [make, alias].filter(Boolean).join(" ")]),
  ];
}

// Suggest which of the user's gear a photo's EXIF points at. Returns, for camera
// and lens, the matching instances (possibly several copies of the same model)
// plus the raw make/model so the UI can offer "add it to your setup".
export function matchGear(exif, store) {
  const e = exif || {};
  const out = { camera: null, lens: null };

  const build = (make, model, typeKind, instKind, typeRefKey) => {
    const exifLabel = [make, model].filter(Boolean).join(" ").trim();
    if (!exifLabel) return null;
    // match on the full "make model" and on the model alone, since EXIF makes are
    // often verbose ("NIKON CORPORATION") while the type stores a clean make.
    const keys = [exifLabel, model].filter(Boolean);
    const typeUris = (store.catalog[typeKind] || [])
      .filter((t) => keys.some((key) => gearTypeLabels(t.value).some((label) => gearMatches(label, key))))
      .map((t) => t.uri);
    const instances = (store.instance[instKind] || [])
      .filter((it) => typeUris.includes(it.value[typeRefKey]))
      .map((it) => ({ uri: it.uri, label: instanceLabel(instKind, it.value, store) }));
    return { exifLabel, make: make || "", model: model || "", instances };
  };

  out.camera = build(e.make, e.model, "cameraType", "camera", "type");
  out.lens = build(e.lensMake, e.lensModel, "lensType", "lens", "type");
  return out;
}

export function exifValueToForm(value) {
  return exifToForm(value);
}

export { formToExifValue };
