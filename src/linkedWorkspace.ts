import { exchangeIndex, readSequence, type Exchange, type ExchangeRow } from "@hypo/domain";
import { NS, SCHEMAS } from "@hypo/lexicon";
import { loadPanproto } from "@hypo/schema-runtime";

let schema: Promise<Set<string>> | undefined;
async function collections() {
  const engine = await loadPanproto();
  using bundle = engine.parseSchemaBundle("atproto", Object.values(SCHEMAS));
  return new Set(Object.keys(bundle.vertices));
}

export async function readWorkspace(value: Exchange, did: string) {
  const vertices = await (schema ??= collections());
  const rows = exchangeIndex(value, did);
  for (const { collection } of rows.values())
    if (!vertices.has(collection + ":body")) throw Error("Missing Panproto schema for " + collection);
  return rows;
}

export async function linkDirectory() {
  const w = window as Window & { showDirectoryPicker?: (opts: { mode: string }) => Promise<FileSystemDirectoryHandle> };
  if (!w.showDirectoryPicker) throw Error("This browser needs directory access. Use JSON import and export instead.");
  return w.showDirectoryPicker({ mode: "readwrite" });
}

export async function readLinked(dir: FileSystemDirectoryHandle, did: string, file = "graycard.json") {
  const input = await (await dir.getFileHandle(file)).getFile();
  const bundle: Exchange = JSON.parse(await input.text());
  await readWorkspace(bundle, did);
  return bundle;
}

/** Hypo owns hypo.json. The toolkit owns graycard.json. Only user actions write this file. */
export async function sendLinked(dir: FileSystemDirectoryHandle, did: string, records: ExchangeRow[]) {
  await navigator.locks.request("graycard-hypo-" + did, async () => {
    let bundle: Exchange = { $type: "app.graycard.bundle", did, records: [] };
    try {
      bundle = await readLinked(dir, did, "hypo.json");
    } catch (e) {
      if (!(e instanceof DOMException && e.name === "NotFoundError")) throw e;
    }
    const rows = exchangeIndex(bundle, did);
    for (const [key, row] of await readWorkspace({ ...bundle, records }, did)) rows.set(key, row);
    const handle = await dir.getFileHandle("hypo.json", { create: true });
    const output = await handle.createWritable();
    await output.write(
      JSON.stringify({ ...bundle, records: [...rows.values()], exportedAt: new Date().toISOString() }),
    );
    await output.close();
  });
}

export function draftRow(value: unknown): ExchangeRow {
  return { collection: NS.edit.sequence, rkey: crypto.randomUUID(), value: { ...readSequence(value) } };
}
