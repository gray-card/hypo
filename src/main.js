// main.js: Hypo

// Self-hosted, Latin-only variable fonts (bundled by Vite, no external requests).
import "./fonts.css";
import { bindSetup, sharedSetup } from "./sharedSetup.js";

import {
  el,
  $,
  showView,
  withTransition,
  toast,
  isAdvanced,
  setAdvanced,
  openModal,
  getVisionConfig,
  setVisionConfig,
  loadPhase,
} from "./ui/dom.js";
import { icon } from "./ui/icons.js";
import { fuzzyFilter, fuzzyMatches } from "./ui/fuzzy.js";
import { createRouter } from "./router.js";
import { createSessionController } from "../apps/web/src/pds/session.ts";
import { createGalleryListView } from "../apps/web/src/views/galleries/index.ts";
import { createShell, segmentedControl } from "../apps/web/src/shell.ts";
import { createSettingsActions } from "../apps/web/src/actions/settings.ts";
import { createShortcutActions } from "../apps/web/src/actions/shortcuts.ts";
import { createShareActions } from "../apps/web/src/actions/share.ts";
import { createPaletteCommands } from "../apps/web/src/actions/palette.ts";
import { cachedImport, createAppBootstrap } from "../apps/web/src/bootstrap.ts";
import { createLibraryRecordHistory } from "../apps/web/src/routes/library-record-history.ts";
import { installPreloadRecovery } from "../apps/web/src/preload-recovery.ts";

const BASE = (import.meta.env && import.meta.env.BASE_URL) || "/";
const router = createRouter({ base: BASE });
const libraryRecordHistory = createLibraryRecordHistory({ router, history });

const loadOAuthScope = cachedImport(() => import("./oauthScope.js"));
const loadGrain = cachedImport(() => import("./grain.js"));
const loadGraycard = cachedImport(() => import("./graycard.js"));
const loadLibraryModule = cachedImport(() => import("./ui/library.js"));
const loadOnboardingModule = cachedImport(() => import("./ui/onboarding.js"));
const loadEditorModule = cachedImport(() => import("./ui/editor.js"));
const loadImportModule = cachedImport(() => import("./ui/importUI.js"));
const loadUploadModule = cachedImport(() => import("./ui/uploadUI.js"));
const loadProfileModule = cachedImport(() => import("./ui/profileView.js"));
const loadFollowingModule = cachedImport(() => import("./ui/followingView.ts"));
const loadPublishModule = cachedImport(() => import("./ui/publishUI.js"));
const loadPaletteModule = cachedImport(() => import("./ui/palette.js"));
const loadLazyThumbModule = cachedImport(() => import("./ui/lazy.js"));
const loadMeterModule = cachedImport(() => import("./ui/meter.js"));
const loadConflictTrayModule = cachedImport(() => import("./ui/conflictTray.js"));
const loadVisionModule = cachedImport(() => import("./vision.js"));
const loadRegistryModule = cachedImport(() => import("./registry.js"));
const loadOutboxModule = cachedImport(() => import("./outbox.js"));

let agent, did;

/* ---------- loading + empty states ---------- */
function beginFeatureLoad(view, target, message) {
  showView(view);
  const host = $(target);
  if (!host) return { clear() {} };
  const phase = loadPhase(message, 150);
  host.replaceChildren(phase.node);
  return phase;
}

function showFeatureLoadError(target, error) {
  const host = $(target);
  if (!host) return;
  const retry = el("button", { type: "button", onclick: () => router.refresh() }, "Try again");
  host.replaceChildren(
    el("div", { class: "empty-state" }, [
      el("div", { class: "empty-title" }, "This view couldn't load"),
      el("div", { class: "empty-hint muted small" }, error?.message || "The feature chunk was unavailable."),
      retry,
    ]),
  );
}

async function loadViewModule(loader, { view, target, message }) {
  if (loader.peek()) return loader();
  const phase = beginFeatureLoad(view, target, message);
  try {
    return await loader();
  } catch (error) {
    showFeatureLoadError(target, error);
    throw error;
  } finally {
    phase.clear();
  }
}

let libraryContextDid = null;
function initializeLibrary(module) {
  if (agent && did && libraryContextDid !== did) {
    module.initLibrary({
      agent,
      did,
      ...libraryRecordHistory,
      navigateRolls: () => navigateSection("rolls"),
      navigateSessions,
      navigateSession,
    });
    libraryContextDid = did;
  }
  return module;
}

async function libraryFeature(load = {}) {
  const module = await loadViewModule(loadLibraryModule, {
    view: load.view || "library-view",
    target: load.target || "#library-body",
    message: load.message || "Loading library tools…",
  });
  return initializeLibrary(module);
}

async function openLibrary(options) {
  return (await libraryFeature()).openLibrary(options);
}

async function openSessions(scope, options) {
  return (
    await libraryFeature({
      view: "sessions-view",
      target: "#sessions-body",
      message: "Loading session history…",
    })
  ).openSessions(scope, options);
}

async function openRolls(options) {
  return (
    await libraryFeature({
      view: "rolls-view",
      target: "#rolls-body",
      message: "Loading your rolls…",
    })
  ).openRolls(options);
}

async function openSessionRecord(target) {
  return (
    await libraryFeature({
      view: "sessions-view",
      target: "#sessions-body",
      message: "Loading session…",
    })
  ).openSessionRecordRoute(target);
}

async function openSessionAction(action) {
  return (await libraryFeature()).openSessionAction(action);
}

let editorContextDid = null;
async function editorFeature() {
  const needsPhase = !loadEditorModule.peek() || !loadLibraryModule.peek();
  const phase = needsPhase ? beginFeatureLoad("editor-view", "#editor-body", "Loading gallery editor…") : null;
  try {
    const [editor, library] = await Promise.all([loadEditorModule(), loadLibraryModule()]);
    initializeLibrary(library);
    if (agent && did && editorContextDid !== did) {
      editor.initEditor({ agent, did, accounts: accountActions });
      editorContextDid = did;
    }
    return editor;
  } catch (error) {
    showFeatureLoadError("#editor-body", error);
    throw error;
  } finally {
    phase?.clear();
  }
}

async function openGallery(uri) {
  return (await editorFeature()).openGallery(uri);
}

function hasUnsavedChanges() {
  return loadEditorModule.peek()?.hasUnsavedChanges() || false;
}

function saveAllDirty() {
  return loadEditorModule.peek()?.saveAllDirty();
}

let profileContextDid = null;
async function profileFeature(message = "Loading public profile tools…") {
  const module = await loadViewModule(loadProfileModule, {
    view: "profile-view",
    target: "#profile-body",
    message,
  });
  if (agent && did && profileContextDid !== did) {
    module.setViewer(did, agent);
    profileContextDid = did;
  }
  return module;
}

function destroyProfileMap() {
  loadProfileModule.peek()?.destroyProfileMap();
}

function destroyFollowing() {
  loadFollowingModule.peek()?.destroyFollowing();
}

async function openProfileSearch() {
  return (await profileFeature("Loading Discover…")).openProfileSearch();
}

async function openFollowing() {
  const module = await loadViewModule(loadFollowingModule, {
    view: "following-view",
    target: "#following-body",
    message: "Loading your following feed…",
  });
  if (!did) return;
  return module.openFollowing({ did, navigateProfile });
}

function navigateProfile(handle) {
  const normalized = String(handle || "")
    .replace(/^@/, "")
    .trim();
  if (normalized) router.navigate("profile", { handle: normalized });
}

async function openBundleModal(...args) {
  try {
    return (await loadImportModule()).openBundleModal(...args);
  } catch (error) {
    toast(`Import tools couldn't load: ${error?.message || error}`, "err");
  }
}

async function openUploadModal(...args) {
  try {
    return (await loadUploadModule()).openUploadModal(...args);
  } catch (error) {
    toast(`Upload tools couldn't load: ${error?.message || error}`, "err");
  }
}

async function openPublishSetup(...args) {
  try {
    return (await loadPublishModule()).openPublishSetup(...args);
  } catch (error) {
    toast(`Publishing tools couldn't load: ${error?.message || error}`, "err");
  }
}

async function openPalette() {
  try {
    return (await loadPaletteModule()).openPalette(paletteCommands);
  } catch (error) {
    toast(`Command palette couldn't load: ${error?.message || error}`, "err");
  }
}

async function openMeter() {
  if (!agent) return shell.showLoggedOut();
  const library = await libraryFeature();
  // Meter choices depend on cameras, lenses, film, exposures, and owned meters.
  // Refresh at this top-level boundary so a complete but stale Library snapshot
  // cannot hide records written by another device or client.
  const store = await library.refreshStore();
  showView("library-view");
  setActiveSection("setup");
  const source = sharedSetup(agent, did);
  return (await loadMeterModule()).openMeter(
    source?.activity ? { agent: source.agent, did: source.did, store } : { agent, did, store },
  );
}

async function refreshAccountData() {
  if (!agent || !did) return shell.showLoggedOut();
  try {
    const library = await libraryFeature();
    if (activeSection === "setup") await library.openLibrary();
    else if (activeSection === "rolls") await library.openRolls();
    else if (activeSection === "sessions") await library.openSessions();
    else await library.refreshStore();
    if (activeSection === "galleries") await loadGalleries();
    if (activeSection === "following") await openFollowing();
    toast("Data refreshed from your PDS", "ok");
  } catch (error) {
    toast(`Refresh failed: ${error?.message || error}`, "err");
  }
}

async function openConflictTray() {
  if (!agent || !did) return shell.showLoggedOut();
  try {
    return (await loadConflictTrayModule()).openConflictTray({ agent, did });
  } catch (error) {
    toast(`Conflict tools couldn't load: ${error?.message || error}`, "err");
  }
}

document.addEventListener("hypo:complement-conflict", async (event) => {
  try {
    (await loadConflictTrayModule()).openComplementConflictTray(event.detail);
  } catch (error) {
    toast(`Schema conflict tools couldn't load: ${error?.message || error}`, "err");
  }
});

document.addEventListener("hypo:record-repaired", (event) => {
  const fields = event.detail?.fields || [];
  const label = fields.includes("maxRollsRecommended") ? "chemistry capacity" : "record data";
  toast(`Recovered invalid ${label} without losing your other entries`, "ok", 8_000);
});

const { openSettings, openVisionConnect } = createSettingsActions({
  loadVision: loadVisionModule,
  loadRegistry: loadRegistryModule,
  openModal,
  toast,
  segmentedControl,
  getVisionConfig,
  setVisionConfig,
  isAdvanced,
  setAdvanced,
  themePreference: () => shell.themePreference(),
  applyTheme: (preference) => shell.applyTheme(preference),
  currentDensity: () => shell.currentDensity(),
  setDensity: (preference) => shell.setDensity(preference),
  isSetupActive: () => activeSection === "setup",
  openLibrary,
  openDataQuality: () => {
    const body = $("#library-body");
    if (body) body.dataset.tab = "quality";
    return navigateSection("setup");
  },
});

const { openShortcuts } = createShortcutActions({ openModal });

const { shareSetup } = createShareActions({
  openModal,
  icon,
  toast,
  profileIdentifier: () => shell.handle() || did,
  writeClipboard: (text) => navigator.clipboard.writeText(text),
  fallbackCopy: () => {
    document.execCommand("copy");
  },
  canShare: () => Boolean(navigator.share),
  share: (data) => navigator.share(data),
});

const paletteCommands = createPaletteCommands({
  navigateSection,
  openSessionAction,
  openMeter: () => router.navigate("meter"),
  openBundle: () => openBundleModal(agent, did),
  openVisionConnect,
  shareSetup,
  publishSetup: () => openPublishSetup(agent, did, { handle: shell.handle() }),
  profileHandle: () => shell.handle(),
  navigateProfile,
  currentTheme: () => shell.currentTheme(),
  toggleTheme: () => shell.toggleTheme(),
  openSettings,
  openShortcuts,
  reloadGalleries: () => loadGalleries(),
  signOut: () => sessionController.signOut(),
  galleries: () => galleryList.galleries(),
  openGallery: (uri) => {
    setActiveSection("galleries");
    showView("editor-view");
    navigateGallery(uri);
  },
  filter: (query, commands) => fuzzyFilter(query, commands, (command) => command.label),
  matches: fuzzyMatches,
});

/* ---------- primary navigation ---------- */
const SECTIONS = {
  setup: { view: "library-view", icon: "library", load: (options) => openLibrary(options) },
  rolls: { view: "rolls-view", icon: "film", load: (options) => openRolls(options) },
  sessions: { view: "sessions-view", icon: "clock", load: (options) => openSessions(undefined, options) },
  galleries: { view: "list-view", icon: "image", load: () => loadGalleries() },
  following: { view: "following-view", icon: "users", load: () => openFollowing() },
  discover: { view: "profile-view", icon: "compass", load: () => openProfileSearch() },
};
let activeSection = null;
let hasRolls = false;
let stopWatchingRolls = () => {};

function watchRolls(session) {
  stopWatchingRolls();
  hasRolls = false;
  shell.updateNavigation(activeSection, hasRolls);
  if (!session) return;

  let disposed = false;
  let unsubscribe;
  stopWatchingRolls = () => {
    disposed = true;
    unsubscribe?.();
  };
  const route = router.current().name;
  void Promise.all([loadGrain(), loadGraycard()])
    .then(([grain, { NS }]) => {
      if (disposed) return;
      const collection = NS.instance.filmRoll;
      unsubscribe = grain
        .recordStore(session.did)
        .collection(collection)
        .subscribe((rolls) => {
          hasRolls = rolls.size > 0;
          shell.updateNavigation(activeSection, hasRolls);
        });
      // These entry routes skip the Library load that normally populates the store.
      if (
        [
          "galleries",
          "photos",
          "sources",
          "spaces",
          "following",
          "discover",
          "profile",
          "profileSection",
          "meter",
        ].includes(route)
      ) {
        return grain.listRecords(session.agent, session.did, collection, { refresh: true });
      }
    })
    .catch(() => {
      // Rolls remains reachable from the Library if the initial read fails.
    });
}

const shell = createShell({
  icon,
  showView,
  withTransition,
  actions: {
    navigateSection: (name) => (name === "galleries" ? router.navigate("photos") : navigateSection(name)),
    navigateProfile,
    shareSetup,
    openConflictTray,
    refreshAccountData,
    openBundle: () => openBundleModal(agent, did),
    openSettings,
    guidedSetup: () => appBootstrap.startOnboarding(),
    manageAccounts: async () =>
      (await import("./ui/accounts.js")).manageAccounts(
        accountActions,
        () =>
          guardLeave() && (!document.querySelector(".composer") || confirm("Close this draft and switch libraries?")),
      ),
    signOut: () => sessionController.signOut(),
    openShortcuts,
    openPalette,
    saveAllDirty,
    navigatePhotos,
    hasSession: () => Boolean(agent),
  },
});

const galleryList = createGalleryListView({
  icon,
  getSession: () => (agent && did ? { agent, did } : null),
  loadProviders: async () => {
    const [grain, graycard, lazy] = await Promise.all([loadGrain(), loadGraycard(), loadLazyThumbModule()]);
    return {
      getGalleries: grain.getGalleries,
      listRecordCollections: grain.listPhotoCollections,
      collections: grain.COLLECTIONS,
      ns: graycard.NS,
      lazyThumb: lazy.lazyThumb,
    };
  },
  fuzzyFilter,
  showView,
  activate: () => setActiveSection("galleries"),
  navigate: navigateGallery,
  createGallery: () =>
    openUploadModal(agent, did, (uri) => {
      setActiveSection("galleries");
      showView("editor-view");
      navigateGallery(uri);
    }),
});

const appBootstrap = createAppBootstrap({
  router,
  session: () => ({ agent, did }),
  setSession: (session) => {
    if (did !== session.did) $("#photo-browser")?.replaceChildren();
    agent = session.agent;
    did = session.did;
    const source = sharedSetup(agent, did);
    watchRolls(source?.activity ? source : session);
  },
  showAuthenticated: (nextDid) => shell.showAuthenticated(nextDid),
  showLoggedOut: () => {
    $("#photo-browser")?.replaceChildren();
    watchRolls(null);
    shell.showLoggedOut();
  },
  loadOutbox: async () => {
    const { installAutoFlush } = await loadOutboxModule();
    return {
      installAutoFlush(active, account, notify) {
        const stop = installAutoFlush(active, account, notify);
        const source = sharedSetup(active, account);
        const stopShared = source && installAutoFlush(source.agent, source.did, notify);
        return () => {
          stop();
          stopShared?.();
        };
      },
    };
  },
  loadOnboarding: async () => {
    const [onboarding] = await Promise.all([loadOnboardingModule(), loadLibraryModule().then(initializeLibrary)]);
    return {
      ...onboarding,
      openOnboarding: (options) => onboarding.openOnboarding({ ...options, accounts: accountActions }),
    };
  },
  libraryFeature,
  prefetchFollowing: (viewer) => loadFollowingModule().then((module) => module.prefetchFollowing(viewer)),
  openLibraryRecord: async (target) => (await libraryFeature()).openLibraryRecordRoute(target),
  openRolls,
  openSessions,
  openSessionRecord,
  openSessionAction,
  closeLibraryRecord: () => loadLibraryModule.peek()?.closeLibraryRecordRoute(),
  goSection,
  navigateSection,
  getLibraryTab: () => $("#library-body")?.dataset.tab,
  setLibraryTab: (tab) => {
    const body = $("#library-body");
    if (body) body.dataset.tab = tab;
  },
  setActiveSection,
  showView,
  openGallery,
  openMeter,
  showProfile,
  showFeatureLoadError,
  setLoginError: (message) => {
    const error = $("#login-error");
    if (error) error.textContent = message;
  },
  toast,
});

const sessionController = createSessionController({
  loadScope: async () => (await loadOAuthScope()).OAUTH_SCOPE,
  e2e: {
    enabled: import.meta.env.DEV && import.meta.env.MODE === "e2e",
    pdsOrigin: import.meta.env.VITE_E2E_PDS_ORIGIN,
    loadRuntime: async (pdsOrigin) => {
      const { createE2ERuntime } = await import("../tests/e2e/runtime.js");
      return createE2ERuntime({ pdsOrigin });
    },
  },
  onAuthenticated: async (session) => {
    try {
      await bindSetup(session.agent, session.did, accountActions);
    } catch {
      toast("Shared setup unavailable. Using this account’s own library. Sign in again in Accounts.", "err", 8000);
    }
    await appBootstrap.onAuthenticated(session);
  },
  onLoggedOut: appBootstrap.onLoggedOut,
});

const accountActions = {
  list: () => sessionController.listAccounts(shell.handle()),
  addAccount: sessionController.addAccount,
  accountAgent: sessionController.accountAgent,
  switchAccount: sessionController.switchAccount,
  removeAccount: sessionController.removeAccount,
  editPublicProfile: () => openPublishSetup(agent, did, { handle: shell.handle() }),
};

function setActiveSection(name) {
  activeSection = name;
  shell.updateNavigation(name, hasRolls);
}

async function goSection(name, { refresh = true, reuse = false } = {}) {
  const s = SECTIONS[name];
  if (!s || !guardLeave()) return false;
  if (reuse && activeSection === name && loadLibraryModule.peek()?.hasReadySection(name)) return true;
  destroyProfileMap(); // release the profile heatmap's WebGL context when leaving the profile view
  destroyFollowing(); // ignore a slow public-feed response after leaving Following
  showView(s.view);
  setActiveSection(name);
  await s.load({ refresh });
  return true;
}

async function showProfile(seg) {
  setActiveSection("discover");
  return (await profileFeature()).openProfile(seg);
}

function navigateSection(name) {
  const routeName = {
    photos: "photos",
    sources: "sources",
    spaces: "spaces",
    setup: "home",
    rolls: "rolls",
    sessions: "sessions",
    galleries: "galleries",
    following: "following",
    discover: "discover",
  }[name];
  if (!routeName) return goSection(name);
  if (router.current().name === routeName) return goSection(name);
  router.navigate(routeName);
}

function navigateSessions(scope) {
  if (scope && scope !== "all") {
    if (router.current().name === "sessionsScope" && router.current().params.scope === scope)
      return openSessions(scope);
    return router.navigate("sessionsScope", { scope });
  }
  if (router.current().name === "sessions") return openSessions();
  return router.navigate("sessions");
}

function navigateSession({ kind, rkey }) {
  router.navigate("session", { kind, rkey });
}

function navigateGallery(uri) {
  const [, , owner, collection, key] = String(uri).split("/");
  if (owner === did && key) {
    if (collection === "app.graycard.gallery.album") return router.navigate("album", { rkey: key });
    if (["app.graycard.photo.entry", "social.grain.photo"].includes(collection))
      return router.navigate("photo", { provider: collection === "social.grain.photo" ? "grain" : "hypo", rkey: key });
  }
  const match = /^at:\/\/[^/]+\/social\.grain\.gallery\/([^/]+)$/.exec(String(uri || ""));
  if (!match) {
    showView("editor-view");
    return openGallery(uri);
  }
  const rkey = match[1];
  const current = router.current();
  if (current.name === "gallery" && current.params.rkey === rkey) return openGallery(uri);
  router.navigate("gallery", { rkey });
}

async function loadGalleries() {
  const route = router.current().name;
  const library = ["photos", "sources", "spaces"].includes(route);
  const mount = $("#photo-browser");
  const panel = el("div");
  mount.replaceChildren(panel);
  $("#gallery-browser").classList.toggle("hidden", library);
  for (const button of document.querySelectorAll("[data-browser]")) {
    const name = button.dataset.browser;
    if (name === route) button.setAttribute("aria-current", "page");
    else button.removeAttribute("aria-current");
    button.onclick = () => router.navigate(name);
  }
  if (!library) return galleryList.load();
  panel.textContent = "Loading " + route + "…";
  const session = agent;
  const { openBrowser } = await import("./ui/photos.js");
  if (session === agent && panel.isConnected && router.current().name === route)
    return openBrowser({
      panel,
      agent,
      did,
      route,
      accounts: accountActions,
      prepareLibrary: () => loadLibraryModule().then(initializeLibrary),
      navigate: navigateGallery,
    });
}

function navigatePhotos(dir) {
  document.querySelector("#photos")?.dispatchEvent(new CustomEvent("navigate-photo", { detail: dir }));
}

/* ---------- unsaved-changes guard ---------- */
function guardLeave() {
  return !hasUnsavedChanges() || confirm("You have unsaved gallery edits. Leave without saving?");
}
window.addEventListener("beforeunload", (e) => {
  if (hasUnsavedChanges()) {
    e.preventDefault();
    e.returnValue = "";
  }
});

// Deploys replace hashed lazy chunks. Reload one stale shell automatically
// when it is safe, or let the user protect unsaved edits and reload explicitly.
installPreloadRecovery({
  target: window,
  storage: sessionStorage,
  hasUnsavedChanges,
  reload: () => location.reload(),
  confirmReload: () => confirm("Reload now? Unsaved photo edits will be lost."),
  notify: (reload) => {
    toast("A newer version is available. Reload to finish this action.", "err", 15000, {
      label: "Reload",
      fn: reload,
    });
  },
});

/* ---------- wiring ---------- */
$("#library-reload")?.addEventListener("click", () => openLibrary({ manual: true }));

$("#back")?.addEventListener("click", () =>
  router.navigate(router.current().name === "photo" ? "photos" : "galleries"),
);

shell.install(SECTIONS);
galleryList.install();
sessionController.installLoginControls();
void appBootstrap.start(sessionController);
