import { afterEach, expect, it, vi } from "vitest";
import { checkedFetch } from "../packages/pds/src/checked-fetch";

afterEach(() => {
  vi.unstubAllGlobals();
});

it("keeps OAuth response headers and the original readable body", async () => {
  const data = { keys: [{ kid: "test" }] };
  const response = Response.json(data, { headers: { "DPoP-Nonce": "nonce" } });
  vi.stubGlobal("fetch", vi.fn().mockResolvedValue(response));
  const result = await checkedFetch("https://server.test/");
  expect(result).toBe(response);
  expect(result.headers.get("DPoP-Nonce")).toBe("nonce");
  expect(await result.json()).toEqual(data);
});

it("bounds individual and aggregate collections before client validation", async () => {
  for (const rows of [Array(4097).fill(null), Array(64).fill(Array(1024).fill(null))]) {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(
        new Response(JSON.stringify({ rows }), {
          headers: { "Content-Type": "application/jwk-set+json; charset=utf-8" },
        }),
      ),
    );
    await expect(checkedFetch("https://server.test/")).rejects.toThrow(RangeError);
  }
});

it("leaves blob downloads alone", async () => {
  const response = new Response(new Uint8Array([1, 2, 3]));
  vi.stubGlobal("fetch", vi.fn().mockResolvedValue(response));
  expect(await checkedFetch("https://server.test/")).toBe(response);
  expect(response.bodyUsed).toBe(false);
});
