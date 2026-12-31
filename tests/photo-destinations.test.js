import { afterEach, describe, it, expect, vi } from "vitest";
import { NS } from "@hypo/lexicon/namespaces";
import { photoDestinations, confirmedDestinations } from "../src/photoDestinations.js";
import { destination } from "../src/destinationRecord.js";

const owner = "did:plc:alice";
const account = "did:plc:photo";
const space = "at:space/" + owner + "/app.graycard.photo.destinations/self";
const photo = "at://" + owner + "/social.grain.photo/original";
const service = "app.bsky.feed.post";
const publication = "at://" + account + "/" + service + "/abc";
const createdAt = "2026-01-01T00:00:00.000Z";
const link = { photo, account, service, publication, createdAt, selector: "/embed/images/1/image" };
const policy = { $type: "com.atproto.personalspace.policy" };
const data = new Map();
function setup(handler) {
  vi.stubGlobal("localStorage", {
    getItem: (k) => data.get(k),
    setItem: (k, v) => data.set(k, v),
    removeItem: (k) => data.delete(k),
  });
  const createRecord = vi.fn(async ({ collection, rkey }) => ({
    data: { uri: "at://" + owner + "/" + collection + "/" + rkey, cid: "revision" },
  }));
  const fetchHandler = vi.fn(async (url, options) => handler(new URL(url, "https://pds.test"), options));
  const agent = {
    did: owner,
    sessionManager: { fetchHandler },
    com: { atproto: { repo: { listRecords: async () => ({ data: { records: [] } }), createRecord } } },
  };
  return { store: photoDestinations(agent, owner), createRecord, fetchHandler };
}
afterEach(() => {
  data.clear();
  vi.unstubAllGlobals();
});
describe("private photo destinations", () => {
  it.each([403, 404, 501])("keeps links local on HTTP %i without publishing anything", async (status) => {
    const { store, createRecord } = setup(() => Response.json({ error: "Unavailable" }, { status }));
    await store.remember([link]);
    expect(store.rows()).toMatchObject([{ synced: false, value: link }]);
    expect(store.problem).toContain(status === 403 ? "Sign in" : "support");
    expect(JSON.parse(data.get("hypo:destinations:" + owner))).toMatchObject([link]);
    expect(createRecord).not.toHaveBeenCalled();
  });
  it.each([
    { space, policy: { $type: "com.atproto.memberspace.policy" } },
    { space: space.replace(owner, account), policy },
  ])("refuses an unexpected Space or access policy", async (response) => {
    const { store, fetchHandler, createRecord } = setup(() => Response.json(response));
    await store.remember([link]);
    expect(fetchHandler).toHaveBeenCalledTimes(1);
    expect(store.rows()[0].synced).toBe(false);
    expect(createRecord).not.toHaveBeenCalled();
  });
  it("migrates previous links once, reads all pages and ignores foreign photos", async () => {
    data.set("hypo:posted:" + owner, JSON.stringify({ [photo]: { [account]: ["Grain"] } }));
    const records = [{ collection: NS.photo.destination, value: { $type: NS.photo.destination, ...link } }];
    const writes = [];
    const { store, createRecord } = setup((url, options) => {
      if (url.pathname.endsWith("getSpace")) return Response.json({ space, policy });
      if (url.pathname.endsWith("listRecords"))
        return Response.json(
          url.searchParams.has("cursor")
            ? { records }
            : {
                records: [{ ...records[0], value: { ...records[0].value, photo: photo.replace(owner, account) } }],
                cursor: "more",
              },
        );
      const body = JSON.parse(options.body);
      writes.push(...body.writes);
      records.push(...body.writes);
      return Response.json({ results: [] });
    });
    await store.refresh();
    await store.refresh(true);
    expect(writes).toHaveLength(1);
    expect(writes[0].value.service).toBe("social.grain.photo");
    expect(writes[0].value.publication).toBeUndefined();
    expect(store.rows()).toHaveLength(2);
    expect(store.rows().every((r) => r.synced)).toBe(true);
    expect(data.has("hypo:posted:" + owner)).toBe(false);
    expect(createRecord).not.toHaveBeenCalled();
  });
  it("writes only one selected link publicly even without Spaces", async () => {
    const { store, createRecord } = setup(() => Response.json({}, { status: 501 }));
    await store.remember([
      { ...link, secret: "never publish" },
      { ...link, selector: "/embed/images/0/image" },
    ]);
    await store.setPublic(store.rows()[0], true);
    expect(createRecord).toHaveBeenCalledTimes(1);
    expect(createRecord.mock.calls[0][0].record).toEqual({ $type: NS.photo.destination, ...link });
    expect(store.rows().filter((r) => r.publicRecord)).toHaveLength(1);
  });
  it("rejects mismatched publications and only associates confirmed accounts", () => {
    expect(destination(owner, { ...link, publication: publication.replace(account, owner) })).toBeNull();
    expect(destination(owner, { ...link, selector: "/embed/images/4/image" })).toBeNull();
    const plans = new Map([
      [owner, [{ index: 0, uri: photo }]],
      [account, [{ index: 0, publication, selector: link.selector, createdAt }]],
    ]);
    expect(confirmedDestinations(owner, [{}], plans, new Set([owner]))).toEqual([]);
    expect(confirmedDestinations(owner, [{}], plans, new Set([account]))).toEqual([]);
    expect(confirmedDestinations(owner, [{}], plans, new Set([owner, account]))).toEqual([link]);
  });
});
