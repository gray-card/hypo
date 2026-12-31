import { describe, expect, it } from "vitest";
import { captureMatches, captureTime, shotDistance, suggestFrameLinks } from "../apps/web/src/views/capture-time.ts";
import { captureSuggestions } from "../apps/web/src/views/galleries/capture-suggestions.ts";

import { gallerySuggestions, photoSuggestions, shotExif } from "../apps/web/src/views/galleries/metadata-matches.ts";
import { rollReason } from "../apps/web/src/views/library/session-matches.ts";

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
  it("requires a reviewed replacement and detects a concurrent change to the old link", () => {
    const shot = rec("shot", { photo: "old", roll: "r1", frameNumber: 1, takenAt: time });
    const roll = document.createElement("select");
    roll.add(new Option("Roll", "r1"));
    const frame = document.createElement("input");
    frame.value = "1";
    const ui = captureSuggestions({
      roll,
      frame,
      shoot: document.createElement("select"),
      date: document.createElement("input"),
      shoots: [],
      rolls,
      shots: [shot],
      photosByUri: new Map([["old", rec("old", { alt: "Other scan" })]]),
      photo: "new",
      markDirty: () => {},
    });
    expect(ui.links.textContent).toContain("Other scan");
    expect(ui.pending()).toBeUndefined();
    ui.links.querySelector("button")!.click();
    expect(ui.pending()).toBe(shot);
    expect(shot.value.photo).toBe("old");
    expect(() => ui.check()).not.toThrow();
    shot.value.photo = "third";
    expect(() => ui.check()).toThrow(/changed/);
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
    // The chosen shoot and roll still constrain each other after clearing the date.
    expect(roll.options).toHaveLength(2);
    expect(shoot.options).toHaveLength(2);
    ui.rollControls.querySelector("button")!.click();
    ui.shootControls.querySelector("button")!.click();
    expect(roll.options).toHaveLength(5);
    expect(shoot.options).toHaveLength(4);
    expect(ui.links.querySelector("select")).toBeTruthy();
  });
});
describe("metadata suggestions", () => {
  it("matches without a timestamp and rules out conflicting gear or a frame linked elsewhere", () => {
    const v = { roll: "r1", frameNumber: 4, shotAtIso: 400, aperture: "f/8", shutterSpeed: "1/125s" };
    expect(shotExif(v)).toMatchObject({ iSO: "400", fNumber: "8", exposureTime: "1/125", dateTimeOriginal: "" });
    const choices = photoSuggestions(
      "",
      rolls,
      shoots,
      [rec("right", v), rec("wrong", { ...v, camera: "other" }), rec("used", { ...v, photo: "taken" })],
      { photo: "free", roll: "r1", frame: "4", shoot: "" },
      { iso: "400", aperture: "8", shutter: "0.008", cameras: ["cam"] },
    );
    expect(choices.results.map((r) => r.shot.uri)).toEqual(["right"]);
  });
  it("uses photographic milestones, not record creation dates", () => {
    expect(rollReason("development", rolls[3], time, "")).toBe("");
    expect(rollReason("shoot", rolls[0], time, time)).toBe("Loaded during shoot");
    expect(rollReason("digitization", rec("film", { developedAt: "2026-01-12" }), time, "")).toBe("");
    expect(rollReason("digitization", rec("film", { developedAt: "2026-01-05" }), time, "")).toBe(
      "Developed 2026-01-05",
    );
  });
});

describe("gallery capture metadata", () => {
  const photo = (uri: string, dateTimeOriginal: string) => ({
    photo: rec(uri, {}),
    exif: rec(uri + "-exif", { dateTimeOriginal }),
  });
  const dated = [
    rec("early", { partialAt: "2026-01-07", exposedAt: "2026-01-09", camera: "a", shotAtIso: 100 }),
    rec("overlap", { loadedAt: "2026-01-08", unloadedAt: "2026-01-10", camera: "b", shotAtIso: 400 }),
    rec("between", { loadedAt: "2026-01-11", exposedAt: "2026-01-12" }),
    rec("late", { loadedAt: "2026-01-13", exposedAt: "2026-01-14" }),
  ];
  it("combines actual capture dates, keeping overlaps and excluding intervening rolls", () => {
    const gallery = [photo("first", "2026:01:08 15:45:00"), photo("second", "2026-01-14"), photo("none", "")];
    const matches = gallerySuggestions(gallery, dated, [], []);
    expect([...matches.roll.ids]).toEqual(["early", "overlap", "late"]);
    expect([...matches.byPhoto.get("first")!]).toEqual(["early", "overlap"]);
    expect([...matches.byPhoto.get("second")!]).toEqual(["late"]);
  });
  it("honors saved links and distinguishes overlapping dates by known camera and ISO", () => {
    const selection = photo("first", time);
    const gallery = [{ ...selection, hints: { cameras: ["b"], iso: "400" } }];
    expect([...gallerySuggestions(gallery, dated, [], []).roll.ids]).toEqual(["overlap"]);
    const existing = rec("linked", { photo: "first", roll: "late" });
    expect([...gallerySuggestions(gallery, dated, [], [existing]).roll.ids]).toEqual(["late"]);
    expect([...gallerySuggestions([{ ...selection, roll: "early" }], dated, [], []).roll.ids]).toEqual(["early"]);
  });
  it("uses linked shoots and shot metadata when timing is incomplete, keeping the full fallback", () => {
    expect(gallerySuggestions([photo("invalid", "2026-02-30")], dated, [], []).roll.ids.size).toBe(0);
    expect(gallerySuggestions([photo("unknown", "")], dated, [], []).roll.ids.size).toBe(0);
    const shoot = rec("s", { rolls: ["late"] });
    expect([...gallerySuggestions([{ ...photo("a", ""), shoot: "s" }], dated, [shoot], []).roll.ids]).toEqual(["late"]);
    const scan = { ...photo("b", ""), hints: { aperture: "8", shutter: "1/60" } };
    const shot = rec("shot", { aperture: "f/8", shutterSpeed: "1/60s", roll: "between" });
    expect([...gallerySuggestions([scan], dated, [], [shot]).roll.ids]).toEqual(["between"]);
  });
});
