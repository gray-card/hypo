// The AT Protocol clients still use Zod 3. Bound collections *before* the
// client can allocate a validation issue for every member of a response.
function checkCollections(value: unknown): void {
  const stack = [value];
  let remaining = 65536;
  while (stack.length) {
    const item = stack.pop();
    if (!item || typeof item !== "object") continue;
    if (Array.isArray(item) && item.length > 4096) throw new RangeError("AT Protocol array is too large.");
    for (const child of Object.values(item)) {
      if (--remaining < 0) throw new RangeError("AT Protocol response has too many fields.");
      if (child && typeof child === "object") stack.push(child);
    }
  }
}

export const checkedFetch: typeof fetch = async (input, init) => {
  const response = await fetch(input, init);
  const type = response.headers.get("content-type")?.split(";")[0]?.trim().toLowerCase();
  if (!response.body || !type?.endsWith("json")) return response;

  // Leave the original Response (URL, headers, status and body) for the SDK.
  const reader = response.clone().body!.getReader();
  const decoder = new TextDecoder();
  let remaining = 16 * 1024 * 1024;
  let text = "";
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    if ((remaining -= value.byteLength) < 0) {
      void reader.cancel();
      void response.body.cancel();
      throw new RangeError("AT Protocol JSON response exceeds 16 MiB.");
    }
    text += decoder.decode(value, { stream: true });
  }
  if (text.trim()) {
    try {
      checkCollections(JSON.parse(text + decoder.decode()));
    } catch (error) {
      // Preserve SDK handling of malformed JSON and non-JSON error pages.
      if (!(error instanceof SyntaxError)) throw error;
    }
  }
  return response;
};
