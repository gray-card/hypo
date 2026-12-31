import { HYPO_REGISTRY } from "./registry.js";
import { destination } from "./destinationRecord.js";
import { linkedEntries, linkedMetadata, photoGroups, groupedItems } from "./photoCatalog.js";
// profile.js: read another user's public graycard setup with no backend and
// no auth. Records on atproto are world-readable: resolve handle → DID → PDS,
// then list their app.graycard.* records straight from their PDS.

import { PublicRepoClient } from "@hypo/pds";
import { NS, compareShootsByDate } from "./graycard.js";
import { blobCid } from "./grain.js";

const PUBLIC = "https://public.api.bsky.app/xrpc";

async function json(url, init) {
  const r = await fetch(url, init);
  if (!r.ok) throw new Error(`${r.status} ${url}`);
  return r.json();
}

export async function resolveHandleToDid(handle) {
  handle = handle.replace(/^@/, "").trim();
  // getProfile returns the DID for anyone the appview knows. Fall back to resolveHandle
  try {
    const p = await json(`${PUBLIC}/app.bsky.actor.getProfile?actor=${encodeURIComponent(handle)}`);
    return { did: p.did, handle: p.handle, displayName: p.displayName, avatar: p.avatar };
  } catch {
    if (handle.startsWith("did:")) return { did: handle, handle };
    const r = await json(`${PUBLIC}/com.atproto.identity.resolveHandle?handle=${encodeURIComponent(handle)}`);
    return { did: r.did, handle };
  }
}

export async function resolvePds(did) {
  let doc;
  if (did.startsWith("did:plc:")) doc = await json(`https://plc.directory/${did}`);
  else if (did.startsWith("did:web:"))
    doc = await json(`https://${did.slice(8).replace(/:/g, "/")}/.well-known/did.json`);
  else throw new Error("Unsupported DID method");
  const svc = (doc.service || []).find(
    (s) => (s.id || "").endsWith("atproto_pds") || s.type === "AtprotoPersonalDataServer",
  );
  if (!svc) throw new Error("No PDS endpoint in DID document");
  return svc.serviceEndpoint.replace(/\/$/, "");
}

export async function resolveRepo(handle) {
  const id = await resolveHandleToDid(handle);
  const pds = await resolvePds(id.did);
  return { ...id, pds };
}

export async function listPublic(pds, did, collection) {
  try {
    return await new PublicRepoClient(pds).listAll({ repo: did, collection, limit: 100 });
  } catch {
    return [];
  }
}

// Resolve foreign endpoints from the owner DID, never from record fields.
const remoteBlobs = new WeakMap();
async function resolveImages(repo, entries) {
  const endpoints = new Map();
  for (const { value } of entries) {
    const did = value.photo?.sourceOwner;
    if (!did || did === repo.did || value.image) continue;
    if (!endpoints.has(did))
      endpoints.set(
        did,
        resolvePds(did).catch(() => null),
      );
    remoteBlobs.set(value.photo, { did });
  }
  await Promise.all(
    entries.map(async ({ value }) => {
      const remote = remoteBlobs.get(value.photo);
      if (remote) remote.pds = await endpoints.get(remote.did);
    }),
  );
}

// public blob URL (works directly as <img src>, no auth / CORS needed)
export function publicBlobUrl(pds, did, blob) {
  if (remoteBlobs.has(blob)) {
    const remote = remoteBlobs.get(blob);
    if (!remote.pds) return null;
    pds = remote.pds;
    did = remote.did;
  }
  const cid = blobCid(blob);
  return cid
    ? `${pds}/xrpc/com.atproto.sync.getBlob?did=${encodeURIComponent(did)}&cid=${encodeURIComponent(cid)}`
    : null;
}

// Only the profile's own listing can delegate its equipment. Ignore further links.
async function publicSetupSource(repo) {
  const listings = await listPublic(repo.pds, repo.did, NS.setup);
  const listing = listings
    .filter(({ value }) => value.registry === HYPO_REGISTRY)
    .sort((a, b) => String(b.value.createdAt).localeCompare(String(a.value.createdAt)))[0];
  const did = listing?.value.setupOwner;
  if (
    typeof did !== "string" ||
    did === repo.did ||
    !/^did:(plc:[a-z2-7]{24}|web:[a-z0-9-]+(?:[.][a-z0-9-]+)+)$/.test(did)
  )
    return null;
  const pds = await resolvePds(did).catch(() => null);
  return pds && pds.startsWith("https://") ? { did, pds } : null;
}

// load the shareable "setup": catalog types, instances, workflow templates, shoots.
export async function loadSetup(handle, { forProfile = false } = {}) {
  const repo = await resolveRepo(handle);
  const catalogKinds = forProfile ? ["cameraType", "lensType", "filterType", "filmStock"] : Object.keys(NS.catalog);
  const instanceKinds = forProfile ? ["camera", "lens", "filter", "filmRoll", "exposure"] : Object.keys(NS.instance);
  const catalog = {},
    instance = {},
    byUri = new Map();

  const grab = async (nsid) => listPublic(repo.pds, repo.did, nsid);
  // Scene annotations can span many pages. Only search needs the full graph.
  const loadScenes = async () => {
    const [scenes, sceneNodes, sceneEdges] = await Promise.all([
      grab(NS.scene.graph),
      grab(NS.scene.node),
      grab(NS.scene.edge),
    ]);
    return { scenes, sceneNodes, sceneEdges };
  };
  const gear = Promise.all([
    ...catalogKinds.map(async (k) => {
      catalog[k] = await grab(NS.catalog[k]);
      for (const it of catalog[k]) byUri.set(it.uri, { layer: "catalog", kind: k, item: it });
    }),
    ...instanceKinds.map(async (k) => {
      instance[k] = await grab(NS.instance[k]);
      for (const it of instance[k]) byUri.set(it.uri, { layer: "instance", kind: k, item: it });
    }),
  ]);
  const [
    templates,
    shoots,
    galleries,
    photos,
    galleryItems,
    captures,
    photoWorkflows,
    sceneData,
    exif,
    galleryDefaults,
    workflowRuns,
    entries,
    exposures,
    links,
    albums,
    members,
    identities,
    published,
    source,
  ] = await Promise.all([
    grab(NS.workflow.template),
    grab(NS.session.capture),
    listPublic(repo.pds, repo.did, "social.grain.gallery"),
    listPublic(repo.pds, repo.did, "social.grain.photo"),
    listPublic(repo.pds, repo.did, "social.grain.gallery.item"),
    grab(NS.photo.capture),
    grab(NS.photo.workflow),
    forProfile ? { loadScenes } : loadScenes(),
    listPublic(repo.pds, repo.did, "social.grain.photo.exif"),
    grab(NS.gallery.defaults),
    grab(NS.workflow.run),
    grab(NS.photo.entry),
    grab(NS.photo.exif),
    grab(NS.photo.link),
    grab(NS.gallery.album),
    grab(NS.gallery.item),
    grab(NS.photo.identity),
    forProfile ? grab(NS.photo.destination) : [],
    forProfile ? publicSetupSource(repo) : null,
    gear,
  ]);
  if (source) {
    // Local records remain in byUri for photos taken before the switch.
    const useSource = async (layer, kind, target) => {
      const items = await listPublic(source.pds, source.did, NS[layer][kind]);
      target[kind] = items;
      for (const item of items) byUri.set(item.uri, { layer, kind, item });
    };
    await Promise.all([
      ...catalogKinds.map((kind) => useSource("catalog", kind, catalog)),
      ...["camera", "lens", "filter"].map((kind) => useSource("instance", kind, instance)),
      listPublic(source.pds, source.did, NS.workflow.template).then((items) =>
        templates.splice(0, templates.length, ...items),
      ),
    ]);
  }
  const catalogPhotos = await linkedEntries(repo.did, entries, links, photos);
  await resolveImages(repo, catalogPhotos.photos);
  photos.push(...catalogPhotos.photos);
  galleries.push(...albums);
  galleryItems.push(...members);
  exif.push(...exposures);
  linkedMetadata(catalogPhotos.known, links, captures, photoWorkflows, exif, instance.exposure);
  if (forProfile) {
    const groups = photoGroups(photos, identities);
    photos.splice(0, photos.length, ...groups.photos);
    // Only explicit public records belong in this view, even for the signed-in owner.
    const byPhoto = new Map(photos.map((photo) => [photo.uri, photo]));
    for (const record of published) {
      const link = destination(repo.did, record.value);
      if (!link) continue;
      const photo = byPhoto.get(groups.root(link.photo));
      if (photo) (photo.publicDestinations ??= []).push(link);
    }
    galleryItems.splice(0, galleryItems.length, ...groupedItems(galleryItems, groups.root));
    for (const record of [...captures, ...photoWorkflows, ...exif, ...instance.exposure]) {
      if (record.value.photo) record.value = { ...record.value, photo: groups.root(record.value.photo) };
    }
    const existing = new Set(galleries.map((g) => g.uri));
    const filed = new Set(galleryItems.filter((r) => existing.has(r.value.gallery)).map((r) => r.value.item));
    const loose = photos
      .filter((p) => !filed.has(p.uri))
      .sort((a, b) => (b.value.createdAt || "").localeCompare(a.value.createdAt || ""));
    if (loose.length) {
      const gallery = "photos:" + repo.did;
      galleries.push({ uri: gallery, value: { title: "Photos", createdAt: loose[0].value.createdAt } });
      loose.forEach(({ uri }, position) =>
        galleryItems.push({ uri: "item:" + uri, value: { gallery, item: uri, position } }),
      );
    }
  }
  shoots.sort(compareShootsByDate); // newest-first, matching the rest of the app
  const store = { catalog, instance, byUri };
  const counts = {
    types: catalogKinds.reduce((n, k) => n + (catalog[k]?.length || 0), 0),
    instances: instanceKinds.reduce((n, k) => n + (instance[k]?.length || 0), 0),
    templates: templates.length,
    galleries: galleries.length,
    photos: photos.length,
  };
  return {
    repo,
    setupOwner: source?.did,
    store,
    templates,
    shoots,
    galleries,
    photos,
    galleryItems,
    captures,
    photoWorkflows,
    ...sceneData,
    exif,
    galleryDefaults,
    workflowRuns,
    counts,
  };
}

// does a repo contain any app.graycard.* records? describeRepo lists every
// collection in the repo in a single request, so this is one cheap check per
// candidate. Cached (memory + localStorage) so repeats are instant.
const GC_KEY = "hypo:gcusers";
const gcMem = new Map();
let gcDisk = {};
try {
  gcDisk = JSON.parse(localStorage.getItem(GC_KEY) || "{}");
} catch {
  /* ignore */
}

export async function getFollows(did) {
  const out = [];
  let cursor;
  try {
    do {
      const u = `${PUBLIC}/app.bsky.graph.getFollows?actor=${encodeURIComponent(did)}&limit=100${cursor ? `&cursor=${cursor}` : ""}`;
      const j = await json(u);
      for (const f of j.follows || [])
        out.push({ did: f.did, handle: f.handle, displayName: f.displayName, avatar: f.avatar });
      cursor = j.cursor;
    } while (cursor); // all follows (no cap)
  } catch {
    /* private / offline */
  }
  return out;
}

// Resolve DIDs to profiles (handle + display name), batched 25 at a time.
async function resolveProfiles(dids) {
  const out = [];
  const uniq = [...new Set(dids.filter(Boolean))];
  for (let i = 0; i < uniq.length; i += 25) {
    try {
      const qs = uniq
        .slice(i, i + 25)
        .map((d) => `actors=${encodeURIComponent(d)}`)
        .join("&");
      const j = await json(`${PUBLIC}/app.bsky.actor.getProfiles?${qs}`);
      for (const p of j.profiles || [])
        out.push({ did: p.did, handle: p.handle, displayName: p.displayName, avatar: p.avatar });
    } catch {
      /* skip batch */
    }
  }
  return out;
}

// grain.social keeps its OWN follow graph (social.grain.graph.follow), separate
// from app.bsky.graph.follow. Read every record from the viewer's repo and
// resolve each subject DID to a profile.
export async function getGrainFollows(did) {
  const subjects = [];
  try {
    const pds = await resolvePds(did);
    const records = await new PublicRepoClient(pds).listAll({
      repo: did,
      collection: "social.grain.graph.follow",
      limit: 100,
    });
    for (const record of records) if (record.value?.subject) subjects.push(record.value.subject);
  } catch {
    /* no grain follows / offline */
  }
  return resolveProfiles(subjects);
}

// Per-lookup budget: a dead/slow PDS must not strand Discover at N-1 forever.
const GC_TIMEOUT_MS = 10_000;

function withTimeout(promise, ms) {
  return new Promise((resolve, reject) => {
    const t = setTimeout(() => reject(new Error("timeout")), ms);
    promise.then(
      (v) => {
        clearTimeout(t);
        resolve(v);
      },
      (e) => {
        clearTimeout(t);
        reject(e);
      },
    );
  });
}

export function hasGraycard(did) {
  if (!did) return Promise.resolve(false);
  if (gcMem.has(did)) return gcMem.get(did);
  const cached = gcDisk[did];
  // A positive ("has graycard") lasts 7 days; ANY negative — confirmed OR a soft
  // failure — lasts only 1 day, so someone who ADDS graycard records shows up to
  // their followers within a day instead of being cached out for a week.
  if (cached && Date.now() - cached.t < (cached.v ? 7 * 864e5 : 864e5)) {
    const p = Promise.resolve(cached.v);
    gcMem.set(did, p);
    return p;
  }
  const save = (rec) => {
    gcDisk[did] = rec;
    try {
      localStorage.setItem(GC_KEY, JSON.stringify(gcDisk));
    } catch {
      /* quota */
    }
  };
  const p = (async () => {
    try {
      const v = await withTimeout(
        (async () => {
          const pds = await resolvePds(did);
          const description = await new PublicRepoClient(pds).describe({ repo: did });
          return description.collections.some((collection) => collection.startsWith("app.graycard."));
        })(),
        GC_TIMEOUT_MS,
      );
      save({ v, t: Date.now() });
      return v;
    } catch {
      save({ v: false, t: Date.now(), soft: true }); // don't re-query a broken repo every reload
      return false;
    }
  })();
  gcMem.set(did, p);
  return p;
}

// Wipe the graycard-lookup cache (memory + disk) so the next check re-queries
// live. Backs the Discover "Refresh" button — the escape hatch when a follow has
// added graycard records but is still cached as having none.
export function clearGraycardCache() {
  gcMem.clear();
  gcDisk = {};
  try {
    localStorage.removeItem(GC_KEY);
  } catch {
    /* ignore */
  }
}
