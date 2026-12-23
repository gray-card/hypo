import { el, field, openModal, confirmModal } from "@hypo/ui";
import { digestProvenanceValue, photoTargetKey, reconcilePhotoTarget, resolveEffectiveProvenance } from "@hypo/domain";
import {
  browsePublications,
  loadPublicationSuggestions,
  publicationSuggestions,
  lookupPublication,
  photoPublicationUrl,
  safePhotoValue,
} from "../externalPhotos.js";
import "./photoLinks.css";

const SOURCE_LABELS = {
  caption: "Caption",
  "zeens-exif": "Zeens EXIF",
  "zeens-film": "Zeens film metadata",
  "flashes-exif": "Flashes EXIF",
};

const FIELD_LABELS = {
  camera: "Camera",
  lens: "Lens",
  filmStock: "Film stock",
  developer: "Developer",
  process: "Process",
  scanner: "Scanner or copy camera",
  aperture: "Aperture",
  shutter: "Exposure time",
  iso: "ISO",
};

function thumbnail(image) {
  return image.preview
    ? el("img", {
        src: image.preview,
        alt: image.alt,
        loading: "lazy",
        decoding: "async",
        referrerpolicy: "no-referrer",
      })
    : el("span", { class: "muted small" }, "Preview unavailable");
}

function suggestionDigest(candidate) {
  return digestProvenanceValue([candidate.record, candidate.method, candidate.scope, candidate.field, candidate.value]);
}

function reviewMetadata(link, image, services, refresh) {
  const body = el("div", { class: "linked-photo-review" }, "Loading source metadata…");
  const inputs = new Map();
  let ready = false;
  const modal = openModal(
    "Review photo metadata",
    [el("p", { class: "muted small" }, "Only values you select are saved to your public Hypo record."), body],
    async () => {
      if (!ready) throw new Error("Wait for the metadata to load or reopen review.");
      const original = link.value.metadata || {};
      const metadata = { ...original };
      const fieldProvenance = [...(link.value.fieldProvenance || [])];
      const assertedAt = new Date().toISOString();
      for (const [key, { input, suggested, originalValue }] of inputs) {
        const value = input.value.trim();
        if (!safePhotoValue(value) && value !== originalValue)
          throw new Error("Remove locations and local paths before saving public metadata.");
        const selected = suggested.get(value);
        const source = selected || suggested.values().next().value;
        if (value === originalValue && !selected) continue;
        if (!value) {
          delete metadata[key];
          continue;
        }
        const field = `/metadata/${key}`;
        const valueDigest = await digestProvenanceValue(value);
        metadata[key] = value;
        const evidence = source
          ? [
              {
                kind: "record",
                record: source.record,
                digest: await suggestionDigest(source),
              },
            ]
          : [];
        const candidate = {
          field,
          valueDigest,
          provenance: {
            source: selected ? "reconciled" : "manual",
            assertedAt,
            assertedBy: services.actor,
            ...(source ? { method: `${source.method} (${source.scope})`, evidence } : {}),
          },
        };
        // Keep earlier assertions so an edit does not overwrite its upstream evidence.
        const latest = [...fieldProvenance].reverse().find((entry) => entry.field === field);
        if (
          latest?.valueDigest !== valueDigest ||
          latest.provenance.source !== candidate.provenance.source ||
          latest.provenance.method !== candidate.provenance.method ||
          latest.provenance.evidence?.[0]?.digest !== evidence[0]?.digest
        )
          fieldProvenance.push(candidate);
      }
      if (fieldProvenance.length > 64) throw new Error("This link has reached its evidence limit.");
      await services.save({ ...link.value, metadata, fieldProvenance, updatedAt: assertedAt }, link);
      await services.refresh();
      await refresh();
    },
  );
  void loadPublicationSuggestions(image)
    .catch(() => ({ suggestions: publicationSuggestions(image, []), incomplete: true }))
    .then(async (result) => {
      if (!modal.modal.isConnected) return;
      const sections = [];
      if (result.incomplete)
        sections.push(el("p", { class: "muted small" }, "Some sources could not be loaded. Reopen review to retry."));
      for (const [key, label] of Object.entries(FIELD_LABELS)) {
        const suggestions = result.suggestions.filter((item) => item.field === key);
        const sourceDigests = new Set(await Promise.all(suggestions.map(suggestionDigest)));
        const originalValue = link.value.metadata?.[key] || "";
        if (!suggestions.length && !originalValue) continue;
        const input = el("input", { type: "text", value: originalValue, maxlength: "256" });
        const changed = el("p", { class: "muted small", role: "status" });
        function showChange() {
          changed.textContent =
            input.value.trim() === originalValue
              ? ""
              : [originalValue || "Empty", input.value.trim() || "Remove value"].join(" → ");
        }
        input.addEventListener("input", showChange);
        const suggested = new Map();
        inputs.set(key, { input, originalValue, suggested });
        const effective =
          originalValue &&
          resolveEffectiveProvenance(link.value, `/metadata/${key}`, {
            valueDigest: await digestProvenanceValue(originalValue),
          });
        const upstream = [...(link.value.fieldProvenance || [])]
          .reverse()
          .find((item) => item.field === `/metadata/${key}` && item.provenance.evidence?.[0]?.digest);
        const previousDigest = upstream?.provenance.evidence?.[0]?.digest;
        const sourceChanged = !result.incomplete && previousDigest && !sourceDigests.has(previousDigest);
        sections.push(
          el("section", { class: "linked-photo-review-field" }, [
            field(label, input),
            changed,
            new Set([originalValue, ...suggestions.map((item) => item.value)].filter(Boolean)).size > 1
              ? el("p", { class: "small" }, "Conflicting values. Choose one or enter a correction.")
              : null,
            effective?.state === "direct"
              ? el("p", { class: "muted small" }, effective.provenance.method || "Photographer entry")
              : null,
            sourceChanged
              ? el(
                  "p",
                  { class: "muted small" },
                  "The source evidence changed. Review the new values before replacing your saved value.",
                )
              : null,
            ...suggestions.map((candidate) =>
              el("div", { class: "linked-photo-suggestion" }, [
                el("p", { class: "muted small" }, [
                  candidate.confidence,
                  " · ",
                  candidate.scope,
                  " · ",
                  SOURCE_LABELS[candidate.method] || candidate.method,
                  candidate.excerpt ? ` · ${candidate.excerpt}` : "",
                ]),
                el(
                  "button",
                  {
                    type: "button",
                    class: "ghost small-btn",
                    onclick: () => {
                      suggested.clear();
                      suggested.set(candidate.value, candidate);
                      input.value = candidate.value;
                      showChange();
                      input.focus();
                    },
                  },
                  `Use ${candidate.value}`,
                ),
              ]),
            ),
          ]),
        );
      }
      body.replaceChildren(
        ...(sections.length ? sections : [el("p", { class: "muted" }, "No supported metadata found for this image.")]),
      );
      ready = true;
    });
}

function imageLabel(target) {
  const position = target.selector.match(/\/(?:items|images)\/(\d+)\//);
  return position ? "Image " + (Number(position[1]) + 1) : "Photo";
}

export function openPhotoLinks(subject, services, replacement = null) {
  const input = el("input", {
    type: "text",
    placeholder: "https://bsky.app/profile/…/post/…",
    "aria-label": "Post URL or photo AT-URI",
  });
  const grid = el("div", { class: "linked-photo-grid" });
  const status = el("p", { role: "status", class: "muted small" });
  const linked = el("div", { class: "linked-photo-list" });
  const selected = new Map();
  const loaded = new Map();
  let cursor;
  let loading = false;

  function renderChoices() {
    const saved = services.links(subject).filter((link) => link.uri !== replacement?.link.uri);
    const bySource = new Map();
    for (const { target } of loaded.values()) {
      if (!bySource.has(target.source)) bySource.set(target.source, []);
      bySource.get(target.source).push(target);
    }
    const linkedKeys = new Set(
      saved.flatMap(({ value }) => {
        const result = reconcilePhotoTarget(value.target, bySource.get(value.target.source) || []);
        return result.target ? [photoTargetKey(result.target)] : [];
      }),
    );
    grid.replaceChildren(
      ...[...loaded].map(([key, image]) => {
        const exists = linkedKeys.has(key) || (replacement && key === photoTargetKey(replacement.link.value.target));
        const checkbox = el("input", {
          type: replacement ? "radio" : "checkbox",
          name: "publication-image",
          "aria-label": image.alt || `Image ${image.index + 1}`,
        });
        if (exists) selected.delete(key);
        checkbox.checked = (!replacement && exists) || selected.has(key);
        checkbox.disabled = exists;
        checkbox.addEventListener("change", () => {
          if (replacement) selected.clear();
          if (checkbox.checked) selected.set(key, image);
          else selected.delete(key);
        });
        return el("label", { class: "linked-photo-choice" }, [
          thumbnail(image),
          el("small", {}, [image.quoted ? "Quoted · " : "", image.author]),
          el("span", {}, [checkbox, exists ? "Linked" : `Image ${image.index + 1}`]),
        ]);
      }),
    );
  }

  async function renderLinks() {
    const records = services.links(subject);
    const results = new Map();
    linked.replaceChildren(
      ...records.map((link) => {
        const { target } = link.value;
        const url = photoPublicationUrl(target.source);
        const preview = el("div", { class: "linked-photo-preview" });
        const detail = el("span", { role: "status", class: "muted small" });
        const inspectSource = async () => {
          if (!results.has(target.source)) {
            results.set(
              target.source,
              lookupPublication(target.source).finally(() => results.delete(target.source)),
            );
          }
          const images = await results.get(target.source);
          const result = reconcilePhotoTarget(
            target,
            images.map((image) => image.target),
          );
          const image =
            result.target && images.find((item) => photoTargetKey(item.target) === photoTargetKey(result.target));
          if (!image) throw new Error("This image is unavailable at its source.");
          preview.replaceChildren(thumbnail(image));
          detail.textContent =
            result.state === "moved" ? "The source moved this image to a different position." : image.alt;
          return image;
        };
        return el("div", { class: "linked-photo-row" }, [
          preview,
          el("div", {}, [
            el("strong", {}, imageLabel(target) + " · " + target.blobOwner),
            " ",
            url
              ? el("a", { href: url, target: "_blank", rel: "noreferrer" }, "Open source")
              : el("span", { class: "muted small" }, "Unsupported photo source"),
            detail,
            ...Object.entries(link.value.metadata || {}).map(([field, value]) =>
              el("div", { class: "muted small" }, `${FIELD_LABELS[field] || field} · ${value}`),
            ),
            el("div", { class: "row wrap" }, [
              el(
                "button",
                {
                  type: "button",
                  class: "ghost small-btn",
                  onclick: async () => {
                    try {
                      await inspectSource();
                    } catch (error) {
                      detail.textContent = error.message;
                    }
                  },
                },
                "Show image",
              ),
              el(
                "button",
                {
                  type: "button",
                  class: "ghost small-btn",
                  onclick: async () => {
                    try {
                      reviewMetadata(link, await inspectSource(), services, renderLinks);
                    } catch (error) {
                      detail.textContent = error.message;
                    }
                  },
                },
                "Review metadata",
              ),
              el(
                "button",
                {
                  type: "button",
                  class: "ghost small-btn",
                  onclick: () => {
                    openPhotoLinks(subject, services, {
                      link,
                      refresh: async () => {
                        await renderLinks();
                        renderChoices();
                      },
                    });
                  },
                },
                "Relink",
              ),
              el(
                "button",
                {
                  type: "button",
                  class: "ghost small-btn",
                  onclick: async () => {
                    if (!(await confirmModal("Remove this photo link?", { confirmLabel: "Remove link" }))) return;
                    try {
                      await services.remove(link);
                      await services.refresh();
                      await renderLinks();
                      renderChoices();
                    } catch (error) {
                      detail.textContent = error.message;
                    }
                  },
                },
                "Remove link",
              ),
            ]),
          ]),
        ]);
      }),
    );
  }

  const more = el(
    "button",
    { type: "button", class: "ghost small-btn", hidden: true, onclick: () => load("more") },
    "More posts",
  );
  async function load(mode) {
    if (loading) return;
    loading = true;
    status.textContent = "Loading photos…";
    try {
      const result =
        mode === "paste"
          ? { images: await lookupPublication(input.value) }
          : await browsePublications(services.actor, mode === "more" ? cursor : undefined);
      if (mode !== "more") {
        for (const key of loaded.keys()) if (!selected.has(key)) loaded.delete(key);
      }
      // A refreshed post may have reordered or replaced images. Discard stale
      // selections from that publication before offering the current positions.
      const sources = new Set(result.images.map((image) => image.target.source));
      for (const [key, image] of loaded) {
        if (sources.has(image.target.source)) {
          loaded.delete(key);
          if (selected.has(key) && !result.images.some((item) => photoTargetKey(item.target) === key))
            selected.delete(key);
        }
      }
      for (const image of result.images) loaded.set(photoTargetKey(image.target), image);
      cursor = result.cursor;
      more.hidden = !cursor;
      renderChoices();
      status.textContent = result.images.length ? "" : "No supported images found.";
    } catch (error) {
      status.textContent = error.message;
    } finally {
      loading = false;
    }
  }

  input.addEventListener("keydown", (event) => {
    if (event.key === "Enter") {
      event.preventDefault();
      void load("paste");
    }
  });
  if (!replacement) void renderLinks();
  return openModal(
    replacement ? "Relink photo" : "Linked photos",
    [
      replacement
        ? el(
            "p",
            {},
            "Choose a replacement for " +
              imageLabel(replacement.link.value.target) +
              ". Your reviewed metadata will stay with this link.",
          )
        : linked,
      el("p", { class: "muted small" }, "Photo links are saved to your public Hypo records."),
      el("div", { class: "row wrap linked-photo-controls" }, [
        input,
        el("button", { type: "button", class: "ghost", onclick: () => load("paste") }, "Find photos"),
        el("button", { type: "button", class: "ghost", onclick: () => load("browse") }, "Browse my Bluesky posts"),
      ]),
      status,
      grid,
      more,
    ],
    async () => {
      if (!selected.size) throw new Error("Choose at least one photo.");
      if (replacement) {
        const image = selected.values().next().value;
        await services.relink(replacement.link, image.target);
        await services.refresh();
        await replacement.refresh();
        return;
      }
      try {
        for (const [key, { target }] of selected) {
          await services.save({ subject, target, createdAt: new Date().toISOString() });
          selected.delete(key);
        }
      } finally {
        await services.refresh();
        await renderLinks();
        renderChoices();
      }
    },
    { wide: true, saveLabel: replacement ? "Confirm replacement" : "Link selected photos", cancelLabel: "Close" },
  );
}
