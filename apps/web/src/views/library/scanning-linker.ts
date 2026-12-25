import { el, field, openModal, toast } from "@hypo/ui";
import { captureTime, shotDistance, suggestFrameLinks } from "../capture-time.ts";
import { suggestedSelect } from "../galleries/capture-suggestions.ts";
import { gallerySuggestions, type GalleryCapture } from "../galleries/metadata-matches.ts";
import type { ActivityServices, LibraryRecord } from "./maintenance-types.ts";

interface FrameLinkScope {
  rollUris?: readonly string[];
  photosByUri?: ReadonlyMap<string, LibraryRecord>;
  unlinkedOnly?: boolean;
  galleryPhotos?: readonly GalleryCapture[];
}

export function openFrameLinker(
  onDone: (() => void) | undefined,
  services: ActivityServices,
  scope: FrameLinkScope = {},
) {
  const { galleryPhotos, rollUris, unlinkedOnly } = scope;
  const store = services.getStore();
  const shots = store.instance.exposure || [];
  const logged = new Set(shots.map(({ value }) => value.roll));
  const rolls = (store.instance.filmRoll || []).filter(({ uri }) =>
    rollUris ? rollUris.includes(uri) : !galleryPhotos || logged.has(uri),
  );
  const rollSelect = el("select", {}, [
    el("option", { value: "" }, "Choose a roll"),
    ...rolls.map(({ uri, value }) => el("option", { value: uri }, services.instanceLabel("filmRoll", value))),
  ]);
  const suggestions = galleryPhotos
    ? gallerySuggestions(galleryPhotos, rolls, store.shoots || [], shots, { photosByUri: scope.photosByUri })
    : null;
  const rollChoices = suggestedSelect(rollSelect, "rolls");
  if (suggestions) rollChoices.render(suggestions.roll);
  if (rolls.length === 1) rollSelect.value = rolls[0].uri;
  else if (suggestions?.roll.ids.size === 1) rollSelect.value = [...suggestions.roll.ids][0];
  const matchesRoll = (photo: string, roll: string) => {
    const ids = suggestions?.byPhoto.get(photo);
    return !ids?.size || ids.has(roll);
  };
  const staged = el("span", { class: "muted small", role: "status" });
  const availability = el("p", { class: "muted small", role: "status" }, "Loading photos…");
  availability.hidden = Boolean(galleryPhotos);
  const list = el("div", { class: "framelink-list" }, [
    el("p", { class: "muted small" }, "Choose a roll to see its frames."),
  ]);
  let photos: readonly LibraryRecord[] = galleryPhotos?.map(({ photo }) => photo) || [];
  let dates: ReadonlyMap<string, string> = new Map(
    galleryPhotos?.map(({ photo, exif }) => [photo.uri, exif?.value.dateTimeOriginal]),
  );
  const galleryUris = new Set(photos.map(({ uri }) => uri));
  let byUri = scope.photosByUri || new Map(photos.map((p) => [p.uri, p]));
  let loaded = !!scope.photosByUri;
  const missing = (uri: string) => loaded && !byUri.has(uri);
  const chosen = new Map<string, string | undefined>();
  for (const shot of shots) if (shot.value.photo) chosen.set(shot.uri, shot.value.photo);
  const changed = new Map<string, LibraryRecord>();
  const exposuresForRoll = (rollUri: string) =>
    shots
      .filter(({ value }) => value.roll === rollUri && (!unlinkedOnly || !value.photo || missing(value.photo)))
      .sort((left, right) => (left.value.frameNumber ?? 0) - (right.value.frameNumber ?? 0));

  const pickPhoto = (exposureUri: string, after?: () => void) => {
    const grid = el("div", { class: "photo-pick-grid" });
    const exposure = shots.find((item) => item.uri === exposureUri);
    const time = captureTime(exposure?.value.takenAt);
    const matches = photos
      .map((photo, index) => ({ photo, index, delta: shotDistance(captureTime(dates.get(photo.uri)), time) }))
      .filter(({ photo, delta }) => Number.isFinite(delta) && matchesRoll(photo.uri, exposure?.value.roll))
      .sort((a, b) => a.delta - b.delta);
    const all = photos.map((photo, index) => ({ photo, index }));
    const onRoll = all.filter(({ photo }) => suggestions?.byPhoto.get(photo.uri)?.has(exposure?.value.roll));
    const more = el("button", { type: "button", class: "ghost small-btn" }, "Show all photos");
    const allLabel = galleryPhotos ? "Photos in gallery order." : "All photos, newest first.";
    const note = el(
      "p",
      { class: "muted small" },
      matches.length
        ? "Photos taken within five minutes of the logged shot, nearest first."
        : onRoll.length && onRoll.length < all.length
          ? "Photos matching this roll."
          : allLabel,
    );
    const prior = exposure?.value.photo;
    let selection = chosen.get(exposureUri);
    const original = byUri.get(prior)?.value.alt?.trim();
    const replacement = prior
      ? el("p", { class: "small" }, [
          el("strong", {}, "Frame " + (exposure?.value.frameNumber ?? "—") + " · "),
          missing(prior)
            ? "Previous photo unavailable."
            : original
              ? "Linked to “" + original.slice(0, 90) + "”."
              : "Linked to another photo.",
          " Replacing the link keeps the shot and leaves the photos untouched.",
        ])
      : null;
    openModal(
      prior ? "Replace photo link" : "Pick the scanned photo",
      [replacement, note, grid, more],
      () => {
        if (prior && (!selection || selection === prior)) throw new Error("Choose a different photo or cancel.");
        chosen.set(exposureUri, selection || prior);
        after?.();
      },
      { saveLabel: prior ? "Replace link" : "Done", announceSave: false },
    );
    const addPhoto = (photo: LibraryRecord, index: number) => {
      const selected = selection === photo.uri;
      const cell = el("button", {
        class: `photo-pick${selected ? " chosen" : ""}`,
        type: "button",
        "aria-label": photo.value.alt?.trim() || `Photo ${index + 1}`,
        "aria-pressed": String(selected),
        title: dates.get(photo.uri) || photo.value.alt || "",
      });
      cell.addEventListener("click", () => {
        selection = selection === photo.uri ? undefined : photo.uri;
        for (const candidate of grid.querySelectorAll(".photo-pick")) {
          candidate.classList.remove("chosen");
          candidate.setAttribute("aria-pressed", "false");
        }
        if (selection) {
          cell.classList.add("chosen");
          cell.setAttribute("aria-pressed", "true");
        }
      });
      grid.append(cell);
      void services
        .blobUrl(photo.value.photo)
        .then((url) => {
          if (url) cell.style.backgroundImage = `url(${url})`;
        })
        .catch(() => {});
    };
    let choices = matches.length ? matches : onRoll.length ? onRoll : all;
    let shown = 0;
    const paint = () => {
      for (const { photo, index } of choices.slice(shown, shown + 80)) addPhoto(photo, index);
      shown = Math.min(shown + 80, choices.length);
      more.hidden = shown >= photos.length;
      more.textContent = shown < choices.length ? "Show more photos" : "Show all photos";
    };
    more.onclick = () => {
      if (shown === choices.length) {
        choices = all;
        shown = 0;
        grid.replaceChildren();
        note.textContent = allLabel;
      }
      paint();
    };
    paint();
  };

  const renderRows = (rollUri: string) => {
    const exposures = exposuresForRoll(rollUri);
    if (!rollUri) {
      list.replaceChildren();
      return;
    }
    if (!exposures.length) {
      list.replaceChildren(
        el(
          "p",
          { class: "muted small" },
          unlinkedOnly
            ? "All frames are linked."
            : "No frames are logged for this roll yet. Add them from Rolls or the shot logger.",
        ),
      );
      return;
    }
    const rows = el("div", { class: "gear-list" });
    const paint = () => {
      for (const exposure of exposures) {
        const next = chosen.get(exposure.uri);
        if (next !== exposure.value.photo) changed.set(exposure.uri, exposure);
        else changed.delete(exposure.uri);
      }
      staged.textContent = changed.size ? `${changed.size} pending link${changed.size === 1 ? "" : "s"}` : "";
      rows.replaceChildren(
        ...exposures.map((exposure) => {
          const current = chosen.get(exposure.uri);
          const prior = exposure.value.photo;
          const photo = current && byUri.get(current);
          const pending = changed.has(exposure.uri);
          const outside = galleryPhotos && current && !galleryUris.has(current);
          const thumb = el("div", { class: "framelink-thumb" });
          if (photo) {
            void services
              .blobUrl(photo.value.photo)
              .then((url) => {
                if (url) thumb.style.backgroundImage = `url(${url})`;
              })
              .catch(() => {});
          }
          const label = pending
            ? !current
              ? "Link will be removed"
              : prior
                ? "Replacement pending"
                : "Link pending"
            : current && missing(current)
              ? "Photo unavailable"
              : outside
                ? "Linked to another photo"
                : current
                  ? "Linked"
                  : "";
          const button = (text: string, onclick: () => void) =>
            el("button", { type: "button", class: "ghost small-btn", onclick }, text);
          return el("div", { class: "gear-row row between wrap framelink-row" }, [
            el("div", { class: "row" }, [
              photo ? thumb : null,
              el("div", {}, [
                el("span", {}, `Frame ${exposure.value.frameNumber ?? "—"}`),
                label ? el("div", { class: "muted small" }, label) : null,
              ]),
            ]),
            el("div", { class: "row" }, [
              pending
                ? button("Undo", () => {
                    chosen.set(exposure.uri, prior);
                    paint();
                  })
                : prior && (loaded || galleryPhotos)
                  ? button("Unlink", () => {
                      chosen.set(exposure.uri, undefined);
                      paint();
                    })
                  : null,
              photos.length
                ? button(
                    prior && (outside || missing(prior)) ? "Replace link" : current ? "Change" : "Link photo",
                    () => pickPhoto(exposure.uri, paint),
                  )
                : null,
            ]),
          ]);
        }),
      );
    };
    const candidates = photos.filter(({ uri }) => matchesRoll(uri, rollUri));
    const rollDates = suggestions ? new Map([...dates].filter(([uri]) => matchesRoll(uri, rollUri))) : dates;
    const timeLinks = suggestFrameLinks(exposures, rollDates);
    const timeMatch = el(
      "button",
      {
        type: "button",
        class: "ghost small-btn",
        onclick: () => {
          const used = new Set(chosen.values());
          let count = 0;
          for (const [shot, photo] of timeLinks) {
            if (chosen.get(shot) || changed.has(shot) || used.has(photo)) continue;
            chosen.set(shot, photo);
            count++;
          }
          paint();
          toast(count ? `Review ${count} suggested links before saving.` : "No new unambiguous matches.");
        },
      },
      "Match by time",
    );
    const autoMatch = el(
      "button",
      {
        class: "ghost small-btn",
        type: "button",
        onclick: () => {
          const used = new Set(chosen.values());
          const available = candidates.filter(({ uri }) => !used.has(uri));
          let index = 0;
          for (const exposure of exposures) {
            if (chosen.get(exposure.uri) || changed.has(exposure.uri)) continue;
            if (index >= available.length) break;
            const { uri } = available[index++];
            chosen.set(exposure.uri, uri);
          }
          paint();
        },
      },
      "Auto-match in order",
    );
    list.replaceChildren(
      el("div", { class: "row between wrap" }, [
        el("span", { class: "muted small" }, `${exposures.length} frame${exposures.length === 1 ? "" : "s"}`),
        timeLinks.size ? timeMatch : null,
        candidates.length ? autoMatch : null,
      ]),
      rows,
    );
    paint();
  };

  rollSelect.addEventListener("change", () => {
    renderRows(rollSelect.value);
  });
  const day = photos.length === 1 && captureTime(dates.get(photos[0].uri))?.day;
  const summary =
    photos.length === 1
      ? day
        ? "1 photo · Taken " + new Date(day).toLocaleDateString(undefined, { dateStyle: "medium", timeZone: "UTC" })
        : "1 photo"
      : `${photos.length} photos in gallery order.`;
  const modal = openModal(
    "Link frames to photos",
    [
      galleryPhotos ? el("p", { class: "muted small" }, summary) : null,
      rolls.length === 1
        ? el("strong", { class: "framelink-roll" }, rollSelect.selectedOptions[0].text)
        : field("Roll", rollSelect),
      suggestions && rolls.length > 1 ? rollChoices.controls : null,
      availability,
      staged,
      list,
    ],
    async () => {
      let linked = 0;
      for (const [exposureUri, exposure] of changed) {
        const photoUri = chosen.get(exposureUri);
        const value: LibraryRecord["value"] = { ...exposure.value, updatedAt: new Date().toISOString() };
        if (photoUri) value.photo = photoUri;
        else delete value.photo;
        await services.saveRecord(services.collections.exposure, value, exposure);
        changed.delete(exposureUri);
        linked += 1;
      }
      if (linked) await services.reloadStore();
      toast(linked ? `Updated ${linked} frame${linked === 1 ? "" : "s"}` : "No changes", "ok");
      if (linked) onDone?.();
    },
    { saveLabel: "Save links", announceSave: false },
  );
  if (galleryPhotos && !rollSelect.value) {
    const timed = new Set<string>();
    const matches = suggestFrameLinks(shots, dates);
    for (const shot of shots) if (matches.has(shot.uri) && shot.value.roll) timed.add(shot.value.roll);
    if (timed.size === 1 && [...rollSelect.options].some((option) => timed.has(option.value)))
      rollSelect.value = [...timed][0];
  }
  if (rollSelect.value) renderRows(rollSelect.value);
  if (galleryPhotos) return modal;
  void Promise.all([services.capturePhotos(), services.captureDates?.().catch(() => new Map<string, string>())])
    .then(([records, captureDates]) => {
      if (captureDates)
        dates = new Map(
          records.flatMap(({ uri }) => {
            const date = captureDates.get(uri);
            return date ? [[uri, date] as const] : [];
          }),
        );
      photos = records || [];
      byUri = new Map(photos.map((p) => [p.uri, p]));
      loaded = true;
      availability.hidden = photos.length > 0;
      availability.textContent =
        "No published photos yet. After publishing your scans, link them from the gallery or roll.";
      if (rollSelect.value) renderRows(rollSelect.value);
    })
    .catch(() => {
      availability.textContent = "Couldn’t load photos. Reopen the linker to try again.";
      if (rollSelect.value) renderRows(rollSelect.value);
    });
  return modal;
}
