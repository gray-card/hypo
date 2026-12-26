import { assertRecord, NS, RECORD_NSID_LIST } from "@hypo/lexicon";
import { readSequence } from "./editing.ts";

export type ExchangeRow = { collection: string; rkey: string; value: Record<string, unknown> };
export type Exchange = { $type: "app.graycard.bundle"; did: string; records: ExchangeRow[]; exportedAt?: string };

export function exchangeIndex(bundle: Exchange, did: string) {
  if (bundle.$type !== "app.graycard.bundle" || bundle.did !== did || !/^did:[a-z]+:[a-zA-Z0-9._:%-]+$/.test(did))
    throw Error("Select a Gray Card workspace for this account.");
  const index = new Map<string, ExchangeRow>();
  for (const row of bundle.records) {
    const { collection, rkey, value } = row;
    if (typeof rkey !== "string" || !/^[a-zA-Z0-9_~.:-]{1,512}$/.test(rkey) || [".", ".."].includes(rkey))
      throw Error("A stable record key is required.");
    const key = collection + "/" + rkey;
    if (index.has(key)) throw Error("Duplicate record " + key);
    if (!(RECORD_NSID_LIST as readonly string[]).includes(collection) || (value.$type && value.$type !== collection))
      throw Error("Invalid record collection " + collection);
    assertRecord(collection, value);
    if (collection === NS.edit.sequence) readSequence(value);
    index.set(key, row);
  }
  return index;
}

function equal(a?: ExchangeRow, b?: ExchangeRow) {
  const canonical = (v: unknown) =>
    JSON.stringify(v, (_, x) =>
      x && typeof x === "object" && !Array.isArray(x)
        ? Object.fromEntries(
            Object.keys(x)
              .sort()
              .map((k) => [k, x[k]]),
          )
        : x,
    );
  return canonical(a) === canonical(b);
}

/** Merge keyed records. Absence never requests a deletion. Keep both conflicting values for review. */
export function reconcileExchange(local: Exchange, incoming: Exchange, baseline?: Exchange) {
  const rows = exchangeIndex(local, local.did);
  const peer = exchangeIndex(incoming, local.did);
  const base = baseline ? exchangeIndex(baseline, local.did) : new Map<string, ExchangeRow>();
  const conflicts: { key: string; local: ExchangeRow; incoming: ExchangeRow }[] = [];
  const changed: string[] = [];
  for (const [key, row] of peer) {
    const before = base.get(key),
      current = rows.get(key);
    if (equal(current, row) || equal(before, row)) continue;
    if (current && !equal(before, current)) {
      conflicts.push({ key, local: current, incoming: row });
      continue;
    }
    rows.set(key, row);
    changed.push(key);
  }
  return { bundle: { ...local, records: [...rows.values()] }, changed, conflicts };
}
