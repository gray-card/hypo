import { NS } from "@hypo/lexicon/namespaces";
import { photoLinkRecordKey, photoTargetKey } from "@hypo/domain";

export const PHOTO = NS.photo.entry,
  EXIF = NS.photo.exif,
  ALBUM = NS.gallery.album,
  MEMBER = NS.gallery.item;
export const grainPhoto = "social.grain.photo";
export const collectionOf = (uri) => uri?.split("/")[3];
export const isEntry = (uri) => collectionOf(uri) === PHOTO;
export const entryKey = (target) => photoLinkRecordKey(target, PHOTO);
export const sourceName = (source) => {
  const ns = collectionOf(source);
  if (ns === grainPhoto) return "Grain";
  if (ns === "app.bsky.feed.post") return "Bluesky";
  if (ns === "app.zeens.post") return "Zeens";
  if (!ns || ns.startsWith("app.graycard.")) return "Hypo";
  const app = ns.split(".")[1] || ns;
  return app.replace(/-/g, " ").replace(/\b\w/g, (letter) => letter.toUpperCase());
};
export function sourceUrl(uri) {
  const [, , , ns, key] = uri.split("/");
  if (ns === "app.bsky.feed.post")
    return "https://bsky.app/profile/" + encodeURIComponent(uri.split("/")[2]) + "/post/" + encodeURIComponent(key);
  return "https://pds.ls/" + encodeURI(uri);
}

// Only the display layer sees a blob-shaped reference for a remote image.
// A foreign blob cannot be embedded in a write to this photographer's repo.
export function displayEntry(record) {
  const { target, image, mimeType } = record.value;
  const photo =
    image ||
    (target && target.source?.split("/")[2] === target.blobOwner
      ? {
          ref: { $link: target.blobCid },
          mimeType: mimeType || "image/jpeg",
          size: 0,
          sourceOwner: target.blobOwner,
        }
      : null);
  return { ...record, value: { ...record.value, photo } };
}

export function storedEntry(value) {
  const record = { ...value };
  delete record.photo;
  if (!record.target && !record.image) throw new Error("Choose an image or a publication.");
  return record;
}

// Prior releases stored links per subject. Project each occurrence just once,
// retaining all of its existing associations without writing on read.
export async function linkedEntries(did, entries, links, photos = []) {
  const known = new Map(entries.filter((r) => r.value.target).map((r) => [photoTargetKey(r.value.target), r.uri]));
  const grain = new Set(photos.map((p) => p.uri));
  const missing = new Map();
  for (const {
    value: { target, createdAt },
  } of links) {
    if (!target?.source || !target.blobCid || target.source.split("/")[2] !== target.blobOwner) continue;
    const key = photoTargetKey(target);
    if (grain.has(target.source)) known.set(key, target.source);
    if (!known.has(key) && !missing.has(key)) missing.set(key, { target, createdAt });
  }
  const projected = await Promise.all(
    [...missing].map(async ([key, value]) => {
      const uri = "at://" + did + "/" + PHOTO + "/" + (await entryKey(value.target));
      known.set(key, uri);
      return { uri, linked: true, value: { $type: PHOTO, ...value } };
    }),
  );
  return { photos: [...entries, ...projected].map(displayEntry), known };
}

export function linkedMetadata(known, links, captures, workflows, exif, shots = []) {
  const exposures = new Map(shots.map((record) => [record.uri, record]));
  const explicit = new Set(captures.map((c) => c.value.photo));
  const byPhoto = new Map();
  const exifPhotos = new Set(exif.map((e) => e.value.photo));
  for (const link of links) {
    const { target, subject, metadata } = link.value;
    if (!target || !subject) continue;
    const photo = known.get(photoTargetKey(target));
    if (!photo) continue;
    const exposure = exposures.get(subject);
    if (exposure && !exposure.value.photo) exposure.value = { ...exposure.value, photo };
    if (collectionOf(subject) === NS.workflow.run) workflows.push({ uri: link.uri, value: { photo, run: subject } });
    if (!explicit.has(photo)) {
      const field =
        collectionOf(subject) === NS.instance.filmRoll
          ? "filmRoll"
          : collectionOf(subject) === NS.session.capture
            ? "shoot"
            : null;
      if (field) {
        if (!byPhoto.has(photo)) byPhoto.set(photo, { photo });
        byPhoto.get(photo)[field] = subject;
      }
    }
    if (metadata && !exifPhotos.has(photo)) {
      const values = { photo, model: metadata.camera, lensModel: metadata.lens };
      for (const [key, input] of [
        ["iSO", metadata.iso],
        ["fNumber", metadata.aperture],
        ["exposureTime", metadata.shutter],
      ]) {
        if (!input) continue;
        const [a, b = 1] = String(input)
          .replace(/^([fƒ]\/?|ISO\s*)|s$/gi, "")
          .split("/")
          .map(Number);
        if (Number.isFinite(a / b) && a / b > 0) values[key] = Math.round((a / b) * 1e6);
      }
      exif.push({ uri: link.uri, value: values });
      exifPhotos.add(photo);
    }
  }
  for (const [photo, value] of byPhoto) captures.push({ uri: photo, value });
}

// Resolve only identities in this photographer's catalog. Invalid or cyclic
// edges must never make a record disappear.
export function photoGroups(photos, identities) {
  const byUri = new Map(photos.map((p) => [p.uri, p]));
  const parent = new Map();
  const root = (uri) => {
    while (parent.has(uri)) uri = parent.get(uri);
    return uri;
  };
  for (const {
    value: { primary, alternate },
  } of identities) {
    if (!byUri.has(primary) || !byUri.has(alternate) || parent.has(alternate) || root(primary) === alternate) continue;
    parent.set(alternate, primary);
  }
  return { root, photos: photos.filter((p) => !parent.has(p.uri)) };
}
export function groupedItems(items, root) {
  const seen = new Set();
  return items
    .map((record) => ({ ...record, value: { ...record.value, item: root(record.value.item) } }))
    .filter(({ value }) => {
      const key = value.gallery + "|" + value.item;
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    });
}

// Presentation is separate from the editable record. A gallery title is never
// copied into alt text, and publication links are not descriptions.
export const photoOrigin = (p) => sourceName(p.value.target?.source || p.uri);
// Keep cross-account receipts on this device. Publishing an identity record
// across DIDs would reveal an association the photographer may keep private.
const receiptKey = (owner) => "hypo:posted:" + owner;
function receipts(owner) {
  try {
    return JSON.parse(localStorage.getItem(receiptKey(owner)) || "{}") || {};
  } catch {
    return {};
  }
}
export function rememberPosts(owner, photos, account, services) {
  if (owner === account) return;
  const saved = receipts(owner);
  for (const { uri } of photos) {
    if (!uri) continue;
    saved[uri] ??= {};
    saved[uri][account] = [...new Set([...(saved[uri][account] || []), ...services])];
  }
  try {
    localStorage.setItem(receiptKey(owner), JSON.stringify(saved));
  } catch {
    /* storage is optional */
  }
}
export function catalogLabels(
  { records, identities, galleries = [], members = [] },
  candidates = [],
  owner = "",
  accounts = [],
) {
  const all = [...records, ...candidates];
  const { root } = photoGroups(all, identities);
  const galleryNames = new Map(galleries.map((g) => [g.uri, g.value.title?.trim()]));
  const counts = new Map(),
    titles = new Map(),
    singles = new Map(),
    posts = new Map();
  const labels = new Map(accounts.map((a) => [a.did, a.label]));
  const local = receipts(owner);
  for (const { value: m } of members) counts.set(m.gallery, (counts.get(m.gallery) || 0) + 1);
  for (const { value: m } of members) {
    const title = galleryNames.get(m.gallery);
    if (!title) continue;
    const id = root(m.item);
    if (!titles.has(id)) titles.set(id, new Set());
    titles.get(id).add(title);
    if (counts.get(m.gallery) === 1 && !singles.has(id)) singles.set(id, title);
  }
  function add(uri, source, service = sourceName(source), did = source?.split("/")[2]) {
    const id = root(uri);
    if (!posts.has(id)) posts.set(id, new Map());
    const key = service + "|" + did;
    if (source || !posts.get(id).has(key)) posts.get(id).set(key, { service, source, account: labels.get(did) });
  }
  for (const p of all) {
    add(p.uri, p.value.target?.source || p.uri);
    for (const [did, services] of Object.entries(local[p.uri] || {})) {
      if (labels.has(did) && Array.isArray(services)) for (const service of services) add(p.uri, null, service, did);
    }
  }
  for (const { value: v } of identities) if (v.publication) add(v.primary, v.publication);
  return (p) => {
    const id = root(p.uri);
    const names = [...(titles.get(id) || [])];
    const title =
      p.value.title?.trim() ||
      singles.get(id) ||
      p.value.alt?.trim() ||
      p.value.caption?.trim() ||
      names[0] ||
      "Untitled photo";
    const destinations = [...(posts.get(id)?.values() || [])];
    return { title, galleries: names, destinations, services: [...new Set(destinations.map((d) => d.service))] };
  };
}
