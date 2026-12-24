const SESSION_KEY = "hypo:e2e-session";

async function payload(response) {
  if (response.status === 204 || response.headers.get("content-length") === "0") return {};
  return response.json();
}

async function xrpc(origin, method, { params, body, headers, signal } = {}) {
  const url = new URL(`/xrpc/${method}`, origin);
  for (const [key, value] of Object.entries(params || {})) {
    if (value !== undefined && value !== null) url.searchParams.set(key, String(value));
  }
  const response = await fetch(url, {
    method: body === undefined ? "GET" : "POST",
    headers: body === undefined ? headers : { "content-type": "application/json", ...headers },
    body: body === undefined ? undefined : JSON.stringify(body),
    signal,
  });
  const data = await payload(response);
  if (!response.ok) {
    const error = new Error(data?.message || `Fixture PDS request failed with ${response.status}`);
    Object.assign(error, data, { status: response.status });
    throw error;
  }
  return { data };
}

function sessionFor(value) {
  return {
    did: value.did,
    handle: value.handle,
    async signOut() {
      localStorage.removeItem(SESSION_KEY);
      localStorage.removeItem(SESSION_KEY + ":" + value.did);
    },
  };
}

function createOAuthClient(pdsOrigin) {
  return {
    async authorize(handle, { state }) {
      const result = await xrpc(pdsOrigin, "com.atproto.identity.resolveHandle", { params: { handle } });
      const code = crypto.randomUUID();
      localStorage.setItem("fixture:callback:" + code, JSON.stringify({ state, handle, did: result.data.did }));
      return new URL("/#code=" + code + "&state=fixture", location.origin);
    },
    async init() {
      const code = new URLSearchParams(location.hash.slice(1)).get("code");
      if (code) {
        const key = "fixture:callback:" + code;
        const { state, ...value } = JSON.parse(localStorage.getItem(key));
        localStorage.removeItem(key);
        history.replaceState(null, "", "/");
        localStorage.setItem(SESSION_KEY + ":" + value.did, JSON.stringify(value));
        return { session: sessionFor(value), state };
      }
      try {
        const stored = JSON.parse(localStorage.getItem(SESSION_KEY) || "null");
        // Match BrowserOAuthClient.init(): no saved session returns undefined.
        return stored?.did ? { session: sessionFor(stored) } : undefined;
      } catch {
        localStorage.removeItem(SESSION_KEY);
        return undefined;
      }
    },
    async restore(did) {
      const value = JSON.parse(localStorage.getItem(SESSION_KEY + ":" + did) || "null");
      if (!value) throw new Error("Sign in again.");
      return sessionFor(value);
    },
    async signIn(handle) {
      const result = await xrpc(pdsOrigin, "com.atproto.identity.resolveHandle", {
        params: { handle },
      });
      const value = { did: result.data.did, handle };
      localStorage.setItem(SESSION_KEY + ":" + value.did, JSON.stringify(value));
      localStorage.setItem(SESSION_KEY, JSON.stringify(value));
      location.reload();
    },
    async revoke(did) {
      localStorage.removeItem(SESSION_KEY + ":" + did);
    },
  };
}

function createAgent(pdsOrigin) {
  const query =
    (method) =>
    (input, options = {}) =>
      xrpc(pdsOrigin, method, { params: input, signal: options.signal || input.signal });
  const procedure =
    (method) =>
    (input, options = {}) =>
      xrpc(pdsOrigin, method, { body: input, signal: options.signal || input.signal });

  return {
    sessionManager: { fetchHandler: (path, init) => fetch(new URL(path, pdsOrigin), init) },
    com: {
      atproto: {
        repo: {
          describeRepo: query("com.atproto.repo.describeRepo"),
          listRecords: query("com.atproto.repo.listRecords"),
          getRecord: query("com.atproto.repo.getRecord"),
          createRecord: procedure("com.atproto.repo.createRecord"),
          putRecord: procedure("com.atproto.repo.putRecord"),
          deleteRecord: procedure("com.atproto.repo.deleteRecord"),
          applyWrites: procedure("com.atproto.repo.applyWrites"),
          async uploadBlob(bytes, options = {}) {
            const response = await fetch(new URL("/xrpc/com.atproto.repo.uploadBlob", pdsOrigin), {
              method: "POST",
              headers: { "content-type": options.encoding || "application/octet-stream" },
              body: bytes,
              signal: options.signal,
            });
            const data = await payload(response);
            if (!response.ok) {
              const error = new Error(data?.message || `Fixture blob upload failed with ${response.status}`);
              Object.assign(error, data, { status: response.status });
              throw error;
            }
            return { data };
          },
        },
        sync: {
          getLatestCommit: query("com.atproto.sync.getLatestCommit"),
          async getBlob(input, options = {}) {
            const response = await fetch(
              `${pdsOrigin}/xrpc/com.atproto.sync.getBlob?${new URLSearchParams(input).toString()}`,
              { signal: options.signal || input.signal },
            );
            if (!response.ok) throw new Error(`Fixture blob read failed with ${response.status}`);
            return { data: new Uint8Array(await response.arrayBuffer()) };
          },
        },
      },
    },
  };
}

export function createE2ERuntime({ pdsOrigin }) {
  return {
    agent: createAgent(pdsOrigin),
    oauthClient: createOAuthClient(pdsOrigin),
  };
}
