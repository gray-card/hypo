import { el, type checkList, type dateTimeRange } from "@hypo/ui";
import { captureTime } from "../capture-time.ts";
import type { LibraryRecord } from "./maintenance-types.ts";

type Stage = "shoot" | "development" | "digitization";
type List = ReturnType<typeof checkList>;
type Timing = ReturnType<typeof dateTimeRange>;

export function rollReason(stage: Stage, roll: LibraryRecord, start: string, end: string, cameras: string[] = []) {
  const v = roll.value;
  const a = captureTime(start),
    b = captureTime(end);
  if (a && b && b.time < a.time) return "";
  const from = a || b,
    through = b || a;
  const loaded = captureTime(v.loadedAt);
  const exposed = captureTime(v.exposedAt || v.unloadedAt || v.finishedAt);
  const developed = captureTime(v.developedAt);
  const before = (date: typeof a) =>
    date && through && (date.dateOnly ? date.day > through.day : date.time > through.time);
  if (before(loaded)) return "";
  if (stage === "shoot") {
    if (cameras.length && v.camera && !cameras.includes(v.camera)) return "";
    const last = exposed || developed;
    if (last && from && (last.dateOnly ? last.day < from.day : last.time < from.time)) return "";
    if (from && loaded && (last || ["partial", "loaded"].includes(v.status) || loaded.day === from.day))
      return "Loaded during shoot";
    if (v.camera && cameras.includes(v.camera)) return "Same camera";
    return "";
  }
  if (!from || !through || before(exposed)) return "";
  const milestone = stage === "development" ? developed : captureTime(v.scannedAt);
  if (milestone && milestone.day >= from.day && milestone.day <= through.day)
    return stage === "development" ? "Developed that day" : "Scanned that day";
  if (stage === "digitization" && before(developed)) return "";
  const prior = stage === "development" ? exposed : developed;
  if (!prior || (stage === "development" && developed && developed.time < from.time)) return "";
  return (stage === "development" ? "Exposed " : "Developed ") + prior.day;
}

// Keep the checkbox nodes (including locked and manually selected items) intact.
// Never treat a record's insertion timestamp as a date of photographic work.
export function suggestSessionRolls(
  stage: Stage,
  rolls: readonly LibraryRecord[],
  list: List,
  timing: Timing,
  options: { cameras?: List; unknown?: HTMLInputElement } = {},
) {
  const rows = list.inputs.map((input, index) => ({
    input,
    roll: rolls[index],
    row: input.closest("label")!,
    note: el("small", { class: "muted" }),
  }));
  if (!rows.length) return;
  function update() {
    const start = timing.start.input.disabled ? "" : timing.start.input.value;
    const end = timing.end.input.disabled ? "" : timing.end.input.value;
    const cameras = options.cameras?.inputs.filter((i) => i.checked).map((i) => i.value);
    const sorted = rows
      .map(({ roll, row, input, note }) => {
        const reason = rollReason(stage, roll, start, end, cameras);
        note.textContent = reason;
        if (reason) row.append(note);
        else note.remove();
        const date =
          stage === "shoot"
            ? roll.value.loadedAt
            : stage === "development"
              ? roll.value.exposedAt
              : roll.value.developedAt;
        const rank = input.checked ? 3 : reason.endsWith("that day") ? 2 : reason ? 1 : 0;
        return { row, rank, time: rank === 1 ? captureTime(date)?.time || 0 : 0 };
      })
      .sort((a, b) => b.rank - a.rank || b.time - a.time);
    if (sorted.some(({ row }, i) => list.node.children[i] !== row)) list.node.append(...sorted.map(({ row }) => row));
  }
  for (const input of [timing.start.input, timing.end.input]) input.addEventListener("input", update);
  for (const input of options.cameras?.inputs || []) input.addEventListener("change", update);
  options.unknown?.addEventListener("change", update);
  update();
}
