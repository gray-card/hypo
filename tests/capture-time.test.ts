import { describe, expect, it } from "vitest";
import { captureMatches, captureTime, shotDistance, suggestFrameLinks } from "../apps/web/src/views/capture-time.ts";
import { captureSuggestions } from "../apps/web/src/views/galleries/capture-suggestions.ts";

const rec = (uri: string, value: Record<string, unknown>) => ({ uri, value });
const time = "2026-01-08T12:00:00Z";
const rolls = [
  rec("r1", { loadedAt: "2026-01-05T00:00:00Z", exposedAt: time }),
  rec("r2", { loadedAt: "2026-01-06T00:00:00Z", status: "partial" }),
  rec("r3", { loadedAt: "2025-01-01T00:00:00Z", status: "archived" }),
  rec("r4", { createdAt: time }),
];
const shoots = [
  rec("s1", { startedAt: time, endedAt: "2026-01-08T13:00:00Z" }),
  rec("s2", { startedAt: "2026-01-08T11:59:00Z" }),
  rec("s3", { createdAt: time }),
];
const shots = [
  rec("near", { roll: "r1", frameNumber: 3, takenAt: "2026-01-08T12:05:00Z" }),
  rec("exact", { roll: "r1", frameNumber: 2, takenAt: "2026-01-08T07:00:00-05:00", shoot: "s1" }),
  rec("other", { roll: "r1", frameNumber: 1, takenAt: time, photo: "another-photo" }),
  rec("late", { roll: "r2", frameNumber: 4, takenAt: "2026-01-08T12:05:01Z" }),
];
describe("capture times", () => {
  it("only suggests mutual nearest links and leaves tied frames and photos for review", () => {
    const dates = new Map([
      ["photo", time],
      ["undated", ""],
      ["next", "2026-01-08T12:05:00Z"],
    ]);
    expect([...suggestFrameLinks(shots, dates)]).toEqual([["near", "next"]]);
    dates.set("duplicate", "2026-01-08T12:05:00Z");
    expect(suggestFrameLinks(shots, dates).size).toBe(0);
  });
  it("keeps overlapping intervals and ranks the exact instant above close shots", () => {
    const result = captureMatches(time, rolls, shoots, shots);
    expect([...result.rollIds]).toEqual(["r1", "r2"]);
    expect([...result.shootIds]).toEqual(["s1", "s2"]);
    expect(result.nearby.map((m) => m.shot.uri)).toEqual(["exact", "other", "near"]);
  });
  it("uses calendar days without silently treating missing times as midnight", () => {
    const result = captureMatches("2026-01-08", rolls, shoots, shots);
    expect(result.shootIds.has("s1")).toBe(true);
    expect(result.nearby).toEqual([]);
    expect(shotDistance(captureTime("2026-01-08"), captureTime("2026-01-08T00:00:00Z"))).toBe(Infinity);
    for (const value of ["", "invalid", "2026-02-30"])
      expect(captureMatches(value, rolls, shoots, shots).rollIds.size).toBe(0);
  });
  it("marks the editor dirty when linking a digital shot without changing capture fields", () => {
    const date = document.createElement("input");
    date.value = time;
    let dirty = false;
    const ui = captureSuggestions({
      date,
      roll: document.createElement("select"),
      shoot: document.createElement("select"),
      frame: document.createElement("input"),
      rolls: [],
      shoots: [],
      shots: [rec("digital", { takenAt: time })],
      photo: "digital-photo",
      markDirty: () => {
        dirty = true;
      },
    });
    expect(dirty).toBe(false);
    ui.links.querySelector("button")!.click();
    expect(dirty).toBe(true);
    expect(ui.pending()?.uri).toBe("digital");
  });
  it("preserves overrides and excludes shots linked elsewhere, with a manual fallback", () => {
    const select = (ids: string[]) => {
      const node = document.createElement("select");
      for (const id of ["", ...ids]) node.add(new Option(id, id));
      return node;
    };
    const date = document.createElement("input");
    date.value = time;
    const roll = select(rolls.map((r) => r.uri));
    roll.value = "r4";
    const shoot = select(shoots.map((s) => s.uri));
    const frame = document.createElement("input");
    const ui = captureSuggestions({
      date,
      roll,
      shoot,
      frame,
      rolls,
      shoots,
      shots,
      photo: "new-photo",
      markDirty: () => {},
    });
    expect(roll.value).toBe("r4");
    expect(roll.options).toHaveLength(4);
    roll.value = "";
    roll.dispatchEvent(new Event("change"));
    expect([...ui.links.querySelectorAll("option")].map((o) => o.value)).toEqual(["", "exact", "near"]);
    const picker = ui.links.querySelector("select")!;
    picker.value = "exact";
    picker.dispatchEvent(new Event("change"));
    ui.links.querySelector("button")!.click();
    expect(ui.pending()?.uri).toBe("exact");
    expect(frame.value).toBe("2");
    expect(roll.value).toBe("r1");
    expect(shoot.value).toBe("s1");
    frame.value = "5";
    frame.dispatchEvent(new Event("input"));
    expect(ui.pending()).toBeUndefined();
    date.value = "";
    date.dispatchEvent(new Event("input"));
    expect(roll.options).toHaveLength(5);
    expect(shoot.options).toHaveLength(4);
    expect(ui.links.querySelector("select")).toBeTruthy();
  });
});
