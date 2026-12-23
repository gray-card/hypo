import { el, field, openModal, toast } from "@hypo/ui";
import { captureTime, shotDistance, suggestFrameLinks } from "../capture-time.ts";
import type { ActivityServices, LibraryRecord } from "./maintenance-types.ts";

interface FrameLinkScope {
  rollUris?: readonly string[];
  unlinkedOnly?: boolean;
  galleryPhotos?: readonly { photo: LibraryRecord; exif?: LibraryRecord | null }[];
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
  if (rolls.length === 1) rollSelect.value = rolls[0].uri;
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
  const chosen = new Map<string, string | undefined>();
  for (const shot of shots) if (shot.value.photo) chosen.set(shot.uri, shot.value.photo);
  const changed = new Map<string, LibraryRecord>();
  const exposuresForRoll = (rollUri: string) =>
    shots
      .filter(({ value }) => value.roll === rollUri && (!unlinkedOnly || !value.photo))
      .sort((left, right) => (left.value.frameNumber ?? 0) - (right.value.frameNumber ?? 0));

  const pickPhoto = (exposureUri: string, after?: () => void) => {
    const grid = el("div", { class: "photo-pick-grid" });
    const exposure = shots.find((item) => item.uri === exposureUri);
    const time = captureTime(exposure?.value.takenAt);
    const matches = photos
      .map((photo, index) => ({ photo, index, delta: shotDistance(captureTime(dates.get(photo.uri)), time) }))
      .filter(({ delta }) => Number.isFinite(delta))
      .sort((a, b) => a.delta - b.delta);
    const more = el("button", { type: "button", class: "ghost small-btn" }, "Show all photos");
    const allLabel = galleryPhotos ? "Photos in gallery order." : "All photos, newest first.";
    const note = el(
      "p",
      { class: "muted small" },
      matches.length ? "Photos taken within five minutes of the logged shot, nearest first." : allLabel,
    );
    let selection = chosen.get(exposureUri);
    openModal(
      "Pick the scanned photo",
      [note, grid, more],
      () => {
        chosen.set(exposureUri, selection || exposure?.value.photo);
        after?.();
      },
      { saveLabel: "Done", announceSave: false },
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
    const all = photos.map((photo, index) => ({ photo, index }));
    let choices = matches.length ? matches : all;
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
        if (next && next !== exposure.value.photo) changed.set(exposure.uri, exposure);
        else changed.delete(exposure.uri);
      }
      staged.textContent = changed.size ? `${changed.size} pending link${changed.size === 1 ? "" : "s"}` : "";
      rows.replaceChildren(
        ...exposures.map((exposure) => {
          const current = chosen.get(exposure.uri);
          const thumb = el("div", { class: "framelink-thumb" });
          if (current) {
            const photo = photos.find((candidate) => candidate.uri === current);
            if (photo) {
              void services
                .blobUrl(photo.value.photo)
                .then((url) => {
                  if (url) thumb.style.backgroundImage = `url(${url})`;
                })
                .catch(() => {});
            }
          }
          const outside = galleryPhotos && current && !galleryUris.has(current);
          return el("div", { class: "gear-row row between wrap" }, [
            el("div", { class: "row", style: "gap:10px;align-items:center" }, [
              thumb,
              el("span", {}, `Frame ${exposure.value.frameNumber ?? "—"}`),
            ]),
            !photos.length
              ? null
              : outside
                ? el("span", { class: "muted small" }, "Linked to another photo")
                : el(
                    "button",
                    {
                      class: "ghost small-btn",
                      onclick: () => pickPhoto(exposure.uri, paint),
                    },
                    current ? "Change" : "Link photo",
                  ),
          ]);
        }),
      );
    };
    const timeLinks = suggestFrameLinks(exposures, dates);
    const timeMatch = el(
      "button",
      {
        type: "button",
        class: "ghost small-btn",
        onclick: () => {
          const used = new Set(chosen.values());
          let count = 0;
          for (const [shot, photo] of timeLinks) {
            if (chosen.get(shot) || used.has(photo)) continue;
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
          const available = photos.filter(({ uri }) => !used.has(uri));
          let index = 0;
          for (const exposure of exposures) {
            if (chosen.get(exposure.uri)) continue;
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
        photos.length ? autoMatch : null,
      ]),
      rows,
    );
    paint();
  };

  rollSelect.addEventListener("change", () => {
    renderRows(rollSelect.value);
  });
  const modal = openModal(
    "Link frames to photos",
    [
      galleryPhotos
        ? el("p", { class: "muted small" }, `${photos.length} photo${photos.length === 1 ? "" : "s"} in gallery order.`)
        : null,
      rolls.length === 1
        ? el("strong", { class: "framelink-roll" }, rollSelect.selectedOptions[0].text)
        : field("Roll", rollSelect),
      availability,
      staged,
      list,
    ],
    async () => {
      let linked = 0;
      for (const [exposureUri, exposure] of changed) {
        const photoUri = chosen.get(exposureUri);
        if (!photoUri) continue;
        await services.saveRecord(
          services.collections.exposure,
          { ...exposure.value, photo: photoUri, updatedAt: new Date().toISOString() },
          exposure,
        );
        linked += 1;
      }
      if (linked) await services.reloadStore();
      toast(linked ? `Linked ${linked} frame${linked === 1 ? "" : "s"}` : "No changes", "ok");
      if (linked) onDone?.();
    },
    { saveLabel: "Save links", announceSave: false },
  );
  if (galleryPhotos && rolls.length > 1) {
    const timed = new Set<string>();
    const matches = suggestFrameLinks(shots, dates);
    for (const shot of shots) if (matches.has(shot.uri) && shot.value.roll) timed.add(shot.value.roll);
    if (timed.size === 1) rollSelect.value = [...timed][0];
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
