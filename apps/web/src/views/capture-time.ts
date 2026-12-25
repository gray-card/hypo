import type { LibraryRecord } from "./library/maintenance-types.ts";

export function captureTime(value: unknown) {
  if (typeof value !== "string") return null;
  const text = value.trim().replace(/^(\d{4}):(\d\d):(\d\d)(?= |T|$)/, "$1-$2-$3");
  const day = text.slice(0, 10);
  if (!/^\d{4}-\d\d-\d\d(?:[T ]\d\d:\d\d.*)?$/.test(text)) return null;
  const midnight = Date.parse(day);
  const time = Date.parse(text);
  if (!Number.isFinite(time) || !Number.isFinite(midnight) || new Date(midnight).toISOString().slice(0, 10) !== day)
    return null;
  return { time, day, dateOnly: text.length === 10 };
}

type Stamp = NonNullable<ReturnType<typeof captureTime>>;

function overlaps(photo: Stamp, from: unknown, through: unknown, ongoing = false) {
  const start = captureTime(from);
  const end = captureTime(through);
  if (!start && !end) return false;
  // An isolated endpoint is evidence for that day, not an unbounded interval.
  if (!start) return end?.day === photo.day && (photo.dateOnly || end.dateOnly || photo.time <= end.time);
  if (!end && !ongoing)
    return photo.day === start.day && (photo.dateOnly || start.dateOnly || photo.time >= start.time);
  if (photo.dateOnly || start.dateOnly || end?.dateOnly) {
    return photo.day >= start.day && (!end || photo.day <= end.day);
  }
  return photo.time >= start.time && (!end || photo.time <= end.time);
}

// Never treat the publication or record creation time as the shutter time.
export function shotDistance(photo: Stamp | null, shot: Stamp | null) {
  if (!photo || !shot || photo.dateOnly || shot.dateOnly) return Infinity;
  const delta = Math.abs(photo.time - shot.time);
  return delta <= 5 * 60_000 ? delta : Infinity;
}

// A batch suggestion must be the unique nearest match in both directions.
// Ties (including stacked exposures) are left for individual review.
export function suggestFrameLinks(shots: readonly LibraryRecord[], dates: ReadonlyMap<string, string>) {
  const photos = Array.from(dates, ([uri, date]) => ({ uri, stamp: captureTime(date) }));
  type Nearest = Map<string, { uri: string | null; distance: number }>;
  const byShot: Nearest = new Map();
  const byPhoto: Nearest = new Map();
  function offer(map: Nearest, key: string, uri: string, distance: number) {
    const best = map.get(key);
    if (!best || distance < best.distance) map.set(key, { uri, distance });
    else if (distance === best.distance) best.uri = null;
  }
  for (const shot of shots) {
    const at = captureTime(shot.value.takenAt);
    if (!at) continue;
    for (const photo of photos) {
      const distance = shotDistance(photo.stamp, at);
      if (!Number.isFinite(distance)) continue;
      offer(byShot, shot.uri, photo.uri, distance);
      offer(byPhoto, photo.uri, shot.uri, distance);
    }
  }
  const links = new Map<string, string>();
  for (const [shot, { uri }] of byShot) if (uri && byPhoto.get(uri)?.uri === shot) links.set(shot, uri);
  return links;
}

export function captureMatches(
  date: string,
  rolls: readonly LibraryRecord[],
  shoots: readonly LibraryRecord[],
  shots: readonly LibraryRecord[],
) {
  const photo = captureTime(date);
  const rollIds = new Set<string>();
  const shootIds = new Set<string>();
  const nearby: { shot: LibraryRecord; delta: number }[] = [];
  if (photo) {
    for (const { uri, value } of rolls) {
      const start = value.partialAt || value.loadedAt;
      const end =
        value.exposedAt ||
        value.unloadedAt ||
        value.finishedAt ||
        value.sentToLabAt ||
        value.developmentStartedAt ||
        value.developedAt;
      if (overlaps(photo, start, end, ["loaded", "partial"].includes(value.status))) rollIds.add(uri);
    }
    for (const { uri, value } of shoots) {
      if (overlaps(photo, value.startedAt, value.endedAt)) {
        shootIds.add(uri);
        for (const roll of value.rolls || []) rollIds.add(roll);
      }
    }
    for (const shot of shots) {
      const taken = captureTime(shot.value.takenAt);
      const delta = shotDistance(photo, taken);
      if (Number.isFinite(delta)) nearby.push({ shot, delta });
      else if ((!photo.dateOnly && !taken?.dateOnly) || taken?.day !== photo.day) continue;
      if (shot.value.roll) rollIds.add(shot.value.roll);
      if (shot.value.shoot) shootIds.add(shot.value.shoot);
    }
    nearby.sort((a, b) => a.delta - b.delta);
  }
  return { photo, rollIds, shootIds, nearby };
}
