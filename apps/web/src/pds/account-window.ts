// BrowserOAuthClient's popup mode revokes a session if the opener does not
// acknowledge it within 500ms. Mobile browsers can suspend that tab for much
// longer. Use the SDK's ordinary redirect flow in a separate window instead.
// Only a public DID crosses windows. The SDK validates OAuth state, handles
// the callback and keeps the credentials in its own session store.
const prefix = "hypo:add-account:";
const lifetime = 10 * 60_000;

export async function requestAccount(
  owner: string,
  authorize: (state: string) => Promise<URL>,
  signal?: AbortSignal,
): Promise<string> {
  signal?.throwIfAborted();
  const state = prefix + crypto.randomUUID();
  const popup = window.open("about:blank", "_blank", "width=600,height=650");
  if (!popup) throw new Error("Allow pop-ups for Hypo, then try signing in again.");
  popup.opener = null;
  const listeners = new AbortController();
  try {
    localStorage.setItem(state, JSON.stringify({ owner, expires: Date.now() + lifetime }));
    const url = await authorize(state);
    signal?.throwIfAborted();
    popup.location.replace(url.href);
    return await new Promise<string>((resolve, reject) => {
      const check = () => {
        const result = localStorage.getItem(state);
        if (result?.startsWith("did:")) resolve(result);
        else if (result === "failed") reject(new Error("Sign-in didn’t finish. Please try again."));
      };
      const cancel = () => reject(new Error("Sign-in cancelled."));
      const timer = setTimeout(() => {
        check();
        reject(new Error("Sign-in expired. Please try again."));
      }, lifetime);
      const options = { signal: listeners.signal };
      listeners.signal.addEventListener("abort", () => clearTimeout(timer));
      signal?.addEventListener("abort", cancel, options);
      window.addEventListener("storage", check, options);
      window.addEventListener("pageshow", check, options);
      document.addEventListener("visibilitychange", check, options);
      check();
    });
  } finally {
    listeners.abort();
    localStorage.removeItem(state);
    popup.close();
  }
}

export function accountCallback(state: unknown, owner: string | null, id?: string, remember?: () => void) {
  if (typeof state !== "string" || !state.startsWith(prefix)) return false;
  const stored = localStorage.getItem(state);
  const request = stored?.startsWith("{") ? JSON.parse(stored) : null;
  const accepted = id && request && request.owner === owner && request.expires >= Date.now();
  if (accepted) remember?.();
  if (request) localStorage.setItem(state, accepted ? id : "failed");
  document.body.textContent = accepted
    ? "Account added. Return to Hypo."
    : "Sign-in didn’t finish. Return to Hypo and try again.";
  window.close();
  return true;
}
