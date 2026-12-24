import { iconButton } from "../../apps/web/src/views/icon-button.ts";
import { PublicRepoClient } from "@hypo/pds";
import { el, userFacingError } from "./dom.js";
import { icon } from "./icons.js";
import { lazyThumb } from "./lazy.js";
import { resolvePds } from "../profile.js";
import { browsePublications, lookupPublication, publicationImages } from "../externalPhotos.js";
import { ALBUM, MEMBER, sourceName, isEntry } from "../photoCatalog.js";
import { addGalleryItem, createAlbum, createEntry, getPhotos, keepPublication, listRecords } from "../grain.js";
import "../styles/views/photos.css";

const action = (label, onclick) => el("button", { class: "small-btn", type: "button", onclick }, label);
const option = (value, label) => el("option", { value }, label);
const statusNode = () => el("p", { class: "muted small", role: "status" });
function tile(image, label, description, onclick) {
  return el("button", { type: "button", class: "photo-tile", onclick }, [
    image,
    el("strong", {}, label),
    description ? el("span", { class: "muted small" }, description) : null,
  ]);
}

export async function openBrowser(ctx) {
  if (ctx.route === "spaces") return (await import("./composer.js")).spaces(ctx);
  if (ctx.route === "sources") return sources(ctx);
  const { agent, did, panel, navigate } = ctx;
  const search = el("input", { type: "search", placeholder: "Find a photo", "aria-label": "Find a photo" });
  const provider = el("select", { "aria-label": "Photo source" });
  const status = statusNode();
  const grid = el("div", { class: "photo-catalog" });
  const selection = new Set();
  let photos = [],
    selecting = false,
    limit = 36,
    revision = 0;
  const select = iconButton(icon("selectAll"), "Select photos", () => {
    selecting = !selecting;
    selection.clear();
    render();
  });
  const refresh = iconButton(icon("refresh"), "Refresh photos", () => load(true));
  const upload = action("Upload photo", () => file.click());
  const file = el("input", { type: "file", accept: "image/*", hidden: true });
  file.onchange = async () => {
    const image = file.files[0];
    if (!image) return;
    file.value = "";
    if (!confirm("Publish this photo and its exposure metadata to your public Hypo profile?")) return;
    upload.disabled = true;
    status.textContent = "Uploading photo…";
    try {
      const { prepareAndUploadPhoto, copyExif } = await import("./uploadUI.js");
      const uri = await createEntry(agent, did, await prepareAndUploadPhoto(agent, image));
      await copyExif(agent, did, uri, image);
      if (panel.isConnected) navigate(uri);
    } catch (error) {
      status.textContent = userFacingError(error);
    } finally {
      upload.disabled = false;
    }
  };
  const tools = el("div", { class: "photo-actions" });
  const more = action("Show more", () => {
    limit += 36;
    render();
  });
  ctx.refreshPhotos = () => load(true);
  const selected = () => {
    const byUri = new Map(photos.map((p) => [p.uri, p]));
    return [...selection].map((uri) => byUri.get(uri)).filter(Boolean);
  };
  const compose = async () => (await import("./composer.js")).compose(ctx, selected());
  const match = async () => (await import("./matches.js")).review(ctx, photos, selected());
  const share = iconButton(icon("share"), "New post", compose);
  const duplicates = iconButton(icon("link"), "Review duplicate photos", match);
  panel.replaceChildren(
    el("div", { class: "photo-actions" }, [search, provider, select, refresh, share, duplicates, upload, file]),
    tools,
    status,
    grid,
    more,
  );
  const origin = (p) => sourceName(isEntry(p.uri) ? p.value.target?.source : p.uri);
  function updateTools() {
    select.setAttribute("aria-pressed", String(selecting));
    tools.replaceChildren();
    if (selection.size)
      tools.append(
        action("Add to gallery (" + selection.size + ")", () => chooseGallery(ctx, selection, tools, status)),
        action("Post selected", compose),
      );
    if (selection.size >= 2) tools.append(action("Link copies", match));
  }
  function render() {
    updateTools();
    const term = search.value.trim().toLowerCase();
    const rows = photos.filter(
      (p) =>
        (!provider.value || provider.value === origin(p)) &&
        (!term || [p.value.alt, p.value.caption, p.value.target?.source, p.uri].join(" ").toLowerCase().includes(term)),
    );
    status.textContent = photos.length
      ? rows.length
        ? ""
        : "No photos match."
      : "Upload a photo or choose Sources to add a published image.";
    grid.replaceChildren(
      ...rows.slice(0, limit).map((p) => {
        const { photo, alt, caption } = p.value;
        const image = photo
          ? lazyThumb(agent, did, photo, "catalog-thumb", alt || "")
          : el("span", { class: "catalog-thumb" }, "Image unavailable");
        const button = tile(image, alt || caption || origin(p), alt || caption ? origin(p) : "", () => {
          if (!selecting) return navigate(p.uri);
          if (!selection.delete(p.uri)) selection.add(p.uri);
          updateTools();
          button.setAttribute("aria-pressed", String(selection.has(p.uri)));
          button.querySelector("svg")?.remove();
          if (selection.has(p.uri)) button.append(icon("check"));
        });
        if (selecting) {
          button.setAttribute("aria-pressed", String(selection.has(p.uri)));
          if (selection.has(p.uri)) button.append(icon("check"));
        }
        return button;
      }),
    );
    more.hidden = limit >= rows.length;
  }
  async function load(force) {
    const request = ++revision;
    refresh.disabled = true;
    more.hidden = true;
    status.textContent = photos.length ? "Refreshing photos…" : "Loading photos…";
    try {
      const next = await getPhotos(agent, did, { refresh: force });
      if (request !== revision || !panel.isConnected) return;
      photos = next;
      selection.clear();
      const previous = provider.value;
      const names = [...new Set(photos.map(origin))].sort();
      provider.replaceChildren(option("", "All sources"), ...names.map((n) => option(n, n)));
      if (names.includes(previous)) provider.value = previous;
      render();
    } catch (error) {
      status.textContent = userFacingError(error);
    } finally {
      refresh.disabled = false;
    }
  }
  search.oninput = provider.onchange = () => {
    limit = 36;
    render();
  };
  return load(false);
}

async function chooseGallery({ agent, did, navigate, panel }, selection, tools, status) {
  const selected = [...selection];
  const picker = el("select", { "aria-label": "Gallery" }, [option("", "New gallery")]);
  const title = el("input", { placeholder: "Gallery title", "aria-label": "Gallery title" });
  picker.onchange = () => {
    title.hidden = Boolean(picker.value);
  };
  const save = action("Add photos", async () => {
    if (!picker.value && !title.value.trim()) return title.focus();
    save.disabled = true;
    try {
      const gallery = picker.value || (await createAlbum(agent, did, title.value));
      picker.replaceChildren(option(gallery, "Selected gallery"));
      const existing = (await listRecords(agent, did, MEMBER, { refresh: true })).filter(
        (r) => r.value.gallery === gallery,
      );
      const members = new Set(existing.map((r) => r.value.item));
      let position = existing.reduce((i, r) => Math.max(i, r.value.position + 1), 0);
      for (const item of selected) {
        if (members.has(item)) continue;
        await addGalleryItem(agent, did, { gallery, item, position: position++ });
      }
      if (panel.isConnected) navigate(gallery);
    } catch (error) {
      status.textContent = userFacingError(error);
      save.disabled = false;
    }
  });
  tools.replaceChildren(picker, title, save);
  save.disabled = true;
  try {
    for (const r of await listRecords(agent, did, ALBUM)) picker.append(option(r.uri, r.value.title));
    save.disabled = false;
  } catch (error) {
    status.textContent = userFacingError(error);
  }
}

async function sources({ agent, did, panel, navigate }) {
  const input = el("input", {
    type: "text",
    placeholder: "Bluesky post URL or at:// record",
    "aria-label": "Publication link",
  });
  const provider = el("select", { "aria-label": "Browse my records" }, [
    option("app.bsky.feed.post", "My Bluesky photos"),
  ]);
  const status = statusNode();
  const grid = el("div", { class: "photo-catalog" });
  let request = 0,
    cursor,
    pds,
    client;
  const more = action("Load more", () => load("browse", cursor));
  const find = el("button", { type: "submit", class: "small-btn" }, "Find photos");
  const form = el(
    "form",
    {
      class: "photo-actions",
      onsubmit: (event) => {
        event.preventDefault();
        if (input.value.trim()) load("link");
      },
    },
    [input, find],
  );
  const browse = action("Browse", () => load("browse"));
  provider.onchange = () => load("browse");
  more.hidden = true;
  const explain = el(
    "p",
    { class: "muted small" },
    "Choose an image to add a public reference to your profile and edit it in Hypo. The original stays on its source.",
  );
  panel.replaceChildren(form, el("div", { class: "photo-actions" }, [provider, browse]), explain, status, grid, more);
  async function load(mode, after) {
    const id = ++request;
    const collection = provider.value;
    more.hidden = true;
    if (!after) grid.replaceChildren();
    status.textContent = "Finding images…";
    try {
      let result;
      if (mode === "link") result = { images: await lookupPublication(input.value) };
      else if (collection === "app.bsky.feed.post") result = await browsePublications(did, after);
      else {
        const page = await client.list({ repo: did, collection, cursor: after, limit: 30 });
        result = { images: page.records.flatMap((record) => publicationImages(record, pds)), cursor: page.cursor };
      }
      if (id !== request || !panel.isConnected) return;
      for (const image of result.images) {
        const thumb = el("img", { class: "catalog-thumb", loading: "lazy", alt: image.alt, src: image.preview || "" });
        const button = tile(
          thumb,
          image.alt || image.caption || sourceName(image.target.source),
          "Add and edit · " + image.author,
          async () => {
            button.disabled = true;
            status.textContent = "Adding photo…";
            try {
              const uri = await keepPublication(agent, did, image);
              if (id === request && panel.isConnected) navigate(uri);
            } catch (error) {
              status.textContent = userFacingError(error);
              button.disabled = false;
            }
          },
        );
        grid.append(button);
      }
      cursor = result.cursor;
      more.hidden = !cursor;
      status.textContent = result.images.length
        ? ""
        : cursor
          ? "No images on this page. Try the next page."
          : "No images found in these records.";
    } catch (error) {
      if (id === request) {
        status.textContent = userFacingError(error);
        more.hidden = !after;
      }
    }
  }
  status.textContent = "Finding collections…";
  try {
    pds = await resolvePds(did);
    client = new PublicRepoClient(pds);
    const { collections } = await client.describe({ repo: did });
    for (const ns of collections.sort()) {
      if (!["app.bsky.feed.post", "app.graycard.photo.entry", "social.grain.photo"].includes(ns))
        provider.append(option(ns, ns === "app.zeens.post" ? "My Zeens photos" : ns));
    }
    if (!request) status.textContent = "";
  } catch {
    if (!request) status.textContent = "Couldn’t list collections. Paste a record link or browse Bluesky.";
  }
}
