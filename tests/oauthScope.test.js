import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { OAUTH_SCOPE, WRITTEN_COLLECTIONS, POST_SCOPES, SPACE_SCOPES } from "../src/oauthScope.js";

// vitest runs with cwd at the repo root
const clientMetadata = JSON.parse(readFileSync("public/client-metadata.json", "utf8"));

describe("OAuth scope is granular and minimal", () => {
  it("requests no broad transitional grant", () => {
    expect(OAUTH_SCOPE).not.toContain("transition:generic");
    expect(OAUTH_SCOPE).not.toContain("transition:");
  });

  it("starts with the base atproto scope and grants blob uploads", () => {
    const toks = OAUTH_SCOPE.split(" ");
    expect(toks[0]).toBe("atproto");
    expect(toks).toContain("blob:*/*");
  });

  it("has exactly one repo scope per written collection, and nothing else", () => {
    const repoScopes = OAUTH_SCOPE.split(" ").filter((s) => s.startsWith("repo:"));
    expect(repoScopes.sort()).toEqual(
      [
        ...WRITTEN_COLLECTIONS.map((c) => `repo:${c}`),
        ...POST_SCOPES,
        "repo:app.graycard.edit.sequence?action=create",
      ].sort(),
    );
  });

  it("only ever requests write on our own namespace + the grain collections we integrate with", () => {
    for (const c of WRITTEN_COLLECTIONS) {
      expect(
        c === "social.grain.gallery" ||
          c === "social.grain.photo" ||
          c === "social.grain.gallery.item" ||
          c === "social.grain.photo.exif" ||
          c.startsWith("app.graycard."),
      ).toBe(true);
    }
  });

  it("limits post writes and space access", () => {
    expect(POST_SCOPES).toEqual([
      "repo:app.bsky.feed.post?action=create",
      "repo:app.zeens.post?action=create",
      "repo:app.zeens.postMeta?action=create",
      "repo:blue.flashes.photo.exif?action=create",
    ]);
    expect(SPACE_SCOPES).toHaveLength(4);
    expect(SPACE_SCOPES[3]).toBe(
      "space:app.graycard.photo.destinations?authority=self&skey=self&manage=create&action=read_self&action=create&collection=app.graycard.photo.destination",
    );
    for (const scope of SPACE_SCOPES) {
      expect(OAUTH_SCOPE.split(" ")).toContain(scope);
      expect(scope).not.toMatch(/space:\*|collection=\*|action=delete/);
    }
  });

  it("never requests rpc / identity / account scopes", () => {
    for (const bad of ["rpc:", "identity:", "account:"]) expect(OAUTH_SCOPE).not.toContain(bad);
  });

  it("grants the canonical process records and excludes removed experimental collections", () => {
    expect(WRITTEN_COLLECTIONS).toContain("app.graycard.process.renderSession");
    expect(WRITTEN_COLLECTIONS).not.toContain("app.graycard.process.captureSession");
    expect(WRITTEN_COLLECTIONS).not.toContain("app.graycard.process.digitalSession");
    expect(WRITTEN_COLLECTIONS).not.toContain("app.graycard.photo.derivative");
  });

  it("the static client-metadata.json declares exactly this scope", () => {
    // (run `node scripts/gen-client-metadata.mjs` if this drifts)
    expect(clientMetadata.scope).toBe(OAUTH_SCOPE);
  });
});
