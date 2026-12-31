import { afterEach, describe, expect, it, vi } from "vitest";
import { mockAgent } from "./setup.js";
import { bindSetup, chooseSetup, sharedSetup, setupChoice } from "../src/sharedSetup.js";
import { NS, saveRecord, deleteRecord } from "../src/graycard.js";
import { publishSetup } from "../src/publish.js";
import { HYPO_REGISTRY } from "../src/registry.js";
import { loadSetup } from "../src/profile.js";
import { openPublishSetup } from "../src/ui/publishUI.js";

const current = "did:plc:alice";
const owner = "did:plc:aaaaaaaaaaaaaaaaaaaaaaaa";
const people = [
  { did: current, label: "@alice.test", active: true },
  { did: owner, label: "@kit.test" },
];
afterEach(() => {
  localStorage.removeItem("hypo:setup-owners:v1");
  vi.unstubAllGlobals();
  document.body.replaceChildren();
});

async function connect(activity) {
  const active = mockAgent();
  const kit = mockAgent();
  chooseSetup(current, owner, activity, people);
  await bindSetup(active, current, {
    list: () => people,
    accountAgent: async (id) => {
      expect(id).toBe(owner);
      return kit;
    },
  });
  return { active, kit };
}

describe("shared equipment", () => {
  it("requires a direct authenticated link, and detaches without deleting records", async () => {
    expect(setupChoice(current).owner).toBe(current);
    expect(() => chooseSetup(current, owner, true, [people[0]])).toThrow(/Sign in/);
    const { active, kit } = await connect(true);
    expect(sharedSetup(active, current).agent).toBe(kit);
    expect(sharedSetup(active, owner)).toBeNull();
    expect(() => chooseSetup(owner, current, true, people)).toThrow(/sharing/);
    await expect(bindSetup(active, current, { list: () => [people[0]] })).rejects.toThrow(/signed out/);
    expect(sharedSetup(active, current)).toBeNull();
    chooseSetup(current, current, false, [people[0]]);
    expect(setupChoice(current).owner).toBe(current);
    expect(kit.deleted).toHaveLength(0);
  });
  it.each([false, true])("routes writes by collection with shared activity %s", async (activity) => {
    const { active, kit } = await connect(activity);
    const createdAt = new Date().toISOString();
    await saveRecord(active, current, NS.catalog.filmStock, { brand: "Kodak", name: "Gold", iso: 200, createdAt });
    expect(kit.created[0].collection).toBe(NS.catalog.filmStock);
    await expect(deleteRecord(active, current, "at://" + current + "/" + NS.instance.camera + "/old")).rejects.toThrow(
      /different setup/,
    );
    for (const [collection, shared] of [
      [NS.workflow.template, true],
      [NS.session.capture, activity],
      [NS.process.developSession, activity],
      [NS.instance.exposure, activity],
      [NS.photo.capture, false],
      [NS.photo.workflow, false],
      [NS.gallery.defaults, false],
    ]) {
      const client = shared ? kit : active;
      const uri = "at://" + (shared ? owner : current) + "/" + collection + "/old";
      await deleteRecord(active, current, uri);
      expect(client.deleted.at(-1)).toMatchObject({ collection, rkey: "old" });
    }
  });
  it("requires explicit public selection and allows removing the link from another device", async () => {
    const { active } = await connect(false);
    await openPublishSetup(active, current, { existing: null });
    const select = document.querySelector(".modal select");
    expect(select.value).toBe("");
    expect(select.options[1].textContent).toBe("@kit.test");
    const initial = await publishSetup(active, current, { name: "My kit" });
    expect(initial.value.setupOwner).toBeUndefined();
    const linked = await publishSetup(active, current, { setupOwner: owner }, initial);
    expect(linked.value.setupOwner).toBe(owner);
    const remote = mockAgent();
    const edited = await publishSetup(remote, current, { name: "Kit" }, linked);
    expect(edited.value.setupOwner).toBe(owner);
    expect((await publishSetup(remote, current, { setupOwner: "" }, edited)).value.setupOwner).toBeUndefined();
  });
  it("follows one public reference for gear without importing the other account's photos or activity", async () => {
    const collections = new Set();
    vi.stubGlobal("fetch", async (url) => {
      const u = new URL(url);
      const collection = u.searchParams.get("collection");
      const repo = u.searchParams.get("repo");
      if (u.hostname === "public.api.bsky.app") return Response.json({ did: current, handle: "alice.test" });
      if (u.hostname === "plc.directory")
        return Response.json({ service: [{ id: "#atproto_pds", serviceEndpoint: "https://pds.test" }] });
      if (repo === owner) collections.add(collection);
      const values =
        collection === NS.setup
          ? [{ registry: HYPO_REGISTRY, setupOwner: owner }]
          : [NS.instance.camera, NS.workflow.template].includes(collection)
            ? [{ name: repo }]
            : [];
      return Response.json({
        records: values.map((value) => ({ uri: "at://" + repo + "/" + collection + "/a", cid: "c", value })),
      });
    });
    const data = await loadSetup("alice.test", { forProfile: true });
    expect(data.store.instance.camera[0].value.name).toBe(owner);
    expect(data.templates[0].value.name).toBe(owner);
    expect(data.repo.did).toBe(current);
    expect(collections).toEqual(
      new Set([
        NS.catalog.cameraType,
        NS.catalog.filterType,
        NS.catalog.lensType,
        NS.catalog.filmStock,
        NS.instance.camera,
        NS.instance.lens,
        NS.instance.filter,
        NS.workflow.template,
      ]),
    );
  });
});
