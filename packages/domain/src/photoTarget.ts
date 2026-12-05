import type { AppGraycardPhotoLinkPhotoTarget } from "@hypo/lexicon";

export type PhotoTarget = AppGraycardPhotoLinkPhotoTarget;

export function photoTargetKey(target: PhotoTarget): string {
  return JSON.stringify([target.source, target.selector, target.blobCid, target.blobOwner]);
}

export function reconcilePhotoTarget(
  saved: PhotoTarget,
  current: readonly PhotoTarget[],
): { state: "available" | "moved" | "unavailable"; target?: PhotoTarget } {
  const sameSource = current.filter((target) => target.source === saved.source);
  const matching = sameSource.filter(
    (target) => target.blobOwner === saved.blobOwner && target.blobCid === saved.blobCid,
  );
  const exact = matching.find((target) => target.selector === saved.selector);
  if (exact) return { state: "available", target: exact };
  if (matching.length === 1) return { state: "moved", target: matching[0] };
  return { state: "unavailable" };
}

export async function photoLinkRecordKey(target: PhotoTarget, subject: string): Promise<string> {
  const bytes = new TextEncoder().encode(JSON.stringify([photoTargetKey(target), subject]));
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
}
