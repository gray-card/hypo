import { mkdtempSync, mkdirSync, rmSync, writeFileSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { breakingChangesBelongOnlyToAddedNsids, verifyAddedEntries } from "../scripts/panproto-pr-compat.mjs";

const added = { type: "added_nsid", nsid: "app.graycard.print.exposurePlan" };

it("accepts required record-body and nested-definition fields inside a new NSID", () => {
  expect(
    breakingChangesBelongOnlyToAddedNsids({
      non_breaking: [added],
      breaking: [
        { vertex_id: "app/graycard/print/exposurePlan.json::app.graycard.print.exposurePlan:body" },
        { vertex_id: "app/graycard/print/exposurePlan.json::app.graycard.print.exposurePlan#selection" },
      ],
    }),
  ).toBe(true);
});

it("rejects a breaking change to an existing NSID, even alongside a new record", () => {
  expect(
    breakingChangesBelongOnlyToAddedNsids({
      non_breaking: [added],
      breaking: [
        { vertex_id: "app/graycard/print/exposurePlan.json::app.graycard.print.exposurePlan#selection" },
        { vertex_id: "app/graycard/rule/batch.json::app.graycard.rule.batch:body" },
      ],
    }),
  ).toBe(false);
});

it("does not mistake a similarly prefixed existing NSID for the new one", () => {
  expect(
    breakingChangesBelongOnlyToAddedNsids({
      non_breaking: [added],
      breaking: [{ vertex_id: "path::app.graycard.print.exposurePlanLegacy:body" }],
    }),
  ).toBe(false);
});

it("accepts an unclassified entries change only when isolated additions reproduce it and existing edits pass", ({
  onTestFinished,
}) => {
  const dir = mkdtempSync(join(tmpdir(), "hypo-entries-"));
  onTestFinished(() => rmSync(dir, { recursive: true, force: true }));
  const base = join(dir, "base");
  const head = join(dir, "head");
  mkdirSync(base);
  mkdirSync(head);
  writeFileSync(join(base, "existing.json"), '{"id":"existing"}');
  writeFileSync(join(head, "existing.json"), '{"id":"existing","changed":true}');
  writeFileSync(join(head, "new.json"), JSON.stringify({ id: added.nsid }));
  const report = {
    non_breaking: [added],
    breaking: [
      { type: "required_edge_added", vertex_id: "new.json::app.graycard.print.exposurePlan:body" },
      { type: "unclassified_change", category: "entries", count: 1 },
    ],
  };
  const verify = (name, findings, status) =>
    verifyAddedEntries(report, base, head, join(dir, name), (from, to) => {
      if (from === base) {
        expect(readFileSync(join(to, "existing.json"), "utf8")).toEqual(
          readFileSync(join(base, "existing.json"), "utf8"),
        );
        expect(readFileSync(join(to, "new.json"), "utf8")).toEqual(readFileSync(join(head, "new.json"), "utf8"));
        return { status: 1, stdout: JSON.stringify({ breaking: findings }) };
      }
      expect(to).toBe(head);
      return { status };
    });
  expect(verify("compatible", report.breaking, 0)).toBe(true);
  expect(verify("incompatible", report.breaking, 1)).toBe(false);
  expect(verify("different", report.breaking.slice(0, 1), 0)).toBe(false);
  expect(verify("failed", report.breaking, 2)).toBe(false);
});
