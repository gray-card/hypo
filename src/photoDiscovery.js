// Discovery is read-only. A public Hypo entry is created only by Add and edit.
import { browsePublications, publicationImages } from "./externalPhotos.js";
import { photoTargetKey } from "@hypo/domain";
import { PHOTO, entryKey, sourceName, displayEntry, photoGroups } from "./photoCatalog.js";
import { repoClient } from "./pds.js";

const bluesky = "app.bsky.feed.post";
const zeens = "app.zeens.post";
const sessions = new WeakMap();

export function photoCollection(ns) {
  if (ns === bluesky || ns === zeens) return true;
  // Hypo and Grain photos already come from the editor's native library.
  if (/^(app\.(graycard|bsky)|social\.grain|com\.atproto)\./.test(ns)) return false;
  return /\.(?:[\w-]*(?:photo|image|picture|artwork)|media|post|entry|work|gallery|portfolio|album|illustration|art|publication)s?$/i.test(
    ns,
  );
}

export function discoveryFor(agent, did, refresh = false) {
  let cached = sessions.get(agent);
  if (!cached || refresh || cached.did !== did || Date.now() - cached.started > 120000) {
    cached = { did, started: Date.now(), discovery: createDiscovery(repoClient(agent), did) };
    sessions.set(agent, cached);
  }
  return cached.discovery;
}

export function createDiscovery(client, did) {
  const photos = new Map();
  let streams, pending, initial;
  async function nextPage(stream) {
    const { collection } = stream;
    if (!stream.feed) {
      try {
        const result = await client.list({ repo: did, collection, cursor: stream.cursor, limit: 100 });
        const images = result.records
          .filter((r) => r.uri.startsWith("at://" + did + "/" + collection + "/"))
          .flatMap((r) => publicationImages(r));
        return { images, cursor: result.cursor };
      } catch (error) {
        // An AppView cursor cannot continue a PDS result set.
        if (collection !== bluesky || stream.cursor) throw error;
        stream.feed = true;
      }
    }
    const result = await browsePublications(did, stream.cursor);
    return {
      images: result.images.filter((image) => !image.quoted && image.target.blobOwner === did),
      cursor: result.cursor,
    };
  }
  async function scan(stream) {
    // A text-only page is not the end of a feed. Bound each batch for large accounts.
    for (let page = 0; page < 5; page++) {
      const { images, cursor } = await nextPage(stream);
      const before = photos.size;
      await Promise.all(
        images.map(async (image) => {
          if (/\/(?:thumb(?:nail)?|avatar|banner|icon|logo|poster)(?:\/|$)/i.test(image.target.selector)) return;
          const uri = "at://" + did + "/" + PHOTO + "/" + (await entryKey(image.target));
          photos.set(uri, displayEntry({ uri, publication: image, value: { ...image, createdAt: image.publishedAt } }));
        }),
      );
      stream.done = !cursor || cursor === stream.cursor;
      stream.cursor = cursor;
      if (stream.done || photos.size > before) break;
    }
  }
  let incomplete = false;
  async function read(provider) {
    if (!streams) {
      let collections;
      try {
        ({ collections } = await client.describe({ repo: did }));
      } catch {
        collections = [bluesky, zeens];
        incomplete = true;
      }
      streams = [...new Set(collections.filter(photoCollection))].map((collection) => ({
        collection,
        provider: sourceName("at://" + did + "/" + collection + "/"),
      }));
    }
    const work = streams.filter((s) => !s.done && (!provider || s.provider === provider));
    async function worker() {
      while (work.length) {
        const stream = work.shift();
        try {
          await scan(stream);
        } catch {
          stream.done = true;
          incomplete = true;
        }
      }
    }
    await Promise.all(Array.from({ length: Math.min(work.length, 3) }, worker));
  }
  return {
    photos,
    get incomplete() {
      return incomplete;
    },
    hasMore: (provider) => streams?.some((s) => !s.done && (!provider || provider === s.provider)),
    initial() {
      return (initial ??= this.more());
    },
    more(provider = "") {
      if (pending) return pending;
      pending = read(provider).finally(() => {
        pending = null;
      });
      return pending;
    },
  };
}

// Preserve individual image positions in a post, even when they have identical pixels.
export function additions({ records, identities }, candidates) {
  const known = new Set(records.map((r) => r.uri));
  const targets = new Set(records.filter((r) => r.value.target).map((r) => photoTargetKey(r.value.target)));
  const unseen = [...candidates].filter((r) => !known.has(r.uri) && !targets.has(photoTargetKey(r.value.target)));
  const groups = photoGroups([...records, ...unseen], identities);
  return unseen.filter((r) => groups.root(r.uri) === r.uri);
}
