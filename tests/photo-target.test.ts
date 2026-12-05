import { describe, expect, it } from "vitest";
import { photoLinkRecordKey, reconcilePhotoTarget } from "@hypo/domain";
import { publicationImages, publicationRef, publicationSuggestions } from "../src/externalPhotos.js";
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
