import { it, expect } from "vitest";
import { reconcileExchange, type Exchange } from "@hypo/domain";
import { readWorkspace, draftRow } from "../src/linkedWorkspace.ts";
import example from "../fixtures/records/edit-sequence.json";

import { projectRecipe, restoreRecipe } from "@hypo/domain";
import { loadPanproto } from "@hypo/schema-runtime";

const did = "did:plc:example";
const sample = (label: string): Exchange => ({
  $type: "app.graycard.bundle",
  did,
  records: [{ ...draftRow({ ...example, software: label }), rkey: "frame" }],
});
it("reads the shared schema with Panproto and isolates repository identities", async () => {
  expect((await readWorkspace(sample("initial"), did)).size).toBe(1);
  await expect(readWorkspace(sample("other"), "did:plc:another")).rejects.toThrow();
});
it("merges once and preserves concurrent edits", () => {
  const base = sample("base"),
    local = sample("local"),
    peer = sample("peer");
  expect(reconcileExchange(base, peer, base).bundle).toEqual(peer);
  expect(reconcileExchange(peer, peer, base).changed).toEqual([]);
  expect(reconcileExchange(local, peer, base).conflicts).toHaveLength(1);
  expect(reconcileExchange(local, { ...peer, records: [] }, base).bundle).toEqual(local);
  expect(() => reconcileExchange(local, { ...peer, records: peer.records.concat(peer.records) })).toThrow();
});
it("restores a Panproto complement after native toggles and portable insertions", async () => {
  const engine = await loadPanproto();
  const recipe = {
    engine: "graycard",
    subject: example.subject,
    createdAt: example.createdAt,
    schemaVersion: "graycard.edit.v1",
    paramsHash: "old",
    graph: {
      steps: [
        {
          id: "session",
          kind: "graycard.session",
          parameters: [],
          engineData: { state: JSON.stringify({ masks: [{ future: true }] }) },
        },
        {
          id: "operator-7",
          kind: "graycard.operator",
          parameters: [],
          enabled: true,
          engineData: { operator: "7", params: JSON.stringify({ values: { gain: { F32: 0.35 } } }) },
        },
      ],
    },
    sceneGraph: { version: 1, graph: {} },
  };
  const view = projectRecipe(engine, recipe);
  expect(restoreRecipe(engine, view)).toEqual(recipe);
  view.steps[1].enabled = false;
  view.steps.push(...example.steps);
  const next = restoreRecipe(engine, view);
  expect(next).toMatchObject({
    schemaVersion: "graycard.edit.v1",
    sceneGraph: recipe.sceneGraph,
    graph: {
      steps: view.steps,
    },
  });
  expect(next.paramsHash).toBeUndefined();
  expect(restoreRecipe(engine, projectRecipe(engine, next))).toEqual(next);
  expect(() => restoreRecipe(engine, { ...view, steps: view.steps.slice(1) })).toThrow();
});
