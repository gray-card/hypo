// grain.js
// Public photo and gallery adapters. Only provider writers turn shared
// display values into records stored in the photographer's repository.
// Grain
// record types (all in the user's own pds):
//   social.grain.gallery        -> title, description, facets, createdAt, updatedAt
//   social.grain.gallery.item   -> links a gallery to a photo (gallery uri, item uri, position)
//   social.grain.photo          -> the image blob + alt text + aspectRatio
//   social.grain.photo.exif     -> exif metadata, linked to a photo via the `photo` at-uri
//
// grain stores all numeric exif fields scaled by 1,000,000 (see lexicon note),
// so we divide on read and multiply on write.

import {
  PHOTO,
  EXIF,
  ALBUM,
  MEMBER,
  isEntry,
  collectionOf,
  displayEntry,
  storedEntry,
  entryKey,
  linkedEntries,
  catalogLabels,
  photoGroups,
} from "./photoCatalog.js";
import { NS } from "@hypo/lexicon/namespaces";
import { editedFacets } from "./postFacets.js";
import { repoClient } from "./pds.js";
import * as outbox from "./outbox.js";
import { normalizeBlobRef, normalizeRecordBlobRefs } from "@hypo/pds";
import { RecordStore, openRepositoryRecordCache } from "@hypo/store";
import {
  decodeSchemaRecord,
  recoverKnownWriterRecord,
  prepareSchemaWrite,
  validateSchemaRecordForWrite,
} from "./schemaRuntime.js";
import { canonicalizeAndValidateGrainRecord } from "./grainValidation.js";

export const COLLECTIONS = {
  gallery: "social.grain.gallery",
  galleryItem: "social.grain.gallery.item",
  photo: "social.grain.photo",
  exif: "social.grain.photo.exif",
};

const SCALE = 1_000_000;
const recordStores = new Map();
const hydratedCollections = new WeakMap();
const collectionHydrations = new WeakMap();

export function recordStore(repo) {
  let store = recordStores.get(repo);
  if (!store) {
    store = new RecordStore({ repo });
    recordStores.set(repo, store);
    hydratedCollections.set(store, new Set());
    collectionHydrations.set(store, new Map());
    outbox.subscribeAcknowledgements(repo, async (acknowledgement) => {
      collectionHydrations.get(store).get(acknowledgement.operation.collection)?.acknowledgements.push(acknowledgement);
      store.acknowledge(acknowledgement);
      await (await openRepositoryRecordCache()).applyAcknowledgement(acknowledgement);
    });
  }
  return store;
}

/** Keep durable cache and live selectors coherent with one queued write. */
export async function flushRecordOperation(agent, did, operation) {
  const store = recordStore(did);
  store.upsertOperation(operation);
  let settled;
  try {
    settled = await outbox.flushOperation(agent, did, operation.id);
  } catch (error) {
    try {
      store.replaceOperations(await outbox.list(did));
    } catch {
      // Preserve the write failure when the durable store is unavailable too.
    }
    throw error;
  }
  if (settled.operation) {
    store.upsertOperation(settled.operation);
  } else if (!settled.acknowledgement) {
    store.removeOperation(operation.id);
  }
  return settled;
}

// at://did/collection/rkey -> { did, collection, rkey }
export function parseAtUri(uri) {
  const m = /^at:\/\/([^/]+)\/([^/]+)\/([^/]+)$/.exec(uri);

  if (!m) {
    throw new Error(`not an at-uri: ${uri}`);
  }

  return { did: m[1], collection: m[2], rkey: m[3] };
}

export function recordRkey(uri) {
  if (String(uri).startsWith("outbox://")) return String(uri).split("/").at(-1);
  return parseAtUri(uri).rkey;
}

// Read remote ⊕ pending for one collection. A missing snapshot is populated
// once; only `refresh: true` performs another network collection read.
async function hydrateRecordCollection(agent, repo, collection, store, cache, refresh) {
  const hydrated = hydratedCollections.get(store);
  if (!refresh && hydrated.has(collection)) return;
  const hydrations = collectionHydrations.get(store);
  const active = hydrations.get(collection);
  if (active) {
    await active.promise;
    if (!refresh || active.refresh) refresh = false;
  }
  if (refresh || !hydrated.has(collection)) {
    const hydration = {
      refresh,
      promise: null,
      acknowledgements: [],
    };
    hydration.promise = (async () => {
      let records;
      if (refresh || !(await cache.hasSnapshot(repo, collection))) {
        try {
          records = (await repoClient(agent).listAll({ repo, collection, limit: 100 })).map(normalizeRecordView);
          await cache.replace(repo, collection, records);
        } catch (error) {
          records ??= (await cache.read(repo, collection)).map(normalizeRecordView);
          if (!records.length && navigator.onLine !== false && error?.name !== "NetworkError") throw error;
        }
      }
      records ??= (await cache.read(repo, collection)).map(normalizeRecordView);
      records = await Promise.all(
        records.map(async (record) => {
          try {
            return await decodeSchemaRecord(record, collection);
          } catch (error) {
            if (error?.name !== "UnknownSchemaVersionError") throw error;
            const recovered = recoverKnownWriterRecord(collection, record.value);
            if (!recovered) throw error;
            const { rkey } = parseAtUri(record.uri);
            const operation = outbox.enqueuePut(repo, {
              uri: record.uri,
              collection,
              rkey,
              record: recovered.value,
              swapRecord: record.cid,
            });
            const settled = await flushRecordOperation(agent, repo, operation);
            const repaired = {
              ...record,
              cid: settled.acknowledgement?.cid || record.cid,
              value: recovered.value,
            };
            globalThis.document?.dispatchEvent(
              new CustomEvent("hypo:record-repaired", {
                detail: { uri: record.uri, collection, fields: recovered.changed },
              }),
            );
            return decodeSchemaRecord(repaired, collection);
          }
        }),
      );
      // A response started before a write can arrive after its acknowledgement.
      // Replay acknowledged edits after replacing the disk and memory snapshots.
      for (const acknowledgement of hydration.acknowledgements) await cache.applyAcknowledgement(acknowledgement);
      store.replaceRemoteCollection(collection, records, hydration.acknowledgements);
      hydrated.add(collection);
    })();
    hydrations.set(collection, hydration);
    try {
      await hydration.promise;
    } finally {
      if (hydrations.get(collection) === hydration) hydrations.delete(collection);
    }
  }
}

export async function listRecordCollections(
  agent,
  repo,
  collections,
  { refresh = false, refreshCollections = [] } = {},
) {
  const store = recordStore(repo);
  const cache = await openRepositoryRecordCache();
  const requestedRefresh = new Set(refreshCollections);
  await Promise.all(
    collections.map((collection) =>
      hydrateRecordCollection(agent, repo, collection, store, cache, refresh || requestedRefresh.has(collection)),
    ),
  );
  store.replaceOperations(await outbox.list(repo));
  return collections.map((collection) => [...store.collection(collection).value.values()]);
}

export async function listRecords(agent, repo, collection, options) {
  const [records] = await listRecordCollections(agent, repo, [collection], options);
  return records;
}

// BlobRef and CID class instances lose their prototypes when IndexedDB applies
// structured cloning. Normalize every record at both cache ingress and egress
// so cached photo refs remain usable JSON instead of `[object Object]` shells.
export function normalizeRecordView(record) {
  try {
    return { ...record, value: normalizeRecordBlobRefs(record.value) };
  } catch {
    // Keep a genuinely malformed remote record inspectable. Write paths still
    // reject it at the mandatory Grain validation boundary.
    return record;
  }
}

// list the user's photos, newest first (for linking film frames to photos by AT-URI).
export async function getPhotos(agent, did, { refresh = true } = {}) {
  return (await getPhotoLibrary(agent, did, { refresh })).photos;
}

// Retain the original records for discovery, including copies hidden by identity links.
export async function getPhotoLibrary(agent, did, { refresh = true, includeTitles = false } = {}) {
  const [records, identities, galleries = [], members = []] = await listPhotoCollections(
    agent,
    did,
    [COLLECTIONS.photo, NS.photo.identity, ...(includeTitles ? [COLLECTIONS.gallery, COLLECTIONS.galleryItem] : [])],
    {
      refresh,
    },
  );
  const photos = photoGroups(records, identities)
    .photos.map((r) => ({ uri: r.uri, cid: r.cid, value: r.value }))
    .sort((a, b) => (b.value.createdAt || "").localeCompare(a.value.createdAt || ""));
  return { photos, records, identities, galleries, members };
}

// list the user's galleries, newest first.
export async function getGalleries(agent, did, { refresh = true } = {}) {
  const [records] = await listPhotoCollections(agent, did, [COLLECTIONS.gallery], { refresh });

  return records
    .map((r) => ({
      uri: r.uri,
      cid: r.cid,
      rkey: recordRkey(r.uri),
      value: r.value,
    }))
    .sort((a, b) => (b.value.createdAt || "").localeCompare(a.value.createdAt || ""));
}

// Combine both providers at the read boundary. Raw collections and writes
// always retain their actual NSID and repository.
export async function listPhotoCollections(agent, did, collections, options) {
  const aliases = new Map([
    [COLLECTIONS.gallery, ALBUM],
    [COLLECTIONS.galleryItem, MEMBER],
    [COLLECTIONS.exif, EXIF],
    [COLLECTIONS.photo, PHOTO],
  ]);
  const requested = new Set(collections);
  for (const key of collections) if (aliases.has(key)) requested.add(aliases.get(key));
  if (requested.has(PHOTO)) {
    requested.add(NS.photo.link);
    requested.add(NS.photo.identity);
  }
  const raw = await listRecordCollections(agent, did, [...requested], options);
  const data = new Map([...requested].map((key, i) => [key, raw[i]]));
  if (requested.has(PHOTO)) {
    const result = await linkedEntries(did, data.get(PHOTO), data.get(NS.photo.link), data.get(COLLECTIONS.photo));
    data.set(PHOTO, result.photos);
  }
  return collections.map((key) =>
    aliases.has(key) ? [...data.get(key), ...data.get(aliases.get(key))] : data.get(key),
  );
}

export async function writeHypo(agent, did, collection, value, existing, rkey) {
  const record = validateSchemaRecordForWrite(
    collection,
    await prepareSchemaWrite(collection, { ...value, $type: collection }, existing),
  );
  const pending = existing?.cid
    ? outbox.enqueuePut(did, { uri: existing.uri, record, swapRecord: existing.cid })
    : outbox.enqueue(did, collection, record, { rkey });
  const result = await flushRecordOperation(agent, did, pending);
  const ack = result.acknowledgement;
  if (!ack?.uri) throw new Error("Waiting for this change to sync. Check pending changes before retrying.");
  return { uri: ack.uri, cid: ack.cid, value: record };
}

export async function keepPublication(agent, did, image) {
  const { target, alt, caption, mimeType, aspectRatio } = image;
  if (target.source.startsWith("at://" + did + "/" + COLLECTIONS.photo + "/")) return target.source;
  const rkey = await entryKey(target);
  const uri = "at://" + did + "/" + PHOTO + "/" + rkey;
  const [local, grain] = await listRecordCollections(agent, did, [PHOTO, COLLECTIONS.photo]);
  const known = [...local, ...grain];
  const group = photoGroups([...known, { uri }], await listRecords(agent, did, NS.photo.identity));
  if (group.root(uri) !== uri) return group.root(uri);
  if (known.some((r) => r.uri === uri)) return uri;
  const value = { target, createdAt: new Date().toISOString() };
  if (alt) value.alt = alt.slice(0, 10000);
  if (caption) value.caption = caption.slice(0, 10000);
  if (mimeType) value.mimeType = mimeType;
  if (aspectRatio) value.aspectRatio = aspectRatio;
  return (await writeHypo(agent, did, PHOTO, value, null, rkey)).uri;
}

export async function createAlbum(agent, did, title, description) {
  const value = { title: title.trim() || "Untitled gallery", createdAt: new Date().toISOString() };
  if (description?.trim()) value.description = description.trim();
  return (await writeHypo(agent, did, ALBUM, value)).uri;
}

export async function createEntry(agent, did, { blob, alt, aspectRatio }) {
  const value = { image: normalizeBlobRef(blob), createdAt: new Date().toISOString() };
  if (alt) value.alt = alt.slice(0, 10000);
  if (aspectRatio) value.aspectRatio = aspectRatio;
  return (await writeHypo(agent, did, PHOTO, value)).uri;
}

// load one gallery plus its ordered photos and any exif records.
export async function getGalleryDetail(agent, did, galleryUri, { refresh = true, accounts = [] } = {}) {
  // Fetch independent collections together, retaining the CIDs for subsequent swaps.
  const [galleries, galleryItems, exifRecords, photoRecords, identities] = await listPhotoCollections(
    agent,
    did,
    [COLLECTIONS.gallery, COLLECTIONS.galleryItem, COLLECTIONS.exif, COLLECTIONS.photo, NS.photo.identity],
    { refresh },
  );
  const standalone = [PHOTO, COLLECTIONS.photo].includes(collectionOf(galleryUri));
  const gallery = standalone
    ? photoRecords.find((r) => r.uri === galleryUri)
    : galleries.find((record) => record.uri === galleryUri);
  if (!gallery) {
    if (!refresh) return getGalleryDetail(agent, did, galleryUri, { refresh: true, accounts });
    throw new Error("Gallery record is unavailable");
  }
  const rkey = recordRkey(galleryUri);

  // all gallery.item rows, then keep only the ones pointing at this gallery.
  const items = standalone
    ? [{ uri: galleryUri, cid: gallery.cid, value: { item: galleryUri, position: 0 } }]
    : galleryItems
        .filter((r) => r.value.gallery === galleryUri)
        .sort((a, b) => (a.value.position ?? 0) - (b.value.position ?? 0));

  // index exif records by the photo uri they describe.
  const exifByPhoto = new Map();
  for (const r of exifRecords) {
    exifByPhoto.set(r.value.photo, { uri: r.uri, cid: r.cid, value: r.value });
  }

  // resolve each item's photo record.
  const photos = [];
  const label = catalogLabels({ records: photoRecords, identities, galleries, members: galleryItems }, [], accounts);
  const photosByUri = new Map(photoRecords.map((record) => [record.uri, record]));
  for (const item of items) {
    const photoUri = item.value.item;
    const record = photosByUri.get(photoUri);
    // A photo record might be missing/deleted. Surface a placeholder.
    const photo = record
      ? { ...record, uri: record.uri, cid: record.cid, value: record.value }
      : { uri: photoUri, cid: null, value: null, error: "Photo record is unavailable" };

    const info = record ? label(photo) : null;
    photos.push({
      item: { uri: item.uri, cid: item.cid, value: item.value },
      photo,
      destinations: info?.destinations || [],
      grainGalleries: info?.grainGalleries || [],
      exif: exifByPhoto.get(photoUri) || null,
    });
  }

  return {
    gallery: {
      uri: gallery.uri,
      cid: gallery.cid,
      rkey,
      value: gallery.value,
    },
    photos,
    photosByUri,
  };
}

// extract a cid string from a blob ref in any shape we might encounter.
//
// records read through the @atproto/api agent hydrate blobs into `BlobRef`
// instances whose `.ref` is a `CID` object (no `$link`), while raw json blobs
// carry `{ ref: { $link } }`. handle both, plus bare string refs.
export function blobCid(blob) {
  try {
    return normalizeBlobRef(blob).ref.$link;
  } catch {
    return null;
  }
}

async function imageBytes(agent, did, cid, blob) {
  const owner = blob.sourceOwner;
  if (!owner || owner === did) return repoClient(agent).getBlob({ did, cid });
  const { resolvePds } = await import("./profile.js");
  const { PublicRepoClient } = await import("@hypo/pds");
  return new PublicRepoClient(await resolvePds(owner)).getBlob({ did: owner, cid });
}

// build an object url for a photo blob so it can be shown in an <img>.
export async function blobUrl(agent, did, blob) {
  const cid = blobCid(blob);

  if (!cid) {
    return null;
  }

  const bytes = await imageBytes(agent, did, cid, blob);
  const type = blob.mimeType || "image/jpeg";

  return URL.createObjectURL(new Blob([bytes], { type }));
}

// fetch a photo blob's raw bytes (for sending to an image-analysis API, etc.).
// returns { bytes: Uint8Array, type } or null when the ref has no cid.
export async function blobBytes(agent, did, blob) {
  const cid = blobCid(blob);
  if (!cid) return null;
  const bytes = await imageBytes(agent, did, cid, blob);
  return { bytes, type: blob.mimeType || "image/jpeg" };
}

// -- exif scaling helpers -----------------------------------------------------

// convert a stored exif record value into human-friendly editable fields.
export function exifToForm(value) {
  return {
    make: value?.make ?? "",
    model: value?.model ?? "",
    lensMake: value?.lensMake ?? "",
    lensModel: value?.lensModel ?? "",
    flash: value?.flash ?? "",
    dateTimeOriginal: value?.dateTimeOriginal ?? "",
    fNumber: value?.fNumber != null ? String(value.fNumber / SCALE) : "",
    iSO: value?.iSO != null ? String(Math.round(value.iSO / SCALE)) : "",
    focalLengthIn35mmFormat:
      value?.focalLengthIn35mmFormat != null ? String(Math.round(value.focalLengthIn35mmFormat / SCALE)) : "",
    // exposure shown as a fraction ("1/125") when < 1s, else seconds.
    exposureTime: value?.exposureTime != null ? formatExposure(value.exposureTime) : "",
  };
}

export function formatExposure(scaled) {
  const seconds = scaled / SCALE;

  if (seconds >= 1) {
    return `${seconds}`;
  }

  return `1/${Math.round(1 / seconds)}`;
}

// parse an exposure field ("1/125" or "0.5") into seconds, or null if blank.
function parseExposure(text) {
  const t = String(text).trim();

  if (!t) {
    return null;
  }

  if (t.includes("/")) {
    const [num, den] = t.split("/").map((s) => parseFloat(s.trim()));
    return den ? num / den : null;
  }

  const v = parseFloat(t);

  return Number.isFinite(v) ? v : null;
}

// turn the human exif form back into a stored record value (scaled integers).
// only the `photo` and `createdAt` fields are required. Everything else is
// included only when the user supplied a value.
export function formToExifValue(form, photoUri, createdAt) {
  const value = {
    $type: COLLECTIONS.exif,
    photo: photoUri,
    createdAt: createdAt || new Date().toISOString(),
  };

  const str = (k) => {
    const v = (form[k] ?? "").trim();
    if (v) value[k] = v;
  };

  str("make");
  str("model");
  str("lensMake");
  str("lensModel");
  str("flash");

  const dto = (form.dateTimeOriginal ?? "").trim();
  if (dto) value.dateTimeOriginal = new Date(dto).toISOString();

  const fNumber = parseFloat(form.fNumber);
  if (Number.isFinite(fNumber)) value.fNumber = Math.round(fNumber * SCALE);

  const iso = parseFloat(form.iSO);
  if (Number.isFinite(iso)) value.iSO = Math.round(iso * SCALE);

  const focal = parseFloat(form.focalLengthIn35mmFormat);
  if (Number.isFinite(focal)) value.focalLengthIn35mmFormat = Math.round(focal * SCALE);

  const exp = parseExposure(form.exposureTime);
  if (exp != null) value.exposureTime = Math.round(exp * SCALE);

  return value;
}

// -- writes (preserve record keys) --------------------------------------------

// update the gallery record in place (same rkey == same gallery id).
// ---- creating grain.social galleries directly from Hypo --------------------

export async function uploadImage(agent, file) {
  const bytes = new Uint8Array(await file.arrayBuffer());
  return normalizeBlobRef(await repoClient(agent).uploadBlob({ bytes, mimeType: file.type || "image/jpeg" }));
}

export async function createGallery(agent, did, { title, description }) {
  let value = { title: (title || "").trim() || "Untitled gallery", createdAt: new Date().toISOString() };
  if (description?.trim()) value.description = description.trim();
  value = canonicalizeAndValidateGrainRecord(COLLECTIONS.gallery, value);
  const operation = outbox.enqueue(did, COLLECTIONS.gallery, value);
  const settled = await flushRecordOperation(agent, did, operation);
  if (!settled.acknowledgement?.uri)
    throw new Error("The gallery is queued but has not been saved yet. Wait for sync before uploading photos.");
  return settled.acknowledgement.uri;
}

export async function createPhoto(agent, did, { blob, alt, aspectRatio }) {
  let value = { photo: normalizeBlobRef(blob), createdAt: new Date().toISOString() };
  if (alt?.trim()) value.alt = alt.trim();
  if (aspectRatio) value.aspectRatio = aspectRatio;
  value = canonicalizeAndValidateGrainRecord(COLLECTIONS.photo, value);
  const operation = outbox.enqueue(did, COLLECTIONS.photo, value);
  const settled = await flushRecordOperation(agent, did, operation);
  if (!settled.acknowledgement?.uri)
    throw new Error("The photo is queued but has not been saved yet. Wait for sync before adding it to a gallery.");
  return settled.acknowledgement.uri;
}

export async function addGalleryItem(agent, did, { gallery, item, position = 0 }) {
  if (collectionOf(gallery) === ALBUM) {
    const rkey = await entryKey({ source: gallery, selector: item });
    return (
      await writeHypo(agent, did, MEMBER, { gallery, item, position, createdAt: new Date().toISOString() }, null, rkey)
    ).uri;
  }
  if (isEntry(item)) throw new Error("Choose a Hypo gallery for photos from multiple sources.");
  const value = canonicalizeAndValidateGrainRecord(COLLECTIONS.galleryItem, {
    gallery,
    item,
    position,
    createdAt: new Date().toISOString(),
  });
  const operation = outbox.enqueue(did, COLLECTIONS.galleryItem, value);
  const settled = await flushRecordOperation(agent, did, operation);
  return settled.acknowledgement?.uri || operation.tempUri;
}

// update a gallery.item's position (for reordering), preserving everything else.
export async function setGalleryItemPosition(agent, did, item, position) {
  if (collectionOf(item.uri) === MEMBER)
    return (await writeHypo(agent, did, MEMBER, { ...item.value, position }, item)).cid;
  const value = canonicalizeAndValidateGrainRecord(COLLECTIONS.galleryItem, { ...item.value, position });
  const operation = outbox.enqueuePut(did, {
    uri: item.uri,
    record: value,
    swapRecord: item.cid,
  });
  const settled = await flushRecordOperation(agent, did, operation);
  return settled.acknowledgement?.cid || item.cid;
}

export async function saveGallery(agent, did, gallery, { title, description }) {
  let value = {
    ...gallery.value,
    title,
    description: description?.trim() ? description : undefined,
    updatedAt: new Date().toISOString(),
  };

  if (collectionOf(gallery.uri) === ALBUM) {
    if (!value.description) delete value.description;
    return { ...gallery, ...(await writeHypo(agent, did, ALBUM, value, gallery)) };
  }
  if (value.description === undefined) {
    delete value.description;
    delete value.facets;
  } else if (value.description !== gallery.value.description) {
    const facets = editedFacets(gallery.value, value.description);
    if (facets.length) value.facets = facets;
    else delete value.facets;
  }
  value = canonicalizeAndValidateGrainRecord(COLLECTIONS.gallery, value);

  const operation = outbox.enqueuePut(did, {
    uri: gallery.uri,
    record: value,
    swapRecord: gallery.cid,
  });
  const settled = await flushRecordOperation(agent, did, operation);
  return { ...gallery, cid: settled.acknowledgement?.cid || gallery.cid, value };
}

// update a photo's alt text, preserving the image blob and everything else.
export async function savePhotoAlt(agent, did, photo, alt, caption = undefined) {
  if (!photo.value) {
    throw new Error("photo record is missing; cannot edit alt text");
  }

  if (isEntry(photo.uri)) {
    const record = storedEntry({ ...photo.value, alt, updatedAt: new Date().toISOString() });
    if (caption !== undefined) record.caption = caption;
    return (await writeHypo(agent, did, PHOTO, record, photo, recordRkey(photo.uri))).cid;
  }
  let value = { ...photo.value, photo: normalizeBlobRef(photo.value.photo) };

  if (alt?.trim()) {
    value.alt = alt;
  } else {
    delete value.alt;
  }
  value = canonicalizeAndValidateGrainRecord(COLLECTIONS.photo, value);

  const operation = outbox.enqueuePut(did, {
    uri: photo.uri,
    record: value,
    swapRecord: photo.cid,
  });
  const settled = await flushRecordOperation(agent, did, operation);
  return settled.acknowledgement?.cid || photo.cid;
}

// replace the image blob on an existing photo record (same AT-URI / rkey).
// keeps gallery.item, EXIF, capture, workflow, and scene links intact.
export async function replacePhoto(agent, did, photo, { blob, aspectRatio }) {
  if (!photo?.value) {
    throw new Error("photo record is missing; cannot replace image");
  }
  if (!blob) {
    throw new Error("blob is required to replace a photo");
  }

  if (isEntry(photo.uri)) {
    const record = storedEntry({ ...photo.value, image: normalizeBlobRef(blob), updatedAt: new Date().toISOString() });
    if (aspectRatio) record.aspectRatio = aspectRatio;
    else delete record.aspectRatio;
    return displayEntry(await writeHypo(agent, did, PHOTO, record, photo, recordRkey(photo.uri)));
  }
  let value = { ...photo.value, photo: normalizeBlobRef(blob) };

  if (aspectRatio) {
    value.aspectRatio = aspectRatio;
  } else {
    delete value.aspectRatio;
  }
  value = canonicalizeAndValidateGrainRecord(COLLECTIONS.photo, value);

  const operation = outbox.enqueuePut(did, {
    uri: photo.uri,
    record: value,
    swapRecord: photo.cid,
  });
  const settled = await flushRecordOperation(agent, did, operation);
  return { cid: settled.acknowledgement?.cid || photo.cid, value };
}

// update an existing exif record (same rkey) or create one if none exists.
export async function saveExif(agent, did, photoUri, existingExif, form) {
  const createdAt = existingExif?.value?.createdAt;
  if (isEntry(photoUri)) {
    const record = formToExifValue(form, photoUri, createdAt);
    return writeHypo(agent, did, EXIF, record, existingExif, recordRkey(photoUri));
  }
  const value = canonicalizeAndValidateGrainRecord(COLLECTIONS.exif, formToExifValue(form, photoUri, createdAt));

  if (existingExif) {
    const operation = outbox.enqueuePut(did, {
      uri: existingExif.uri,
      record: value,
      swapRecord: existingExif.cid,
    });
    const settled = await flushRecordOperation(agent, did, operation);
    return {
      uri: existingExif.uri,
      cid: settled.acknowledgement?.cid || existingExif.cid,
      value,
      pending: Boolean(settled.operation),
    };
  }

  const operation = outbox.enqueue(did, COLLECTIONS.exif, value);
  const settled = await flushRecordOperation(agent, did, operation);
  return {
    uri: settled.acknowledgement?.uri || operation.tempUri,
    cid: settled.acknowledgement?.cid,
    value,
    pending: Boolean(settled.operation),
  };
}
