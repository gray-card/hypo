import { cpSync, existsSync, readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { isDeepStrictEqual } from "node:util";

export function breakingChangesBelongOnlyToAddedNsids(report) {
  const addedNsids = new Set(
    (report.non_breaking || [])
      .filter((change) => change.type === "added_nsid" && typeof change.nsid === "string")
      .map((change) => change.nsid),
  );
  return (
    addedNsids.size > 0 &&
    Array.isArray(report.breaking) &&
    report.breaking.length > 0 &&
    report.breaking.every(
      (change) =>
        typeof change.vertex_id === "string" &&
        [...addedNsids].some(
          (nsid) =>
            change.vertex_id.endsWith(`::${nsid}`) ||
            change.vertex_id.includes(`::${nsid}:`) ||
            change.vertex_id.includes(`::${nsid}#`),
        ),
    )
  );
}

// Panproto 0.79 can report an aggregate "entries" change with no vertex.
// Reproduce the full finding by adding only new documents to the old suite,
// then require compatibility for every remaining change to that suite.
export function verifyAddedEntries(report, base, head, expanded, compare) {
  const entries = (change) =>
    change.type === "unclassified_change" && change.category === "entries" && !change.vertex_id;
  if (!report.breaking?.some(entries)) return false;
  const identified = report.breaking.filter((change) => !entries(change));
  if (!breakingChangesBelongOnlyToAddedNsids({ ...report, breaking: identified })) return false;

  const added = new Set(report.non_breaking.filter((c) => c.type === "added_nsid").map((c) => c.nsid));
  cpSync(base, expanded, { recursive: true });
  for (const file of readdirSync(head, { recursive: true })) {
    if (!file.endsWith(".json") || existsSync(join(base, file))) continue;
    const source = join(head, file);
    if (!added.delete(JSON.parse(readFileSync(source, "utf8")).id)) return false;
    cpSync(source, join(expanded, file));
  }
  if (added.size) return false;
  const additions = compare(base, expanded);
  if (additions.status !== 1 || !isDeepStrictEqual(JSON.parse(additions.stdout).breaking, report.breaking))
    return false;
  return compare(expanded, head).status === 0;
}
