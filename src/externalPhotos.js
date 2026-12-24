import { blobCid } from "./grain.js";
import { resolveHandleToDid, resolvePds, publicBlobUrl } from "./profile.js";
import { PublicRepoClient } from "@hypo/pds";

const PUBLIC = "https://public.api.bsky.app/xrpc";
const POST = "app.bsky.feed.post";
const ZEENS = "app.zeens.post";

async function appView(method, params) {
  const response = await fetch(`${PUBLIC}/${method}?${new URLSearchParams(params)}`, {
    signal: AbortSignal.timeout(15000),
  });
  if (!response.ok) throw new Error("Bluesky could not load that publication. Try again.");
  return response.json();
}

export function publicationRef(input) {
  const value = input.trim();
  const uri = /^at:\/\/([^/]+)\/((?:[a-zA-Z][\w-]*\.){2,}[a-zA-Z][\w-]*)\/([\w.~:-]+)$/.exec(value);
  if (uri && /^(?:did:(?:web|plc):)?[a-zA-Z0-9.:%-]+$/.test(uri[1]))
    return { actor: uri[1], collection: uri[2], rkey: uri[3] };
  try {
    const url = new URL(value);
    const post = /^\/profile\/([^/]+)\/post\/([\w.:-]+)\/?$/.exec(url.pathname);
    if (url.origin === "https://bsky.app" && post) return { actor: post[1], collection: POST, rkey: post[2] };
  } catch {
    // The same message covers malformed and unsupported addresses.
  }
  throw new Error("Enter a Bluesky post URL or the AT-URI of a record containing images.");
}

// Preserve the exact JSON Pointer even for records with multiple nested
// image fields. Never follow strong references or external URLs.
function embeddedImages(value) {
  const images = [];
  function visit(node, path, parent, depth) {
    if (!node || typeof node !== "object" || depth > 32 || path.length > 256) return;
    if (node.$type === "blob") {
      if (/^image\/(jpeg|png|gif|webp|avif|heic|heif|bmp|tiff|jxl)$/i.test(node.mimeType) && blobCid(node))
        images.push({
          item: { image: node, alt: parent?.alt ?? parent?.altText ?? value.alt },
          index: images.length,
          selector: path,
        });
      return;
    }
    for (const [name, child] of Object.entries(node)) {
      const token = name.replaceAll("~", "~0").replaceAll("/", "~1");
      visit(child, path + "/" + token, node, depth + 1);
    }
  }
  visit(value, "", null, 0);
  return images;
}

function imageEntries(value, view) {
  if (value.$type === "social.grain.photo") {
    return [{ item: { image: value.photo, alt: value.alt }, index: 0, selector: "/photo" }];
  }
  if (value.$type !== POST && value.$type !== ZEENS) return embeddedImages(value);
  const embed = value.embed;
  const withMedia = embed?.$type === "app.bsky.embed.recordWithMedia";
  const media = withMedia ? embed.media : embed;
  const preview = withMedia ? view?.media : view;
  const path = withMedia ? "/embed/media" : "/embed";
  if (media?.$type === "app.bsky.embed.images" && Array.isArray(media.images)) {
    return (media.images || []).map((item, index) => ({
      item,
      index,
      selector: `${path}/images/${index}/image`,
      preview: preview?.images?.[index]?.thumb,
    }));
  }
  if (media?.$type === "app.bsky.embed.gallery" && Array.isArray(media.items)) {
    return (media.items || []).flatMap((item, index) =>
      item?.$type === "app.bsky.embed.gallery#image"
        ? [{ item, index, selector: `${path}/items/${index}/image`, preview: preview?.items?.[index]?.thumbnail }]
        : [],
    );
  }
  return value.$type === ZEENS ? embeddedImages(value) : [];
}

export function publicationImages({ uri, cid, record, value = record, embed, author }, pds) {
  const owner = /^at:\/\/(did:[^/]+)\//.exec(uri)?.[1];
  if (!owner || !cid || !value) return [];
  const collection = uri.split("/")[3];
  if (!collection || (value.$type && value.$type !== collection)) return [];
  return imageEntries(value.$type ? value : { ...value, $type: collection }, embed).flatMap(
    ({ item, index, selector, preview }) => {
      const blob = blobCid(item?.image);
      if (!blob) return [];
      return [
        {
          target: {
            source: uri,
            revision: cid,
            selector,
            blobCid: blob,
            blobOwner: owner,
            adapter: collection.length > 62 ? "blob@1" : collection + "@1",
          },
          index,
          author: author?.handle || owner,
          mimeType: item.image.mimeType,
          publishedAt: value.createdAt,
          aspectRatio: item.aspectRatio,
          film: value["app.zeens.film"] === 1,
          alt: typeof item.alt === "string" ? item.alt : "",
          caption: [value.text, value.caption, value.description, value.title].find((v) => typeof v === "string") || "",
          preview:
            typeof preview === "string" && preview.startsWith("https://")
              ? preview
              : pds && publicBlobUrl(pds, owner, item.image),
        },
      ];
    },
  );
}

export function postImages(post) {
  const quote =
    post.embed?.$type === "app.bsky.embed.recordWithMedia#view"
      ? post.embed.record?.record
      : post.embed?.$type === "app.bsky.embed.record#view"
        ? post.embed.record
        : null;
  const images = publicationImages(post);
  if (quote?.$type === "app.bsky.embed.record#viewRecord") {
    for (const image of publicationImages({ ...quote, embed: quote.embeds?.[0] })) {
      images.push({ ...image, quoted: true });
    }
  }
  return images;
}

async function readPublication(ref) {
  const { actor, collection, rkey } = ref;
  const did = actor.startsWith("did:") ? actor : (await resolveHandleToDid(actor)).did;
  const uri = `at://${did}/${collection}/${rkey}`;
  if (collection === POST) {
    const response = await appView("app.bsky.feed.getPosts", { uris: uri });
    const post = response.posts?.find((entry) => entry.uri === uri);
    if (!post) return [];
    return postImages(post);
  }
  const pds = await resolvePds(did);
  const record = await new PublicRepoClient(pds).get({ repo: did, collection, rkey });
  if (record?.uri !== uri) return [];
  return publicationImages(record, pds);
}

export function lookupPublication(input) {
  return readPublication(publicationRef(input));
}

export async function browsePublications(actor, cursor) {
  const response = await appView("app.bsky.feed.getAuthorFeed", {
    actor,
    filter: "posts_with_media",
    limit: "25",
    ...(cursor ? { cursor } : {}),
  });
  const posts = new Map(
    (response.feed || []).filter(({ post }) => post.author?.did === actor).map(({ post }) => [post.uri, post]),
  );
  return { images: [...posts.values()].flatMap(postImages), cursor: response.cursor };
}

function metadataFields(value, film = false) {
  return {
    camera: film ? value.camera : [value.make, value.model].filter(Boolean).join(" "),
    lens: value.lens || value.lensModel,
    filmStock: value.stockName,
    aperture: value.aperture || value.fNumber,
    shutter: value.shutter || value.exposureTime,
    iso: value.iso,
  };
}

// Keep private paths, coordinates and free-form location fields out of imports.
export function safePhotoValue(value) {
  return !/(?:file:|(?:^|\s)(?:~?\/|[a-z]:\\)|\b(?:latitude|longitude|gps|lat|lng|lon|location)\b|[+-]?\d{1,3}\.\d+\s*[, ]\s*[+-]?\d{1,3}\.\d+)/i.test(
    value,
  );
}

export function publicationSuggestions(image, sidecars) {
  const matching = sidecars.filter(({ value }) => value?.post === image.target.source);
  const scan =
    image.film ||
    matching.some(({ value }) => value.$type === "app.zeens.postMeta" && value.film) ||
    /(?:^|[|\n])\s*(?:film(?: stock)?\s*[:=]|🎞)/iu.test(image.caption);
  const exifFields = (exif) => {
    const fields = metadataFields(exif);
    return scan ? { scanner: fields.camera } : fields;
  };
  const suggestions = [];
  function add(fields, record, method, scope, excerpt) {
    for (const [field, raw] of Object.entries(fields)) {
      if (!["number", "string"].includes(typeof raw)) continue;
      const value = String(raw).trim();
      if (value && value.length <= 256 && safePhotoValue(value))
        suggestions.push({
          field,
          value,
          record,
          method,
          scope,
          excerpt,
          confidence: method === "caption" ? "Tentative" : "Structured",
        });
    }
  }
  for (const { uri, value } of matching) {
    if (value.$type === "blue.flashes.photo.exif" && value.imageIndex === image.index) {
      add(exifFields(value), uri, "flashes-exif", "Image position");
    }
    if (value.$type === "app.zeens.postMeta") {
      const exif = value.images?.[image.index]?.exif || (image.index === 0 ? value.exif : null);
      if (exif) add(exifFields(exif), uri, "zeens-exif", "Image position");
      if (value.film) add(metadataFields(value.film, true), uri, "zeens-film", "Entire post");
    }
  }
  const captionLabels = {
    camera: "camera",
    lens: "lens",
    film: "filmStock",
    "film stock": "filmStock",
    developer: "developer",
    process: "process",
    "📷": "camera",
    "🎞": "filmStock",
  };
  for (const line of image.caption.split(/\r?\n/)) {
    for (const part of line.split("|")) {
      const match =
        /^\s*(camera|lens|film(?: stock)?|developer|process)\s*[:=]\s*(.+?)\s*$/i.exec(part) ||
        /^\s*(📷|🎞)\uFE0F?\s*:?\s*(.+?)\s*$/u.exec(part);
      if (!match) continue;
      add(
        { [captionLabels[match[1].toLowerCase()]]: match[2] },
        image.target.source,
        "caption",
        "Entire post",
        part.trim(),
      );
    }
  }
  return suggestions;
}

export async function loadPublicationSuggestions(image) {
  const { actor, rkey, collection } = publicationRef(image.target.source);
  if (collection !== POST && collection !== ZEENS) return { suggestions: [], incomplete: false };
  const pds = await resolvePds(actor);
  const repo = new PublicRepoClient(pds);
  const read = async (collection, key) => {
    try {
      const record = await repo.get({ repo: actor, collection, rkey: key, signal: AbortSignal.timeout(15000) });
      if (record?.uri !== `at://${actor}/${collection}/${key}` || record.value?.$type !== collection)
        throw new Error("Metadata does not match its source.");
      return record;
    } catch (error) {
      if (error.status !== 400 && error.status !== 404) throw error;
      return null;
    }
  };
  const results = await Promise.allSettled([
    read("app.zeens.postMeta", rkey),
    collection === POST ? read("blue.flashes.photo.exif", `${rkey}-${image.index}`) : null,
  ]);
  return {
    suggestions: publicationSuggestions(
      image,
      results.flatMap((result) => (result.status === "fulfilled" && result.value ? [result.value] : [])),
    ),
    incomplete: results.some((result) => result.status === "rejected"),
  };
}

export function photoPublicationUrl(source) {
  try {
    const { actor, collection, rkey } = publicationRef(source);
    if (collection === POST)
      return `https://bsky.app/profile/${encodeURIComponent(actor).replaceAll("%3A", ":")}/post/${rkey}`;
    return `https://pds.ls/${encodeURI(source)}`;
  } catch {
    return null;
  }
}
