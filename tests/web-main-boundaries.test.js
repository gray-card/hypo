import { beforeEach, describe, expect, it, vi } from "vitest";
import { createSessionController, stripOAuthCallbackParams } from "../apps/web/src/pds/session.ts";
import { createGalleryListView, deriveGalleryPresentation } from "../apps/web/src/views/galleries/index.ts";
import { createShell } from "../apps/web/src/shell.ts";

const icon = (name) => {
  const node = document.createElement("span");
  node.dataset.icon = name;
  return node;
};

beforeEach(() => {
  document.body.innerHTML = "";
  document.documentElement.removeAttribute("data-theme");
  document.documentElement.removeAttribute("data-density");
  localStorage.clear();
});

describe("session app boundary", () => {
  it.each([undefined, {}])(
    "treats an empty OAuth init result (%j) as signed out and permits sign-in",
    async (result) => {
      const oauthClient = { init: vi.fn(async () => result), signIn: vi.fn(async () => undefined) };
      const onAuthenticated = vi.fn();
      const onLoggedOut = vi.fn();
      const logger = { warn: vi.fn() };
      const controller = createSessionController({
        location: {
          hostname: "hypo.graycard.app",
          href: "https://hypo.graycard.app/",
          origin: "https://hypo.graycard.app",
          reload: vi.fn(),
        },
        loadScope: async () => "repo:one",
        loadBrowserClient: async () => oauthClient,
        onAuthenticated,
        onLoggedOut,
        logger,
      });

      await expect(controller.bootstrap()).resolves.toBeUndefined();
      expect(onLoggedOut).toHaveBeenCalledOnce();
      expect(onAuthenticated).not.toHaveBeenCalled();
      expect(logger.warn).not.toHaveBeenCalled();
      await controller.signIn("alice.test");
      expect(oauthClient.signIn).toHaveBeenCalledWith("alice.test", { scope: "repo:one" });
    },
  );

  it("strips only OAuth callback parameters while retaining the route", () => {
    expect(
      stripOAuthCallbackParams("https://hypo.graycard.app/profile/alice.test?code=abc&view=gear&state=xyz#cameras"),
    ).toBe("/profile/alice.test?view=gear#cameras");
    expect(stripOAuthCallbackParams("https://hypo.graycard.app/?view=gear")).toBeNull();
  });

  it("restores a loopback session and exposes the authenticated app context", async () => {
    const session = { did: "did:plc:alice" };
    const oauthClient = {
      init: vi.fn(async () => ({ session })),
      signIn: vi.fn(async () => undefined),
    };
    const loadBrowserClient = vi.fn(async () => oauthClient);
    const onAuthenticated = vi.fn();
    const controller = createSessionController({
      location: {
        hostname: "127.0.0.1",
        href: "http://127.0.0.1:5173/",
        origin: "http://127.0.0.1:5173",
        reload: vi.fn(),
      },
      history: { replaceState: vi.fn() },
      loadScope: async () => "repo:one blob:*/*",
      loadBrowserClient,
      createAgent: async () => ({ kind: "agent" }),
      onAuthenticated,
      onLoggedOut: vi.fn(),
    });

    await controller.bootstrap();

    expect(loadBrowserClient).toHaveBeenCalledWith({
      clientId: "http://localhost?redirect_uri=http%3A%2F%2F127.0.0.1%3A5173%2F&scope=repo%3Aone%20blob%3A*%2F*",
      handleResolver: "https://bsky.social",
    });
    expect(onAuthenticated).toHaveBeenCalledWith({
      agent: { kind: "agent" },
      did: "did:plc:alice",
      session,
    });
  });

  it("cleans an abandoned callback and returns to the logged-out shell", async () => {
    const replaceState = vi.fn();
    const onLoggedOut = vi.fn();
    const controller = createSessionController({
      location: {
        hostname: "hypo.graycard.app",
        href: "https://hypo.graycard.app/?code=stale&state=gone&next=setup",
        origin: "https://hypo.graycard.app",
        reload: vi.fn(),
      },
      history: { replaceState },
      loadScope: async () => "repo:one",
      loadBrowserClient: async () => ({
        init: async () => {
          throw new Error("Unknown authorization session");
        },
        signIn: vi.fn(),
      }),
      onAuthenticated: vi.fn(),
      onLoggedOut,
      logger: { warn: vi.fn() },
    });

    await controller.bootstrap();

    expect(replaceState).toHaveBeenCalledWith(null, "", "/?next=setup");
    expect(onLoggedOut).toHaveBeenCalledOnce();
  });
});

describe("gallery-list boundary", () => {
  it.each(["camera", "filmBack", "lens", "filmRoll", "filters"])(
    "counts inherited %s gear without requiring a photo capture record",
    (field) => {
      const gallery = "at://gallery/shared";
      const photo = "at://photo/one";
      const gear = field === "filters" ? ["at://gear/one"] : "at://gear/one";
      const result = deriveGalleryPresentation(
        [{ uri: "at://item/one", value: { gallery, item: photo } }],
        [],
        [],
        [],
        [],
        [{ uri: "at://defaults/one", value: { gallery, [field]: gear } }],
      );
      expect(result.coverage.get(gallery).gear).toBe(1);
    },
  );

  it("counts film-back-only photo gear", () => {
    const result = deriveGalleryPresentation(
      [{ uri: "at://item/one", value: { gallery: "at://gallery", item: "at://photo" } }],
      [],
      [{ uri: "at://capture", value: { photo: "at://photo", filmBack: "at://back" } }],
      [],
      [],
    );
    expect(result.coverage.get("at://gallery").gear).toBe(1);
  });

  it("resolves shared gear per gallery and respects an explicitly empty photo filter stack", () => {
    const result = deriveGalleryPresentation(
      [
        { uri: "at://item/1", value: { gallery: "at://gallery/camera", item: "at://photo/1" } },
        { uri: "at://item/2", value: { gallery: "at://gallery/filters", item: "at://photo/1" } },
        { uri: "at://item/3", value: { gallery: "at://gallery/filters", item: "at://photo/2" } },
        { uri: "at://item/4", value: { gallery: "at://gallery/shoot", item: "at://photo/2" } },
      ],
      [],
      [{ uri: "at://capture/1", value: { photo: "at://photo/1", filters: [] } }],
      [],
      [],
      [
        { uri: "at://defaults/1", value: { gallery: "at://gallery/camera", camera: "at://camera" } },
        { uri: "at://defaults/2", value: { gallery: "at://gallery/filters", filters: ["at://filter"] } },
        { uri: "at://defaults/3", value: { gallery: "at://gallery/shoot", shoot: "at://shoot" } },
      ],
    );
    expect(result.coverage.get("at://gallery/camera").gear).toBe(1);
    expect(result.coverage.get("at://gallery/filters").gear).toBe(1);
    expect(result.coverage.get("at://gallery/shoot").gear).toBe(0);
  });

  it("derives the ordered cover and Gray Card coverage independently of the DOM", () => {
    const gallery = "at://did/social.grain.gallery/summer";
    const first = "at://did/social.grain.photo/first";
    const second = "at://did/social.grain.photo/second";
    const result = deriveGalleryPresentation(
      [
        { uri: "at://item/2", value: { gallery, item: second, position: 2 } },
        { uri: "at://item/1", value: { gallery, item: first, position: 1 } },
      ],
      [
        { uri: first, value: { photo: { ref: "cover" } } },
        { uri: second, value: { photo: { ref: "other" } } },
      ],
      [{ uri: "at://capture/1", value: { photo: first, camera: "at://camera" } }],
      [{ uri: "at://workflow/1", value: { photo: second } }],
      [{ uri: "at://scene/1", value: { subject: first } }],
    );

    expect(result.covers.get(gallery)).toEqual({ ref: "cover" });
    expect(result.coverage.get(gallery)).toEqual({ total: 2, gear: 1, wf: 1, sc: 1 });
  });

  it("loads, renders, and routes a gallery through injected app services", async () => {
    document.body.innerHTML = `
      <p id="list-status"></p>
      <input id="gallery-search">
      <button id="reload-galleries"></button>
      <button id="new-gallery"></button>
      <ul id="gallery-list"></ul>
      <div id="editor-hero" class="hidden"></div>
    `;
    const gallery = "at://did/social.grain.gallery/summer";
    const photo = "at://did/social.grain.photo/first";
    let initialTarget;
    const activate = vi.fn();
    const navigate = vi.fn();
    const showView = vi.fn();
    const providers = {
      getGalleries: vi.fn(async () => [{ uri: gallery, value: { title: "Summer", description: "Lake" } }]),
      listRecordCollections: vi.fn(async (_agent, _did, collections) => {
        initialTarget = document.querySelector(".gallery-thumb");
        return collections.map((collection) => {
          if (collection === "gallery.item") return [{ uri: "at://item/1", value: { gallery, item: photo } }];
          if (collection === "photo") return [{ uri: photo, value: { photo: { ref: "cover" } } }];
          if (collection === "defaults") return [{ uri: "at://defaults/1", value: { gallery, camera: "camera" } }];
          return [];
        });
      }),
      collections: { galleryItem: "gallery.item", photo: "photo" },
      ns: {
        photo: { capture: "capture", workflow: "workflow" },
        scene: { graph: "scene" },
        gallery: { defaults: "defaults" },
      },
      lazyThumb: vi.fn((_agent, _did, _blob, className) => {
        const thumb = document.createElement("div");
        thumb.className = className;
        return thumb;
      }),
    };
    const view = createGalleryListView({
      icon,
      getSession: () => ({ agent: {}, did: "did:plc:alice" }),
      loadProviders: async () => providers,
      fuzzyFilter: (_query, galleries) => galleries,
      showView,
      activate,
      navigate,
      createGallery: vi.fn(),
    });

    view.install();
    await view.load();

    expect(document.querySelector(".g-title").textContent).toBe("Summer");
    expect(document.querySelector(".cov-row").textContent).toContain("gear 1/1");
    expect(providers.listRecordCollections).toHaveBeenCalledOnce();
    expect(providers.listRecordCollections.mock.calls[0][3]).toEqual({ refresh: true });
    expect(document.querySelector(".gallery-thumb")).toBe(initialTarget);
    expect(initialTarget.querySelector(".gallery-image")).not.toBeNull();
    initialTarget.click();
    expect(activate).toHaveBeenCalledOnce();
    expect(showView).toHaveBeenLastCalledWith("editor-view");
    expect(navigate).toHaveBeenCalledWith(gallery);
  });
});

describe("application shell boundary", () => {
  it("renders session chrome and dispatches account-menu actions", async () => {
    document.body.innerHTML = `
      <nav id="primary-nav" class="hidden"><button data-section="setup"></button></nav>
      <nav id="bottom-nav" class="hidden">
        <button class="nav-item" data-section="setup"><span class="nav-ico"></span></button>
        <button id="bottom-account"><span class="nav-ico"></span></button>
      </nav>
      <button id="theme-toggle"></button>
      <button id="shortcuts-btn"></button>
      <div id="session" class="hidden"></div>
      <div id="account-menu" class="hidden"></div>
      <div id="editor-view" class="hidden"></div>
      <input id="handle">
    `;
    const refreshAccountData = vi.fn();
    const shell = createShell({
      icon,
      showView: vi.fn(),
      withTransition: (mutation) => mutation(),
      fetch: vi.fn(async () => ({
        ok: true,
        json: async () => ({ handle: "alice.test", avatar: "https://cdn.test/avatar.jpg" }),
      })),
      actions: {
        navigateSection: vi.fn(),
        navigateProfile: vi.fn(),
        shareSetup: vi.fn(),
        openConflictTray: vi.fn(),
        refreshAccountData,
        openBundle: vi.fn(),
        openSettings: vi.fn(),
        signOut: vi.fn(),
        openShortcuts: vi.fn(),
        openPalette: vi.fn(),
        saveAllDirty: vi.fn(),
        navigatePhotos: vi.fn(),
        hasSession: () => true,
      },
    });

    shell.install({ setup: { icon: "camera" } });
    await shell.showAuthenticated("did:plc:alice");
    document.querySelector("#account-btn").click();

    expect(document.querySelector("#session img").src).toBe("https://cdn.test/avatar.jpg");
    expect(document.querySelector(".menu-account").textContent).toBe("@alice.test");
    expect(document.querySelector("#primary-nav").classList.contains("hidden")).toBe(false);
    [...document.querySelectorAll("#account-menu button")]
      .find((button) => button.textContent === "Refresh from PDS")
      .click();
    expect(refreshAccountData).toHaveBeenCalledOnce();
    expect(document.querySelector("#account-menu").classList.contains("hidden")).toBe(true);
  });
});

describe("publishing accounts", () => {
  it("pins the library across popup sign-in, rejects mismatched sessions and removes only the chosen account", async () => {
    const alice = { did: "did:plc:alice", handle: "alice.test" };
    const photo = { did: "did:plc:photo", handle: "photo.test" };
    const client = {
      init: vi.fn(async () => ({ session: alice })),
      authorize: vi.fn(async () => new URL("https://issuer.test/authorize")),
      restore: vi.fn(async (did) => (did === alice.did ? alice : photo)),
      revoke: vi.fn(),
    };
    const auth = vi.fn();
    const options = {
      location: {
        hostname: "hypo.graycard.app",
        origin: "https://hypo.graycard.app",
        href: "https://hypo.graycard.app/photos",
        reload: vi.fn(),
      },
      loadScope: async () => "repo:one",
      loadBrowserClient: async () => client,
      createAgent: async (session) => ({ owner: session.did }),
      onAuthenticated: auth,
      onLoggedOut: vi.fn(),
    };
    const original = createSessionController(options);
    await original.bootstrap();
    const popup = { location: { replace: vi.fn() }, close: vi.fn() };
    const open = vi.spyOn(window, "open").mockReturnValue(popup);
    const close = vi.spyOn(window, "close").mockImplementation(() => {});
    const pending = original.addAccount("@photo.test");
    await vi.waitFor(() => expect(popup.location.replace).toHaveBeenCalled());
    expect(client.authorize).toHaveBeenCalledWith(
      "photo.test",
      expect.objectContaining({ scope: "repo:one", state: expect.any(String) }),
    );
    const state = client.authorize.mock.calls[0][1].state;
    client.init.mockResolvedValueOnce({ session: photo, state });
    const callback = createSessionController({
      ...options,
      location: { ...options.location, href: options.location.origin + "/#code=test&state=opaque" },
    });
    expect(await callback.bootstrap()).toBe("account-window");
    expect(localStorage.getItem("hypo:library-account")).toBe(alice.did);
    expect(localStorage.getItem(state)).toBe(photo.did);
    // No broadcast or storage event reaches the original tab while suspended.
    document.dispatchEvent(new Event("visibilitychange"));
    await expect(pending).resolves.toBe(photo.did);
    expect(localStorage.getItem(state)).toBeNull();
    expect(client.revoke).not.toHaveBeenCalled();
    open.mockRestore();
    close.mockRestore();
    expect(auth).toHaveBeenCalledOnce();
    expect(await original.accountAgent(photo.did)).toEqual({ owner: photo.did });
    const restored = createSessionController(options);
    await restored.bootstrap();
    expect(auth.mock.lastCall[0].did).toBe(alice.did);
    expect(restored.listAccounts().map((a) => a.label)).toEqual(["@alice.test", "@photo.test"]);
    client.restore.mockResolvedValueOnce(alice);
    await expect(restored.accountAgent(photo.did)).rejects.toThrow(/did not match/);
    await restored.switchAccount(photo.did);
    const switched = createSessionController(options);
    await switched.bootstrap();
    expect(auth.mock.lastCall[0].did).toBe(photo.did);
    await switched.removeAccount(alice.did);
    expect(client.revoke).toHaveBeenCalledWith(alice.did);
    await expect(switched.accountAgent(alice.did)).rejects.toThrow();
    expect(switched.listAccounts()).toEqual([{ active: true, did: photo.did, label: "@photo.test" }]);
  });
});
