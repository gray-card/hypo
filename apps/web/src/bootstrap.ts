import { libraryTabForRecord, type LibraryRecordTarget } from "./routes/library-record-history";

export interface CachedLoader<Module> {
  (): Promise<Module>;
  peek(): Module | undefined;
}

/** Cache a lazy feature import while allowing a failed request to be retried. */
export function cachedImport<Module>(importer: () => Promise<Module>): CachedLoader<Module> {
  let value: Module | undefined;
  let pending: Promise<Module> | undefined;
  const load = (() => {
    if (value) return Promise.resolve(value);
    if (!pending) {
      pending = importer()
        .then((module) => {
          value = module;
          return module;
        })
        .catch((error: unknown) => {
          pending = undefined;
          throw error;
        });
    }
    return pending;
  }) as CachedLoader<Module>;
  load.peek = () => value;
  return load;
}

export interface AppRoute {
  name: string;
  params: Readonly<Record<string, string | undefined>>;
}

interface AppRouter {
  current(): AppRoute;
  subscribe(listener: (route: AppRoute) => void): unknown;
}

interface SessionState {
  agent: unknown;
  did: string | null | undefined;
}

interface AuthenticatedSession {
  agent: unknown;
  did: string;
}

interface SessionController {
  bootstrap(): Promise<unknown>;
  clearOAuthCallbackParams(): void;
}

interface OutboxModule {
  installAutoFlush(agent: unknown, did: string, onFlushed: (result: { sent?: number }) => void): unknown;
}

interface LibraryFeature {
  getStore(): unknown;
}

interface SectionOptions {
  refresh?: boolean;
  reuse?: boolean;
}

interface OnboardingModule {
  needsOnboarding(store: unknown, did: string): boolean;
  openOnboarding(options: {
    agent: unknown;
    did: string | null | undefined;
    onDone(destination?: string): void;
  }): unknown;
}

interface BootstrapLogger {
  warn(...values: unknown[]): void;
}

export interface AppBootstrapServices {
  router: AppRouter;
  session(): SessionState;
  setSession(session: AuthenticatedSession): void;
  showAuthenticated(did: string): unknown;
  showLoggedOut(): unknown;
  loadOutbox(): Promise<OutboxModule>;
  loadOnboarding(): Promise<OnboardingModule>;
  libraryFeature(): Promise<LibraryFeature>;
  prefetchFollowing(did: string): Promise<unknown>;
  openLibraryRecord(target: LibraryRecordTarget): Promise<unknown>;
  openRolls(): Promise<unknown>;
  openSessions(scope?: string): Promise<unknown>;
  openSessionRecord(target: { kind: string; rkey: string }): Promise<unknown>;
  openSessionAction(action: "resume-development"): Promise<unknown>;
  closeLibraryRecord(): unknown;
  goSection(
    section: "setup" | "rolls" | "sessions" | "galleries" | "following" | "discover",
    options?: SectionOptions,
  ): unknown;
  navigateSection(section: string): unknown;
  getLibraryTab(): string | undefined;
  setLibraryTab(tab: string): void;
  setActiveSection(section: string): void;
  showView(view: string): void;
  openGallery(uri: string): unknown;
  openMeter(): unknown;
  showProfile(handle: string): unknown;
  showFeatureLoadError(target: string, error: unknown): void;
  setLoginError(message: string): void;
  toast(message: string, kind?: string): unknown;
  logger?: BootstrapLogger;
}

const ONBOARDING_ROUTES = new Set([
  "home",
  "rolls",
  "library",
  "roll",
  "gear",
  "timer",
  "meter",
  "sessions",
  "sessionsScope",
  "session",
]);

const messageOf = (error: unknown): string => (error instanceof Error ? error.message || String(error) : String(error));
const logDetail = (error: unknown): unknown =>
  error && typeof error === "object" && "message" in error ? (error as { message?: unknown }).message || error : error;

export function isPublicProfileRoute(route: AppRoute): boolean {
  if (route.name !== "profile" && route.name !== "profileSection") return false;
  const handle = route.params.handle;
  return Boolean(handle && (handle.includes(".") || handle.startsWith("did:")));
}

export function routeErrorTarget(route: AppRoute): string {
  if (["gallery", "album", "photo"].includes(route.name)) return "#editor-body";
  if (route.name === "rolls" || route.name === "roll") return "#rolls-body";
  if (route.name === "sessions" || route.name === "sessionsScope" || route.name === "session") return "#sessions-body";
  if (route.name === "following") return "#following-body";
  if (route.name === "profile" || route.name === "profileSection" || route.name === "discover") {
    return "#profile-body";
  }
  return "#library-body";
}

/** Coordinate authenticated startup, route dispatch, lazy failures, and onboarding. */
export function createAppBootstrap(services: AppBootstrapServices) {
  const logger = services.logger || console;
  let routeRenderRevision = 0;
  let autoFlushRevision = 0;
  let disposeAutoFlush = (): void => {};
  let onboardingActive = false;
  let onboardingOpening: Promise<unknown> | null = null;
  let previousRouteName: string | undefined;

  const stopAutoFlush = (): void => {
    disposeAutoFlush();
    disposeAutoFlush = () => {};
  };

  const setupRoute = (tab?: string, options?: SectionOptions): unknown => {
    if (!services.session().agent) return services.showLoggedOut();
    const reuse = options?.reuse && (!tab || services.getLibraryTab() === tab);
    if (tab) services.setLibraryTab(tab);
    return options ? services.goSection("setup", { ...options, reuse }) : services.goSection("setup");
  };

  const recordRouteMatches = (target: LibraryRecordTarget): boolean => {
    const route = services.router.current();
    if (target.type === "roll") return route.name === "roll" && route.params.rkey === target.rkey;
    return route.name === "gear" && route.params.kind === target.kind && route.params.rkey === target.rkey;
  };

  const setupRecordRoute = async (target: LibraryRecordTarget): Promise<unknown> => {
    if (!services.session().agent) return services.showLoggedOut();
    if (target.type === "roll") {
      if ((await services.goSection("rolls", { refresh: false, reuse: true })) === false) return;
      if (recordRouteMatches(target)) return services.openLibraryRecord(target);
      return;
    }
    if ((await setupRoute(libraryTabForRecord(target), { refresh: false, reuse: true })) === false) return;
    if (recordRouteMatches(target)) return services.openLibraryRecord(target);
  };

  const routeHandlers: Record<string, (route: AppRoute, previous?: string) => unknown> = {
    home: (_route, previous) =>
      setupRoute(undefined, previous === "gear" ? { refresh: false, reuse: true } : undefined),
    rolls: (_route, previous) =>
      services.session().agent
        ? previous === "roll"
          ? services.goSection("rolls", { refresh: false, reuse: true })
          : services.goSection("rolls")
        : services.showLoggedOut(),
    photos: () => (services.session().agent ? services.goSection("galleries") : services.showLoggedOut()),
    spaces: () => (services.session().agent ? services.goSection("galleries") : services.showLoggedOut()),
    sources: () => (services.session().agent ? services.goSection("galleries") : services.showLoggedOut()),
    galleries: () => (services.session().agent ? services.goSection("galleries") : services.showLoggedOut()),
    sessions: (_route, previous) =>
      services.session().agent
        ? previous === "session"
          ? services.goSection("sessions", { refresh: false })
          : services.goSection("sessions")
        : services.showLoggedOut(),
    sessionsScope: (route) => {
      if (!services.session().agent) return services.showLoggedOut();
      services.setActiveSection("sessions");
      services.showView("sessions-view");
      return services.openSessions(route.params.scope);
    },
    session: async (route) => {
      if (!services.session().agent) return services.showLoggedOut();
      services.setActiveSection("sessions");
      services.showView("sessions-view");
      return services.openSessionRecord({
        kind: route.params.kind as string,
        rkey: route.params.rkey as string,
      });
    },
    library: (route, previous) =>
      setupRoute(route.params.tab, previous === "gear" ? { refresh: false, reuse: true } : undefined),
    album: (route) => {
      const session = services.session();
      if (!session.agent) return services.showLoggedOut();
      services.setActiveSection("galleries");
      services.showView("editor-view");
      return services.openGallery(`at://${session.did}/app.graycard.gallery.album/${route.params.rkey}`);
    },
    photo: (route) => {
      const session = services.session();
      if (!session.agent) return services.showLoggedOut();
      const collection = route.params.provider === "grain" ? "social.grain.photo" : "app.graycard.photo.entry";
      services.setActiveSection("galleries");
      services.showView("editor-view");
      return services.openGallery(`at://${session.did}/${collection}/${route.params.rkey}`);
    },
    gallery: (route) => {
      const session = services.session();
      if (!session.agent) return services.showLoggedOut();
      services.setActiveSection("galleries");
      services.showView("editor-view");
      return services.openGallery(`at://${session.did}/social.grain.gallery/${route.params.rkey}`);
    },
    roll: (route) => setupRecordRoute({ type: "roll", rkey: route.params.rkey as string }),
    gear: (route) =>
      setupRecordRoute({
        type: "gear",
        kind: route.params.kind as string,
        rkey: route.params.rkey as string,
      }),
    timer: async () => {
      if (!services.session().agent) return services.showLoggedOut();
      await services.goSection("sessions");
      return services.openSessionAction("resume-development");
    },
    meter: () => services.openMeter(),
    following: () => (services.session().agent ? services.goSection("following") : services.showLoggedOut()),
    discover: () => (services.session().agent ? services.goSection("discover") : services.showLoggedOut()),
    profile: (route) => services.showProfile(route.params.handle as string),
    profileSection: (route) => services.showProfile(route.params.handle as string),
    notFound: () => (services.session().agent ? services.goSection("setup") : services.showLoggedOut()),
  };

  const renderRoute = async (route: AppRoute): Promise<void> => {
    const revision = ++routeRenderRevision;
    const handler = routeHandlers[route.name] || routeHandlers.notFound;
    const previous = previousRouteName;
    previousRouteName = route.name;
    try {
      services.closeLibraryRecord();
      await handler(route, previous);
    } catch (error) {
      if (revision !== routeRenderRevision) return;
      services.showFeatureLoadError(routeErrorTarget(route), error);
      services.toast(`View couldn't load: ${messageOf(error)}`, "err");
    }
  };

  const startOnboarding = (): Promise<unknown> => {
    if (onboardingActive) return Promise.resolve(undefined);
    if (onboardingOpening) return onboardingOpening;

    const opening = (async () => {
      const onboarding = await services.loadOnboarding();
      const session = services.session();
      onboardingActive = true;
      try {
        return await onboarding.openOnboarding({
          agent: session.agent,
          did: session.did,
          onDone: (destination = "setup") => {
            onboardingActive = false;
            if (destination.startsWith("setup-")) {
              services.setLibraryTab(destination.slice("setup-".length));
              services.navigateSection("setup");
            } else if (destination === "sessions-develop") {
              void Promise.resolve(services.goSection("sessions")).then(() =>
                services.openSessionAction("resume-development"),
              );
            } else {
              services.navigateSection(destination);
            }
          },
        });
      } catch (error) {
        onboardingActive = false;
        throw error;
      }
    })();

    onboardingOpening = opening;
    const clearOpening = () => {
      if (onboardingOpening === opening) onboardingOpening = null;
    };
    void opening.then(clearOpening, clearOpening);
    return opening;
  };

  const maybeStartOnboarding = async (): Promise<void> => {
    const session = services.session();
    if (!session.agent || !session.did || !ONBOARDING_ROUTES.has(services.router.current().name)) return;
    const [library, onboarding] = await Promise.all([services.libraryFeature(), services.loadOnboarding()]);
    if (onboarding.needsOnboarding(library.getStore(), session.did)) await startOnboarding();
  };

  const onAuthenticated = ({ agent, did }: AuthenticatedSession): void => {
    const revision = ++autoFlushRevision;
    stopAutoFlush();
    services.setSession({ agent, did });
    void services
      .prefetchFollowing(did)
      .catch((error: unknown) => logger.warn("Following refresh could not start:", logDetail(error)));
    services
      .loadOutbox()
      .then(({ installAutoFlush }) => {
        if (revision !== autoFlushRevision) return;
        const dispose = installAutoFlush(agent, did, (result) => {
          if (result.sent) {
            services.toast(`Synced ${result.sent} offline shot${result.sent === 1 ? "" : "s"}`, "ok");
          }
        });
        if (typeof dispose === "function") disposeAutoFlush = dispose as () => void;
      })
      .catch((error: unknown) => logger.warn("Offline sync could not start:", logDetail(error)));
    void services.showAuthenticated(did);
  };

  const onLoggedOut = (): unknown => {
    autoFlushRevision += 1;
    previousRouteName = undefined;
    stopAutoFlush();
    return services.showLoggedOut();
  };

  const start = async (sessionController: SessionController): Promise<void> => {
    services.router.subscribe((route) => {
      void renderRoute(route);
    });
    try {
      if ((await sessionController.bootstrap()) === "account-window") return;
    } catch (error) {
      sessionController.clearOAuthCallbackParams();
      onLoggedOut();
      await renderRoute(services.router.current());
      if (!isPublicProfileRoute(services.router.current())) {
        services.setLoginError("Couldn't restore your session. Please sign in again.");
      }
      logger.warn("startup init failed:", logDetail(error));
      return;
    }

    await renderRoute(services.router.current());
    try {
      await maybeStartOnboarding();
    } catch (error) {
      logger.warn("Onboarding could not start:", logDetail(error));
    }
  };

  return {
    maybeStartOnboarding,
    onAuthenticated,
    onLoggedOut,
    renderRoute,
    start,
    startOnboarding,
  };
}
