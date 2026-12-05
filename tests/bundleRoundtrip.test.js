// the export/import bundle must round-trip idempotently: exporting the repo and
// importing it back is a no-op, and importing a bundle then exporting reproduces
// it. also guards that the export covers every app.graycard record lexicon.

import { describe, it, expect } from "vitest";
import { readFileSync, readdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { exportBundle, diffBundle, writeBundle, graycardCollections } from "../src/import.js";
import { listRecords } from "../src/grain.js";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");

// a tiny in-memory PDS: create/put/get/list/delete over a Map, enough for the
// bundle pipeline to run without a network.
function memAgent(did = "did:plc:test") {
  const store = new Map(); // "collection|rkey" -> value
  let seq = 0;
  const uri = (c, rk) => `at://${did}/${c}/${rk}`;
  const cid = (c, rk) => `cid-${c}-${rk}`;
  return {
    store,
    com: {
      atproto: {
        repo: {
          createRecord: async ({ collection, record }) => {
            const rkey = `rk${++seq}`;
            store.set(`${collection}|${rkey}`, record);
            return { data: { uri: uri(collection, rkey), cid: cid(collection, rkey) } };
          },
          putRecord: async ({ collection, rkey, record }) => {
            store.set(`${collection}|${rkey}`, record);
            return { data: { uri: uri(collection, rkey), cid: cid(collection, rkey) } };
          },
          getRecord: async ({ collection, rkey }) => {
            const v = store.get(`${collection}|${rkey}`);
            if (v === undefined) throw new Error("not found");
            return { data: { value: v, cid: cid(collection, rkey) } };
          },
          listRecords: async ({ collection }) => {
            const records = [];
            for (const [k, value] of store) {
              const [c, rkey] = k.split("|");
              if (c === collection) records.push({ uri: uri(collection, rkey), value, cid: cid(collection, rkey) });
            }
            return { data: { records } };
          },
          deleteRecord: async ({ collection, rkey }) => {
            store.delete(`${collection}|${rkey}`);
            return {};
          },
        },
      },
    },
  };
}

const DID = "did:plc:test";
const CAP = "app.graycard.photo.capture";
const SHOOT = "app.graycard.session.capture";
const ROLL = "app.graycard.instance.filmRoll";
const DIGITIZE = "app.graycard.process.digitizeSession";
const atUri = (collection, rkey) => `at://${DID}/${collection}/${rkey}`;

function seed(agent) {
  agent.store.set(`${SHOOT}|s1`, {
    $type: SHOOT,
    label: "A shoot",
    createdAt: "2026-06-01T00:00:00Z",
    cameras: [atUri("app.graycard.instance.camera", "cam")],
  });
  agent.store.set(`${CAP}|c1`, {
    $type: CAP,
    photo: atUri("social.grain.photo", "p1"),
    filmRoll: atUri(ROLL, "r1"),
    frameIndex: 12,
    createdAt: "2026-06-01T00:00:00Z",
  });
  agent.store.set(`${ROLL}|r1`, {
    $type: ROLL,
    stock: atUri("app.graycard.catalog.filmStock", "stock"),
    label: "Roll 1",
    createdAt: "2026-06-01T00:00:00Z",
  });
}

describe("bundle export covers every app.graycard record type", () => {
  it("graycardCollections() == the set of record lexicons on disk", () => {
    const dir = join(ROOT, "lexicons/app/graycard");
    const found = [];
    const walk = (d) => {
      for (const e of readdirSync(d, { withFileTypes: true })) {
        const p = join(d, e.name);
        if (e.isDirectory()) walk(p);
        else if (e.name.endsWith(".json")) {
          const j = JSON.parse(readFileSync(p, "utf8"));
          if (j.defs?.main?.type === "record") found.push(j.id);
        }
      }
    };
    walk(dir);
    const exported = new Set(graycardCollections());
    const missing = found.filter((id) => !exported.has(id));
    expect(missing, `record lexicons missing from the export: ${missing.join(", ")}`).toEqual([]);
  });
});

describe("export -> import is idempotent (a no-op)", () => {
  it("refreshes every collection before exporting a second snapshot", async () => {
    const did = "did:plc:bundlerefresh00000000000";
    const agent = memAgent(did);
    agent.store.set(`${CAP}|first`, {
      $type: CAP,
      photo: `at://${did}/social.grain.photo/first`,
      createdAt: "2026-10-25T12:00:00.000Z",
    });
    await exportBundle(agent, did);
    agent.store.set(`${CAP}|remote`, {
      $type: CAP,
      photo: `at://${did}/social.grain.photo/remote`,
      createdAt: "2026-10-25T12:01:00.000Z",
    });

    const bundle = await exportBundle(agent, did);

    expect(bundle.records.filter((record) => record.collection === CAP).map((record) => record.rkey)).toEqual([
      "first",
      "remote",
    ]);
  });

  it("importing a freshly exported bundle reports every record unchanged", async () => {
    const agent = memAgent();
    seed(agent);
    const bundle = await exportBundle(agent, DID);
    expect(bundle.records.length).toBe(3);
    const plan = await diffBundle(agent, DID, bundle.records);
    expect(plan.every((p) => p.status === "unchanged")).toBe(true);
  });

  it("full record values survive the export (all fields present)", async () => {
    const agent = memAgent();
    seed(agent);
    const bundle = await exportBundle(agent, DID);
    const cap = bundle.records.find((r) => r.collection === CAP);
    expect(cap.value).toMatchObject({
      photo: atUri("social.grain.photo", "p1"),
      filmRoll: atUri(ROLL, "r1"),
      frameIndex: 12,
    });
  });

  it("compare is key-order independent (no spurious 'update')", async () => {
    const agent = memAgent();
    agent.store.set(`${CAP}|c1`, {
      $type: CAP,
      photo: atUri("social.grain.photo", "p1"),
      frameIndex: 3,
      createdAt: "t",
      location: { latitude: 1, longitude: 2 },
    });
    // same content, keys in a different order
    const reordered = [
      {
        collection: CAP,
        rkey: "c1",
        value: {
          createdAt: "t",
          location: { longitude: 2, latitude: 1 },
          frameIndex: 3,
          photo: atUri("social.grain.photo", "p1"),
          $type: CAP,
        },
      },
    ];
    const plan = await diffBundle(agent, DID, reordered);
    expect(plan[0].status).toBe("unchanged");
  });
});

describe("import -> export is idempotent (round-trips into an empty repo)", () => {
  it("projects direct bundle writes into an already-hydrated interface cache", async () => {
    const did = "did:plc:bundlewriterefresh000000";
    const dest = memAgent(did);
    await listRecords(dest, did, CAP);

    await writeBundle(dest, did, [
      {
        collection: CAP,
        rkey: "imported",
        status: "create",
        value: {
          $type: CAP,
          photo: `at://${did}/social.grain.photo/imported`,
          createdAt: "2026-10-25T12:00:00.000Z",
        },
      },
    ]);

    expect((await listRecords(dest, did, CAP)).map((record) => record.uri)).toEqual([`at://${did}/${CAP}/imported`]);
  });

  it("writes at the same rkeys, and re-exporting matches", async () => {
    const src = memAgent();
    seed(src);
    const bundle = await exportBundle(src, DID);

    const dest = memAgent();
    const plan = await diffBundle(dest, DID, bundle.records);
    expect(plan.every((p) => p.status === "create")).toBe(true);
    const results = await writeBundle(dest, DID, plan);
    expect(results.every((r) => r.result === "written")).toBe(true);

    // rkeys preserved (put at the bundle's rkey, not a fresh createRecord id)
    expect(dest.store.has(`${SHOOT}|s1`)).toBe(true);
    expect(dest.store.has(`${CAP}|c1`)).toBe(true);

    const bundle2 = await exportBundle(dest, DID);
    expect(bundle2.records).toEqual(bundle.records);
    // and importing again is a no-op
    const plan2 = await diffBundle(dest, DID, bundle2.records);
    expect(plan2.every((p) => p.status === "unchanged")).toBe(true);
  });

  it("round-trips separate image occurrences with provenance alongside Grain capture records", async () => {
    const src = memAgent();
    seed(src);
    const link = JSON.parse(readFileSync(join(ROOT, "fixtures/records/photo-link.json"), "utf8"));
    const collection = link.$type;
    src.store.set(`${collection}|image-one`, link);
    src.store.set(`${collection}|image-two`, {
      ...link,
      target: { ...link.target, selector: "/embed/images/2/image" },
    });

    const bundle = await exportBundle(src, DID);
    const dest = memAgent();
    const plan = await diffBundle(dest, DID, bundle.records);
    expect((await writeBundle(dest, DID, plan)).every((entry) => entry.result === "written")).toBe(true);
    expect((await exportBundle(dest, DID)).records).toEqual(bundle.records);
    expect(dest.store.has(`${CAP}|c1`)).toBe(true);
  });

  it("rejects chronologically invalid consumable records before writing them", async () => {
    const dest = memAgent();
    const results = await writeBundle(dest, DID, [
      {
        collection: ROLL,
        rkey: "bad-dates",
        status: "create",
        value: {
          $type: ROLL,
          stock: atUri("app.graycard.catalog.filmStock", "stock"),
          createdAt: "2026-06-01T00:00:00Z",
          loadedAt: "2026-06-03T00:00:00Z",
          developedAt: "2026-06-02T00:00:00Z",
        },
      },
    ]);

    expect(results).toMatchObject([{ result: "error", error: expect.stringMatching(/loadedAt.*developedAt/) }]);
    expect(dest.store.has(`${ROLL}|bad-dates`)).toBe(false);
  });

  it("rejects a reversed session interval before importing it", async () => {
    const dest = memAgent();
    const results = await writeBundle(dest, DID, [
      {
        collection: DIGITIZE,
        rkey: "bad-interval",
        status: "create",
        value: {
          $type: DIGITIZE,
          method: "dedicated-film-scanner",
          startedAt: "2026-09-20T12:00:00Z",
          finishedAt: "2026-09-20T11:00:00Z",
          createdAt: "2026-09-20T12:00:00Z",
        },
      },
    ]);

    expect(results).toMatchObject([{ result: "error", error: expect.stringMatching(/finishedAt.*startedAt/) }]);
    expect(dest.store.has(`${DIGITIZE}|bad-interval`)).toBe(false);
  });
});
