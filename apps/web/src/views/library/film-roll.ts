import { TID } from "@atproto/common-web";
import { confirmModal, dateField, el, field, localInputToIso, openModal, toast } from "@hypo/ui";
import { lazyThumbnail } from "@hypo/ui/lazy-thumb";
import { openAddFrame, syncRollExposureCount } from "./film-frame.ts";
import { filmStockLabel, framesForRoll, reserveQuantity } from "./film-helpers.ts";
import type { FilmRecord, FilmValue, FilmViewServices } from "./film-types.ts";
import {
  formatAgitation,
  formatDevelopmentStages,
  formatDevelopmentTime,
  primaryDevelopmentStep,
} from "./maintenance-darkroom.ts";
import { createWorkflowOccurrenceEditor } from "./workflow-occurrences.ts";

const stockLabel = (services: FilmViewServices, stockUri: string | undefined) =>
  filmStockLabel(services.getStore(), stockUri, services.catalogLabel);

function workflowSelect(services: FilmViewServices): HTMLSelectElement {
  return el("select", {}, [
    el("option", { value: "" }, "No workflow yet"),
    ...(services.getStore().workflowTemplates || [])
      .filter((template) => ["film", "instant", "alt-process", "other"].includes(String(template.value.medium)))
      .map((template) => el("option", { value: template.uri }, template.value.name || "Untitled workflow")),
  ]);
}

const ROLL_LIFECYCLE_DATES = [
  ["loadedAt", "Loaded"],
  ["partialAt", "First frame exposed"],
  ["exposedAt", "Fully exposed"],
  ["unloadedAt", "Unloaded"],
  ["sentToLabAt", "Sent to lab"],
  ["developmentStartedAt", "Development started"],
  ["developedAt", "Developed"],
  ["receivedFromLabAt", "Received from lab"],
  ["scannedAt", "Scanned"],
  ["archivedAt", "Archived"],
] as const;

async function refreshFilm(services: FilmViewServices): Promise<void> {
  await services.reloadStore();
  services.renderLibrary();
}

export async function maybeRemoveDepletedStockpile(
  stockpile: FilmRecord,
  services: FilmViewServices,
  swapRecord?: string,
): Promise<boolean> {
  const remove = await confirmModal(
    `${stockLabel(services, stockpile.value.stock)} is out of stock. Remove this reserve entry?`,
    {
      confirmLabel: "Remove",
      cancelLabel: "Keep",
      danger: true,
    },
  );
  if (!remove) return false;
  await services.deleteRecord(stockpile.uri, swapRecord);
  return true;
}

export function openDuplicateReserve(stockpile: FilmRecord, services: FilmViewServices): void {
  const value = stockpile.value;
  const stock = (services.getStore().catalog.filmStock || []).find((record) => record.uri === value.stock)?.value || {};
  const prefill = {
    brand: stock.brand,
    name: stock.name,
    iso: stock.iso,
    filmType: stock.filmType,
    process: stock.process,
    format: value.format ?? (Array.isArray(stock.formats) ? stock.formats[0] : undefined),
    storage: value.storage,
    storageLocation: value.storageLocation,
    quantity: value.quantity,
  };
  services.addGear("filmStockpile", services.renderLibrary, prefill);
}

export function openLoadRoll(stockpile: FilmRecord, services: FilmViewServices): void {
  const rkey = TID.nextStr();
  const cameraSelect = services.instanceSelect("camera", "");
  const filmBackSelect = services.instanceSelect("filmBack", "");
  const hasFilmBacks = Boolean((services.getStore().instance.filmBack || []).length);
  cameraSelect.addEventListener("change", () => {
    if (cameraSelect.value) filmBackSelect.value = "";
  });
  filmBackSelect.addEventListener("change", () => {
    if (filmBackSelect.value) cameraSelect.value = "";
  });
  const templateSelect = workflowSelect(services);
  const occurrences = createWorkflowOccurrenceEditor(
    templateSelect,
    services.getStore().workflowTemplates || [],
    services.stageLabels,
  );
  const labelInput = el("input", { type: "text", placeholder: "e.g. Roll 12 (optional)" });
  openModal(
    `Load ${stockLabel(services, stockpile.value.stock)}`,
    [
      el(
        "p",
        { class: "muted small" },
        "Splits one roll off your reserve and marks it loaded. Its format, batch, expiry and storage carry over.",
      ),
      hasFilmBacks ? field("Into detachable film back", filmBackSelect) : null,
      field(hasFilmBacks ? "Into camera (without detachable back)" : "Into camera", cameraSelect),
      field("Label", labelInput),
      (services.getStore().workflowTemplates || []).length
        ? field("Start a workflow", templateSelect)
        : el("p", { class: "muted small" }, "You can create reusable workflows from Library → Workflows."),
      occurrences.node,
    ],
    async () => {
      const template = (services.getStore().workflowTemplates || []).find((item) => item.uri === templateSelect.value);
      if (templateSelect.value && !template)
        throw new Error("The selected workflow is unavailable. Choose another workflow.");
      const rollUri = await services.splitRoll(stockpile, {
        rkey,
        camera: cameraSelect.value || null,
        filmBack: filmBackSelect.value || null,
        label: labelInput.value.trim() || null,
        template,
        occurrences: template ? occurrences.read() : undefined,
      });
      try {
        await services.reloadStore({ refreshReserveLoad: true });
        const store = services.getStore();
        const roll = store.instance.filmRoll?.find((record) => record.uri === rollUri);
        services.renderLibrary();
        if (!roll) throw new Error("The loaded roll is missing from the refreshed Library.");

        const reserve = store.instance.filmStockpile?.find((record) => record.uri === stockpile.uri);
        if (reserve && reserveQuantity(reserve.value) === 0) {
          try {
            if (await maybeRemoveDepletedStockpile(reserve, services, reserve.cid)) await refreshFilm(services);
          } catch {
            toast("Roll loaded. The empty reserve could not be removed.", "err");
          }
        }
        services.openRoll(roll);
      } catch {
        toast("Roll loaded. Refresh the Library to see the new roll and reserve count.", "err");
      }
    },
  );
}

function frameList(roll: FilmRecord, services: FilmViewServices): { node: HTMLDivElement; render(): void } {
  const node = el("div", { class: "frame-list" });
  const render = () => {
    node.replaceChildren();
    const frames = framesForRoll(services.getStore(), roll.uri);
    if (!frames.length) node.append(el("p", { class: "muted small" }, "No frames linked yet."));
    const perFrame = new Map<number, number>();
    for (const frame of frames) {
      const number = frame.value.frameNumber as number | undefined;
      if (number != null) perFrame.set(number, (perFrame.get(number) || 0) + 1);
    }
    for (const frame of frames) {
      const number = frame.value.frameNumber as number | undefined;
      const multiple = number != null && (perFrame.get(number) || 0) > 1;
      const photoLabel = frame.value.photo ? "linked photo" : "no photo";
      const settings = [frame.value.aperture ? `ƒ/${frame.value.aperture}` : "", frame.value.shutterSpeed || ""]
        .filter(Boolean)
        .join(" ");
      node.append(
        el("div", { class: "frame-row row between" }, [
          el("span", { class: "row" }, [
            el(
              "span",
              { class: "frame-num" },
              number != null
                ? `#${number}${frame.value.frameExposureIndex ? `.${frame.value.frameExposureIndex}` : ""}`
                : "#?",
            ),
            multiple ? el("span", { class: "me-badge", title: "Multiple exposure" }, "ME") : null,
            el("span", { class: "muted small" }, settings || frame.value.note || photoLabel),
          ]),
          el("div", { class: "row wrap" }, [
            services.managePhotoLinks
              ? el(
                  "button",
                  {
                    type: "button",
                    class: "ghost small-btn",
                    onclick: () => services.managePhotoLinks?.(frame.uri),
                  },
                  "Linked photos",
                )
              : null,
            el(
              "button",
              {
                class: "ghost small-btn danger",
                title: "Remove frame",
                "aria-label": "Remove frame",
                onclick: async () => {
                  await services.deleteRecord(frame.uri);
                  await services.reloadStore();
                  void syncRollExposureCount(roll.uri, services);
                  render();
                },
              },
              [services.icon("trash", 14)],
            ),
          ]),
        ]),
      );
    }
  };
  render();
  return { node, render };
}

function rollPhotoList(
  roll: FilmRecord,
  services: FilmViewServices,
): { node: HTMLDivElement; render(): Promise<void> } {
  const node = el("div", { class: "frame-list" });
  let photosByUri: Map<string, FilmRecord> | null = null;
  const render = async () => {
    const store = services.getStore();
    const byPhoto = new Map<string, number | undefined>();
    for (const [uri, capture] of store.photoCaptureByPhoto || []) {
      if (capture.value.filmRoll === roll.uri) byPhoto.set(uri, capture.value.frameIndex);
    }
    const linkedFrames = new Map<number, string>();
    for (const { value } of framesForRoll(store, roll.uri)) {
      if (value.photo) {
        byPhoto.set(value.photo, value.frameNumber ?? byPhoto.get(value.photo));
        if (value.frameNumber != null) linkedFrames.set(value.frameNumber, value.photo);
      }
    }
    const linked = [...byPhoto].sort((a, b) => (a[1] ?? Infinity) - (b[1] ?? Infinity));
    if (!linked.length) {
      node.replaceChildren(el("p", { class: "muted small" }, "No photos tagged to this roll yet."));
      return;
    }
    if (!photosByUri) {
      try {
        photosByUri = new Map((await services.getPhotos({ refresh: false })).map((photo) => [photo.uri, photo]));
      } catch {
        photosByUri = new Map();
      }
    }
    node.replaceChildren();
    for (const [uri, frameNumber] of linked) {
      const photo = photosByUri.get(uri);
      // A removed scan may still have capture metadata. Keep any other live scans visible.
      if (!photo && frameNumber != null && photosByUri.has(linkedFrames.get(frameNumber) || "")) continue;
      const thumb = lazyThumbnail(() => (photo ? services.blobUrl(photo.value.photo) : Promise.resolve(null)), {
        className: "roll-photo-thumb",
        alt: "",
      });
      node.append(
        el("div", { class: "frame-row row between" }, [
          el("span", { class: "row", style: "gap:8px;align-items:center" }, [
            el("span", { class: "frame-num" }, frameNumber != null ? `#${frameNumber}` : "#—"),
            thumb,
            el(
              "span",
              { class: "muted small" },
              (photo ? photo.value.alt || "linked photo" : "Photo unavailable").slice(0, 60),
            ),
          ]),
        ]),
      );
    }
  };
  void render();
  return { node, render };
}

function measureDisplay(measure: FilmValue | undefined): string | null {
  if (!measure || !Number.isFinite(Number(measure.value))) return null;
  const scale = Number(measure.scale) || 1;
  const value = Number(measure.value) / scale;
  return `${Number.isInteger(value) ? value : value.toFixed(1)}${measure.unit ? ` ${measure.unit}` : ""}`;
}

function relatedLabel(services: FilmViewServices, kind: string, uri: unknown): string | null {
  if (typeof uri !== "string" || !uri) return null;
  const record = services.getStore().byUri?.get(uri)?.item;
  return record ? record.value.nickname || services.instanceLabel(kind, record.value) : uri.split("/").at(-1) || null;
}

function processingHistory(roll: FilmRecord, services: FilmViewServices): { node: HTMLDivElement; render(): void } {
  const node = el("div", { class: "roll-processing" });
  const render = () => {
    const developments = (services.getStore().developSessions || [])
      .filter((session) => session.value.filmRolls?.includes(roll.uri))
      .map((session) => ({ kind: "develop" as const, session }));
    const scans = (services.getStore().digitizeSessions || [])
      .filter((session) => session.value.filmRolls?.includes(roll.uri))
      .map((session) => ({ kind: "scan" as const, session }));
    const entries = [...developments, ...scans].sort((left, right) => {
      const leftAt = left.session.value.finishedAt || left.session.value.createdAt || "";
      const rightAt = right.session.value.finishedAt || right.session.value.createdAt || "";
      return rightAt.localeCompare(leftAt);
    });
    if (!entries.length) {
      node.replaceChildren(
        el(
          "p",
          { class: "muted small" },
          "No processing sessions linked yet. Log a completed development or scan to associate chemistry and scanners with this roll.",
        ),
      );
      return;
    }
    node.replaceChildren();
    for (const { kind, session } of entries) {
      const value = session.value;
      const at = value.finishedAt || value.createdAt;
      const when = at ? new Date(at).toLocaleDateString() : "Date not recorded";
      const primaryStep = kind === "develop" ? primaryDevelopmentStep(value) : undefined;
      const detail =
        kind === "develop"
          ? [
              relatedLabel(
                services,
                "chemistry",
                Array.isArray(primaryStep?.chemistries) ? primaryStep.chemistries[0] : undefined,
              ),
              formatDevelopmentTime(primaryStep?.actualTimeSeconds),
              formatAgitation(primaryStep || value),
              formatDevelopmentStages(value, services),
            ]
              .filter(Boolean)
              .join(" · ")
          : [
              relatedLabel(services, "scanner", value.scanner),
              services.enumLabel(String(value.method || "")),
              measureDisplay(value.resolution),
            ]
              .filter(Boolean)
              .join(" · ");
      node.append(
        el(
          "button",
          {
            class: "roll-processing-row",
            type: "button",
            onclick: () =>
              kind === "develop" && services.editDevelopment
                ? services.editDevelopment(session, () => void refreshFilm(services))
                : services.inspect(session),
            title: kind === "develop" ? "Edit development session" : "Inspect scan session",
          },
          [
            el("span", { class: `roll-processing-mark ${kind}` }, kind === "develop" ? "DEV" : "SCAN"),
            el("span", { class: "roll-processing-copy" }, [
              el("strong", {}, kind === "develop" ? "Development" : "Scan"),
              el("span", { class: "muted small" }, detail || "Session details not recorded"),
            ]),
            el("span", { class: "muted small mono roll-processing-date" }, when),
          ],
        ),
      );
    }
  };
  render();
  return { node, render };
}

export function openRollDetail(
  roll: FilmRecord,
  services: FilmViewServices,
  options: { onClose?: () => void } = {},
): ReturnType<typeof openModal> {
  const value = roll.value;
  const labelInput = el("input", { type: "text", value: value.label || "", maxlength: "128" });
  const stockSelect = el(
    "select",
    {},
    (services.getStore().catalog.filmStock || []).map((stock) =>
      el("option", { value: stock.uri }, services.catalogLabel("filmStock", stock.value)),
    ),
  );
  stockSelect.value = value.stock || "";
  const rollNumberInput = el("input", { type: "text", value: value.rollNumber || "", maxlength: "64" });
  const serialInput = el("input", { type: "text", value: value.serialNumber || "", maxlength: "128" });
  const emulsionInput = el("input", { type: "text", value: value.emulsionBatch || "", maxlength: "64" });
  const exposuresTotalInput = el("input", { type: "number", min: "1", value: value.exposuresTotal || "" });
  const formatSelect = el("select", {}, [
    el("option", { value: "" }, "(not recorded)"),
    ...services.captureFormats.map((format) => el("option", { value: format }, services.enumLabel(format))),
  ]);
  formatSelect.value = value.format || "";
  const manufactured = dateField("Manufactured (optional)", value.manufacturedAt || "");
  const expires = dateField("Expires (optional)", value.expiresAt || "");
  const notesInput = el("textarea", { rows: "3", maxlength: "2000" }, String(value.notes || ""));
  const photoInput = el("input", { type: "file", accept: "image/png,image/jpeg,image/webp" });
  const templateSelect = workflowSelect(services);
  const occurrences = createWorkflowOccurrenceEditor(
    templateSelect,
    services.getStore().workflowTemplates || [],
    services.stageLabels,
  );
  const statusSelect = el(
    "select",
    {},
    services.rollStatuses.map((status) => el("option", { value: status }, services.enumLabel(status))),
  );
  statusSelect.value = value.status || "loaded";
  const cameraSelect = services.instanceSelect("camera", value.camera || "");
  const filmBackSelect = services.instanceSelect("filmBack", value.filmBack || "");
  const hasFilmBacks = Boolean((services.getStore().instance.filmBack || []).length || value.filmBack);
  cameraSelect.addEventListener("change", () => {
    if (cameraSelect.value) filmBackSelect.value = "";
  });
  filmBackSelect.addEventListener("change", () => {
    if (filmBackSelect.value) cameraSelect.value = "";
  });
  const developerSelect = services.instanceSelect("chemistry", value.developedWith || "");
  const labSelect = services.instanceSelect("labAccount", value.lab || "");
  const cassetteSelect = el("select", {}, [
    el("option", { value: "" }, "(none)"),
    ...services.cassetteTypes.map((cassette) => el("option", { value: cassette }, services.enumLabel(cassette))),
  ]);
  cassetteSelect.value = value.cassetteType || "";
  const isoInput = el("input", { type: "number", min: "1", value: value.shotAtIso || "" });
  const lifecycleDates = Object.fromEntries(
    ROLL_LIFECYCLE_DATES.map(([key, label]) => [key, dateField(label, value[key] || "")]),
  ) as Record<(typeof ROLL_LIFECYCLE_DATES)[number][0], ReturnType<typeof dateField>>;
  const developmentLocation = el("select", {}, [
    el("option", { value: "" }, "(not recorded)"),
    ...["home", "lab", "other"].map((location) => el("option", { value: location }, services.enumLabel(location))),
  ]);
  developmentLocation.value = value.developmentLocation || "";
  const frames = frameList(roll, services);
  const rollPhotos = rollPhotoList(roll, services);
  const processing = processingHistory(roll, services);
  const refreshProcessing = async () => {
    processing.render();
    const refreshed = (services.getStore().instance.filmRoll || []).find((candidate) => candidate.uri === roll.uri);
    if (refreshed?.value.developedWith) developerSelect.value = refreshed.value.developedWith;
    if (refreshed?.value.status) statusSelect.value = refreshed.value.status;
  };
  const processingActions = el("div", { class: "row wrap roll-processing-actions" }, [
    services.openCompletedDevelopment
      ? el(
          "button",
          {
            class: "ghost small-btn",
            type: "button",
            onclick: () => services.openCompletedDevelopment?.(roll, () => void refreshProcessing()),
          },
          [services.icon("check", 14), el("span", {}, "Log development")],
        )
      : null,
    services.openScanSession
      ? el(
          "button",
          {
            class: "ghost small-btn",
            type: "button",
            onclick: () => services.openScanSession?.(roll, () => void refreshProcessing()),
          },
          [services.icon("image", 14), el("span", {}, "Log scan")],
        )
      : null,
  ]);
  const refreshFrames = () => {
    frames.render();
    void rollPhotos.render();
  };
  const addFrameButton = el(
    "button",
    {
      class: "ghost small-btn",
      type: "button",
      onclick: () => openAddFrame(roll, refreshFrames, services),
    },
    [services.icon("plus", 14), el("span", {}, "Add frame")],
  );
  return openModal(
    `Roll · ${stockLabel(services, value.stock)}`,
    [
      el("h3", { class: "modal-sub" }, "Roll details"),
      field("Label", labelInput),
      field("Film stock", stockSelect),
      field("Roll number", rollNumberInput),
      field("Serial", serialInput),
      field("Format", formatSelect),
      field("Total frames", exposuresTotalInput),
      field("Emulsion batch", emulsionInput),
      manufactured.wrap,
      expires.wrap,
      field("Photo (optional)", photoInput),
      field("Status", statusSelect),
      hasFilmBacks ? field("Loaded in detachable film back", filmBackSelect) : null,
      field(hasFilmBacks ? "Loaded in camera (without detachable back)" : "Loaded in camera", cameraSelect),
      field("Shot at ISO (push/pull)", isoInput),
      field("Developed with (home chemistry)", developerSelect),
      field("Developed at (lab)", labSelect),
      field("Development location", developmentLocation),
      field("Cassette", cassetteSelect),
      (services.getStore().workflowTemplates || []).length
        ? field("Start another workflow (optional)", templateSelect)
        : null,
      occurrences.node,
      el("div", { class: "row between wrap roll-processing-head" }, [
        el("h3", { class: "modal-sub" }, "Processing history"),
        processingActions,
      ]),
      processing.node,
      el("h3", { class: "modal-sub" }, "Lifecycle dates (optional)"),
      ...ROLL_LIFECYCLE_DATES.map(([key]) => lifecycleDates[key].wrap),
      el("div", { class: "row between wrap roll-processing-head" }, [
        el("h3", { class: "modal-sub" }, "Frames"),
        el("div", { class: "row wrap roll-processing-actions" }, [
          addFrameButton,
          services.linkFrames
            ? el(
                "button",
                { type: "button", class: "ghost small-btn", onclick: () => services.linkFrames?.(roll, refreshFrames) },
                "Link frames to photos",
              )
            : null,
        ]),
      ]),
      frames.node,
      el("h3", { class: "modal-sub" }, "Photos on this roll"),
      services.managePhotoLinks
        ? el(
            "button",
            { type: "button", class: "ghost small-btn", onclick: () => services.managePhotoLinks?.(roll.uri) },
            "Linked photos",
          )
        : null,
      rollPhotos.node,
      field("Notes", notesInput),
    ],
    async () => {
      const record: FilmValue = { ...value, status: statusSelect.value, updatedAt: new Date().toISOString() };
      record.label = labelInput.value.trim() || undefined;
      record.stock = stockSelect.value || value.stock;
      record.rollNumber = rollNumberInput.value.trim() || undefined;
      record.serialNumber = serialInput.value.trim() || undefined;
      record.emulsionBatch = emulsionInput.value.trim() || undefined;
      record.format = formatSelect.value || undefined;
      const exposuresTotal = Number.parseInt(exposuresTotalInput.value, 10);
      record.exposuresTotal = Number.isFinite(exposuresTotal) && exposuresTotal > 0 ? exposuresTotal : undefined;
      record.manufacturedAt = localInputToIso(manufactured.input.value) || undefined;
      record.expiresAt = localInputToIso(expires.input.value) || undefined;
      record.notes = notesInput.value.trim() || undefined;
      const photo = photoInput.files?.[0];
      if (photo) record.image = await services.uploadBlob(photo, "image/jpeg");
      if (cameraSelect.value) {
        record.camera = cameraSelect.value;
      } else delete record.camera;
      if (filmBackSelect.value) record.filmBack = filmBackSelect.value;
      else delete record.filmBack;
      if (developerSelect.value) record.developedWith = developerSelect.value;
      else delete record.developedWith;
      if (labSelect.value) record.lab = labSelect.value;
      else delete record.lab;
      if (developmentLocation.value) record.developmentLocation = developmentLocation.value;
      else delete record.developmentLocation;
      if (cassetteSelect.value) record.cassetteType = cassetteSelect.value;
      else delete record.cassetteType;
      const iso = Number.parseInt(isoInput.value, 10);
      if (Number.isFinite(iso)) record.shotAtIso = iso;
      else delete record.shotAtIso;
      for (const [key] of ROLL_LIFECYCLE_DATES) {
        const timestamp = localInputToIso(lifecycleDates[key].input.value);
        if (timestamp) record[key] = timestamp;
        else delete record[key];
      }
      await services.saveRecord(services.collections.filmRoll, record, roll);
      const template = (services.getStore().workflowTemplates || []).find((item) => item.uri === templateSelect.value);
      if (template && services.instantiateWorkflow) {
        await services.instantiateWorkflow(
          template,
          [
            {
              kind: value.status === "developed" ? "film-negative" : "film-roll-latent",
              ref: roll.uri,
              label: value.label,
            },
          ],
          { filmRoll: roll.uri, camera: record.camera, filmBack: record.filmBack },
          occurrences.read(),
        );
      }
      await refreshFilm(services);
      if (["exposed", "at-lab", "developing", "developed", "scanned", "archived"].includes(record.status)) {
        if (await services.advanceWorkflowStage?.("capture", [roll.uri])) services.renderLibrary();
      }
    },
    { onClose: options.onClose },
  );
}
