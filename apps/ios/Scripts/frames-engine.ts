import { inferFrameShoots } from "../../../packages/domain/src/frames.ts";

export function group(archive: string, sensitivity: "conservative" | "balanced" | "detailed", useLocation: boolean) {
  const { frames } = JSON.parse(archive);
  return JSON.stringify(
    inferFrameShoots(frames, { sensitivity, useLocation }).clusters.map((cluster) => ({
      lines: cluster.frames.map((frame) => frame.line),
      boundaryBefore: cluster.boundaryBefore,
    })),
  );
}
