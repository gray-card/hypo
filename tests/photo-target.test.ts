import { describe, expect, it } from "vitest";
import { photoLinkRecordKey, reconcilePhotoTarget } from "@hypo/domain";
import pins from "./fixtures/photo-source-schemas.json";
import {
  postImages,
  safePhotoValue,
  publicationImages,
  publicationRef,
  publicationSuggestions,
} from "../src/externalPhotos.js";
import fixture from "../fixtures/records/photo-link.json";

const { target, subject } = fixture;
const other = { ...target, selector: "/embed/images/0/image", blobCid: target.revision };

describe("external photo targets", () => {
  it("keeps occurrences and publications distinct without depending on a new revision", async () => {
    const key = await photoLinkRecordKey(target, subject);
    expect(await photoLinkRecordKey({ ...target, revision: "new-revision" }, subject)).toBe(key);
    expect(await photoLinkRecordKey(other, subject)).not.toBe(key);
    expect(await photoLinkRecordKey({ ...target, source: target.source + "-another" }, subject)).not.toBe(key);
  });

  it("reports reordered images and never guesses between ambiguous replacements", () => {
    const moved = { ...target, selector: other.selector };
    expect(reconcilePhotoTarget(target, [moved])).toEqual({ state: "moved", target: moved });
    expect(reconcilePhotoTarget(target, [moved, { ...moved, selector: "/embed/images/2/image" }])).toEqual({
      state: "unavailable",
    });
    expect(reconcilePhotoTarget(target, [other])).toEqual({ state: "unavailable" });
    expect(reconcilePhotoTarget(target, [])).toEqual({ state: "unavailable" });
  });

  it("preserves the paths and indexes of images in quote media and skips other gallery items", () => {
    const images = publicationImages({
      uri: target.source,
      cid: target.revision,
      record: {
        embed: {
          $type: "app.bsky.embed.recordWithMedia",
          media: {
            $type: "app.bsky.embed.gallery",
            items: [
              { $type: "app.bsky.embed.gallery#other" },
              {
                $type: "app.bsky.embed.gallery#image",
                image: { ref: { $link: target.blobCid }, mimeType: "image/jpeg", size: 100 },
              },
            ],
          },
        },
      },
    });
    expect(images[0]).toMatchObject({
      index: 1,
      target: { ...target, selector: "/embed/media/items/1/image" },
    });
    expect(publicationRef("https://bsky.app/profile/alice.test/post/example")).toMatchObject({ actor: "alice.test" });
  });

  it("resolves Grain's existing standalone photo field", () => {
    const source = "at://did:plc:example/social.grain.photo/grain-photo";
    const images = publicationImages({
      uri: source,
      cid: target.revision,
      value: {
        $type: "social.grain.photo",
        photo: { ref: { $link: target.blobCid }, mimeType: "image/jpeg", size: 100 },
        alt: "Grain photo",
      },
    });
    expect(images[0]).toMatchObject({
      alt: "Grain photo",
      target: { source, selector: "/photo", blobCid: target.blobCid },
    });
  });

  it("keeps caption and Zeens film evidence post-scoped and scanner EXIF separate", () => {
    const image = { target, index: 1, caption: "Developer: D-76\nLatitude: 51.501", film: true };
    const suggestions = publicationSuggestions(image, [
      {
        uri: target.source.replace("app.bsky.feed.post", "app.zeens.postMeta"),
        value: {
          $type: "app.zeens.postMeta",
          post: target.source,
          film: { camera: "Nikon F3", stockName: "HP5 Plus" },
          exif: { model: "First image" },
          images: [{}, { exif: { model: "Scan 9000", locationLat: 515010000 } }],
        },
      },
    ]);
    expect(suggestions).toMatchObject([
      { field: "scanner", value: "Scan 9000", scope: "Image position" },
      { field: "camera", value: "Nikon F3", scope: "Entire post" },
      { field: "filmStock", value: "HP5 Plus", scope: "Entire post" },
      { field: "developer", value: "D-76", scope: "Entire post" },
    ]);
  });

  it("suggests labeled pipe-separated and emoji-prefixed caption fields", () => {
    const caption = "📷 Nikon F3 | lens: 50mm f/1.4\n🎞️ HP5+";
    expect(publicationSuggestions({ target, index: 1, caption }, [])).toMatchObject([
      { field: "camera", value: "Nikon F3", scope: "Entire post" },
      { field: "lens", value: "50mm f/1.4", scope: "Entire post" },
      { field: "filmStock", value: "HP5+", scope: "Entire post" },
    ]);
  });

  it("reads Flashes EXIF only for the matching post and image position", () => {
    const image = { target, index: 1, caption: "" };
    const value = { $type: "blue.flashes.photo.exif", post: target.source, imageIndex: 0, iso: 400 };
    expect(publicationSuggestions(image, [{ uri: "at://example", value }])).toEqual([]);
    expect(publicationSuggestions(image, [{ uri: "at://example", value: { ...value, imageIndex: 1 } }])).toMatchObject([
      { field: "iso", value: "400", scope: "Image position" },
    ]);
  });
});

describe("publication adapters", () => {
  const blob = { ref: { $link: target.blobCid }, mimeType: "image/jpeg", size: 100 };
  const embed = { $type: "app.bsky.embed.images", images: [{ image: blob }] };

  it("keeps the DID and exact occurrence when a handle changes", async () => {
    const post = { uri: target.source, cid: target.revision, record: { embed } };
    const [before, after] = ["old.test", "new.test"].map(
      (handle) => publicationImages({ ...post, author: { handle } })[0],
    );
    expect(before.target).toEqual(after.target);
    expect(await photoLinkRecordKey(before.target, subject)).toEqual(await photoLinkRecordKey(after.target, subject));
    expect(reconcilePhotoTarget(before.target, [{ ...after.target, blobCid: target.revision }])).toEqual({
      state: "unavailable",
    });
  });

  it("keeps the quoted author, record, preview, and selector distinct", () => {
    const uri = "at://did:plc:second/app.bsky.feed.post/quoted";
    const images = postImages({
      uri: target.source,
      cid: target.revision,
      record: {
        embed: { $type: "app.bsky.embed.recordWithMedia", media: embed },
      },
      embed: {
        $type: "app.bsky.embed.recordWithMedia#view",
        record: {
          record: {
            $type: "app.bsky.embed.record#viewRecord",
            uri,
            cid: target.revision,
            value: { embed },
            author: { handle: "second.test" },
            embeds: [{ images: [{ thumb: "https://cdn.test/image" }] }],
          },
        },
      },
    });
    expect(images).toMatchObject([
      { target: { source: target.source, selector: "/embed/media/images/0/image" } },
      {
        quoted: true,
        author: "second.test",
        preview: "https://cdn.test/image",
        target: { source: uri, blobOwner: "did:plc:second", selector: "/embed/images/0/image" },
      },
    ]);
  });

  it("maps standalone Zeens images and first-image EXIF using the pinned sidecar schema", () => {
    const source = target.source.replace("app.bsky.feed.post", "app.zeens.post");
    const value = {
      $type: "app.zeens.post",
      "app.zeens.v": 1,
      createdAt: fixture.createdAt,
      embed: { ...embed, images: [{ image: blob }, { image: blob }] },
    };
    const metadata = {
      $type: "app.zeens.postMeta",
      post: source,
      createdAt: fixture.createdAt,
      exif: { make: "Nikon", model: "Z6", aperture: "f/2", shutter: "1/250s" },
      locationLat: 1234,
      images: [{}, { exif: { lens: "50mm", iso: 800 }, location: "private" }],
    };
    for (const record of [value, metadata]) {
      const pin = pins[record.$type as keyof typeof pins];
      expect(pin.cid).toMatch(/^bafy/);
      for (const key of Object.keys(record).filter((key) => key !== "$type"))
        expect(Object.keys(pin.fields.main)).toContain(key);
    }
    const images = publicationImages({ uri: source, cid: target.revision, value }, "https://repo.test");
    const sidecars = [{ uri: source.replace("post/", "postMeta/"), value: metadata }];
    expect(images[0].preview).toContain(target.blobCid);
    expect(publicationSuggestions(images[0], sidecars).map((s) => s.value)).toEqual(["Nikon Z6", "f/2", "1/250s"]);
    expect(publicationSuggestions(images[1], sidecars).map((s) => s.value)).toEqual(["50mm", "800"]);
  });

  it("distinguishes Flashes decimal EXIF from film capture data and excludes private caption details", () => {
    const image = {
      target,
      index: 1,
      caption: "Film: Delta 100 | Lens: /Users/me/private.jpg | Camera: X GPS 51.1, 0.2",
    };
    const value = {
      $type: "blue.flashes.photo.exif",
      post: target.source,
      createdAt: fixture.createdAt,
      imageIndex: 1,
      make: "Fuji",
      model: "X",
      fNumber: "5.6",
      exposureTime: "0.01",
    };
    expect(pins["blue.flashes.photo.exif"].fields.main).toMatchObject({
      fNumber: "string",
      exposureTime: "string",
      imageIndex: "integer",
    });
    const sidecars = [{ uri: target.source.replace("app.bsky.feed.post", "blue.flashes.photo.exif") + "-1", value }];
    expect(publicationSuggestions(image, sidecars)).toMatchObject([
      { field: "scanner", value: "Fuji X" },
      { field: "filmStock", value: "Delta 100", confidence: "Tentative", scope: "Entire post" },
    ]);
    expect(publicationSuggestions({ ...image, caption: "" }, sidecars).map((s) => s.value)).toEqual([
      "Fuji X",
      "5.6",
      "0.01",
    ]);
    expect(safePhotoValue("file:///Users/private.jpg")).toBe(false);
    expect(safePhotoValue("51.501, -0.127")).toBe(false);
    expect(safePhotoValue("50mm f/1.4")).toBe(true);
  });
});
