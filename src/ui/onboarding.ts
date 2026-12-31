// onboarding.ts: resumable, practice-driven setup. The wizard quick-adds owned
// gear, checks the resulting system for obvious compatibility problems, and
// creates idempotent workflow templates with useful defaults.

import { el, confirmModal } from "./dom.js";
import { accountChoice, addAccountForm, setupPicker } from "./accounts.js";
import { icon } from "./icons.js";
import { kindLabel } from "./labels.js";
import { NS, deleteRecord, instanceLabel, loadStore, saveWorkflowTemplate } from "../graycard.js";
import { setupRepo } from "../sharedSetup.js";
import { recordStore } from "../grain.js";
import { renderOn, type RecordStore } from "@hypo/store";
import { allRecipes, devRecipesStatus, loadDevRecipes } from "../devRecipes.js";
import { openAddGear, openEditGear, getStore, refreshStore } from "./library.js";

type OnboardingStatus = "in-progress" | "dismissed" | "completed";
type DigitizeMethod = "own" | "lab" | "none";

interface ValueRecord {
  [key: string]: unknown;
  type?: string;
  stock?: string;
  category?: string;
  format?: string;
  mount?: string;
  brand?: string;
  name?: string;
  role?: string;
  lab?: string;
  createdAt?: string;
  medium?: string;
}

interface StoredRecord {
  uri?: string;
  cid?: string;
  value: ValueRecord;
}

type RecordGroups = Partial<Record<string, StoredRecord[]>>;

interface OnboardingStore {
  catalog?: RecordGroups;
  instance?: RecordGroups;
  workflowTemplates?: StoredRecord[];
}

export interface OnboardingState {
  version: number;
  status: OnboardingStatus;
  stepKey: string;
  practices: string[];
  digitize: DigitizeMethod;
  workflowChoices: string[];
  updatedAt?: string;
  completedAt?: string;
}

type OnboardingStateSnapshot = Partial<OnboardingState> & { version: number; updatedAt?: string };

interface BasicStep {
  key: string;
  label: string;
  type: "welcome" | "practice" | "workflow" | "photos" | "publishing" | "profile" | "review" | "done";
}

interface GearStep {
  key: string;
  label: string;
  type: "gear";
  kinds: string[];
  title: string;
  subtitle: string;
}

type OnboardingStep = BasicStep | GearStep;

interface CompatibilityFinding {
  kind: "mount" | "format" | "all";
  level: "warning" | "ok";
  text: string;
}

interface DevelopmentRecipe {
  filmMake: string;
  filmName: string;
  developerMake: string;
  developerName: string;
  dilution?: string;
  ei?: string | number;
}

interface WorkflowSpec {
  id: string;
  name: string;
  medium: string;
  desc: string;
  stages: string[];
}

interface WorkflowPayload {
  name: string;
  medium: string;
  steps: Array<{ id: string; kind: string; processDefaults?: Record<string, string> }>;
  notes: string;
  createdAt: string;
  updatedAt: string;
}

interface RecipeLoadState {
  status: "idle" | "loading" | "ready" | "error";
  error?: unknown;
}

interface StorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

interface OpenOnboardingOptions {
  accounts?: {
    list: () => { did: string; label: string; active: boolean }[];
    addAccount: (handle: string, signal?: AbortSignal) => Promise<string>;
  };
  agent: unknown;
  did: string;
  onDone?: (destination: string) => void;
  signals?: Pick<RecordStore, "collection">;
}

interface FooterOptions {
  nextLabel?: string;
  next?: () => unknown;
  disabled?: boolean;
}

export const ONBOARDING_VERSION = 2;
const stateKey = (did?: string | null) => `hypo:onboarding:v${ONBOARDING_VERSION}:${did || "anon"}`;
const norm = (s: unknown) =>
  String(s || "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
const canonicalFormat = (value: unknown) => {
  const key = norm(value).replace(/\s+/g, "");
  const aliases: Record<string, string> = {
    35: "135",
    "35mm": "135",
    "13535mm": "135",
    135: "135",
  };
  return aliases[key] || key;
};

const INSTANCE_TYPE_MAPPING: Record<string, readonly [string, string]> = {
  camera: ["cameraType", "type"],
  lens: ["lensType", "type"],
  filmStockpile: ["filmStock", "stock"],
  chemistry: ["chemistryType", "type"],
  scanner: ["scannerType", "type"],
};

interface OnboardingSignalDependency {
  collection: string;
  layer: "catalog" | "instance";
  kind: string;
}

export function renderOnboardingCollectionsOn(
  signals: Pick<RecordStore, "collection">,
  collections: readonly string[],
  render: (records: readonly ReturnType<RecordStore["collection"]>["value"][]) => void,
): () => void {
  return renderOn(() => collections.map((collection) => signals.collection(collection).value), render);
}

const errorMessage = (error: unknown) => (error instanceof Error ? error.message : String(error));
const isPresent = <T>(value: T | false | null | undefined): value is T => Boolean(value);

export function readOnboardingState(
  did?: string | null,
  storage: StorageLike | null | undefined = globalThis.localStorage,
): OnboardingStateSnapshot | null {
  try {
    const value: unknown = JSON.parse(storage?.getItem(stateKey(did)) || "null");
    return value && typeof value === "object" && "version" in value && value.version === ONBOARDING_VERSION
      ? (value as OnboardingStateSnapshot)
      : null;
  } catch {
    return null;
  }
}

export function writeOnboardingState<T extends object>(
  did: string | null | undefined,
  value: T,
  storage: StorageLike | null | undefined = globalThis.localStorage,
): T & { version: number; updatedAt: string } {
  const next = { version: ONBOARDING_VERSION, updatedAt: new Date().toISOString(), ...value };
  try {
    storage?.setItem(stateKey(did), JSON.stringify(next));
  } catch {
    /* private storage */
  }
  return next;
}

export function detectMediums(store?: OnboardingStore | null) {
  let film = false,
    digital = false,
    instant = false;
  for (const cam of store?.instance?.camera || []) {
    const t = (store?.catalog?.cameraType || []).find((x) => x.uri === cam.value.type)?.value;
    const cat = t?.category;
    const fmt = t?.format || "";
    if (cat === "digital" || /-digital$/.test(fmt)) digital = true;
    else if (cat === "instant" || /^instax|^polaroid/.test(fmt)) instant = true;
    else if (cat === "film" || fmt) film = true;
  }
  return { film, digital, instant, any: film || digital || instant };
}

const PRACTICES = [
  { id: "film-home", icon: "film", title: "Film · process at home", desc: "Shoot film and develop it yourself." },
  { id: "film-lab", icon: "package", title: "Film · use a lab", desc: "A lab develops your film." },
  { id: "digital", icon: "camera", title: "Digital", desc: "Capture, edit, and export digital photographs." },
  { id: "instant", icon: "image", title: "Instant", desc: "Shoot instant film and optionally digitize it." },
  { id: "darkroom", icon: "sun", title: "Darkroom printing", desc: "Make enlargements or other physical prints." },
];

function hasPractice(state: Pick<OnboardingState, "practices">, ...ids: string[]) {
  return ids.some((id) => state.practices?.includes(id));
}

export function onboardingSteps(state: Pick<OnboardingState, "practices" | "digitize">): OnboardingStep[] {
  const capture = hasPractice(state, "film-home", "film-lab", "digital", "instant");
  const film = hasPractice(state, "film-home", "film-lab", "instant", "darkroom");
  const home = hasPractice(state, "film-home", "darkroom");
  const lab = hasPractice(state, "film-lab") || state.digitize === "lab";
  const photosOnly = hasPractice(state, "photos");
  const steps: OnboardingStep[] = [{ key: "welcome", label: "Welcome", type: "welcome" }];
  if (!photosOnly) steps.push({ key: "practice", label: "Your practice", type: "practice" });
  if (capture)
    steps.push({
      key: "cameras",
      label: "Cameras",
      type: "gear",
      kinds: ["camera"],
      title: "Add your cameras",
      subtitle: "We use format and mount to keep later suggestions compatible.",
    });
  if (hasPractice(state, "film-home", "film-lab", "digital"))
    steps.push({
      key: "lenses",
      label: "Lenses",
      type: "gear",
      kinds: ["lens"],
      title: "Add your lenses",
      subtitle: "Fixed-lens cameras need nothing here.",
    });
  if (film)
    steps.push({
      key: "film",
      label: "Film reserve",
      type: "gear",
      kinds: ["filmStockpile"],
      title: "Add film in reserve",
      subtitle:
        "Record each stock, format, and the number of unshot rolls you have. Individual roll records are created when film is loaded.",
    });
  if (home)
    steps.push({
      key: "chemistry",
      label: "Chemistry",
      type: "gear",
      kinds: ["chemistry"],
      title: "Add processing chemistry",
      subtitle: "Add each chemical or kit and select every bath role it performs.",
    });
  if (lab)
    steps.push({
      key: "lab",
      label: "Lab",
      type: "gear",
      kinds: ["labAccount"],
      title: "Add your lab",
      subtitle: "This connects the lab to development or scanning stages without exposing account details publicly.",
    });
  if (state.digitize === "own")
    steps.push({
      key: "scanner",
      label: "Scanning",
      type: "gear",
      kinds: ["scanner"],
      title: "Add your scanner",
      subtitle: "This becomes the default for digitization stages.",
    });
  if (hasPractice(state, "darkroom"))
    steps.push({
      key: "printing",
      label: "Printing",
      type: "gear",
      kinds: ["enlarger", "enlargingLens", "lightSource", "printer"],
      title: "Add printing equipment",
      subtitle: "Add only the equipment your printing method uses.",
    });
  if (capture)
    steps.push({
      key: "extras",
      label: "Optional gear",
      type: "gear",
      kinds: film ? ["filter", "storageLocation"] : ["filter"],
      title: "Add useful extras",
      subtitle: film
        ? "Add filters and film storage locations now or later in Library."
        : "Add filters now or later in Library.",
    });
  if (!photosOnly) steps.push({ key: "workflow", label: "Workflow", type: "workflow" });
  steps.push(
    { key: "photos", label: "Photos", type: "photos" },
    { key: "publishing", label: "Posting", type: "publishing" },
    { key: "profile", label: "Profile", type: "profile" },
    { key: "review", label: "Review", type: "review" },
  );
  if (!photosOnly) steps.push({ key: "done", label: "Finish", type: "done" });
  return steps;
}

function typeValue(store: OnboardingStore, kind: string, instance?: StoredRecord): ValueRecord | null {
  const mapping = INSTANCE_TYPE_MAPPING[kind];
  if (!mapping) return null;
  const [catalogKind, key] = mapping;
  return (store.catalog?.[catalogKind] || []).find((record) => record.uri === instance?.value[key])?.value || null;
}

export function compatibilityFindings(store: OnboardingStore): CompatibilityFinding[] {
  const findings: CompatibilityFinding[] = [];
  const cameraMounts = new Set(
    (store.instance?.camera || []).map((x) => typeValue(store, "camera", x)?.mount).filter(Boolean),
  );
  const lensMounts = new Set(
    (store.instance?.lens || []).map((x) => typeValue(store, "lens", x)?.mount).filter(Boolean),
  );
  if (cameraMounts.size && lensMounts.size && ![...lensMounts].some((x) => cameraMounts.has(x))) {
    findings.push({
      kind: "mount",
      level: "warning",
      text: `Camera mounts (${[...cameraMounts].join(", ")}) do not match the listed lens mounts (${[...lensMounts].join(", ")}).`,
    });
  }
  const filmFormats = new Set(
    (store.instance?.camera || [])
      .map((x) => {
        const t = typeValue(store, "camera", x);
        return t?.category === "film" || (t?.format && !/-digital$/.test(t.format)) ? t.format : null;
      })
      .filter(Boolean),
  );
  const reserveFormats = new Set((store.instance?.filmStockpile || []).map((x) => x.value.format).filter(Boolean));
  const canonicalCameraFormats = new Set([...filmFormats].map(canonicalFormat));
  const canonicalReserveFormats = new Set([...reserveFormats].map(canonicalFormat));
  if (
    filmFormats.size &&
    reserveFormats.size &&
    ![...canonicalReserveFormats].some((x) => canonicalCameraFormats.has(x))
  ) {
    findings.push({
      kind: "format",
      level: "warning",
      text: `Film formats in reserve (${[...reserveFormats].join(", ")}) do not match your film cameras (${[...filmFormats].join(", ")}).`,
    });
  }
  if (!findings.length)
    findings.push({ kind: "all", level: "ok", text: "No obvious mount or film-format conflicts found." });
  return findings;
}

export function matchingDevelopmentRecipes(store: OnboardingStore): DevelopmentRecipe[] {
  const films = (store.instance?.filmStockpile || [])
    .map((x) => typeValue(store, "filmStockpile", x))
    .filter(isPresent);
  const developers = (store.instance?.chemistry || [])
    .map((x) => typeValue(store, "chemistry", x))
    .filter(isPresent)
    .filter((value) =>
      ["film-developer", "first-developer", "color-developer"].some((role) => value.roles?.includes(role)),
    );
  if (!films.length) return [];
  return (allRecipes() as DevelopmentRecipe[]).filter((r) => {
    const filmMatch = films.some((f) => norm(f.brand) === norm(r.filmMake) && norm(f.name) === norm(r.filmName));
    const developerMatch =
      !developers.length ||
      developers.some((d) => norm(d.brand) === norm(r.developerMake) && norm(d.name) === norm(r.developerName));
    return filmMatch && developerMatch;
  });
}

function workflowSpecs(state: OnboardingState): WorkflowSpec[] {
  const specs: WorkflowSpec[] = [];
  const digitize = state.digitize !== "none";
  const print = hasPractice(state, "darkroom");
  if (hasPractice(state, "film-home"))
    specs.push({
      id: "film-home",
      name: "Home-developed film",
      medium: "film",
      desc: ["Shoot", "Develop", digitize && "Digitize", print && "Print"].filter(Boolean).join(" → "),
      stages: ["capture", "develop", digitize && "digitize", digitize && "edit", print && "print"].filter(isPresent),
    });
  if (hasPractice(state, "film-lab"))
    specs.push({
      id: "film-lab",
      name: "Lab-developed film",
      medium: "film",
      desc: ["Shoot", "Lab development", digitize && "Digitize", digitize && "Edit"].filter(Boolean).join(" → "),
      stages: ["capture", "develop", digitize && "digitize", digitize && "edit"].filter(isPresent),
    });
  if (hasPractice(state, "digital"))
    specs.push({
      id: "digital",
      name: "Digital photography",
      medium: "digital",
      desc: "Shoot → Edit → Export",
      stages: ["capture", "edit", "digital", "output"],
    });
  if (hasPractice(state, "instant"))
    specs.push({
      id: "instant",
      name: "Instant photography",
      medium: "instant",
      desc: digitize ? "Shoot → Digitize" : "Shoot",
      stages: ["capture", digitize && "digitize"].filter(isPresent),
    });
  if (print && !hasPractice(state, "film-home"))
    specs.push({
      id: "darkroom",
      name: "Darkroom printing",
      medium: "film",
      desc: "Develop → Print",
      stages: ["develop", "print"],
    });
  return specs;
}

function firstInstance(
  store: OnboardingStore,
  kind: string,
  predicate: (record: StoredRecord) => boolean = () => true,
): StoredRecord | undefined {
  return (store.instance?.[kind] || []).find(predicate);
}

export function workflowPayload(
  spec: Pick<WorkflowSpec, "name" | "medium" | "stages">,
  store: OnboardingStore,
  state: Pick<OnboardingState, "practices" | "digitize">,
): WorkflowPayload {
  const camera =
    firstInstance(store, "camera", (x) => {
      const m = detectMediums({ catalog: store.catalog, instance: { camera: [x] } });
      return spec.medium === "film" ? m.film : spec.medium === "digital" ? m.digital : m.instant;
    }) || firstInstance(store, "camera");
  const cameraMount = typeValue(store, "camera", camera)?.mount;
  const lens =
    firstInstance(store, "lens", (x) => !cameraMount || typeValue(store, "lens", x)?.mount === cameraMount) ||
    firstInstance(store, "lens");
  const hasRole = (record: StoredRecord, role: string) => typeValue(store, "chemistry", record)?.roles?.includes(role);
  const developer = firstInstance(store, "chemistry", (record) =>
    ["film-developer", "first-developer", "color-developer"].some((role) => hasRole(record, role)),
  );
  const stop = firstInstance(store, "chemistry", (record) => hasRole(record, "stop"));
  const fixer = firstInstance(store, "chemistry", (record) => hasRole(record, "fixer"));
  const scanner = firstInstance(store, "scanner");
  const lab = firstInstance(store, "labAccount");
  const enlarger = firstInstance(store, "enlarger");
  const enlargingLens = firstInstance(store, "enlargingLens");
  const printer = firstInstance(store, "printer");
  const defaults = new Map<string, Array<Record<string, string>>>();
  const add = (kind: string, fields: Record<string, string | null | undefined>) => {
    const clean: Record<string, string> = {};
    for (const [key, value] of Object.entries(fields)) {
      if (value) clean[key] = value;
    }
    const entries = defaults.get(kind) || [];
    entries.push(clean);
    defaults.set(kind, entries);
  };
  add("capture", { camera: camera?.uri, lens: lens?.uri });
  add("develop", {
    chemistry: developer?.uri,
    lab: hasPractice(state, "film-lab") ? lab?.uri : null,
    stopBathChemistry: stop?.uri,
    fixerChemistry: fixer?.uri,
  });
  add("digitize", { scanner: scanner?.uri, lab: state.digitize === "lab" ? lab?.uri : null });
  add("print", { enlarger: enlarger?.uri, enlargingLens: enlargingLens?.uri, printer: printer?.uri });
  const now = new Date().toISOString();
  const occurrences = new Map<string, number>();
  const steps = spec.stages.map((kind) => {
    const occurrence = (occurrences.get(kind) || 0) + 1;
    occurrences.set(kind, occurrence);
    const processDefaults = defaults.get(kind)?.[occurrence - 1] || defaults.get(kind)?.[0] || {};
    return {
      id: `${kind}-${occurrence}`,
      kind,
      ...(Object.keys(processDefaults).length ? { processDefaults } : {}),
    };
  });
  return {
    name: spec.name,
    medium: spec.medium,
    steps,
    notes: "Created by guided setup.",
    createdAt: now,
    updatedAt: now,
  };
}

export async function openOnboarding({
  agent,
  did,
  accounts,
  onDone,
  signals = { collection: (name) => recordStore(setupRepo(agent, did, name)).collection(name) },
}: OpenOnboardingOptions) {
  let store = (getStore() || (await loadStore(agent, did))) as OnboardingStore;
  const saved = readOnboardingState(did);
  const initialState: OnboardingState = {
    version: ONBOARDING_VERSION,
    status: "in-progress",
    stepKey: "welcome",
    practices: [],
    digitize: "none",
    workflowChoices: [],
  };
  let state: OnboardingState =
    saved?.status === "in-progress"
      ? {
          ...initialState,
          ...saved,
          status: "in-progress",
          practices: saved.practices || [],
          digitize: saved.digitize || "own",
          workflowChoices: saved.workflowChoices || [],
        }
      : initialState;
  let steps = onboardingSteps(state);
  let i = Math.max(
    0,
    steps.findIndex((s) => s.key === state.stepKey),
  );
  let busy = false;
  let workflowError = "";
  let recipeLoad = devRecipesStatus() as RecipeLoadState;
  let disposeStoreSignals = () => {};
  let signalKey = "";

  const previousFocus = document.activeElement as HTMLElement | null;
  const overlay = el("div", {
    class: "wizard-overlay",
    role: "dialog",
    "aria-modal": "true",
    "aria-labelledby": "wizard-title",
  });
  const card = el("div", { class: "wizard card", tabindex: "-1" });
  overlay.append(card);
  document.body.append(overlay);

  const persist = (patch: Partial<OnboardingState> = {}) => {
    state = writeOnboardingState(did, { ...state, ...patch, status: patch.status || state.status });
  };
  const close = (destination = "setup", status: OnboardingStatus | null = null) => {
    if (status) persist({ status, stepKey: steps[i]?.key });
    card.querySelectorAll<HTMLDetailsElement>(".add-account").forEach((node) => (node.open = false));
    disposeStoreSignals();
    document.removeEventListener("keydown", onKey);
    overlay.remove();
    previousFocus?.focus?.();
    onDone?.(destination);
  };
  const focusables = () =>
    [
      ...card.querySelectorAll<HTMLElement>(
        "summary,button:not([disabled]),textarea:not([disabled]),input:not([disabled]),select:not([disabled]),[tabindex]:not([tabindex='-1'])",
      ),
    ].filter((node) => !node.closest("details:not([open])") || node.matches("summary"));
  function onKey(event: KeyboardEvent) {
    if (overlay.inert || event.defaultPrevented || busy) return;
    if (event.key === "Escape") {
      event.preventDefault();
      close("setup", "dismissed");
      return;
    }
    if (event.key !== "Tab") return;
    const nodes = focusables();
    if (!nodes.length) return;
    const first = nodes[0],
      last = nodes[nodes.length - 1];
    if (event.shiftKey && document.activeElement === first) {
      event.preventDefault();
      last.focus();
    } else if (!event.shiftKey && document.activeElement === last) {
      event.preventDefault();
      first.focus();
    }
  }
  document.addEventListener("keydown", onKey);

  function rebuild(keepKey = steps[i]?.key) {
    steps = onboardingSteps(state);
    const nextIndex = steps.findIndex((s) => s.key === keepKey);
    i = nextIndex >= 0 ? nextIndex : Math.min(i, steps.length - 1);
  }
  function go(delta: number) {
    if (busy) return;
    card.querySelectorAll<HTMLDetailsElement>(".add-account").forEach((node) => (node.open = false));
    i = Math.max(0, Math.min(steps.length - 1, i + delta));
    persist({ stepKey: steps[i].key });
    render();
  }
  function progress() {
    const current = i;
    const total = steps.length - 1;
    return el(
      "div",
      {
        class: "wizard-progress",
        role: "progressbar",
        "aria-label": "Setup progress",
        "aria-valuemin": "1",
        "aria-valuemax": String(total),
        "aria-valuenow": String(current),
      },
      [
        el("div", { class: "row between wizard-progress-copy" }, [
          el("span", {}, `Step ${current} of ${total}`),
          el("strong", {}, steps[i].label),
        ]),
        el("div", { class: "wizard-track" }, [el("span", { style: `width:${Math.round((current / total) * 100)}%` })]),
      ],
    );
  }
  function footer({ nextLabel = "Next", next, disabled = false }: FooterOptions = {}) {
    return el("div", { class: "wizard-foot" }, [
      i > 0
        ? el("button", { class: "ghost", type: "button", disabled: busy, onclick: () => go(-1) }, "Back")
        : el("span"),
      el("div", { class: "row" }, [
        el("button", { type: "button", disabled, onclick: next || (() => go(1)) }, nextLabel),
      ]),
    ]);
  }
  function heading(title: string, subtitle: string) {
    return [
      el("h2", { id: "wizard-title", class: "wizard-title" }, title),
      el("p", { class: "wizard-sub muted" }, subtitle),
    ];
  }
  async function refresh() {
    store = (await refreshStore()) as OnboardingStore;
  }
  function pauseForModal() {
    overlay.inert = true;
    overlay.setAttribute("aria-hidden", "true");
  }
  function resumeFromModal() {
    overlay.inert = false;
    overlay.removeAttribute("aria-hidden");
    render();
  }
  function launchGear(kind: string, existing: StoredRecord | null = null) {
    pauseForModal();
    const done = async () => {
      await refresh();
    };
    const opts = { guided: true, onClose: resumeFromModal };
    if (existing) openEditGear(kind, existing, done, opts);
    else openAddGear(kind, done, kind === "filmStockpile" ? { quantity: 1 } : {}, null, opts);
  }
  async function removeGear(kind: string, item: StoredRecord) {
    const ok = await confirmModal(`Remove ${instanceLabel(kind, item.value, store)} from your setup?`, {
      confirmLabel: "Remove",
    });
    if (!ok) return;
    if (!item.uri) return;
    await deleteRecord(agent, did, item.uri);
    await refresh();
    render();
  }
  function gearList(kinds: string[]) {
    const rows: HTMLElement[] = [];
    for (const kind of kinds)
      for (const item of store.instance?.[kind] || []) {
        rows.push(
          el("li", {}, [
            icon("check", 15),
            el("span", { class: "wizard-added-name" }, instanceLabel(kind, item.value, store)),
            el(
              "button",
              {
                class: "ghost icon-btn",
                type: "button",
                title: "Edit",
                "aria-label": `Edit ${instanceLabel(kind, item.value, store)}`,
                onclick: () => launchGear(kind, item),
              },
              [icon("edit", 14)],
            ),
            el(
              "button",
              {
                class: "ghost icon-btn danger",
                type: "button",
                title: "Remove",
                "aria-label": `Remove ${instanceLabel(kind, item.value, store)}`,
                onclick: () => removeGear(kind, item),
              },
              [icon("trash", 14)],
            ),
          ]),
        );
      }
    return rows.length
      ? el("ul", { class: "wizard-added" }, rows)
      : el("p", { class: "wizard-empty muted small" }, "Nothing added in this step yet.");
  }
  function addButtons(kinds: string[]) {
    return el(
      "div",
      { class: "wizard-add-grid" },
      kinds.map((kind) =>
        el("button", { class: "wizard-add", type: "button", onclick: () => launchGear(kind) }, [
          icon("plus", 16),
          el("span", {}, `Add ${kindLabel(kind).toLowerCase()}`),
        ]),
      ),
    );
  }
  function recipePanel() {
    const filmCount = store.instance?.filmStockpile?.length || 0;
    if (!filmCount) return null;
    if (recipeLoad.status === "loading" || recipeLoad.status === "idle")
      return el("div", { class: "wizard-callout", role: "status", "aria-live": "polite" }, [
        el("strong", {}, "Loading manufacturer development recipes…"),
        el("p", { class: "muted small" }, "You can continue adding gear while the catalog loads."),
      ]);
    if (recipeLoad.status === "error") {
      const retry = el("button", { class: "ghost small-btn", type: "button" }, "Try again");
      retry.addEventListener("click", () => refreshRecipeCatalog());
      return el("div", { class: "wizard-callout warning", role: "alert" }, [
        el("strong", {}, "Development recipes are unavailable"),
        el("p", { class: "muted small" }, `The setup can continue without them (${errorMessage(recipeLoad.error)}).`),
        retry,
      ]);
    }
    const recipes = matchingDevelopmentRecipes(store);
    if (!recipes.length)
      return el("div", { class: "wizard-callout" }, [
        el("strong", {}, "No exact datasheet recipe found yet"),
        el("p", { class: "muted small" }, "You can still add the gear. Hypo will not invent a development time."),
      ]);
    const unique: DevelopmentRecipe[] = [];
    const seen = new Set<string>();
    for (const recipe of recipes) {
      const key = `${recipe.developerMake}|${recipe.developerName}|${recipe.dilution}|${recipe.ei}`;
      if (!seen.has(key)) {
        seen.add(key);
        unique.push(recipe);
      }
      if (unique.length === 3) break;
    }
    return el("details", { class: "wizard-callout" }, [
      el("summary", {}, `${recipes.length} film-specific datasheet recipe${recipes.length === 1 ? "" : "s"} available`),
      el(
        "ul",
        { class: "wizard-recipe-list" },
        unique.map((r) =>
          el(
            "li",
            {},
            `${r.filmMake} ${r.filmName} · ${r.developerMake} ${r.developerName}${r.dilution ? ` ${r.dilution}` : ""}${r.ei ? ` · EI ${r.ei}` : ""}`,
          ),
        ),
      ),
      el(
        "p",
        { class: "muted small" },
        "Times, temperatures, agitation, push/pull, and source details remain attached to the recipe and appear when you start development.",
      ),
    ]);
  }

  function renderWelcome() {
    function start(photosOnly: boolean) {
      if (photosOnly || hasPractice(state, "photos")) {
        state.practices = photosOnly ? ["photos"] : [];
        state.digitize = "none";
        state.workflowChoices = [];
      }
      rebuild("welcome");
      go(1);
    }
    const picker = accounts && setupPicker(accounts);
    card.replaceChildren(
      ...heading(
        "Set up Hypo",
        "Both paths cover posting and your public profile. You can return to Guided setup from the account menu.",
      ),
      el("button", { type: "button", class: "wizard-route", onclick: () => start(true) }, [
        el("span", {}, [
          el("strong", {}, "Start with photos"),
          el("small", {}, "Find published images, choose posting accounts and set up your profile."),
        ]),
        icon("chevronRight", 18),
      ]),
      el(
        "button",
        { type: "button", class: "wizard-route", "aria-label": "Set up equipment", onclick: () => start(false) },
        [
          el("span", {}, [
            el("strong", {}, "Set up equipment"),
            el("small", {}, "Add cameras, lenses and other gear. Choose workflows for film or digital photography."),
          ]),
          icon("chevronRight", 18),
        ],
      ),
      ...(picker ? [el("details", {}, [el("summary", {}, "Use an existing setup"), picker])] : []),
      el("div", { class: "wizard-foot" }, [
        el("button", { class: "ghost", type: "button", onclick: () => close("setup", "dismissed") }, "Do this later"),
      ]),
    );
  }
  function renderPractice() {
    const choices = el("div", { class: "wizard-practices" });
    for (const practice of PRACTICES) {
      const checked = state.practices.includes(practice.id);
      const input = el("input", { type: "checkbox", value: practice.id, checked });
      input.addEventListener("change", () => {
        const selected = new Set(state.practices);
        if (input.checked) selected.add(practice.id);
        else selected.delete(practice.id);
        state.practices = [...selected];
        if (!hasPractice(state, "film-home", "film-lab", "instant", "darkroom")) state.digitize = "none";
        else if (state.digitize === "none") state.digitize = "own";
        persist({ practices: state.practices, digitize: state.digitize, workflowChoices: [] });
        rebuild("practice");
        render();
        card.querySelector<HTMLInputElement>('.wizard-practice input[value="' + practice.id + '"]')?.focus();
      });
      choices.append(
        el("label", { class: `wizard-practice${checked ? " selected" : ""}` }, [
          input,
          el("span", { class: "wizard-practice-icon" }, [icon(practice.icon, 20)]),
          el("span", {}, [el("strong", {}, practice.title), el("small", { class: "muted" }, practice.desc)]),
        ]),
      );
    }
    const filmSelected = hasPractice(state, "film-home", "film-lab", "instant", "darkroom");
    const digitize = filmSelected
      ? el("fieldset", { class: "wizard-radio-group" }, [
          el("legend", {}, "How are film or prints digitized?"),
          ...[
            ["own", "With my scanner"],
            ["lab", "By a lab"],
            ["none", "I do not digitize them"],
          ].map(([value, label]) => {
            const input = el("input", { type: "radio", name: "digitize", value, checked: state.digitize === value });
            input.addEventListener("change", () => {
              state.digitize = value as DigitizeMethod;
              persist({ digitize: value as DigitizeMethod, workflowChoices: [] });
              rebuild("practice");
              render();
            });
            return el("label", { class: "inline-check" }, [input, ` ${label}`]);
          }),
        ])
      : null;
    card.replaceChildren(
      progress(),
      ...heading(
        "How do you work?",
        "Choose all that apply. Hypo keeps shared model facts separate from the details of your own equipment.",
      ),
      choices,
      ...(digitize ? [digitize] : []),
      footer({
        disabled: !state.practices.length,
        next: () => {
          rebuild("practice");
          go(1);
        },
      }),
    );
  }
  function renderGear(step: GearStep) {
    const callouts: HTMLElement[] = [];
    if (step.key === "lenses" || step.key === "film") {
      for (const finding of compatibilityFindings(store)) {
        const relevant = step.key === "lenses" ? finding.kind === "mount" : finding.kind === "format";
        if (finding.level === "warning" && relevant)
          callouts.push(
            el("div", { class: "wizard-callout warning" }, [icon("info", 16), el("span", {}, finding.text)]),
          );
      }
    }
    if (step.key === "chemistry") {
      const recipes = recipePanel();
      if (recipes) callouts.push(recipes);
    }
    card.replaceChildren(
      progress(),
      ...heading(step.title, step.subtitle),
      gearList(step.kinds),
      addButtons(step.kinds),
      ...callouts,
      footer(),
    );
  }
  function renderWorkflow() {
    const specs = workflowSpecs(state);
    const choices = el("div", { class: "wizard-choices" });
    for (const spec of specs) {
      const checked = state.workflowChoices.includes(spec.id);
      const input = el("input", { type: "checkbox", checked });
      input.addEventListener("change", () => {
        const selected = new Set(state.workflowChoices);
        if (input.checked) selected.add(spec.id);
        else selected.delete(spec.id);
        state.workflowChoices = [...selected];
        persist({ workflowChoices: state.workflowChoices });
        input.closest("label")?.classList.toggle("chosen", input.checked);
      });
      choices.append(
        el("label", { class: `wizard-choice${checked ? " chosen" : ""}` }, [
          input,
          el("span", {}, [el("strong", {}, spec.name), el("small", { class: "muted" }, spec.desc)]),
        ]),
      );
    }
    card.replaceChildren(
      progress(),
      ...heading(
        "Choose reusable workflows",
        "The selected gear will be saved as stage defaults. You can change every default later.",
      ),
      choices,
      footer(),
    );
  }
  function summaryGroup(title: string, kinds: string[]) {
    const items: HTMLLIElement[] = [];
    for (const kind of kinds)
      for (const item of store.instance?.[kind] || []) {
        items.push(el("li", {}, instanceLabel(kind, item.value, store)));
      }
    return items.length
      ? el("section", { class: "wizard-summary-group" }, [el("h3", {}, title), el("ul", {}, items)])
      : null;
  }
  async function createWorkflows() {
    if (busy) return;
    busy = true;
    workflowError = "";
    render();
    try {
      const specs = workflowSpecs(state).filter((x) => state.workflowChoices.includes(x.id));
      for (const spec of specs) {
        const payload = workflowPayload(spec, store, state);
        const existing = (store.workflowTemplates || []).find(
          (x) => x.value.name === payload.name && x.value.medium === payload.medium,
        );
        if (existing) payload.createdAt = existing.value.createdAt || payload.createdAt;
        await saveWorkflowTemplate(agent, did, payload, existing || null);
        await refresh();
      }
      persist({ status: "completed", stepKey: "done", completedAt: new Date().toISOString() });
      busy = false;
      rebuild("done");
      render();
    } catch (error) {
      busy = false;
      workflowError = `Could not finish setup: ${errorMessage(error)}. Your saved gear and choices are still here; try again.`;
      render();
    }
  }
  function topic(title: string, text: string) {
    return el("details", { class: "wizard-topic" }, [el("summary", {}, title), el("p", {}, text)]);
  }
  function renderPhotos() {
    const film = hasPractice(state, "film-home", "film-lab", "instant", "darkroom");
    card.replaceChildren(
      progress(),
      ...heading(
        "Find your photos",
        "Photos brings together your uploads, Grain photos and images from your other apps. Filter by source or search for a caption.",
      ),
      topic(
        "Add a photo from another app",
        "Open a photo in Sources or paste a post link. Add and edit creates a public reference on your profile. The original post stays unchanged.",
      ),
      topic(
        "Edit a gallery or link copies",
        "Open any photo to edit its caption, alt text, exposure, location and equipment. Select several photos to make a gallery, edit them together or review possible duplicates before linking copies.",
      ),
      topic(
        "Describe a scene",
        "Use the scene graph icon to identify objects and their relationships. You can annotate by hand or connect an image analysis provider in Settings. Automatic analysis sends the photo to that provider.",
      ),
      topic(
        "Track a shoot or process",
        "In Sessions, start a shoot or log past work. Record editing, development, scanning or printing and reuse a workflow from the photo editor. Capture and gear suggests links using the photo date.",
      ),
      ...(film
        ? [
            topic(
              "Follow a roll from camera to scan",
              "Load film from Library, then log development and digitization in Sessions. Link frames in the gallery editor or roll details. The meter helps you check exposure.",
            ),
          ]
        : []),
      topic(
        "Use a space",
        "Spaces keeps uploads separate from your public profile. Choose a personal space or a supported Grain group. Anyone with read access to the space can see its photos.",
      ),
      footer(),
    );
  }
  function renderPublishing() {
    const note = el("p", { role: "status", class: "muted small" });
    const choices = accounts
      ? [
          ["grain", "Grain"],
          ["bluesky", "Bluesky"],
          ["zeens", "Zeens"],
        ].map(([provider, label]) => accountChoice(accounts, did, provider, label, () => {}, true))
      : [];
    const list = el(
      "div",
      { class: "wizard-destinations" },
      choices.map((choice) => choice.node),
    );
    card.replaceChildren(
      progress(),
      ...heading(
        "Where do you post?",
        "Choose the default accounts for each service on this device. Leave a service empty to choose each time. You’ll confirm the destinations before posting.",
      ),
      ...(accounts ? [addAccountForm(accounts, () => choices.forEach((c) => c.render())), list] : []),
      topic(
        "Post to several services",
        "Open a photo and choose Share photo, or select several and choose Post selected. Choose each service and the accounts to post from. Check the caption preview for each service. Grain also needs a gallery title.",
      ),
      topic(
        "Include camera or process notes",
        "Choose a metadata format, then add a shoot, development, scan, edit or print record. Edit the Liquid template and save it for later. To share process notes alone, choose + in Photos, then Write a post without photos.",
      ),
      samplePost(),
      note,
      footer({
        nextLabel: "Continue",
        next: () => {
          try {
            choices.forEach((choice) => choice.save());
          } catch {
            note.textContent = "Couldn’t save on this device.";
            note.append(
              el("button", { type: "button", class: "ghost", onclick: () => go(1) }, "Continue without saving"),
            );
            return;
          }
          go(1);
        },
      }),
    );
  }
  function samplePost() {
    const demo = el("details", { class: "wizard-topic" }, [el("summary", {}, "Try a caption with sample data")]);
    demo.ontoggle = async () => {
      if (!demo.open || demo.childElementCount > 1) return;
      const message = el("p", { class: "muted small" }, "Loading formats…");
      demo.append(message);
      try {
        const { templates, renderPost, checkPost } = await import("../publishing.js");
        const preset = el(
          "select",
          { "aria-label": "Sample format" },
          Object.keys(templates).map((label) => el("option", { value: label }, label)),
        );
        const film = hasPractice(state, "film-home", "film-lab", "instant");
        preset.value = film ? "Film and processing" : "Digital exposure";
        const caption = el("input", { "aria-label": "Sample caption", placeholder: "Write a caption" });
        const preview = el("p", { class: "sample-caption", "aria-live": "polite" });
        const show = () => {
          const analog = preset.value === "Film and processing" || preset.value === "Process notes";
          const data = {
            camera: analog ? "Nikon F3" : "Nikon Z 6",
            lens: "50mm",
            aperture: "5.6",
            shutter: "1/125",
            iso: analog ? "400" : "200",
            film: "Tri-X 400",
            development: "D-76 · 20 °C",
            digitization: "Camera scan",
          };
          const text = renderPost(templates[preset.value as keyof typeof templates], data, caption.value);
          const result = checkPost("bluesky", text, "", 1);
          preview.textContent = text;
          message.textContent = "Bluesky · " + result.count + " " + result.problem;
        };
        preset.onchange = caption.oninput = show;
        message.before(preset, caption, preview);
        show();
      } catch {
        message.textContent = "Couldn’t load sample formats.";
      }
    };
    return demo;
  }
  function renderProfile() {
    card.replaceChildren(
      progress(),
      ...heading(
        "Your public setup",
        "Open your setup from the account menu. Your public photos and gear can be viewed by others. Hiding a section changes the layout only.",
      ),
      topic(
        "Filter photos and share the view",
        "Select a camera, lens, film or workflow. In Refine, drag across dates or exposure values, compare settings in the scatterplot or narrow the map. Galleries only keeps the filters. Copy the link to share that view.",
      ),
      topic(
        "Find photographers and scenes",
        "Search scenes by subject or relationship. Following shows recent activity. Discover lists public setups and lets you list your own.",
      ),
      topic(
        "Manage your data",
        "Use Accounts to switch libraries or sign out of a posting account. The account menu also lets you export or import a bundle, refresh records and review sync conflicts.",
      ),
      footer({ nextLabel: "Review" }),
    );
  }
  function renderReview() {
    if (hasPractice(state, "photos")) {
      card.replaceChildren(
        progress(),
        ...heading(
          "Open your photos",
          "Open a photo and choose Share photo. You can change the accounts below for any post.",
        ),
        ...(accounts
          ? ["Grain", "Bluesky", "Zeens"].map((label) => {
              const names = accountChoice(accounts, did, label.toLowerCase(), label, () => {}, true)
                .values()
                .map((a: { label: string }) => a.label);
              return el("div", { class: "wizard-post-summary" }, [
                el("strong", {}, label),
                el("span", {}, names.join(", ") || "Choose when posting"),
              ]);
            })
          : []),
        footer({ nextLabel: "Open photos", next: () => close("photos", "completed") }),
      );
      return;
    }
    const status = el(
      "p",
      {
        class: `status${workflowError ? " err" : ""}`,
        role: "status",
        "aria-live": "polite",
      },
      workflowError || (busy ? "Creating workflows…" : ""),
    );
    const selected = workflowSpecs(state).filter((x) => state.workflowChoices.includes(x.id));
    const findings = compatibilityFindings(store);
    const recipes = recipePanel();
    const sections = [
      summaryGroup("Capture", ["camera", "lens", "filter"]),
      summaryGroup("Film", ["filmStockpile", "storageLocation"]),
      summaryGroup("Processing", ["chemistry", "labAccount"]),
      summaryGroup("Scanning and printing", ["scanner", "enlarger", "enlargingLens", "lightSource", "printer"]),
    ].filter((section): section is HTMLElement => Boolean(section));
    card.replaceChildren(
      progress(),
      ...heading(
        "Review your setup",
        "Equipment is saved as you add it. Finish saves the workflows below, updating any that have the same name and medium.",
      ),
      el(
        "div",
        { class: "wizard-summary" },
        sections.length
          ? sections
          : [
              el(
                "p",
                { class: "muted small" },
                "No gear added. You can still create an empty workflow and fill it later.",
              ),
            ],
      ),
      el("section", { class: "wizard-summary-group" }, [
        el("h3", {}, "Workflows"),
        selected.length
          ? el(
              "ul",
              {},
              selected.map((x) => el("li", {}, `${x.name}: ${x.desc}`)),
            )
          : el("p", { class: "muted small" }, "No workflow selected."),
      ]),
      el(
        "div",
        { class: `wizard-callout ${findings.some((x) => x.level === "warning") ? "warning" : "ok"}` },
        findings.map((x) => el("p", {}, x.text)),
      ),
      ...(recipes ? [recipes] : []),
      status,
      footer({
        nextLabel: busy ? "Finishing…" : workflowError ? "Try again" : "Finish setup",
        disabled: busy,
        next: createWorkflows,
      }),
    );
  }
  function renderDone() {
    card.replaceChildren(
      progress(),
      ...heading("What would you like to do first?", "You can reopen Guided setup from the account menu."),
      el("div", { class: "wizard-next-actions" }, [
        el("button", { type: "button", onclick: () => close("photos", "completed") }, "Open photos"),
        ...[
          ["sessions", "Start a session"],
          ["setup", "Review library"],
          ["spaces", "Open spaces"],
          ["discover", "Discover setups"],
        ].map(([dest, label]) =>
          el("button", { class: "ghost", type: "button", onclick: () => close(dest, "completed") }, label),
        ),
      ]),
    );
  }
  const dependency = (layer: "catalog" | "instance", kind: string): OnboardingSignalDependency | null => {
    const collection = (NS[layer] as Record<string, string>)[kind];
    return collection ? { collection, layer, kind } : null;
  };
  const dependenciesFor = (step: OnboardingStep): OnboardingSignalDependency[] => {
    const pairs: Array<readonly ["catalog" | "instance", string]> = [];
    if (step.type === "gear") {
      for (const kind of step.kinds) {
        pairs.push(["instance", kind]);
        const catalogKind = INSTANCE_TYPE_MAPPING[kind]?.[0];
        if (catalogKind) pairs.push(["catalog", catalogKind]);
      }
      if (step.key === "lenses" || step.key === "film") {
        pairs.push(["instance", "camera"], ["catalog", "cameraType"]);
      }
      if (step.key === "lenses") pairs.push(["instance", "lens"], ["catalog", "lensType"]);
      if (step.key === "film") pairs.push(["instance", "filmStockpile"], ["catalog", "filmStock"]);
      if (step.key === "chemistry") {
        pairs.push(["instance", "filmStockpile"], ["catalog", "filmStock"]);
      }
    } else if (step.type === "review") {
      for (const kind of [
        "camera",
        "lens",
        "filter",
        "filmStockpile",
        "storageLocation",
        "chemistry",
        "labAccount",
        "scanner",
        "enlarger",
        "enlargingLens",
        "lightSource",
        "printer",
      ]) {
        pairs.push(["instance", kind]);
        const catalogKind = INSTANCE_TYPE_MAPPING[kind]?.[0];
        if (catalogKind) pairs.push(["catalog", catalogKind]);
      }
    }
    const unique = new Map<string, OnboardingSignalDependency>();
    for (const [layer, kind] of pairs) {
      const selected = dependency(layer, kind);
      if (selected) unique.set(selected.collection, selected);
    }
    return [...unique.values()];
  };
  const bindStoreSignals = (step: OnboardingStep) => {
    const dependencies = dependenciesFor(step);
    const nextKey = dependencies.map(({ collection }) => collection).join("|");
    if (nextKey === signalKey) return;
    disposeStoreSignals();
    signalKey = nextKey;
    if (!dependencies.length) {
      disposeStoreSignals = () => {};
      return;
    }
    let initial = true;
    disposeStoreSignals = renderOnboardingCollectionsOn(
      signals,
      dependencies.map(({ collection }) => collection),
      (snapshots) => {
        snapshots.forEach((records, index) => {
          const { layer, kind } = dependencies[index];
          (store[layer] ||= {})[kind] = [...records.values()] as unknown as StoredRecord[];
        });
        if (initial) {
          initial = false;
          return;
        }
        render();
      },
    );
  };
  function render() {
    const step = steps[Math.min(i, steps.length - 1)];
    persist({ stepKey: step.key });
    card.scrollTop = 0;
    if (step.type === "welcome") renderWelcome();
    else if (step.type === "practice") renderPractice();
    else if (step.type === "gear") renderGear(step);
    else if (step.type === "workflow") renderWorkflow();
    else if (step.type === "photos") renderPhotos();
    else if (step.type === "publishing") renderPublishing();
    else if (step.type === "profile") renderProfile();
    else if (step.type === "review") renderReview();
    else renderDone();
    if (step.type !== "welcome" && step.type !== "done") {
      const bar = card.querySelector(".wizard-progress");
      if (bar) {
        const header = el("div", { class: "wizard-nav" });
        bar.before(header);
        header.append(
          bar,
          el(
            "button",
            {
              class: "icon-btn",
              type: "button",
              disabled: busy,
              title: "Close setup",
              "aria-label": "Close setup",
              onclick: () => close("setup", "dismissed"),
            },
            [icon("x", 18)],
          ),
        );
      }
    }
    bindStoreSignals(step);
    requestAnimationFrame(() => {
      if (!overlay.isConnected || card.contains(document.activeElement)) return;
      const target = (card.querySelector("h2") || card) as HTMLElement;
      target.setAttribute("tabindex", "-1");
      target.focus();
    });
  }

  async function refreshRecipeCatalog() {
    recipeLoad = { status: "loading", error: null };
    if (["chemistry", "review"].includes(steps[i].key)) render();
    try {
      await loadDevRecipes();
      recipeLoad = devRecipesStatus() as RecipeLoadState;
    } catch (error) {
      recipeLoad = { status: "error", error };
    }
    if (overlay.isConnected && ["chemistry", "review"].includes(steps[i].key)) render();
  }

  render();
  if (recipeLoad.status !== "ready") void refreshRecipeCatalog();
  return { close };
}

// Automatic onboarding is status-aware. A durable dismissal/completion wins;
// otherwise any collection without a reusable workflow still needs guidance.
// A camera alone no longer suppresses setup: the user may still need film,
// processing, scanning, compatibility checks, and connected stage defaults.
export function needsOnboarding(store: OnboardingStore | null | undefined, did?: string | null) {
  if (!store) return false;
  const state = readOnboardingState(did);
  if (state?.status === "completed" || state?.status === "dismissed") return false;
  if (state?.status === "in-progress") return true;
  const hasWorkflow = Boolean(store.workflowTemplates?.length);
  return !hasWorkflow;
}
