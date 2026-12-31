import { $ } from "@hypo/ui";
import { createSessionAgent, loadBrowserOAuthClient } from "@hypo/pds/session";

import { requestAccount, accountCallback } from "./account-window.ts";
import { installHandleAutocomplete } from "../views/handle-autocomplete.ts";
import { siteOrigin } from "../site.ts";

const CLIENT_METADATA_URL = siteOrigin + "/client-metadata.json";
const HANDLE_RESOLVER = "https://bsky.social";
const E2E_SCOPE = "repo:* e2e";
const CALLBACK_PARAMETERS = ["code", "state", "iss", "error", "error_description"];

interface OAuthSession {
  did: string;
  handle?: string;
  signOut?: () => Promise<unknown>;
}

interface OAuthClient {
  init(): Promise<{ session?: OAuthSession; state?: string | null } | undefined>;
  authorize?(handle: string, options: { scope: string; state: string; signal?: AbortSignal }): Promise<URL>;
  signIn(handle: string, options: { scope: string }): Promise<OAuthSession | undefined>;
  restore?(did: string): Promise<OAuthSession>;
  revoke?(did: string): Promise<unknown>;
}

interface E2ERuntime {
  oauthClient: OAuthClient;
  agent: unknown;
}

interface E2EOptions {
  enabled: boolean;
  pdsOrigin?: string;
  loadRuntime(pdsOrigin: string): Promise<E2ERuntime>;
}

interface LocationLike {
  hostname: string;
  href: string;
  origin: string;
  reload(): void;
}

interface HistoryLike {
  replaceState(data: unknown, unused: string, url?: string | URL | null): void;
}

export interface AuthenticatedSession {
  agent: unknown;
  did: string;
  session: OAuthSession;
}

export interface SessionControllerOptions {
  loadScope(): Promise<string>;
  onAuthenticated(context: AuthenticatedSession): void | Promise<void>;
  onLoggedOut(): void | Promise<void>;
  e2e?: E2EOptions;
  clientMetadataUrl?: string;
  handleResolver?: string;
  typeaheadEndpoint?: string;
  location?: LocationLike;
  history?: HistoryLike;
  fetch?: typeof globalThis.fetch;
  createAgent?: (session: OAuthSession) => Promise<unknown>;
  loadBrowserClient?: (options: { clientId: string; handleResolver: string }) => Promise<OAuthClient>;
  logger?: Pick<Console, "warn">;
  autocompleteDelayMs?: number;
}

/** Return the path/search/hash with stale OAuth callback parameters removed. */
export function stripOAuthCallbackParams(href: string): string | null {
  try {
    const url = new URL(href);
    let touched = false;
    for (const key of CALLBACK_PARAMETERS) {
      if (!url.searchParams.has(key)) continue;
      url.searchParams.delete(key);
      touched = true;
    }
    return touched ? url.pathname + url.search + url.hash : null;
  } catch {
    return null;
  }
}

function loopbackClientId(location: LocationLike, scope: string): string {
  return (
    "http://localhost" +
    `?redirect_uri=${encodeURIComponent(`${location.origin}/`)}` +
    `&scope=${encodeURIComponent(scope)}`
  );
}

/** Own the OAuth client, restored session, and login controls at the PDS/app boundary. */
export function createSessionController(options: SessionControllerOptions) {
  const browserLocation = options.location || window.location;
  const browserHistory = options.history || window.history;
  const fetchImpl = options.fetch || globalThis.fetch;
  const logger = options.logger || console;
  const makeAgent = options.createAgent || ((session: OAuthSession) => createSessionAgent(session));
  const loadClient =
    options.loadBrowserClient ||
    ((clientOptions: { clientId: string; handleResolver: string }) =>
      loadBrowserOAuthClient(clientOptions) as unknown as Promise<OAuthClient>);

  let scope = "";
  let oauthClient: OAuthClient | null = null;
  let session: OAuthSession | null = null;
  let did: string | null = null;
  let activeAgent: unknown;
  let fixtureAgent: unknown;
  // Only public identifiers live here. OAuth owns each account's credentials.
  const key = "hypo:accounts:v1";
  const activeKey = "hypo:library-account";
  const accounts = new Map<string, string>();
  try {
    const entries = JSON.parse(localStorage.getItem(key) || "[]");
    for (const [id, label] of entries)
      if (typeof id === "string" && id.startsWith("did:") && typeof label === "string") accounts.set(id, label);
  } catch {
    /* No remembered accounts. */
  }
  function persist() {
    try {
      localStorage.setItem(key, JSON.stringify([...accounts]));
      if (did) localStorage.setItem(activeKey, did);
      else localStorage.setItem(activeKey, "signed-out");
    } catch {
      /* In-memory only. */
    }
  }
  function listAccounts(handle?: string | null) {
    if (did && handle && handle !== accounts.get(did)) {
      accounts.set(did, handle);
      persist();
    }
    return [...accounts]
      .map(([id, name]) => ({ did: id, label: name ? "@" + name : id, active: id === did }))
      .sort((a, b) => Number(b.active) - Number(a.active));
  }
  async function restore(id: string) {
    if (!accounts.has(id) || !oauthClient?.restore) throw new Error("Sign in to this account again.");
    const result = await oauthClient.restore(id);
    if (result?.did !== id) throw new Error("The restored account did not match the selected account.");
    return result;
  }
  async function accountAgent(id: string) {
    if (id === did && activeAgent) return activeAgent;
    const other = await restore(id);
    return fixtureAgent || makeAgent(other);
  }
  async function addAccount(input: string, signal?: AbortSignal) {
    const client = oauthClient;
    if (!client?.authorize || !client.restore || !did) throw new Error("Sign in first.");
    const handle = input.trim().replace(/^@/, "");
    const id = await requestAccount(did, (state) => client.authorize!(handle, { scope, state, signal }), signal);
    if (localStorage.getItem(activeKey) !== did) throw new Error("The library account changed. Reload Hypo.");
    const result = await client.restore(id);
    if (result?.did !== id) throw new Error("The restored account did not match the selected account.");
    let name = result.handle || "";
    if (!name) {
      try {
        const agent = (await makeAgent(result)) as {
          com: {
            atproto: {
              repo: {
                describeRepo(input: {
                  repo: string;
                }): Promise<{ data: { did: string; handle: string; handleIsCorrect: boolean } }>;
              };
            };
          };
        };
        const { data } = await agent.com.atproto.repo.describeRepo({ repo: result.did });
        if (data.did === result.did && data.handleIsCorrect && data.handle !== "handle.invalid") name = data.handle;
      } catch {
        /* Show the verified DID if the handle is unavailable. */
      }
    }
    accounts.set(result.did, name);
    persist();
    return result.did;
  }
  async function switchAccount(id: string) {
    await restore(id);
    // A fresh app instance keeps drafts, caches and the outbox scoped to the library owner.
    localStorage.setItem(activeKey, id);
    browserLocation.href = browserLocation.origin + "/";
  }
  async function removeAccount(id: string) {
    if (!accounts.has(id) || id === did) throw new Error("Use Sign out for the current account.");
    if (!oauthClient?.revoke) throw new Error("Unable to sign out.");
    await oauthClient.revoke(id);
    accounts.delete(id);
    persist();
  }

  const clearOAuthCallbackParams = () => {
    const next = stripOAuthCallbackParams(browserLocation.href);
    if (next) browserHistory.replaceState(null, "", next);
  };

  const acceptSession = async (nextSession: OAuthSession, injectedAgent?: unknown) => {
    session = nextSession;
    did = nextSession.did;
    const agent = injectedAgent || (await makeAgent(nextSession));
    activeAgent = agent;
    accounts.set(did, nextSession.handle || accounts.get(did) || "");
    persist();
    await options.onAuthenticated({ agent, did: nextSession.did, session: nextSession });
  };

  async function initialize(client: OAuthClient) {
    // restore() also changes the browser SDK's default account. Explicitly
    // resume the library owner, except when handling an OAuth redirect.
    let preferred: string | null = null;
    try {
      preferred = localStorage.getItem(activeKey);
    } catch {
      /* Storage disabled */
    }
    const hash = new URLSearchParams(new URL(browserLocation.href).hash.slice(1));
    const callback = stripOAuthCallbackParams(browserLocation.href) || hash.has("state") || hash.has("code");
    if (!callback && preferred === "signed-out") return undefined;
    if (preferred && client.restore && accounts.has(preferred) && !callback) {
      return { session: await restore(preferred) };
    }
    try {
      const result = await client.init();
      if (
        accountCallback(result?.state, preferred, result?.session?.did, () => {
          // A phone may discard the original tab entirely during authorization.
          const added = result!.session!;
          accounts.set(added.did, added.handle || accounts.get(added.did) || "");
          localStorage.setItem(key, JSON.stringify([...accounts]));
        })
      )
        return "account-window" as const;
      return result;
    } catch (error) {
      if (accountCallback((error as { state?: unknown })?.state, preferred)) return "account-window" as const;
      throw error;
    }
  }
  const bootstrap = async () => {
    if (browserLocation.hostname === "localhost") {
      browserLocation.href = browserLocation.href.replace("localhost", "127.0.0.1");
      return;
    }

    const e2e = options.e2e;
    if (e2e?.enabled && e2e.pdsOrigin) {
      const runtime = await e2e.loadRuntime(e2e.pdsOrigin);
      scope = E2E_SCOPE;
      oauthClient = runtime.oauthClient;
      fixtureAgent = runtime.agent;
      const result = await initialize(oauthClient);
      if (result === "account-window") return result;
      if (result?.session) await acceptSession(result.session, runtime.agent);
      else await options.onLoggedOut();
      return;
    }

    scope = await options.loadScope();
    oauthClient = await loadClient({
      clientId:
        browserLocation.hostname === "127.0.0.1"
          ? loopbackClientId(browserLocation, scope)
          : options.clientMetadataUrl || CLIENT_METADATA_URL,
      handleResolver: options.handleResolver || HANDLE_RESOLVER,
    });

    let result: Awaited<ReturnType<typeof initialize>>;
    try {
      result = await initialize(oauthClient);
    } catch (error) {
      clearOAuthCallbackParams();
      logger.warn("OAuth init could not resume a session:", error instanceof Error ? error.message : error);
      await options.onLoggedOut();
      return;
    }
    if (result === "account-window") return result;
    if (result?.session) await acceptSession(result.session);
    else await options.onLoggedOut();
  };

  const signIn = async (handle: string) => {
    if (!oauthClient) throw new Error("OAuth is not ready yet.");
    if (fixtureAgent) localStorage.removeItem(activeKey);
    return oauthClient.signIn(handle, { scope });
  };

  const signOut = async () => {
    try {
      if (session?.signOut) await session.signOut();
      else if (oauthClient?.revoke && did) await oauthClient.revoke(did);
    } catch {
      // Revocation is best-effort; local reload still clears the active view.
    }
    if (did) accounts.delete(did);
    did = null;
    activeAgent = null;
    persist();
    browserLocation.reload();
  };

  const installLoginControls = () => {
    const form = $("#login-form") as HTMLFormElement | null;
    const input = $("#handle") as HTMLInputElement | null;
    const error = $("#login-error") as HTMLElement | null;
    form?.addEventListener("submit", async (event) => {
      event.preventDefault();
      const handle = input?.value.trim() || "";
      if (!handle) return;
      try {
        await signIn(handle);
      } catch (reason) {
        if (error) error.textContent = reason instanceof Error ? reason.message : String(reason);
      }
    });
    const list = $("#handle-suggestions") as HTMLUListElement | null;
    if (input && list)
      installHandleAutocomplete(input, list, options.typeaheadEndpoint, fetchImpl, options.autocompleteDelayMs ?? 200);
  };

  return {
    bootstrap,
    clearOAuthCallbackParams,
    installLoginControls,
    signIn,
    signOut,
    listAccounts,
    addAccount,
    switchAccount,
    removeAccount,
    accountAgent,
  };
}
