import { captureMatches, captureTime } from "../capture-time.ts";
import type { LibraryRecord, LibraryValue } from "../library/maintenance-types.ts";

export interface PhotoHints {
  cameras?: string[];
  lenses?: string[];
  filmBack?: string;
  iso?: string;
  aperture?: string;
  shutter?: string;
}

function seconds(raw: string) {
  const [a, b] = String(raw || "")
    .trim()
    .replace(/s$/i, "")
    .split("/");
  return Number(a) / (b == null ? 1 : Number(b));
}

export function shotExif(shot: LibraryValue) {
  const shutter = String(shot.shutterSpeed || "")
    .trim()
    .replace(/s$/i, "");
  const aperture = String(shot.aperture || "")
    .trim()
    .replace(/^[fƒ]\/?/i, "");
  const stamp = captureTime(shot.takenAt);
  return {
    exposureTime:
      /^([0-9]+(\.[0-9]+)?|[0-9]+\/[0-9]+)$/.test(shutter) && Number.isFinite(seconds(shutter)) && seconds(shutter) > 0
        ? shutter
        : "",
    fNumber: /^\d+(\.\d+)?$/.test(aperture) && Number(aperture) > 0 ? aperture : "",
    iSO: Number.isInteger(shot.shotAtIso) && shot.shotAtIso > 0 ? String(shot.shotAtIso) : "",
    dateTimeOriginal: stamp && !stamp.dateOnly ? (shot.takenAt as string) : "",
  };
}

// Compare only values known on both sides. Unknown gear is not a mismatch.
function evidence(v: LibraryValue, hints: PhotoHints) {
  const reasons: string[] = [];
  let conflict = false;
  function compare(label: string, expected: string[] | undefined, actual: string[]) {
    if (!expected?.length || !actual?.length) return;
    if (actual.some((id) => expected.includes(id))) reasons.push(label);
    else conflict = true;
  }
  compare("camera", hints.cameras, v.camera ? [v.camera] : v.cameras);
  compare("lens", hints.lenses, v.lens ? [v.lens] : v.lenses);
  compare("film back", hints.filmBack ? [hints.filmBack] : [], v.filmBack ? [v.filmBack] : v.filmBacks);
  const exif = shotExif(v);
  for (const [label, a, b] of [
    ["ISO", Number(hints.iso), Number(exif.iSO)],
    ["aperture", Number(hints.aperture), Number(exif.fNumber)],
    ["shutter", seconds(hints.shutter || ""), seconds(exif.exposureTime)],
  ] as const) {
    if (!a || !b) continue;
    if (Math.abs(a - b) <= 0.001 * b) reasons.push(label);
    else conflict = true;
  }
  return { reasons, conflict };
}

export function photoSuggestions(
  date: string,
  rolls: readonly LibraryRecord[],
  shoots: readonly LibraryRecord[],
  shots: readonly LibraryRecord[],
  selected: { roll: string; shoot: string; frame: string; photo: string },
  hints: PhotoHints,
  photosByUri?: ReadonlyMap<string, LibraryRecord>,
) {
  // Offer an explicit replacement for a missing photo or an exact frame.
  // Other occupied shots are still reachable via Show all shots.
  const available = shots.filter(
    ({ value }) =>
      !value.photo ||
      value.photo === selected.photo ||
      (photosByUri &&
        (!photosByUri.has(value.photo) ||
          (selected.roll &&
            value.roll === selected.roll &&
            selected.frame &&
            value.frameNumber === Number(selected.frame)))),
  );
  const times = captureMatches(date, rolls, shoots, available);
  const distances = new Map(times.nearby.map(({ shot, delta }) => [shot.uri, delta]));
  const rollSet = new Set<string>(),
    shootSet = new Set<string>();
  const relatedRolls = new Set<string>(),
    relatedShoots = new Set<string>();
  const byRoll = new Map(rolls.map((r) => [r.uri, r.value]));
  for (const s of shoots) {
    if (selected.roll && s.value.rolls?.includes(selected.roll)) relatedShoots.add(s.uri);
    if (s.uri === selected.shoot) for (const id of s.value.rolls || []) relatedRolls.add(id);
  }
  const results = [];
  for (const shot of available) {
    const v = shot.value;
    const roll = byRoll.get(v.roll);
    const linked = v.photo === selected.photo;
    const rollMatch = !!selected.roll && v.roll === selected.roll;
    const shootMatch = !!selected.shoot && v.shoot === selected.shoot;
    const frameMatch = !!selected.frame && Number(selected.frame) === v.frameNumber;
    if (rollMatch && v.shoot) relatedShoots.add(v.shoot);
    if (shootMatch && v.roll) relatedRolls.add(v.roll);
    const { reasons, conflict } = evidence(
      {
        ...v,
        camera: v.camera || roll?.camera,
        filmBack: v.filmBack || roll?.filmBack,
        shotAtIso: v.shotAtIso || roll?.shotAtIso,
      },
      hints,
    );
    const delta = distances.get(shot.uri);
    const taken = captureTime(v.takenAt);
    const sameDay = times.photo && taken && (times.photo.dateOnly || taken.dateOnly) && taken.day === times.photo.day;
    const wrongTime = times.photo && taken && !sameDay && delta == null;
    if (
      !linked &&
      (conflict ||
        (selected.roll && !rollMatch) ||
        (selected.shoot && v.shoot && !shootMatch) ||
        (selected.frame && v.frameNumber && !frameMatch) ||
        (wrongTime && !(rollMatch && frameMatch)))
    )
      continue;
    if (delta != null) reasons.unshift(delta === 0 ? "Exact time" : Math.ceil(delta / 1000) + "s apart");
    else if (sameDay) reasons.unshift("Same day");
    if (frameMatch) reasons.push("frame");
    if (rollMatch) reasons.push("roll");
    if (shootMatch) reasons.push("shoot");
    if (!linked && delta == null && !sameDay && !rollMatch && !shootMatch && reasons.length < 2) continue;
    if (v.roll) rollSet.add(v.roll);
    if (v.shoot) shootSet.add(v.shoot);
    results.push({
      shot,
      delta,
      reason: linked ? "Already linked" : reasons.join(", "),
      score:
        (linked ? 100 : 0) +
        (rollMatch && frameMatch ? 50 : 0) +
        (delta != null ? 20 : sameDay ? 10 : 0) +
        reasons.length,
    });
  }
  results.sort((a, b) => b.score - a.score || (a.delta ?? Infinity) - (b.delta ?? Infinity));
  function choices(
    records: readonly LibraryRecord[],
    dated: Set<string>,
    related: Set<string>,
    fromShot: Set<string>,
    noun: string,
  ) {
    const compatible = records.filter((r) => !evidence(r.value, hints).conflict);
    const matches = (ids: Set<string>) => compatible.filter((r) => ids.has(r.uri));
    const both = matches(related).filter((r) => dated.has(r.uri));
    if (both.length) return { ids: new Set(both.map((r) => r.uri)), reason: noun + " and date" };
    if (matches(related).length) return { ids: new Set(matches(related).map((r) => r.uri)), reason: noun };
    if (matches(dated).length) return { ids: new Set(matches(dated).map((r) => r.uri)), reason: "date" };
    if (fromShot.size) return { ids: fromShot, reason: "shot" };
    if (!times.photo) {
      for (const r of compatible) if (evidence(r.value, hints).reasons.length) fromShot.add(r.uri);
    }
    return { ids: fromShot, reason: "gear" };
  }
  return {
    available,
    results,
    roll: choices(rolls, times.rollIds, relatedRolls, rollSet, "shoot"),
    shoot: choices(shoots, times.shootIds, relatedShoots, shootSet, "roll"),
  };
}
