import { NS } from "@hypo/lexicon/namespaces";
import { repoClient } from "./pds.js";
import { spaceClient } from "./spaces.js";
import { collectionOf } from "./photoCatalog.js";
import { destination, services } from "./destinationRecord.js";

const collection = NS.photo.destination;
const cache = new WeakMap();
const key = (owner) => "hypo:destinations:" + owner;
const legacy = (owner) => "hypo:posted:" + owner;
const id = (v) => JSON.stringify([v.photo, v.account, v.service, v.publication, v.selector]);

function stored(name) {
  try {
    return JSON.parse(localStorage.getItem(name));
  } catch {
    return null;
  }
}
function local(owner) {
  const records = new Map();
  const saved = stored(key(owner));
  for (const input of Array.isArray(saved) ? saved : []) {
    const v = destination(owner, input);
    if (v) records.set(id(v), v);
  }
  // Older versions kept only a service name. Never invent a post or image position.
  for (const [photo, targets] of Object.entries(stored(legacy(owner)) || {})) {
    for (const [account, names] of Object.entries(targets || {})) {
      for (const name of Array.isArray(names) ? names : []) {
        const v = destination(owner, { photo, account, service: services[name], createdAt: new Date().toISOString() });
        if (v && !records.has(id(v))) records.set(id(v), v);
      }
    }
  }
  return records;
}
function persist(owner, values, synced = new Map()) {
  try {
    const saved = local(owner);
    for (const v of values) saved.set(id(v), v);
    for (const k of synced.keys()) saved.delete(k);
    localStorage.setItem(key(owner), JSON.stringify([...saved.values()]));
    localStorage.removeItem(legacy(owner));
    return true;
  } catch {
    return false;
  }
}

async function recordKey(v) {
  const bytes = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(id(v)));
  return Array.from(new Uint8Array(bytes), (b) => b.toString(16).padStart(2, "0")).join("");
}
function syncProblem(error) {
  if ([401, 403].includes(error.status)) return "Sign in again to grant access to private photo links.";
  if (
    [404, 501].includes(error.status) ||
    ["UnsupportedPolicy", "MethodNotImplemented", "UnsupportedSpaceType", "XRPCNotSupported"].includes(error.code)
  )
    return "Your server doesn’t support private photo links.";
  return "Private sync is unavailable. Refresh Photos to retry.";
}

// This store is intentionally separate from public record caches, exports and the write outbox.
export function photoDestinations(agent, owner) {
  if (!owner || (agent.did && agent.did !== owner)) throw new Error("Choose the current library account.");
  const existing = cache.get(agent);
  if (existing?.owner === owner) return existing;
  const values = local(owner);
  const client = spaceClient(agent);
  const repo = repoClient(agent);
  let remote = new Map(),
    published = new Map(),
    pending,
    lastRead = 0;
  const state = {
    owner,
    problem: "",
    publicError: false,
    durable: true,
    rows() {
      const all = new Map([...remote, ...values]);
      for (const [k, r] of published) all.set(k, r.value);
      return [...all].map(([k, value]) => ({ value, publicRecord: published.get(k), synced: remote.has(k) }));
    },
    async refresh(force = false) {
      while (pending) {
        await pending;
        if (!force) return;
      }
      if (!force && Date.now() - lastRead < 30000) return;
      pending = Promise.all([readPublic(), syncPrivate()]).finally(() => {
        pending = null;
        lastRead = Date.now();
      });
      await pending;
    },
    async remember(inputs) {
      for (const input of inputs) {
        const value = destination(owner, input);
        if (value) values.set(id(value), value);
      }
      state.durable = persist(owner, values.values());
      await state.refresh(true);
    },
    async setPublic(row, visible) {
      const value = destination(owner, row.value);
      if (!value || state.publicError) throw new Error("Refresh Photos before changing visibility.");
      const k = id(value);
      const current = published.get(k);
      if (visible && !current && (values.has(k) || remote.has(k))) {
        const ack = await repo.create({
          repo: owner,
          collection,
          rkey: await recordKey(value),
          record: value,
          validate: false,
        });
        published.set(k, { ...ack, value });
      } else if (!visible && current) {
        if (!current.cid || !current.uri.startsWith("at://" + owner + "/" + collection + "/"))
          throw new Error("Refresh Photos before removing this link.");
        await repo.delete({ repo: owner, collection, rkey: current.uri.split("/").pop(), swapRecord: current.cid });
        published.delete(k);
        if (!remote.has(k) && !values.has(k)) await state.remember([value]);
      }
    },
  };
  async function readPublic() {
    try {
      const records = await repo.listAll({ repo: owner, collection });
      const next = new Map();
      for (const record of records) {
        const value = destination(owner, record.value);
        if (value) next.set(id(value), { ...record, value });
      }
      published = next;
      state.publicError = false;
    } catch {
      state.publicError = true;
    }
  }
  async function syncPrivate() {
    try {
      const space = await client.personalLinks(owner, values.size > 0);
      state.problem = "";
      if (!space) {
        remote.clear();
        return;
      }
      const records = await client.records(space, owner, collection).catch((err) => {
        if (err.code === "RepoNotFound") return [];
        throw err;
      });
      remote = new Map();
      for (const record of records) {
        if (record.collection !== collection || record.value?.$type !== collection) continue;
        const v = destination(owner, record.value);
        if (!v) continue;
        remote.set(id(v), v);
      }
      const missing = [...values].filter(([k]) => !remote.has(k));
      for (let i = 0; i < missing.length; i += 50) {
        const batch = missing.slice(i, i + 50);
        const writes = await Promise.all(
          batch.map(async ([, value]) => ({
            $type: "com.atproto.space.applyWrites#create",
            collection,
            rkey: await recordKey(value),
            value,
          })),
        );
        await client.write(space, owner, writes);
        for (const [k, v] of batch) remote.set(k, v);
      }
    } catch (error) {
      state.problem = syncProblem(error);
    }
    if (values.size) {
      state.durable = persist(owner, values.values(), remote);
      for (const k of remote.keys()) values.delete(k);
    }
  }
  cache.set(agent, state);
  return state;
}

// Use the actual record keys from confirmed batches, including when a failed
// account is retried. Never infer success from the set of checked accounts.
export function confirmedDestinations(owner, items, plans, successes) {
  const out = [];
  const own = successes.has(owner) ? plans.get(owner) : [];
  for (const account of successes) {
    if (account === owner) continue;
    for (const { index, publication, selector, createdAt } of plans.get(account) || []) {
      const photo = items[index]?.uri || own?.find((p) => p.index === index)?.uri;
      if (photo) out.push({ photo, account, publication, selector, createdAt, service: collectionOf(publication) });
    }
  }
  return out;
}
