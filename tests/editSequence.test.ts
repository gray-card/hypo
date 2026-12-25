import { describe, it, expect } from "vitest";
import { readSequence, editDifference, branchSequence } from "@hypo/domain";
import example from "../fixtures/records/edit-sequence.json";

describe("Digital edit sequence", () => {
  it("freezes selections and retains independent branches", () => {
    const source = readSequence(example);
    const branch = branchSequence(source, "at://did:plc:test/app.graycard.edit.revision/a");
    branch.steps[0].parameters[0].value = 2;
    expect(editDifference(source, branch).changed).toEqual(["light"]);
    expect(source.steps[0].parameters[0].value).toBe(-1);
  });
  it("rejects duplicate IDs, bad masks and forward dependencies", () => {
    const step = example.steps[0];
    const read = (steps: unknown[]) => readSequence({ ...example, steps });
    expect(() => read([step, step])).toThrow();
    expect(() => read([{ ...step, dependsOn: ["next"] }])).toThrow();
    expect(() =>
      read([{ ...step, selectionSnapshot: { basis: "input", bbox: { x: 9, y: 0, w: 1000000, h: 800 } } }]),
    ).toThrow();
  });
});

it("requires the dedicated publish action even with a hand-built bulk import", async () => {
  const { diffBundle, pruneCandidates, writeBundle } = await import("../src/import.js");
  const record = { collection: example.$type, value: example, rkey: "abc" };
  const agent = {};
  expect((await diffBundle(agent, "did:plc:test", [record]))[0].skip).toBe(true);
  expect(await pruneCandidates(agent, "did:plc:test", [record])).toEqual([]);
  const plan = ["create", "update", "delete"].map((status) => ({ ...record, status }));
  const results = await writeBundle(agent, "did:plc:test", plan, () => {});
  expect(results.map((r) => r.result)).toEqual(["skipped", "skipped", "skipped"]);
});
