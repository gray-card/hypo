import { sourceName, sourceUrl, collectionOf, grainPhoto } from "../photoCatalog.js";
// profileView.ts: read-only view of another user's public graycard setup,
// reachable at /<handle> (e.g. hypo.graycard.app/alice.bsky.social) or via handle search.
// No auth, no backend.

import { el, $, showView, getVisionConfig, loadPhase } from "./dom.js";
import { NS, catalogLabel, instanceLabel } from "../graycard.js";
import { recordStore } from "../grain.js";
import { renderOn, type RecordStore } from "@hypo/store";
import { resolveConcepts, ancestorsOf } from "../data/wikidata.js";
import { buildSceneIndex, rankScenes, buildTextIndex, makeTokenizer, tokenize } from "../sceneSearch.js";
import { loadCaptionIdf } from "../data/captionIdf.js";
import { loadPhraseModel } from "../data/tokenizerModel.js";
import { SPATIAL_SEED } from "../ontology.js";
import { STAGE_LABELS } from "../workflow.js";
import { cohort, dateHistogram, exposurePlots, type PlotOptions } from "./profilePlots.ts";
import { enumLabel } from "./labels.js";
import { loadSetup, publicBlobUrl, hasGraycard } from "../profile.js";
import { buildPhotoIndex, emptyFilterState, filterIsEmpty, photoMatches } from "../profileFilter.js";
import { loadDiscover } from "../discover.js";
import { getMySetup } from "../publish.js";
import { openPublishSetup } from "./publishUI.js";
import { mountHeatmap } from "./mapView.js";
import { icon } from "./icons.js";
import { iconButton } from "../../apps/web/src/views/icon-button.ts";
import { imageAlt } from "./lazy.js";
import { routePath } from "../router.js";
import type { PhotoFacetMetadata, PhotoFilterState, PhotoIndex, ProfileIndexInput } from "@hypo/domain";

interface ImportMetaWithEnv extends ImportMeta {
  env?: { BASE_URL?: string };
}

interface RepoView {
  pds: string;
  did: string;
  handle: string;
  displayName?: string | null;
  avatar?: string | null;
}

interface RecordValue {
  [key: string]: unknown;
  image?: unknown;
  type?: string | null;
  stock?: string | null;
  photo?: unknown;
  name?: string | null;
  summary?: string | null;
  gallery?: string | null;
  gear?: unknown[];
  label?: string | null;
  title?: string | null;
  description?: string | null;
  caption?: string;
  target?: { source?: string };
  alt?: string | null;
  steps?: Array<{ kind?: string }>;
  medium?: string | null;
  createdAt?: string | null;
}

interface RecordView {
  publicDestinations?: Array<{ publication?: string; account: string; service: string }>;
  uri: string;
  cid?: string | null;
  value: RecordValue;
}

interface StoreView {
  catalog: Record<string, RecordView[]>;
  instance: Record<string, RecordView[]>;
  byUri: Map<string, { item: RecordView; layer?: string; kind?: string }>;
}

interface SetupView {
  setupOwner?: string;
  repo: RepoView;
  store: StoreView;
  templates: RecordView[];
  shoots: RecordView[];
  galleries: RecordView[];
  photos: RecordView[];
  galleryItems: RecordView[];
  captures: RecordView[];
  photoWorkflows: RecordView[];
  scenes: RecordView[];
  sceneNodes: RecordView[];
  sceneEdges: RecordView[];
  loadScenes?: () => Promise<Pick<SetupView, "scenes" | "sceneNodes" | "sceneEdges">>;
  exif: RecordView[];
  galleryDefaults: RecordView[];
}

interface ActorView {
  did: string;
  handle: string;
  displayName?: string | null;
  avatar?: string | null;
}

interface DiscoverSetupView {
  uri: string;
  did: string;
  author?: ActorView;
  value?: {
    name?: string | null;
    summary?: string | null;
    gear?: unknown[];
    gallery?: unknown;
  };
}

interface LocationCell {
  key: string;
  lat: number;
  lon: number;
  label: string | null;
  count: number;
}

interface HeatmapMap {
  remove(): void;
  resize(): void;
}

interface HeatmapState {
  map?: HeatmapMap;
  mapUnavailable?: boolean;
  disposed?: boolean;
  node?: HTMLDivElement;
  mountHeat?: () => void;
  refineOpen?: boolean;
}

type SceneScore = Awaited<ReturnType<typeof rankScenes>>[number];
type TextIndex = ReturnType<typeof buildTextIndex>;
type Tokenizer = typeof tokenize;
type CaptionIdf = Awaited<ReturnType<typeof loadCaptionIdf>>;
type SearchPreset = "balanced" | "strict" | "broad";
type Listing = Awaited<ReturnType<typeof getMySetup>>;

const BASE = (import.meta as ImportMetaWithEnv).env?.BASE_URL || "/";
const PUBLIC = "https://public.api.bsky.app/xrpc";
let viewerDid: string | null = null;
let viewerAgent: unknown = null;
let disposeProfileSignals = () => {};
let profileRevision = 0;
export function setViewer(did: string | null, agent: unknown = null): void {
  viewerDid = did;
  viewerAgent = agent;
}

function requiredElement<T extends Element>(selector: string): T {
  const node = $(selector);
  if (!node) throw new Error(`Missing required element: ${selector}`);
  return node as T;
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

// The profile heatmap holds a WebGL context. Tear down the previous one before
// building another (or when leaving the profile) so navigating between profiles
// does not accumulate leaked contexts — scarce on mobile. openProfile registers
// its map state here; destroyProfileMap() releases it.
let liveHeatmap: HeatmapState | null = null;
export function destroyProfileMap(): void {
  profileRevision += 1;
  disposeProfileSignals();
  disposeProfileSignals = () => {};
  try {
    if (liveHeatmap) liveHeatmap.disposed = true;
    liveHeatmap?.map?.remove();
  } catch {
    /* already gone */
  }
  liveHeatmap = null;
}

interface ProfileGearSignals {
  cameras: ReturnType<RecordStore["collection"]>["value"];
  lenses: ReturnType<RecordStore["collection"]>["value"];
  filmStocks: ReturnType<RecordStore["collection"]>["value"];
}

export function renderProfileGearOn(
  signals: Pick<RecordStore, "collection">,
  render: (records: ProfileGearSignals) => void,
): () => void {
  return renderOn(
    () => ({
      cameras: signals.collection(NS.instance.camera).value,
      lenses: signals.collection(NS.instance.lens).value,
      filmStocks: signals.collection(NS.catalog.filmStock).value,
    }),
    render,
  );
}

export function navigateProfile(handle: string): void {
  handle = handle.replace(/^@/, "").trim();
  if (!handle) return;
  history.pushState({ profile: handle }, "", routePath("profile", { handle }, { base: BASE }));
  openProfile(handle);
}

export function buildHandleSearch(placeholder = "View a setup by @handle"): HTMLDivElement {
  const input = el("input", { type: "text", placeholder, autocomplete: "off", class: "search-input" });
  const menu = el("div", { class: "term-menu hidden" });
  let debounce: ReturnType<typeof setTimeout> | undefined;
  const go = (handle: string): void => {
    menu.classList.add("hidden");
    input.value = "";
    navigateProfile(handle);
  };
  input.addEventListener("input", () => {
    clearTimeout(debounce);
    const q = input.value.trim();
    if (q.length < 2) {
      menu.classList.add("hidden");
      return;
    }
    debounce = setTimeout(async () => {
      try {
        const r = await fetch(`${PUBLIC}/app.bsky.actor.searchActorsTypeahead?q=${encodeURIComponent(q)}&limit=8`);
        const payload = (await r.json()) as { actors?: ActorView[] };
        const actors = payload.actors || [];
        const rows = new Map<string, { row: HTMLDivElement; badge: HTMLSpanElement }>();
        menu.replaceChildren(
          ...actors.map((a) => {
            const badge = el("span", { class: "gc-badge hidden" }, "graycard");
            const row = el(
              "div",
              {
                class: "term-opt",
                onmousedown: (event: MouseEvent) => {
                  event.preventDefault();
                  go(a.handle);
                },
              },
              [
                el("span", {}, `@${a.handle}`),
                el("span", { class: "row", style: "gap:6px" }, [
                  a.displayName ? el("span", { class: "term-sub muted small" }, a.displayName) : null,
                  badge,
                ]),
              ],
            );
            rows.set(a.handle, { row, badge });
            return row;
          }),
        );
        menu.classList.toggle("hidden", !actors.length);
        // badge + float graycard users to the top (one describeRepo per candidate, cached)
        actors.forEach((a) =>
          hasGraycard(a.did).then((yes: boolean) => {
            const rec = rows.get(a.handle);
            if (yes && rec) {
              rec.badge.classList.remove("hidden");
              rec.row.classList.add("gc-user");
              menu.prepend(rec.row);
            }
          }),
        );
      } catch {
        /* offline */
      }
    }, 220);
  });
  let idx = -1;
  const opts = (): Element[] => [...menu.querySelectorAll(".term-opt")];
  const hi = (list: Element[]): void =>
    list.forEach((option, index) => option.classList.toggle("active", index === idx));
  input.addEventListener("keydown", (e) => {
    const list = opts();
    if (e.key === "ArrowDown" && list.length) {
      e.preventDefault();
      idx = (idx + 1) % list.length;
      hi(list);
    } else if (e.key === "ArrowUp" && list.length) {
      e.preventDefault();
      idx = (idx - 1 + list.length) % list.length;
      hi(list);
    } else if (e.key === "Enter") {
      e.preventDefault();
      if (idx >= 0 && list[idx]) list[idx].dispatchEvent(new MouseEvent("mousedown"));
      else if (input.value.trim()) go(input.value.trim());
    }
  });
  input.addEventListener("input", () => {
    idx = -1;
  });
  input.addEventListener("blur", () => setTimeout(() => menu.classList.add("hidden"), 150));
  return el("div", { class: "term-input" }, [input, menu]);
}

export function openProfileSearch() {
  destroyProfileMap();
  showView("profile-view");
  requiredElement<HTMLElement>("#profile-search").replaceChildren(buildHandleSearch());
  const body = requiredElement<HTMLElement>("#profile-body");
  body.replaceChildren(); // the header's "@handle" search is the browse CTA
  // Discover has one job: list explicitly published setups across the network.
  // Follow-graph activity lives on the peer Following page.
  discoverSetups(body);
}

// Cross-network Discover: every published app.graycard.setup on the network,
// enumerated via Constellation (a shared backlink index) and hydrated from each
// author's PDS. No login required — published setups are public. Filtering is
// client-side over the hydrated cards, since Constellation indexes links, not
// record fields.
async function discoverSetups(body: HTMLElement): Promise<void> {
  const section = el("div", { class: "card" });
  const intro = el(
    "p",
    { class: "muted small discover-setups-head", style: "margin:0" },
    "Public setups shared by photographers across the atmosphere. Your own listing stays on your public profile.",
  );
  const refreshBtn = el(
    "button",
    { class: "icon-btn", type: "button", title: "Reload the setup index", "aria-label": "Refresh" },
    [icon("refresh")],
  );
  const filterInput = el("input", {
    type: "search",
    class: "search-input discover-filter",
    placeholder: "Filter by name, photographer, or words in the summary",
    "aria-label": "Filter setups",
  });
  const grid = el("div", { class: "setup-grid" });
  const status = el("p", { class: "muted small" }, "Loading setups…");
  const moreWrap = el("div", { class: "setup-more" });
  section.append(
    el("div", { class: "row between", style: "margin-bottom:4px" }, [intro, refreshBtn]),
    filterInput,
    status,
    grid,
    moreWrap,
  );
  body.append(section);

  const all: DiscoverSetupView[] = [];
  const seen = new Set<string>();
  let cursor: string | undefined,
    hasMore = true,
    loading = false;

  const matches = (setup: DiscoverSetupView): boolean => {
    const q = filterInput.value.trim().toLowerCase();
    if (!q) return true;
    const hay = [setup.value?.name, setup.value?.summary, setup.author?.handle, setup.author?.displayName]
      .filter(Boolean)
      .join(" ")
      .toLowerCase();
    return hay.includes(q);
  };

  const setupCard = (setup: DiscoverSetupView): HTMLAnchorElement => {
    const actor = setup.author || { did: setup.did, handle: setup.did };
    const meta: HTMLElement[] = [];
    const gearN = Array.isArray(setup.value?.gear) ? setup.value.gear.length : 0;
    if (gearN) meta.push(el("span", { class: "setup-tag" }, `${gearN} gear`));
    if (setup.value?.gallery) meta.push(el("span", { class: "setup-tag" }, "gallery"));
    return el(
      "a",
      {
        class: "setup-card",
        href: `${BASE}profile/${actor.handle}`,
        onclick: (event: MouseEvent) => {
          event.preventDefault();
          navigateProfile(actor.handle);
        },
      },
      [
        actor.avatar
          ? el("img", { class: "setup-av", src: actor.avatar, alt: "", loading: "lazy" })
          : el("div", { class: "setup-av" }),
        el("div", { class: "setup-body" }, [
          el("div", { class: "setup-name" }, setup.value?.name || "Setup"),
          el(
            "div",
            { class: "setup-handle mono muted" },
            `@${actor.handle}${actor.displayName ? ` · ${actor.displayName}` : ""}`,
          ),
          setup.value?.summary ? el("div", { class: "setup-summary" }, setup.value.summary) : null,
          meta.length ? el("div", { class: "setup-meta" }, meta) : null,
        ]),
      ],
    );
  };

  const render = () => {
    const shown = all.filter(matches);
    grid.replaceChildren(...shown.map(setupCard));
    if (!all.length)
      status.textContent = loading
        ? "Loading setups…"
        : viewerDid
          ? "No other published setups yet."
          : "No published setups yet.";
    else if (!shown.length) status.textContent = "No setups match your filter.";
    else status.textContent = "";
  };

  const loadMore = async () => {
    if (loading || !hasMore) return;
    loading = true;
    moreWrap.replaceChildren();
    if (all.length) status.textContent = "Loading more…";
    try {
      const res = (await loadDiscover(cursor)) as {
        cursor?: string;
        hasMore: boolean;
        setups: DiscoverSetupView[];
      };
      cursor = res.cursor;
      hasMore = res.hasMore;
      for (const s of res.setups)
        if (s.did !== viewerDid && !seen.has(s.uri)) {
          seen.add(s.uri);
          all.push(s);
        }
    } catch (error) {
      loading = false;
      status.textContent = `Couldn't reach the setup index: ${errorMessage(error)}`;
      return;
    }
    loading = false;
    render();
    if (hasMore) {
      const btn = el("button", { class: "ghost", type: "button" }, "Load more setups");
      btn.addEventListener("click", loadMore);
      moreWrap.replaceChildren(btn);
    }
  };

  filterInput.addEventListener("input", render);
  refreshBtn.onclick = () => {
    if (loading) return;
    all.length = 0;
    seen.clear();
    cursor = undefined;
    hasMore = true;
    grid.replaceChildren();
    moreWrap.replaceChildren();
    loadMore();
  };

  loadMore();
}

// -- public profile: gear-first, filterable galleries -------------------------

const grainRkey = (uri: string | null | undefined): string | undefined => (uri || "").split("/").pop();
const grainGalleryUrl = (repo: RepoView, galleryUri: string): string =>
  `https://grain.social/profile/${repo.did}/gallery/${grainRkey(galleryUri)}`;

// Keep the initial publish action explicit. Only the owner can edit a listing.
function ownListingButton(repo: RepoView): HTMLButtonElement | null {
  if (!viewerDid || !viewerAgent || repo.did !== viewerDid) return null;
  const did = viewerDid;
  const agent = viewerAgent;
  const btn = el("button", { type: "button" });
  const paint = (setup: Listing | null | undefined): void => {
    const publish = setup === null;
    const label = publish ? "Publish to Discover" : "Edit profile";
    btn.className = publish ? "linkbtn" : "icon-btn";
    btn.title = label;
    btn.setAttribute("aria-label", label);
    btn.replaceChildren(publish ? label : icon("edit", 16));
  };
  paint(undefined);
  let known: Listing | null | undefined; // the loaded setup, so the modal need not refetch
  getMySetup(agent, did)
    .then((s) => {
      known = s;
      paint(s);
    })
    .catch(() => {});
  btn.addEventListener("click", () => {
    const openSetup = openPublishSetup as (
      agent: unknown,
      did: string,
      options: {
        handle?: string | null;
        existing?: Listing | null;
        onChange?: (setup: Listing | null) => void;
      },
    ) => unknown;
    openSetup(agent, did, {
      handle: repo.handle,
      existing: known,
      onChange: (s) => {
        known = s;
        paint(s);
        void openProfile(repo.handle || did);
      },
    });
  });
  return btn;
}

function headerBar(repo: RepoView, store: StoreView, share: HTMLButtonElement, hasGrain: boolean): HTMLDivElement {
  const nCam = (store.instance.camera || []).length,
    nLens = (store.instance.lens || []).length;
  const bits = [`${nCam} camera${nCam !== 1 ? "s" : ""}`, `${nLens} lens${nLens !== 1 ? "es" : ""}`];
  return el("div", { class: "profile-header" }, [
    repo.avatar ? el("img", { class: "profile-avatar", src: repo.avatar, alt: "" }) : null,
    el("div", {}, [
      el("h2", { class: "profile-name" }, repo.displayName || "@" + repo.handle),
      repo.displayName ? el("div", { class: "mono muted small" }, "@" + repo.handle) : null,
    ]),
    el("div", { class: "muted small profile-summary" }, bits.join(" · ")),
    el("div", { class: "row profile-links" }, [
      ownListingButton(repo),
      hasGrain
        ? el(
            "a",
            {
              class: "profile-external",
              href: `https://grain.social/profile/${repo.handle}`,
              target: "_blank",
              rel: "noopener",
            },
            "Grain ↗",
          )
        : null,
      el(
        "a",
        {
          class: "profile-external",
          href: `https://bsky.app/profile/${repo.handle}`,
          target: "_blank",
          rel: "noopener",
        },
        "Bluesky ↗",
      ),
      share,
    ]),
  ]);
}

const toggleSet = (set: Set<string>, uri: string): void => {
  if (set.has(uri)) set.delete(uri);
  else set.add(uri);
};

// a card that collapses to just its title. Native <details>, so no JS to toggle;
// callers append content after the summary and read/set `.open`.
function collapsibleCard(title: string, open = false): HTMLDetailsElement {
  const card = el("details", { class: "card collapse-card" }, [
    el("summary", { class: "collapse-summary" }, [
      el("h3", { style: "margin:0" }, title),
      el("span", { class: "reveal-caret", "aria-hidden": "true" }, "⌄"),
    ]),
  ]);
  if (open) card.open = true;
  return card;
}

// Semantic search over this profile's scene graphs. Collapsed by default. A query
// matches a photo's objects / relations / spatial relations, expanded through
// Wikidata's class hierarchy ("animal" finds a dog). Returns null when there is
// nothing indexable to search.
// An info-only modal explaining what the search understands, with examples.
function openSearchHelp() {
  const overlay = el("div", { class: "modal-overlay" });
  const modal = el("div", {
    class: "card modal",
    role: "dialog",
    "aria-modal": "true",
    "aria-label": "How search works",
  });
  const close = () => {
    document.removeEventListener("keydown", onKey);
    overlay.remove();
  };
  function onKey(event: KeyboardEvent): void {
    if (event.key === "Escape") {
      event.preventDefault();
      close();
    }
  }
  const ex = (query: string, description: string): HTMLDivElement =>
    el("div", { class: "search-help-row" }, [
      el("code", { class: "search-help-q" }, query),
      el("span", { class: "muted small" }, description),
    ]);
  modal.append(
    el("h2", {}, "How search works"),
    el(
      "p",
      { class: "muted small" },
      "Search finds photos by what is actually in them: the objects and how they relate. Type naturally.",
    ),
    el("div", { class: "search-help" }, [
      ex("dog", "photos that contain a dog"),
      ex("fire hydrant", "multi-word things stay together"),
      ex("animal", "broader words match specifics too: also finds a dog or a bird, via Wikidata"),
      ex("dog, tree", "several things at once (both present)"),
      ex("car or bicycle", "either one"),
      ex("person riding bicycle", "a relation between two things"),
      ex("car left of tree", "spatial relations (and “tree right of car” finds the same photo)"),
      ex("no cars", "exclude something (also written “-cars”)"),
      ex("two dogs", "at least this many"),
    ]),
    el(
      "p",
      { class: "muted small" },
      "It searches the photographer's tags plus each photo's title, description, and alt text. Connecting an image-analysis provider in Settings improves parsing of longer phrases.",
    ),
    el("div", { class: "row modal-actions" }, [el("button", { class: "ghost", onclick: close }, "Got it")]),
  );
  overlay.append(modal);
  overlay.addEventListener("click", (e) => {
    if (e.target === overlay) close();
  });
  document.addEventListener("keydown", onKey);
  document.body.append(overlay);
}

function sceneSearchCard(
  repo: RepoView,
  data: SetupView,
  photoByUri: Map<string, RecordView>,
  galleryOfPhoto: Map<string, string>,
  matches: (uri: string) => boolean,
  filter: (uris: Set<string> | null) => void,
) {
  const buildIndex = buildSceneIndex as (input: {
    scenes: RecordView[];
    sceneNodes: RecordView[];
    sceneEdges: RecordView[];
  }) => ReturnType<typeof buildSceneIndex>;
  if (!data.photos.length) return null;

  // BM25 corpus + rerank descriptors: a photo's alt text + its gallery's
  // title/description, plus scene-node labels for the LLM reranker.
  const galleryVal = new Map((data.galleries || []).map((g) => [g.uri, g.value]));
  const nodeLabels = new Map<string, string>();
  const textOf = (uri: string): string => {
    const p = photoByUri.get(uri);
    const galleryUri = galleryOfPhoto.get(uri);
    const gv = galleryUri ? galleryVal.get(galleryUri) : undefined;
    return [p?.value?.alt, p?.value?.caption, gv?.title, gv?.description].filter(Boolean).join(" ");
  };
  const descriptorOf = (uri: string): string => [textOf(uri), nodeLabels.get(uri)].filter(Boolean).join(" ");
  let textIndex: TextIndex | undefined; // built on first query with the phrase tokenizer, so doc tokens match the df keys
  let tokenizer: Tokenizer | undefined; // phrase-aware tokenizer (base tokenizer if the phrase asset is unavailable)

  let captionIdf: CaptionIdf | null | undefined; // lazily loaded corpus IDF (null when unavailable -> per-profile)
  const PRESETS = ["balanced", "strict", "broad"] as const;
  const PRESET_KEY = "hypo:searchPreset";
  let preset: SearchPreset = "balanced";
  try {
    const v = localStorage.getItem(PRESET_KEY);
    if (v && PRESETS.includes(v as SearchPreset)) preset = v as SearchPreset;
  } catch {
    /* private mode / blocked storage */
  }

  const card = collapsibleCard("Search");
  const input = el("input", {
    type: "search",
    class: "search-input",
    "aria-label": "Search this photographer's photos",
    enterkeyhint: "search",
    placeholder: "Search captions, galleries and scenes",
  });
  const presetSel = el(
    "select",
    { class: "search-preset", "aria-label": "Result strictness", title: "How strictly to cut off weaker matches" },
    PRESETS.map((p) => el("option", { value: p }, p[0].toUpperCase() + p.slice(1))),
  );
  presetSel.value = preset;
  presetSel.addEventListener("change", () => {
    preset = presetSel.value as SearchPreset;
    try {
      localStorage.setItem(PRESET_KEY, preset);
    } catch {
      /* private mode */
    }
    run();
  });
  const hintRow = el("div", { class: "row between search-hint-row" }, [
    el("div", { class: "row", style: "gap:8px" }, [
      presetSel,
      el(
        "button",
        { class: "ghost small-btn", type: "button", "aria-label": "How search works", onclick: openSearchHelp },
        [icon("info", 14), el("span", {}, "How it works")],
      ),
    ]),
  ]);
  const results = el("div", { class: "search-results", "aria-live": "polite" });
  card.append(hintRow, input, results);

  const cell = (uri: string, index: number): HTMLAnchorElement => {
    const p = photoByUri.get(uri);
    const url = p && publicBlobUrl(repo.pds, repo.did, p.value.photo);
    const photoName = imageAlt(p?.value?.alt, `Photo ${index + 1}`);
    const c = el("div", { class: "search-cell", "aria-hidden": "true" });
    if (url) c.style.backgroundImage = `url("${url}")`;
    return el(
      "a",
      {
        class: "search-hit",
        href: url || "#",
        onclick: (event: Event) => {
          event.preventDefault();
          viewImages(repo, photoByUri, [uri], photoName);
        },
        title: photoName,
        "aria-label": `View ${photoName}`,
      },
      c,
    );
  };
  const gridOf = (rows: SceneScore[]): HTMLDivElement =>
    el(
      "div",
      { class: "search-grid" },
      rows.slice(0, 60).map((r, index) => cell(r.uri, index)),
    );

  const prepareScenes = async () => {
    const index = buildIndex(data.loadScenes ? await data.loadScenes() : data);
    for (const rec of index.photos.values())
      nodeLabels.set(
        rec.photo,
        rec.nodes
          .map((node: { label?: string }) => node.label)
          .filter(Boolean)
          .join(" "),
      );
    const relationHint = [
      ...new Set<string>([...index.relationForms, ...SPATIAL_SEED.map((seed) => seed.label)]),
    ].filter(Boolean);
    return { index, relationHint };
  };
  let pending: ReturnType<typeof prepareScenes> | undefined;
  card.addEventListener("toggle", () => {
    if (card.open) pending ??= prepareScenes();
  });
  const cache = new Map<string, SceneScore[]>(); // `${preset}::${q}` -> scored rankScenes results

  let token = 0;
  let refresh = () => {};
  async function run() {
    const q = input.value.trim();
    const mine = ++token;
    if (!q) {
      refresh = () => {};
      filter(null);
      results.replaceChildren();
      return;
    }
    const setStatus = (message: string): void => {
      if (mine === token) results.replaceChildren(el("p", { class: "muted small" }, message));
    };
    refresh = () => {};
    setStatus("Searching…");
    const { index, relationHint } = await (pending ??= prepareScenes());
    if (mine !== token || !card.isConnected) return;
    if (captionIdf === undefined || tokenizer === undefined) {
      setStatus("Preparing search index…");
      if (captionIdf === undefined) {
        try {
          captionIdf = await loadCaptionIdf();
        } catch {
          captionIdf = null;
        }
        if (mine !== token) return;
      }
      if (tokenizer === undefined) {
        let phrases = null;
        try {
          phrases = await loadPhraseModel();
        } catch {
          phrases = null;
        }
        if (mine !== token) return;
        tokenizer = phrases ? makeTokenizer({ phrases }) : tokenize; // same code path built the df table
        const searchDocs = data.photos.map((p) => ({ uri: p.uri, text: descriptorOf(p.uri) }));
        textIndex = buildTextIndex(searchDocs, tokenizer);
        // The corpus df table was tokenized WITH phrases; if the phrase asset is
        // missing we index/query with the base tokenizer, so the phrase-built IDF
        // no longer aligns (phrase-component unigrams are deflated). Drop it and
        // let bm25Search use the per-profile IDF, which matches the base index.
        if (!phrases) captionIdf = null;
      }
    }
    const render = (scored: SceneScore[], busyMsg: string | null = null): void => {
      const hits = scored.filter((r) => r.band === "match" || r.band === "near");
      refresh = () => {
        const match = hits.filter((r) => r.band === "match" && matches(r.uri));
        const near = hits.filter((r) => r.band === "near" && matches(r.uri));
        if (!match.length && !near.length) {
          results.replaceChildren(
            ...(busyMsg ? [el("p", { class: "muted small" }, busyMsg)] : []),
            el("p", { class: "muted small" }, "No photos match. Try a broader word, or a different relation."),
          );
          return;
        }
        const children: HTMLElement[] = [];
        if (busyMsg) children.push(el("p", { class: "muted small search-busy" }, busyMsg));
        if (match.length)
          children.push(
            el("div", { class: "muted small search-count" }, `${match.length} photo${match.length === 1 ? "" : "s"}`),
            gridOf(match),
          );
        else children.push(el("p", { class: "muted small" }, "No strong matches, but some are close:"));
        if (near.length) {
          const box = el("details", { class: "collapse-card search-near" }, [
            el("summary", { class: "collapse-summary" }, [
              el("h3", { style: "margin:0; font-size:14px" }, `Closest matches · ${near.length}`),
              el("span", { class: "reveal-caret", "aria-hidden": "true" }, "⌄"),
            ]),
            gridOf(near),
          ]);
          children.push(box);
        }
        results.replaceChildren(...children);
      };
      filter(new Set(hits.map((r) => r.uri)));
    };

    const key = `${preset}::${q}`;
    if (cache.has(key)) {
      render(cache.get(key) || []);
      return;
    }

    const cfg = getVisionConfig();
    const vision = cfg?.apiKey ? await import("../vision.js") : null;
    if (mine !== token) return;
    const providerName = vision ? vision.getProvider(cfg).label : null;
    // LLM parse only for multi-word, non-mixed-boolean queries (the flat LLM
    // schema can't express OR-of-AND grouping the heuristic handles).
    const llmParse =
      cfg?.apiKey && q.split(/\s+/).length > 1 && !/\bor\b/.test(q)
        ? (query: string) => {
            const parse = vision!.parseSearchQuery as (
              text: string,
              config: unknown,
              options: { relations: string[] },
            ) => Promise<unknown>;
            return parse(query, cfg, { relations: relationHint });
          }
        : null;
    // The LLM reranker is the slow signal, so rankScenes paints the fast
    // Wikidata+BM25 result first (onPartial) and this only reorders it.
    const llmRerank = cfg?.apiKey
      ? (query: string, uris: string[]) =>
          vision!.rerankSearch(
            query,
            cfg,
            uris.map((u) => ({ uri: u, text: descriptorOf(u) })),
          )
      : null;
    const onStage = (stage: string): void => {
      if (mine !== token) return;
      if (stage === "parse" && providerName) setStatus(`Understanding query with ${providerName}…`);
      else if (stage === "match") setStatus("Matching scene graphs and captions…");
    };
    const onPartial = (partial: SceneScore[]): void => {
      if (mine === token) render(partial, providerName ? `Reranking with ${providerName}…` : null);
    };
    let scored: SceneScore[];
    try {
      scored = await rankScenes(index, q, {
        resolveTerm: resolveConcepts,
        ancestorsOf,
        llmParse,
        llmRerank,
        textIndex,
        tokenizer,
        captionIdf,
        preset,
        onPartial,
        onStage,
      });
    } catch {
      if (mine === token) {
        refresh = () => {};
        filter(null);
        setStatus("Search failed. Press Enter to retry.");
      }
      return;
    }
    if (mine !== token) return; // a newer query superseded this one
    cache.set(key, scored);
    render(scored);
  }

  let debounce: ReturnType<typeof setTimeout> | undefined;
  input.addEventListener("input", () => {
    clearTimeout(debounce);
    token++;
    if (!input.value.trim()) void run();
    else debounce = setTimeout(run, 320);
  });
  input.addEventListener("keydown", (e) => {
    if (e.key === "Enter") {
      e.preventDefault();
      clearTimeout(debounce);
      run();
    }
  });
  return {
    card,
    refresh: () => refresh(),
    clear: () => {
      token++;
      clearTimeout(debounce);
      input.value = "";
      refresh = () => {};
      results.replaceChildren();
    },
  };
}

export async function openProfile(handle: string): Promise<void> {
  destroyProfileMap();
  const revision = profileRevision;
  handle = handle.replace(/^@/, "");
  showView("profile-view");
  const handleSearch = buildHandleSearch();
  requiredElement<HTMLElement>("#profile-search").replaceChildren(handleSearch);
  const body = requiredElement<HTMLElement>("#profile-body");
  const phase = loadPhase("Loading @" + handle + "’s photos and gear…", 120);
  body.replaceChildren(phase.node);
  body.setAttribute("aria-busy", "true");
  try {
    const data = (await loadSetup(handle, { forProfile: true })) as unknown as SetupView;
    if (revision !== profileRevision) return;
    const { repo, store, templates, galleries, photos } = data;
    const index = buildPhotoIndex(data as unknown as ProfileIndexInput);
    const photoByUri = new Map<string, RecordView>(photos.map((photo) => [photo.uri, photo]));
    for (const uri of index.meta.keys()) if (!photoByUri.has(uri)) index.meta.delete(uri);
    const state = emptyFilterState();
    body.replaceChildren();

    const headerMount = el("div", { "data-profile-section": "header" });
    body.append(headerMount);

    const gearMount = el("div"),
      filtersMount = el("div"),
      workflows = el("div"),
      galleriesMount = el("div");
    const galleryOfPhoto = new Map<string, string>();
    for (const [gallery, uris] of index.galleryPhotos)
      for (const uri of uris) if (!galleryOfPhoto.has(uri)) galleryOfPhoto.set(uri, gallery);

    const locMapState: HeatmapState = {};
    liveHeatmap = locMapState;
    const plot: PlotOptions = { mode: "Histograms", x: "aperture", y: "shutter", size: false };
    let hits: Set<string> | null = null;
    let filtered = index;
    const search = sceneSearchCard(
      repo,
      data,
      photoByUri,
      galleryOfPhoto,
      (uri) => photoMatches(index.meta.get(uri), state),
      (uris) => {
        if (revision !== profileRevision) return;
        hits = uris;
        filtered = uris ? { ...index, meta: new Map([...index.meta].filter(([uri]) => uris.has(uri))) } : index;
        rerender();
      },
    );
    const panels = new Map<string, HTMLElement>([
      ["Gear", gearMount],
      ["Refine", filtersMount],
    ]);
    if (templates.length) panels.set("Workflows", workflows);
    if (search) panels.set("Search", search.card);
    const storageKey = "hypo:profile-view:" + repo.did;
    const params = new URLSearchParams(location.search);
    let hidden = new Set<string>();
    try {
      hidden = new Set(
        (params.get("hide") ?? localStorage.getItem(storageKey) ?? "").split(",").filter((key) => panels.has(key)),
      );
    } catch {
      /* unavailable storage */
    }
    let only = params.get("view") === "galleries";
    const sectionIcons: Record<string, string> = {
      Gear: "camera",
      Refine: "sliders",
      Workflows: "workflow",
      Search: "search",
    };
    const choices = el("div", { class: "profile-choices", role: "group", "aria-label": "Visible sections" });
    const toggle = el("button", { type: "button", class: "icon-btn" });
    const reset = el(
      "button",
      {
        type: "button",
        class: "ghost small-btn",
        onclick: () => {
          Object.assign(state, emptyFilterState());
          hits = null;
          filtered = index;
          search?.clear();
          rerender();
        },
      },
      "Clear filters",
    );
    const count = el("span", { role: "status", class: "muted small" });
    const display = () => {
      for (const [name, panel] of panels) panel.hidden = only || hidden.has(name);
      choices.hidden = only;
      toggle.title = only ? "Show setup" : "Galleries only";
      toggle.setAttribute("aria-label", toggle.title);
      toggle.replaceChildren(icon(only ? "layers" : "grid"));
      if (!filtersMount.hidden && locMapState.refineOpen) requestAnimationFrame(() => locMapState.mountHeat?.());
    };
    toggle.onclick = () => {
      only = !only;
      display();
      rerender();
    };
    for (const name of panels.keys()) {
      const choice = el("button", {
        type: "button",
        class: "icon-btn",
        "aria-label": name,
        onclick: () => {
          toggleSet(hidden, name);
          syncChoice();
          display();
          try {
            localStorage.setItem(storageKey, [...hidden].join(","));
          } catch {
            /* private browsing */
          }
        },
      });
      const syncChoice = () => {
        const visible = !hidden.has(name);
        choice.setAttribute("aria-pressed", String(visible));
        choice.title = (visible ? "Hide " : "Show ") + name;
        choice.replaceChildren(icon(sectionIcons[name], 20));
      };
      syncChoice();
      choices.append(choice);
    }
    const share = iconButton(icon("link"), "Copy layout link", async () => {
      const url = new URL(BASE, location.origin);
      url.searchParams.set("profile", repo.handle);
      url.searchParams.set("hide", [...hidden].join(","));
      if (only) url.searchParams.set("view", "galleries");
      else url.searchParams.delete("view");
      try {
        await navigator.clipboard.writeText(url.href);
        share.replaceChildren(icon("check"));
        share.title = "Link copied";
        setTimeout(() => {
          share.replaceChildren(icon("link"));
          share.title = "Copy layout link";
        }, 1800);
      } catch {
        window.prompt("Copy layout link", url.href);
      }
    });
    body.append(
      el("div", { class: "profile-tools" }, [
        el("div", { class: "profile-visibility" }, [toggle, choices]),
        count,
        reset,
        handleSearch,
      ]),
      ...panels.values(),
      galleriesMount,
    );
    display();
    const gearView = { expanded: new Set<string>(), active: "" };
    const renderGear = () => gearMount.replaceChildren(gearFilterCard(store, filtered, state, rerender, gearView));
    function rerender() {
      const active = document.activeElement;
      const focusKey = active?.getAttribute("data-focus") || active?.getAttribute("aria-label");
      const expanded = workflows.querySelector("details")?.open;
      locMapState.refineOpen = filtersMount.querySelector("details")?.open;
      const scroll = [...body.querySelectorAll(".profile-bars")].map((node) => node.scrollLeft);
      renderGear();
      filtersMount.replaceChildren(advancedFiltersCard(filtered, state, rerender, locMapState, plot));
      body.querySelectorAll(".profile-bars").forEach((node, i) => (node.scrollLeft = scroll[i] || 0));
      if (templates.length) {
        const list = collapsibleCard("Workflows", expanded);
        const choices = el("div", { class: "profile-workflows" });
        list.append(choices);
        const totals = new Map<string, number>();
        for (const m of cohort(filtered, state, { workflow: new Set() }))
          for (const uri of m.workflows) totals.set(uri, (totals.get(uri) || 0) + 1);
        for (const t of templates) {
          const steps = (t.value.steps || [])
            .map((step) => STAGE_LABELS[step.kind || "other"] || step.kind)
            .join(" → ");
          const name = t.value.name || "Untitled workflow";
          choices.append(
            optionRow(
              t.uri,
              name,
              totals.get(t.uri) || 0,
              state.workflow,
              () => {
                toggleSet(state.workflow, t.uri);
                rerender();
              },
              steps || enumLabel(t.value.medium || ""),
            ),
          );
        }
        workflows.replaceChildren(list);
      }
      search?.refresh();
      const filtering = !filterIsEmpty(state) || hits !== null;
      reset.hidden = !filtering;
      const n = cohort(filtered, state).length;
      count.textContent = filtering ? n + (n === 1 ? " matching photo" : " matching photos") : "";
      if (galleries.length)
        galleriesMount.replaceChildren(galleriesCard(repo, galleries, index, state, photoByUri, hits, only));
      if (focusKey && !active?.isConnected) {
        const target = [...body.querySelectorAll<HTMLElement>("[data-focus],[aria-label]")].find(
          (node) => (node.dataset.focus || node.getAttribute("aria-label")) === focusKey,
        );
        target?.focus({ preventScroll: true });
      }
    }
    rerender();
    if (data.setupOwner) {
      // Keep the delegated public view out of the profile account's writable cache.
      headerMount.replaceChildren(
        headerBar(
          repo,
          store,
          share,
          photos.some((p) => collectionOf(p.uri) === grainPhoto),
        ),
      );
      return;
    }
    const signals = recordStore(repo.did);
    signals.replaceRemote(NS.instance.camera, store.instance.camera || []);
    signals.replaceRemote(NS.instance.lens, store.instance.lens || []);
    signals.replaceRemote(NS.catalog.filmStock, store.catalog.filmStock || []);
    disposeProfileSignals = renderProfileGearOn(signals, ({ cameras, lenses, filmStocks }) => {
      const replaceKind = (
        layer: "instance" | "catalog",
        kind: string,
        records: ReturnType<RecordStore["collection"]>["value"],
      ) => {
        for (const [uri, entry] of store.byUri) {
          if (entry.layer === layer && entry.kind === kind) store.byUri.delete(uri);
        }
        const values = [...records.values()] as unknown as RecordView[];
        store[layer][kind] = values;
        for (const item of values) store.byUri.set(item.uri, { layer, kind, item });
      };
      replaceKind("instance", "camera", cameras);
      replaceKind("instance", "lens", lenses);
      replaceKind("catalog", "filmStock", filmStocks);
      headerMount.replaceChildren(
        headerBar(
          repo,
          store,
          share,
          photos.some((p) => collectionOf(p.uri) === grainPhoto),
        ),
      );
      renderGear();
    });

    if (!store.instance.camera?.length && !templates.length && !galleries.length)
      body.append(el("p", { class: "muted" }, "No public graycard records yet."));
  } catch (error) {
    if (revision === profileRevision)
      body.replaceChildren(
        el("p", { class: "error", role: "alert" }, "Couldn’t load @" + handle + ". " + errorMessage(error)),
        el("button", { type: "button", class: "ghost small-btn", onclick: () => openProfile(handle) }, "Try again"),
      );
  } finally {
    phase.clear();
    if (revision === profileRevision) body.removeAttribute("aria-busy");
  }
}

function optionRow(
  uri: string,
  label: string,
  count: number,
  selected: Set<string>,
  click: () => void,
  info?: string,
  mixed = false,
) {
  const pressed = selected.has(uri);
  const photos = count === 1 ? "1 photo" : count + " photos";
  return el(
    "button",
    {
      type: "button",
      class: "profile-option",
      "data-focus": uri,
      "aria-pressed": mixed ? "mixed" : String(pressed),
      onclick: click,
    },
    [
      el("span", { class: "option-label" }, [label, info ? el("small", { class: "muted" }, info) : null]),
      mixed ? icon("minus", 14) : pressed ? icon("check", 14) : null,
      el("span", { class: "option-total muted small", title: photos, "aria-label": photos }, String(count)),
    ],
  );
}

function gearFilterCard(
  store: StoreView,
  index: PhotoIndex,
  state: PhotoFilterState,
  rerender: () => void,
  view: { expanded: Set<string>; active: string },
) {
  const { expanded } = view;
  const card = el("div", { class: "profile-gear" });
  const group = (title: string) => {
    const rows = el("div");
    card.append(el("section", { "aria-label": title }, [el("h4", {}, title), rows]));
    return rows;
  };
  const totals = (rows: PhotoFacetMetadata[], key: keyof PhotoFacetMetadata) => {
    const counts = new Map<string, number>();
    for (const row of rows) {
      const set = row[key];
      if (set instanceof Set) for (const uri of set) counts.set(uri, (counts.get(uri) || 0) + 1);
    }
    return (uri: string) => counts.get(uri) || 0;
  };
  type Ranked = { count: number; label: string };
  const byUsage = (a: Ranked, b: Ranked) => b.count - a.count || a.label.localeCompare(b.label);
  for (const [kind, type, title, instances, types] of [
    ["camera", "cameraType", "Cameras", "cameras", "cameraTypes"],
    ["lens", "lensType", "Lenses", "lenses", "lensTypes"],
    ["filter", "filterType", "Filters", "filters", "filterTypes"],
  ] as const) {
    const copies = store.instance[kind] || [];
    const models = new Map((store.catalog[type] || []).map((item) => [item.uri, item]));
    const byModel = new Map<string, RecordView[]>();
    for (const copy of copies) {
      const key = copy.value.type || copy.uri;
      const group = byModel.get(key) || [];
      group.push(copy);
      byModel.set(key, group);
    }
    for (const m of index.meta.values())
      for (const key of m[types]) if (models.has(key) && !byModel.has(key)) byModel.set(key, []);
    if (!byModel.size) continue;
    const rows = group(title);
    const others = cohort(index, state, { [kind]: new Set<string>(), [type]: new Set<string>() });
    const count = totals(others, instances),
      modelCount = totals(others, types);
    // Use the displayed counts. Model totals include photos attributed to a
    // model without a known body and count a photo only once across copies.
    const groups = [...byModel].map(([uri, items]) => {
      const model = models.get(uri);
      const nested = Boolean(model && items.length > 1);
      const members = items
        .map(({ uri, value }, i) => {
          const nickname = String(value.nickname || "").trim() || String(value.label || "").trim();
          const label = nested
            ? nickname || String(value.serialNumber || "").trim() || "Copy " + (i + 1)
            : instanceLabel(kind, { ...value, serialNumber: undefined }, store);
          return { uri, label, count: count(uri) };
        })
        .sort(byUsage);
      const parent = model && items.length !== 1;
      return {
        uri,
        members,
        parent,
        nested,
        label: parent ? catalogLabel(type, model.value) : members[0].label,
        count: parent ? modelCount(uri) : members[0].count,
      };
    });
    for (const { uri, members, parent, nested, label, count: total } of groups.sort(byUsage)) {
      if (parent) {
        const row = optionRow(
          uri,
          label,
          total,
          state[type],
          () => {
            toggleSet(state[type], uri);
            for (const copy of members)
              if (state[type].has(uri)) state[kind].add(copy.uri);
              else state[kind].delete(copy.uri);
            rerender();
          },
          undefined,
          !state[type].has(uri) && members.some((copy) => state[kind].has(copy.uri)),
        );
        row.classList.add("profile-model");
        rows.append(row);
      }
      for (const copy of members) {
        const row = optionRow(copy.uri, copy.label, copy.count, state[kind], () => {
          toggleSet(state[kind], copy.uri);
          if (nested && members.every((item) => state[kind].has(item.uri))) state[type].add(uri);
          else state[type].delete(uri);
          rerender();
        });
        row.classList.add(nested ? "profile-copy" : "profile-model");
        rows.append(row);
      }
    }
  }
  const films = store.catalog.filmStock || [];
  if (films.length) {
    const rows = group("Film");
    const count = totals(cohort(index, state, { film: new Set() }), "films");
    const stocks = films.map((stock) => ({
      stock,
      label: catalogLabel("filmStock", stock.value),
      count: count(stock.uri),
    }));
    for (const { stock, label, count: total } of stocks.sort(byUsage)) {
      const process = stock.value.process;
      const info = [
        stock.value.iso ? "ISO " + stock.value.iso : null,
        typeof process === "string" ? (process === "bw" ? "Black and white" : enumLabel(process)) : null,
      ]
        .filter(Boolean)
        .join(" · ");
      rows.append(
        optionRow(
          stock.uri,
          label,
          total,
          state.film,
          () => {
            toggleSet(state.film, stock.uri);
            rerender();
          },
          info,
        ),
      );
    }
  }
  const sections = [...card.querySelectorAll("section")];
  const categories = el("div", { class: "gear-categories", role: "group", "aria-label": "Equipment" });
  const activate = (name: string) => {
    view.active = name;
    for (const section of sections) section.classList.toggle("current", section.getAttribute("aria-label") === name);
    for (const button of categories.querySelectorAll("button"))
      button.setAttribute("aria-pressed", String(button.dataset.category === name));
  };
  for (const section of sections) {
    const name = section.querySelector("h4")!.textContent!;
    const rows = [...section.querySelectorAll<HTMLElement>(".profile-option")];
    const chosen = rows.some((row) => row.getAttribute("aria-pressed") !== "false");
    categories.append(
      el("button", { type: "button", "data-category": name, onclick: () => activate(name) }, [
        name,
        chosen ? icon("check", 14) : null,
      ]),
    );
    if (rows.length <= 5) continue;
    let cut = 4;
    while (rows[cut]?.classList.contains("profile-copy")) cut++;
    if (cut >= rows.length) continue;
    const button = el("button", { type: "button", class: "gear-more" });
    const sync = () => {
      const open = expanded.has(name);
      let hidden = 0;
      let selectedModel = false;
      for (const row of rows.slice(cut)) {
        const checked = row.getAttribute("aria-pressed") !== "false";
        if (!row.classList.contains("profile-copy")) selectedModel = checked;
        row.hidden = !open && !checked && !selectedModel;
        if (row.hidden) hidden++;
      }
      button.hidden = !open && !hidden;
      button.setAttribute("aria-expanded", String(open));
      const label = open ? "Show fewer" : "Show " + hidden + " more";
      button.setAttribute("aria-label", label + " " + name.toLowerCase());
      button.replaceChildren(label, icon("chevronDown", 13));
    };
    button.onclick = () => {
      toggleSet(expanded, name);
      sync();
    };
    sync();
    section.append(button);
  }
  if (sections.length) {
    card.prepend(categories);
    activate(
      sections.find((el) => el.getAttribute("aria-label") === view.active)?.getAttribute("aria-label") ||
        sections[0].getAttribute("aria-label")!,
    );
  }
  return card;
}

function advancedFiltersCard(
  index: PhotoIndex,
  state: PhotoFilterState,
  rerender: () => void,
  mapState: HeatmapState,
  plot: PlotOptions,
) {
  const cells = locationCells(cohort(index, state, { cell: new Set() }));
  const card = collapsibleCard("Refine", mapState.refineOpen);
  card.append(dateHistogram(index, state, rerender), exposurePlots(index, state, plot, rerender));
  card.addEventListener("toggle", () => {
    if (!card.isConnected) return;
    mapState.refineOpen = card.open;
    if (card.open) requestAnimationFrame(() => mapState.mountHeat?.());
  });
  mapState.mountHeat = undefined;
  // location: a coarse density heatmap. The map instance persists in mapState so
  // toggling other filters doesn't tear it down; tapping a cell filters the gallery.
  if (cells.length || state.cell.size) {
    if (!mapState.node) mapState.node = el("div", { class: "map-canvas heat" });
    const selCount = [...state.cell].length;
    card.append(
      el("div", { class: "row between" }, [
        el("h4", { style: "margin:0" }, "Location"),
        selCount
          ? el(
              "button",
              {
                class: "ghost small-btn",
                onclick: () => {
                  state.cell.clear();
                  rerender();
                },
              },
              "Clear",
            )
          : null,
      ]),
      el(
        "p",
        { class: "muted small" },
        cells.length ? "Locations rounded to about 5 km." : "No locations in this selection.",
      ),
      mapState.node,
    );
    mapState.mountHeat = () => {
      if (!card.isConnected || !card.open || card.closest("[hidden]")) return;
      void mountHeatmap(mapState.node!, mapState, cells, state.cell, (key: string) => {
        toggleSet(state.cell, key);
        rerender();
      }).catch(() => {});
    };
    if (card.open) requestAnimationFrame(() => mapState.mountHeat?.()); // only build while visible
  }

  return card;
}

// aggregate indexed photos into coarse location cells for the heatmap.
function locationCells(rows: PhotoFacetMetadata[]): LocationCell[] {
  const byCell = new Map<string, LocationCell>();
  for (const m of rows) {
    if (!m.cell) continue;
    const cell = byCell.get(m.cell) || {
      key: m.cell,
      lat: m.cellLat as number,
      lon: m.cellLon as number,
      label: m.cellLabel,
      count: 0,
    };
    cell.count += 1;
    byCell.set(m.cell, cell);
  }
  return [...byCell.values()];
}

function viewImages(
  repo: RepoView,
  photos: Map<string, RecordView>,
  uris: string[],
  title: string,
  galleryUrl?: string,
): void {
  let current = 0;
  const dialog = el("dialog", { class: "profile-viewer", "aria-label": title });
  const stage = el("figure", { "aria-live": "polite" });
  const position = el("span", { class: "muted small" });
  const move = (n: number): void => {
    current = (current + n + uris.length) % uris.length;
    const photo = photos.get(uris[current]!);
    const url = photo && publicBlobUrl(repo.pds, repo.did, photo.value.photo);
    const source = photo?.value.target?.source || (collectionOf(photo?.uri) === grainPhoto ? photo?.uri : null);
    position.textContent = current + 1 + " / " + uris.length;
    const missing = () => el("p", { class: "muted" }, photo?.value.alt || "Image unavailable");
    const image = el("img", { alt: imageAlt(photo?.value.alt, title) });
    image.onerror = () => image.replaceWith(missing());
    if (url) image.src = url;
    stage.replaceChildren(
      url ? image : missing(),
      el("figcaption", {}, [
        el("span", {}, photo?.value.caption || photo?.value.alt || title),
        source
          ? el(
              "a",
              {
                href: galleryUrl && collectionOf(source) === grainPhoto ? galleryUrl : sourceUrl(source),
                target: "_blank",
                rel: "noopener noreferrer",
              },
              sourceName(source),
            )
          : null,
        ...(photo?.publicDestinations || []).map((link) => {
          const name = sourceName("at://" + link.account + "/" + link.service + "/");
          return link.publication
            ? el(
                "a",
                {
                  class: "public-destination",
                  href: sourceUrl(link.publication),
                  target: "_blank",
                  rel: "noopener noreferrer",
                },
                name,
              )
            : el("span", { class: "public-destination" }, name + " · " + link.account);
        }),
      ]),
    );
  };
  const close = iconButton(icon("x"), "Close viewer", () => dialog.close());
  dialog.append(
    el("div", { class: "row" }, [
      el("strong", {}, title),
      uris.length > 1 ? iconButton(icon("chevronLeft"), "Previous photo", () => move(-1)) : null,
      position,
      uris.length > 1 ? iconButton(icon("chevronRight"), "Next photo", () => move(1)) : null,
      close,
    ]),
    stage,
  );
  dialog.onkeydown = (event) => {
    if (event.key === "ArrowLeft") move(-1);
    if (event.key === "ArrowRight") move(1);
  };
  dialog.onclose = () => dialog.remove();
  document.body.append(dialog);
  move(0);
  dialog.showModal();
  close.focus();
}

// Show only photos matching the active filters in the viewer.
// gallery, with a slide-down to reveal the rest.
function galleriesCard(
  repo: RepoView,
  galleries: RecordView[],
  index: PhotoIndex,
  state: PhotoFilterState,
  photoByUri: Map<string, RecordView>,
  hits: Set<string> | null,
  showAll: boolean,
): HTMLDivElement {
  const active = !filterIsEmpty(state) || hits !== null;
  const ranked = [...galleries]
    .map((g) => {
      const all = index.galleryPhotos.get(g.uri) || [];
      const matched = active
        ? all.filter((ph) => (!hits || hits.has(ph)) && photoMatches(index.meta.get(ph), state))
        : all;
      return { g, matched, all };
    })
    .filter((r) => (active ? r.matched.length > 0 : true))
    .sort((a, b) => (b.g.value.createdAt || "").localeCompare(a.g.value.createdAt || ""));

  const card = el("div", { class: "profile-galleries" }, [
    el("h3", {}, active ? "Galleries · " + ranked.length + " match" : "Galleries"),
  ]);
  if (!ranked.length) {
    card.append(el("p", { class: "muted small" }, "No galleries match these filters."));
    return card;
  }

  const teaser = (row: (typeof ranked)[number]): HTMLAnchorElement => {
    // one cover photo per gallery, like grain — no multi-photo montage.
    const cover = (active ? row.matched : row.all)[0];
    const p = cover && photoByUri.get(cover);
    const url = p && publicBlobUrl(repo.pds, repo.did, p.value.photo);
    const sheet = el("div", { class: "teaser-sheet single", "aria-hidden": "true" });
    const cell = el("div", { class: "teaser-cell" });
    if (url) cell.append(el("img", { src: url, alt: "", loading: "lazy", decoding: "async" }));
    sheet.append(cell);
    const grain = collectionOf(row.g.uri) === "social.grain.gallery";
    const href = grain ? grainGalleryUrl(repo, row.g.uri) : url || "#";
    return el(
      "a",
      {
        class: "teaser",
        href,
        target: "_blank",
        rel: "noopener",
        onclick: (event: MouseEvent) => {
          if (event.ctrlKey || event.metaKey || event.shiftKey || !row.matched.length) return;
          event.preventDefault();
          viewImages(repo, photoByUri, row.matched, row.g.value.title || "Photos", grain ? href : undefined);
        },
      },
      [
        sheet,
        el("div", { class: "teaser-title" }, row.g.value.title || "Untitled"),
        active
          ? el(
              "div",
              { class: "muted small teaser-count" },
              `${row.matched.length} match${row.matched.length === 1 ? "" : "es"}`,
            )
          : null,
      ],
    );
  };

  const previewCount = 4;
  const first = el(
    "div",
    { class: "teaser-grid" },
    ranked.slice(0, showAll ? ranked.length : previewCount).map(teaser),
  );
  card.append(first);
  if (!showAll && ranked.length > previewCount) {
    // reveal the rest inline and drop the button — it has served its purpose.
    const moreBtn = el("button", { class: "reveal-summary show-more", type: "button" }, [
      el("span", {}, `Show ${ranked.length - previewCount} more`),
      el("span", { class: "reveal-caret", "aria-hidden": "true" }, "⌄"),
    ]);
    moreBtn.addEventListener("click", () => {
      card.insertBefore(el("div", { class: "teaser-grid reveal" }, ranked.slice(previewCount).map(teaser)), moreBtn);
      moreBtn.remove();
    });
    card.append(moreBtn);
  }
  return card;
}
