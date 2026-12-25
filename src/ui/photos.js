import { iconButton } from "../../apps/web/src/views/icon-button.ts";
import { el, openModal, userFacingError } from "./dom.js";
import { icon } from "./icons.js";
import { lazyThumb } from "./lazy.js";
import { lookupPublication } from "../externalPhotos.js";
import { additions, discoveryFor } from "../photoDiscovery.js";
import { photoDestinations } from "../photoDestinations.js";
import { PHOTO, entryKey, ALBUM, MEMBER, sourceName, catalogLabels, displayEntry } from "../photoCatalog.js";
import { addGalleryItem, createAlbum, createEntry, getPhotoLibrary, keepPublication, listRecords } from "../grain.js";
import "../styles/views/photos.css";

const action = (label, onclick) => el("button", { class: "small-btn", type: "button", onclick }, label);
const option = (value, label) => el("option", { value }, label);
const statusNode = () => el("p", { class: "muted small", role: "status" });
function tile(image, label, description, onclick) {
  return el(
    "button",
    { type: "button", class: "photo-tile", "aria-label": [label, description].filter(Boolean).join(" · "), onclick },
    [image],
  );
}

export async function openBrowser(ctx) {
  if (ctx.route === "spaces") return (await import("./composer.js")).spaces(ctx);
  const sources = ctx.route === "sources";
  const { agent, did, panel, navigate } = ctx;
  const links = photoDestinations(agent, did);
  const search = el("input", { type: "search", placeholder: "Find a photo", "aria-label": "Find a photo" });
  const provider = el("select", { "aria-label": "Photo source" });
  const status = statusNode();
  const grid = el("div", { class: "photo-catalog" });
  const selection = new Set();
  let library,
    labels,
    discovery,
    finding = false,
    candidates = [],
    photos = [],
    selecting = false,
    limit = 36,
    revision = 0;
  const select = iconButton(icon("selectAll"), "Select photos", () => {
    selecting = !selecting;
    selection.clear();
    render();
  });
  const refresh = iconButton(icon("refresh"), "Refresh photos", () => load(true));
  const upload = iconButton(icon("plus", 20), "Add or share photos", () => {
    const choose = (name, run) =>
      action(name, () => {
        dialog.close();
        run();
      });
    const dialog = openModal(
      "Add or share photos",
      [
        el("div", { class: "photo-choices" }, [
          choose("Post photos from this device", () => postFiles.click()),
          choose("Post photos from my library", () => {
            selecting = true;
            render();
          }),
          choose("Write a post without photos", async () => (await import("./composer.js")).compose(ctx, [])),
          choose("Upload photo to my Hypo profile", () => file.click()),
        ]),
      ],
      null,
      { hideSave: true },
    );
  });
  const postFiles = el("input", { type: "file", multiple: true, accept: "image/*", hidden: true });
  postFiles.onchange = async () => {
    const files = Array.from(postFiles.files);
    postFiles.value = "";
    if (files.length) (await import("./composer.js")).compose(ctx, [], null, files);
  };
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
  const more = action("Show more", async () => {
    const request = revision;
    if (!moreLocal) {
      finding = true;
      render();
      await discovery.more(provider.value);
      if (request !== revision || !panel.isConnected) return;
      finding = false;
      updateSources();
    }
    limit += 36;
    render();
  });
  let moreLocal = false;
  ctx.refreshPhotos = () => load(true);
  const selected = () => {
    const byUri = new Map([...photos, ...candidates].map((p) => [p.uri, p]));
    return [...selection].map((uri) => byUri.get(uri)).filter(Boolean);
  };
  const compose = async () => (await import("./composer.js")).compose(ctx, selected());
  const match = async () => {
    if (!library) return;
    const current = discovery;
    const collect = async (root, status) => {
      await current.initial();
      while (root.isConnected && current === discovery && current.hasMore()) {
        status.textContent = "Checking older posts… " + current.photos.size + " images found";
        await current.more();
      }
      if (current !== discovery) return [];
      updateSources();
      render();
      return [...photos, ...candidates];
    };
    return (await import("./matches.js")).review(ctx, collect, selected(), library, (p) => labels(p), current);
  };

  const duplicates = iconButton(icon("link"), "Review duplicate photos", match);

  const header = el("div", { class: "photo-actions browser-tools" }, [
    el("div", { class: "field-actions" }, [search, refresh]),
    provider,
    ...(sources ? [] : [el("span", { class: "photo-icon-group" }, [select, duplicates, upload]), file, postFiles]),
  ]);
  panel.replaceChildren(header, tools, status, grid, more);
  if (sources) {
    header.before(
      el(
        "p",
        { class: "muted small" },
        "Photos from your other apps that you haven’t added to Hypo yet. Grain photos are already in Photos.",
      ),
    );
    header.before(linkSearch(ctx, confirmPhoto));
  }
  function confirmPhoto(image) {
    const { photo } = displayEntry({ value: image }).value;
    const source = displayEntry({ value: image, publication: image });
    const dialog = openModal(
      "Posted on " + sourceName(image.target.source),
      [
        lazyThumb(agent, did, photo, "publication-preview", image.alt),
        action("Share photo", async () => {
          dialog.close();
          source.uri = "at://" + did + "/" + PHOTO + "/" + (await entryKey(image.target));
          (await import("./composer.js")).compose(ctx, [source]);
        }),
        el("p", {}, "Add and edit creates a public link on your Hypo profile. The original stays unchanged."),
      ],
      async () => {
        const uri = await keepPublication(agent, did, image);
        if (panel.isConnected) navigate(uri);
      },
      { saveLabel: "Add and edit", announceSave: false },
    );
  }
  function updateSources() {
    candidates = additions(library, discovery.photos.values());
    labels = catalogLabels(library, candidates, ctx.accounts?.list(), links.rows());
    const previous = provider.value;
    const names = [
      ...new Set((sources ? candidates : [...photos, ...candidates]).flatMap((p) => labels(p).services)),
    ].sort();
    provider.replaceChildren(option("", "All sources"), ...names.map((n) => option(n, n)));
    if (names.includes(previous)) provider.value = previous;
    provider.hidden = names.length < 2;
  }
  function updateTools() {
    select.setAttribute("aria-pressed", String(selecting));
    tools.replaceChildren();
    if (selecting && !selection.size)
      tools.append(el("span", { class: "small muted" }, "Choose photos to post, link or add to a gallery."));
    if (selection.size)
      tools.append(
        ...(!selected().some((p) => p.publication)
          ? [action("Add to gallery (" + selection.size + ")", () => chooseGallery(ctx, selection, tools, status))]
          : []),
        action("Post selected", compose),
      );
    if (selection.size >= 2) tools.append(action("Link copies", match));
  }
  function render() {
    updateTools();
    const term = search.value.trim().toLowerCase();
    const all = sources
      ? candidates
      : [...photos, ...candidates].sort((a, b) =>
          String(b.value.createdAt || "").localeCompare(String(a.value.createdAt || "")),
        );
    const rows = all.filter(
      (p) =>
        (!provider.value || labels(p).services.includes(provider.value)) &&
        (!term ||
          [
            labels(p).title,
            ...labels(p).galleries,
            ...labels(p).services,
            p.value.alt,
            p.value.caption,
            p.value.target?.source,
            p.uri,
          ]
            .join(" ")
            .toLowerCase()
            .includes(term)),
    );
    moreLocal = limit < rows.length;
    more.hidden = !moreLocal && !discovery?.hasMore(provider.value);
    more.disabled = finding;
    status.textContent = finding
      ? "Finding photos from other apps…"
      : discovery?.incomplete
        ? "Some sources couldn’t load. Refresh to try again."
        : rows.length
          ? ""
          : !more.hidden
            ? "Check older posts for more photos."
            : term || provider.value
              ? "No photos match."
              : sources
                ? "No new photos found."
                : "Use + to add photos or find a photo by link in Sources.";
    grid.replaceChildren(
      ...rows.slice(0, limit).map((p) => {
        const { photo, alt } = p.value;
        const image = photo
          ? lazyThumb(agent, did, photo, "catalog-thumb", alt || "")
          : el("span", { class: "catalog-thumb" }, "Image unavailable");
        const { title, services } = labels(p);
        const description = "Posted on " + services.join(", ") + (p.publication ? " · Add to Hypo" : "");
        const button = tile(image, title, description, () => {
          if (!selecting) return p.publication ? confirmPhoto(p.publication) : navigate(p.uri);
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
  }
  async function load(force) {
    const request = ++revision;
    refresh.disabled = true;
    more.hidden = true;
    status.textContent = photos.length ? "Refreshing photos…" : "Loading photos…";
    try {
      discovery = discoveryFor(agent, did, force);
      finding = true;
      const scan = discovery.initial();
      const synced = links.refresh(force);
      const next = await getPhotoLibrary(agent, did, { refresh: force, includeTitles: true });
      if (request !== revision || !panel.isConnected) return;
      library = next;
      photos = library.photos;
      selection.clear();
      updateSources();
      if (!sources && !candidates.length && photos.length) render();
      void synced.then(() => {
        if (request === revision && panel.isConnected) {
          updateSources();
          render();
        }
      });
      await scan;
      if (request !== revision || !panel.isConnected) return;
      finding = false;
      updateSources();
      render();
    } catch (error) {
      finding = false;
      status.textContent = userFacingError(error);
    } finally {
      if (request === revision) refresh.disabled = false;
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

function linkSearch({ agent, did, navigate }, confirmPhoto) {
  const input = el("input", {
    type: "text",
    required: true,
    placeholder: "Bluesky post URL or at:// link",
    "aria-label": "Publication link",
  });
  const find = el("button", { type: "submit", class: "small-btn" }, "Find photos");
  const status = statusNode();
  const results = el("div", { class: "photo-catalog" });
  const form = el("form", { class: "photo-actions field-actions" }, [input, find]);
  form.onsubmit = async (event) => {
    event.preventDefault();
    if (find.disabled) return;
    find.disabled = true;
    results.replaceChildren();
    status.textContent = "Finding photos…";
    try {
      const link = input.value.trim();
      const gallery = "at://" + did + "/social.grain.gallery/";
      const webGallery = "https://grain.social/profile/" + did + "/gallery/";
      const prefix = [gallery, webGallery].find((p) => link.startsWith(p));
      if (prefix && /^[\w.~:-]+$/.test(link.slice(prefix.length))) {
        status.textContent = "";
        return navigate(gallery + link.slice(prefix.length));
      }
      const images = await lookupPublication(link);
      status.textContent = images.length ? "" : "No photos found at this link.";
      for (const image of images) {
        const { photo } = displayEntry({ value: image }).value;
        results.append(
          tile(
            lazyThumb(agent, did, photo, "catalog-thumb", image.alt),
            image.alt || image.caption || sourceName(image.target.source),
            sourceName(image.target.source) + " · " + image.author,
            () => confirmPhoto(image),
          ),
        );
      }
    } catch (error) {
      status.textContent = userFacingError(error);
    } finally {
      find.disabled = false;
    }
  };
  return el("details", { class: "photo-link-search" }, [
    el("summary", {}, "Find photos by link"),
    form,
    status,
    results,
  ]);
}
