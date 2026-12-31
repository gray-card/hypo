import { describe, it, expect, vi } from "vitest";
import { NS } from "@hypo/lexicon/namespaces";
import { checkPost, facets, planPosts, renderPost, spaceClient } from "../src/publishing.js";
import { createDiscovery, additions } from "../src/photoDiscovery.js";
import { publicationImages } from "../src/externalPhotos.js";
import {
  linkedEntries,
  linkedMetadata,
  entryKey,
  displayEntry,
  storedEntry,
  photoGroups,
  groupedItems,
} from "../src/photoCatalog.js";
import { similar } from "../src/ui/matches.js";
import { SPACE_TYPES } from "../src/oauthScope.js";
import spaceSchema from "../public/lexicons/app.graycard.gallery.space.json";
import fixture from "../fixtures/records/photo-entry.json";

const did = "did:plc:example";
const primary = "at://" + did + "/" + NS.photo.entry + "/original";
const blob = { $type: "blob", ref: { $link: fixture.target.blobCid }, size: 1234, mimeType: "image/jpeg" };
const img = {
  primary,
  blob,
  alt: "Quiet river",
  aspectRatio: { width: 2, height: 3 },
  exif: { iSO: 200000000, location: "Sensitive" },
};
const draft = (provider) => ({ provider, text: "A river #photo", title: "River" });

describe("photo occurrences", () => {
  it("retains pointers and ignores files, videos, external links and mismatched types", () => {
    const uri = "at://" + did + "/org.example.images/key";
    const record = {
      "a/b~": [{ image: blob, alt: "a" }, { image: blob }, { image: { ...blob, mimeType: "video/mp4" } }],
      href: "https://example.net/p.jpg",
    };
    const images = publicationImages({ uri, cid: fixture.target.revision, record });
    expect(images.map((i) => i.target.selector)).toEqual(["/a~1b~0/0/image", "/a~1b~0/1/image"]);
    expect(publicationImages({ uri, cid: "x", record: { ...record, $type: "app.bsky.feed.post" } })).toEqual([]);
    expect(storedEntry(displayEntry({ value: fixture }).value)).toEqual(fixture);
  });
  it("folds legacy links into the same occurrence and defers to explicit edits", async () => {
    const links = [
      {
        value: { ...fixture, subject: "at://" + did + "/" + NS.instance.filmRoll + "/r", metadata: { iso: "ISO 200" } },
      },
      { value: { ...fixture, subject: "at://" + did + "/" + NS.session.capture + "/s" } },
    ];
    const { photos, known } = await linkedEntries(did, [], links);
    expect(photos).toHaveLength(1);
    const captures = [],
      exif = [];
    linkedMetadata(known, links, captures, [], exif);
    expect(captures[0].value).toMatchObject({
      photo: photos[0].uri,
      filmRoll: links[0].value.subject,
      shoot: links[1].value.subject,
    });
    expect(exif[0].value.iSO).toBe(200000000);
    expect((await linkedEntries(did, [{ uri: primary, value: fixture }], links)).photos).toHaveLength(1);
  });
  it("never hides the last copy in conflicting, missing or circular links", () => {
    const group = photoGroups(
      ["a", "b", "c", "d"].map((uri) => ({ uri })),
      [
        ["a", "b"],
        ["b", "c"],
        ["c", "a"],
        ["missing", "d"],
      ].map(([primary, alternate]) => ({ value: { primary, alternate } })),
    );
    expect(group.photos.map((p) => p.uri)).toEqual(["a", "d"]);
    expect(
      groupedItems(
        ["b", "c"].map((item) => ({ value: { gallery: "g", item } })),
        group.root,
      ),
    ).toHaveLength(1);
  });
  it("requires close aspect ratio, tone and content before suggesting a match", () => {
    const sig = { range: 180, ratio: 1, pixels: [10, 130, 190, 255] };
    expect(similar(sig, { ...sig, pixels: [12, 131, 189, 255] })).toBe(true);
    expect(similar(sig, { ...sig, ratio: 1.4 })).toBe(false);
    expect(similar(sig, { ...sig, pixels: [100, 151, 179, 255] })).toBe(false);
    expect(similar(sig, { ...sig, range: 2 })).toBe(false);
  });
});
describe("publishing", () => {
  it("combines a personal note with Liquid metadata, rejects file access, and counts graphemes and bytes", () => {
    expect(
      renderPost(
        "{% if film != blank %}{{ film }}{% endif %}\n{{ records.digitizeSession.software | upcase }}",
        { records: { digitizeSession: { software: "VueScan" } } },
        "Photo",
      ),
    ).toBe("Photo\n\nVUESCAN");
    expect(() => renderPost("{% include 'secret' %}", {})).toThrow();
    expect(checkPost("bluesky", "👩‍🔬".repeat(150), "", 1).problem).toBe("");
    expect(checkPost("zeens", "x".repeat(301), "", 1).problem).toBeTruthy();
    expect(checkPost("bluesky", "🌅".repeat(10), "", 5).problem).toBeTruthy();
    expect(checkPost("grain", "a", "é".repeat(51), 1).problem).toBeTruthy();
    expect(checkPost("grain", "a", "River", 0).problem).toBeTruthy();
    expect(facets("🌅 #film")[0].index).toEqual({ byteStart: 5, byteEnd: 10 });
  });
  it("plans one public batch with one identity per destination, no implicit film or location", async () => {
    const writes = await planPosts(did, ["bluesky", "zeens", "grain"].map(draft), [img], { includeExif: true });
    expect(writes.every((w) => w.$type === "com.atproto.repo.applyWrites#create")).toBe(true);
    const values = (ns) => writes.filter((w) => w.collection === ns).map((w) => w.value);
    expect(values(NS.photo.identity)).toHaveLength(3);
    expect(values("app.zeens.post")[0]["app.zeens.v"]).toBe(1);
    expect(values("app.zeens.post")[0]["app.zeens.film"]).toBeUndefined();
    expect(values("app.zeens.postMeta")[0].images[0].exif.iso).toBe(200);
    expect(values("blue.flashes.photo.exif")[0]).toMatchObject({ iso: 200, imageIndex: 0 });
    expect(values("social.grain.photo.exif")[0].iSO).toBe(img.exif.iSO);
    expect(JSON.stringify(writes)).not.toContain("Sensitive");
    const identity = values(NS.photo.identity)[0];
    expect(identity.alternate).toBe(
      "at://" +
        did +
        "/" +
        NS.photo.entry +
        "/" +
        (await entryKey({ ...fixture.target, source: identity.publication, selector: identity.selector })),
    );
    expect((await planPosts(did, [draft("zeens")], [], { film: true }))[0].value["app.zeens.film"]).toBe(1);
  });
  it.each(SPACE_TYPES)("keeps %s isolated from public posts and identity records", async (type) => {
    const space = "at:space/" + did + "/" + type + "/self";
    const writes = await planPosts(did, [draft("space")], [img], { space });
    expect(writes).toHaveLength(3);
    expect(writes.every((w) => w.$type === "com.atproto.space.applyWrites#create")).toBe(true);
    expect(writes[2].value.gallery.startsWith(space + "/")).toBeTruthy();
    await expect(planPosts(did, [draft("bluesky")], [img], { space })).rejects.toThrow();
    await expect(planPosts(did, [draft("space")], [img])).rejects.toThrow();
  });
  it("keeps the space declaration aligned with the private collection grants", () => {
    expect(spaceSchema.id).toBe(SPACE_TYPES[0]);
    expect(spaceSchema.defs.main).toMatchObject({
      type: "space",
      collections: [NS.gallery.album, NS.gallery.item, NS.photo.entry, NS.photo.exif],
    });
  });
  it("limits discovery to the granted type and authority", async () => {
    const fetchHandler = vi.fn(async (path) => {
      const query = new URL(path, "https://pds.example").searchParams;
      const type = query.get("spaceType");
      const own = type !== SPACE_TYPES[2];
      if (!type || (own && query.get("spaceDid") !== did) || (!own && query.has("spaceDid")))
        return new Response("", { status: 403 });
      return Response.json({
        spaces: [did, "did:plc:group"].map((authority) => ({ space: "at:space/" + authority + "/" + type + "/self" })),
      });
    });
    const client = spaceClient({ sessionManager: { fetchHandler } });
    await expect(client.list(did, "unknown")).rejects.toThrow();
    await expect(client.list(undefined, SPACE_TYPES[0])).rejects.toThrow();
    expect(fetchHandler).not.toHaveBeenCalled();
    for (const type of SPACE_TYPES) {
      const refs = await client.list(did, type);
      expect(refs).toContain("at:space/" + did + "/" + type + "/self");
      expect(refs).toHaveLength(type === SPACE_TYPES[2] ? 2 : 1);
    }
  });
  it("uses authenticated space requests, including cursors, and fails closed", async () => {
    const space = "at:space/" + did + "/" + SPACE_TYPES[0] + "/id";
    const fetchHandler = vi
      .fn()
      .mockResolvedValueOnce(Response.json({ space }))
      .mockResolvedValueOnce(Response.json({ spaces: [], cursor: "next" }))
      .mockResolvedValueOnce(Response.json({ spaces: [{ space }] }))
      .mockResolvedValueOnce(new Response("", { status: 403 }));
    const client = spaceClient({ sessionManager: { fetchHandler } });
    expect(await client.create()).toBe(space);
    expect(JSON.parse(fetchHandler.mock.calls[0][1].body).policy.$type).toBe("com.atproto.personalspace.policy");
    expect(await client.list(did, SPACE_TYPES[0])).toEqual([space]);
    for (const call of fetchHandler.mock.calls.slice(1)) {
      const params = new URL(call[0], "https://pds.example").searchParams;
      expect(params.get("spaceType")).toBe(SPACE_TYPES[0]);
      expect(params.get("spaceDid")).toBe(did);
    }
    expect(fetchHandler.mock.calls[2][0]).toContain("cursor=next");
    await expect(client.write(space, did, [])).rejects.toThrow("403");
    expect(fetchHandler.mock.calls.every(([path]) => path.startsWith("/xrpc/com.atproto.space."))).toBe(true);
  });
});

describe("personal photo discovery", () => {
  it("skips administrative collections, text-only pages, previews and foreign posts", async () => {
    const post = "app.bsky.feed.post";
    const work = "org.example.portfolio.work";
    const client = {
      describe: async () => ({
        collections: [
          post,
          work,
          "app.bsky.feed.like",
          "social.grain.gallery",
          "app.graycard.catalog.cameraType",
          "app.bsky.actor.profile",
        ],
      }),
      list: vi.fn(async ({ collection, cursor }) => {
        const uri = "at://" + did + "/" + collection + "/one";
        if (collection === work) return { records: [{ uri, cid: "rev", value: { thumbnail: blob, original: blob } }] };
        if (!cursor) return { records: [{ uri, cid: "rev", value: { text: "Hello" } }], cursor: "older" };
        const value = { embed: { $type: "app.bsky.embed.images", images: [{ image: blob, alt: "Pier" }] } };
        return {
          records: [
            { uri, cid: "rev", value },
            { uri: uri.replace(did, "did:plc:foreign"), cid: "rev", value },
          ],
        };
      }),
    };
    const discovery = createDiscovery(client, did);
    await Promise.all([discovery.initial(), discovery.initial()]);
    expect(client.list).toHaveBeenCalledTimes(3);
    const photos = [...discovery.photos.values()];
    expect(photos.map((p) => p.value.target.selector).sort()).toEqual(["/embed/images/0/image", "/original"]);
    expect(discovery.hasMore()).toBe(false);
    expect(
      additions(
        { records: [photos[0]], identities: [{ value: { primary: photos[0].uri, alternate: photos[1].uri } }] },
        photos,
      ),
    ).toEqual([]);
  });
  it("bounds requests for sparse accounts and can continue after a source fails", async () => {
    let page = 0;
    const discovery = createDiscovery(
      {
        describe: async () => ({ collections: ["app.zeens.post", "org.example.photo"] }),
        list: async ({ collection }) => {
          if (collection === "org.example.photo") throw new Error("Unavailable");
          return ++page <= 5
            ? { records: [], cursor: String(page) }
            : { records: [{ uri: "at://" + did + "/app.zeens.post/older", cid: "rev", value: { image: blob } }] };
        },
      },
      did,
    );
    await discovery.initial();
    expect(page).toBe(5);
    expect(discovery.incomplete).toBe(true);
    expect(discovery.hasMore("Zeens")).toBe(true);
    await discovery.more("Zeens");
    expect(discovery.photos.size).toBe(1);
    expect(discovery.hasMore()).toBe(false);
  });
});

it("copies a foreign Grain image and groups only the publications in the destination repo", async () => {
  const foreign = "at://did:plc:other/social.grain.photo/example";
  const writes = await planPosts(did, ["grain", "bluesky", "zeens"].map(draft), [{ ...img, primary: foreign }]);
  expect(JSON.stringify(writes)).not.toContain("did:plc:other");
  const copy = writes.find((w) => w.collection === "social.grain.photo");
  const links = writes.filter((w) => w.collection === NS.photo.identity);
  expect(links).toHaveLength(2);
  for (const link of links) expect(link.value.primary).toBe("at://" + did + "/social.grain.photo/" + copy.rkey);
});
