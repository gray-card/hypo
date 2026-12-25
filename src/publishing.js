import { Liquid } from "liquidjs";
import { TID } from "@atproto/common-web";
import { NS } from "@hypo/lexicon/namespaces";
import { entryKey, PHOTO, ALBUM, EXIF } from "./photoCatalog.js";
import { canonicalizeAndValidateGrainRecord } from "./grainValidation.js";
import { validateSchemaRecordForWrite } from "./schemaRuntime.js";
import { normalizeBlobRef, RepoClient, AtprotoAgentAdapter, generatedRecordValidator } from "@hypo/pds";
import { SPACE_TYPES } from "./oauthScope.js";
import { spaceClient, validateSpaceValue } from "./spaces.js";

export { spaceClient, validateSpaceValue };

export const templates = {
  "Camera and lens": "{{ camera }}{% if lens != blank %} · {{ lens }}{% endif %}",
  "Digital exposure":
    "{{ camera }} {{ lens }}\n{% if aperture != blank %}f/{{ aperture }} {% endif %}{% if shutter != blank %}{{ shutter }}s {% endif %}{% if iso != blank %}ISO {{ iso }}{% endif %}",
  "Film and processing": "{{ camera }} {{ lens }}\n{{ film }}\n{{ development }}\n{{ digitization }}",
  "Process notes": "{{ development }}\n{{ digitization }}\n{{ printing }}\n{{ processing }}",
  "No metadata": "",
};
const liquid = new Liquid({
  ownPropertyOnly: true,
  strictFilters: true,
  parseLimit: 4000,
  renderLimit: 80,
  memoryLimit: 50000,
});
const bytes = (text) => new TextEncoder().encode(text).length;
const graphemes = new Intl.Segmenter(undefined, { granularity: "grapheme" });
export function renderPost(pattern, metadata, body = "") {
  // No includes, evaluation, loops, variable assignment or filesystem access.
  if (pattern.length > 4000 || /{%-?\s*(?!(?:if|elsif|else|endif|unless|endunless)\b)\S/i.test(pattern))
    throw new Error("Use Liquid fields, filters and if or unless conditions.");
  const formatted = liquid
    .parseAndRenderSync(pattern, metadata)
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean)
    .join("\n");
  return [body.trim(), formatted].filter(Boolean).join("\n\n");
}
export const platforms = { bluesky: "Bluesky", zeens: "Zeens", grain: "Grain" };
export function checkPost(provider, text, title, count) {
  const gallery = provider === "grain" || provider === "space";
  const length = Array.from(graphemes.segment(text)).length;
  const size = bytes(text);
  const problem =
    gallery && (!title.trim() || bytes(title) > 100)
      ? "Enter a gallery title up to 100 bytes."
      : gallery && count === 0
        ? "Choose a photo for this gallery."
        : !gallery && count > 4
          ? "Choose up to four images for this post."
          : !text.trim() && !count
            ? "Write something or choose a photo."
            : gallery
              ? size > 1000
                ? "Shorten the description."
                : ""
              : length > 300 || size > 3000
                ? "Shorten this post."
                : "";
  return {
    problem,
    count: gallery ? size + " / 1000 bytes" : length + " / 300 characters · " + size + " / 3000 bytes",
  };
}
export function facets(text) {
  const matches = [];
  for (const match of text.matchAll(/(?:^|\s)(https?:\/\/[^\s]+|#[\p{L}\p{N}_-]+)/gu)) {
    const token = match[1].replace(/[.,!?;:]+$/, "");
    const tag = token.startsWith("#");
    if (tag && (bytes(token) > 640 || Array.from(token).length > 65)) continue;
    const byteStart = bytes(text.slice(0, match.index + match[0].length - match[1].length));
    matches.push({
      index: { byteStart, byteEnd: byteStart + bytes(token) },
      features: [
        tag
          ? { $type: "app.bsky.richtext.facet#tag", tag: token.slice(1) }
          : { $type: "app.bsky.richtext.facet#link", uri: token },
      ],
    });
  }
  return matches;
}

// One PDS transaction for all public destinations, including the identity links.
// A private transaction never gets a public identity, even on retry.
function socialExposure(exif, zeens) {
  const values = {};
  if (!exif) return values;
  for (const key of ["make", "model", "lensMake"]) if (exif[key]) values[key] = exif[key];
  if (exif.lensModel) values[zeens ? "lens" : "lensModel"] = exif.lensModel;
  if (exif.iSO) values.iso = Math.round(exif.iSO / 1e6);
  if (exif.fNumber) values[zeens ? "aperture" : "fNumber"] = String(exif.fNumber / 1e6);
  if (exif.focalLengthIn35mmFormat)
    values[zeens ? "focalLength" : "focalLengthIn35mmFormat"] = String(exif.focalLengthIn35mmFormat / 1e6);
  if (exif.exposureTime) values[zeens ? "shutter" : "exposureTime"] = String(exif.exposureTime / 1e6);
  return values;
}

export async function planPosts(did, drafts, images, { space, film = false, includeExif = false, destinations } = {}) {
  const createdAt = new Date().toISOString();
  const writes = [];
  const native = space && space.split("/")[2] === SPACE_TYPES[0];
  if (!drafts.length || images.length > 30 || new Set(drafts.map((d) => d.provider)).size !== drafts.length)
    throw new Error("Choose a destination and up to 30 photos.");
  if (
    space &&
    (!SPACE_TYPES.includes(space.split("/")[2]) ||
      !/^at:space\/did:[^/]+\/[^/]+\/[^/]+$/.test(space) ||
      drafts.length !== 1)
  )
    throw new Error("Choose one space.");
  function create(collection, data, key = TID.nextStr()) {
    let value = { $type: collection, ...data, createdAt };
    if (space) validateSpaceValue(space, did, collection, value);
    else if (collection.startsWith("social.grain.")) value = canonicalizeAndValidateGrainRecord(collection, value);
    else if (collection.startsWith("app.graycard.")) value = validateSchemaRecordForWrite(collection, value);
    writes.push({
      $type: space ? "com.atproto.space.applyWrites#create" : "com.atproto.repo.applyWrites#create",
      collection,
      rkey: key,
      value,
    });
    return (space ? space + "/" : "at://") + did + "/" + collection + "/" + key;
  }
  // A cross-account upload gets its own local primary. Linking identities
  // publicly across accounts would disclose their relationship.
  const localPrimary = new Map();
  const link = (image, alternate, extra = {}) => {
    if (space) return;
    // The caller saves these only after this account confirms the transaction.
    destinations?.push({
      index: images.indexOf(image),
      uri: alternate,
      publication: extra.publication || alternate,
      selector: extra.selector,
      createdAt,
    });
    const primary = image.primary?.startsWith("at://" + did + "/") ? image.primary : localPrimary.get(image);
    if (!primary) localPrimary.set(image, alternate);
    else if (primary !== alternate) create(NS.photo.identity, { primary, alternate, ...extra });
  };
  for (const { provider, text, title = "" } of drafts) {
    if (Boolean(space) !== (provider === "space") || (!space && !Object.hasOwn(platforms, provider)))
      throw new Error("Keep space posts separate from public posts.");
    const { problem } = checkPost(provider, text, title, images.length);
    if (problem) throw new Error(problem);
    const rich = facets(text);
    if (provider === "grain" || provider === "space") {
      const gallery = create(native ? ALBUM : "social.grain.gallery", {
        title: title.trim(),
        description: text,
        ...(!native && rich.length ? { facets: rich } : {}),
      });
      for (const [position, img] of images.entries()) {
        const { primary, blob, aspectRatio, alt, exif } = img;
        const item =
          !space && primary?.startsWith("at://" + did + "/social.grain.photo/")
            ? primary
            : create(native ? PHOTO : "social.grain.photo", {
                [native ? "image" : "photo"]: normalizeBlobRef(blob),
                aspectRatio,
                alt,
              });
        create(native ? NS.gallery.item : "social.grain.gallery.item", { gallery, item, position });
        if (includeExif && exif && item !== primary) {
          const safe = { photo: item };
          for (const key of [
            "make",
            "model",
            "lensMake",
            "lensModel",
            "fNumber",
            "iSO",
            "exposureTime",
            "focalLengthIn35mmFormat",
            "flash",
          ])
            if (exif[key] != null) safe[key] = exif[key];
          create(native ? EXIF : "social.grain.photo.exif", safe);
        }
        link(img, item);
      }
    } else {
      const zeens = provider === "zeens";
      const data = {
        text,
        ...(rich.length ? { facets: rich } : {}),
        ...(zeens ? { "app.zeens.v": 1, ...(film ? { "app.zeens.film": 1 } : {}) } : {}),
      };
      if (images.length)
        data.embed = {
          $type: "app.bsky.embed.images",
          images: images.map((i) => ({ image: normalizeBlobRef(i.blob), alt: i.alt, aspectRatio: i.aspectRatio })),
        };
      const publication = create(zeens ? "app.zeens.post" : "app.bsky.feed.post", data);
      if (includeExif) {
        const key = publication.split("/").pop();
        const exposures = images.map((img) => socialExposure(img.exif, zeens));
        if (zeens) {
          if (exposures.some((e) => Object.keys(e).length))
            create("app.zeens.postMeta", { post: publication, images: exposures.map((exif) => ({ exif })) }, key);
        } else {
          exposures.forEach((fields, imageIndex) => {
            if (Object.keys(fields).length)
              create("blue.flashes.photo.exif", { post: publication, imageIndex, ...fields }, key + "-" + imageIndex);
          });
        }
      }
      for (const [index, img] of images.entries()) {
        const selector = "/embed/images/" + index + "/image";
        const key = await entryKey({
          source: publication,
          selector,
          blobCid: normalizeBlobRef(img.blob).ref.$link,
          blobOwner: did,
        });
        link(img, "at://" + did + "/" + PHOTO + "/" + key, { publication, selector });
      }
    }
  }
  return writes;
}

// Constrain external writes to the two supported image-post shapes.
// All Gray Card records still go through the generated validator.
export function publishingValidator(collection, record) {
  if (collection === "app.zeens.postMeta" || collection === "blue.flashes.photo.exif") {
    const zeens = collection === "app.zeens.postMeta";
    const target = zeens ? "app.zeens.post" : "app.bsky.feed.post";
    const data = zeens ? record.images?.map((i) => i.exif) : [record];
    const valid =
      record.$type === collection &&
      Number.isFinite(Date.parse(record.createdAt)) &&
      record.post?.split("/")[3] === target &&
      (zeens || (Number.isInteger(record.imageIndex) && record.imageIndex >= 0 && record.imageIndex < 4)) &&
      data?.length > 0 &&
      data.length <= 4 &&
      data.every(
        (e) =>
          e &&
          (e.iso == null || Number.isInteger(e.iso)) &&
          ["make", "model", "lensMake"].every((k) => !e[k] || bytes(e[k]) <= (zeens ? 128 : 256)) &&
          bytes(e.lens || e.lensModel || "") <= 256,
      );
    return {
      success: Boolean(valid),
      issues: valid ? [] : [{ path: "$", message: "Invalid per-image exposure metadata" }],
    };
  }
  if (collection.startsWith("social.grain.")) {
    canonicalizeAndValidateGrainRecord(collection, record);
    return { success: true };
  }
  if (!["app.bsky.feed.post", "app.zeens.post"].includes(collection))
    return generatedRecordValidator(collection, record);
  const images = record.embed?.images || [];
  const errors = [];
  if (record.$type !== collection || !Number.isFinite(Date.parse(record.createdAt)))
    errors.push("Invalid post type or time");
  if (collection === "app.zeens.post" && record["app.zeens.v"] !== 1) errors.push("Invalid Zeens marker");
  if (typeof record.text !== "string" || checkPost("bluesky", record.text, "", images.length).problem)
    errors.push("Invalid caption");
  if (record.embed && (record.embed.$type !== "app.bsky.embed.images" || !Array.isArray(images) || !images.length))
    errors.push("Invalid embed");
  else
    for (const item of images) {
      const blob = normalizeBlobRef(item.image);
      if (
        typeof item.alt !== "string" ||
        !blob.mimeType.startsWith("image/") ||
        blob.size > 2000000 ||
        !(item.aspectRatio?.width > 0 && item.aspectRatio?.height > 0)
      )
        errors.push("Invalid image");
    }
  return { success: errors.length === 0, issues: errors.map((message) => ({ path: "$", message })) };
}

export async function publish(agent, did, drafts, images, options) {
  const writes = await planPosts(did, drafts, images, options);
  return submitPosts(agent, did, writes, options.space);
}

export async function submitPosts(agent, did, writes, space) {
  if (space) return spaceClient(agent).write(space, did, writes);
  return new RepoClient(new AtprotoAgentAdapter(agent), { validator: publishingValidator }).applyWrites({
    repo: did,
    writes,
    validate: false,
  });
}
