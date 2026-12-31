import { NS } from "../packages/lexicon/src/namespaces.ts";

// One hop per account, keyed by stable DIDs. The preference never grants access.
const key = "hypo:setup-owners:v1";
const bindings = new WeakMap();

function links() {
  try {
    const saved = new Map(JSON.parse(localStorage.getItem(key) || "[]"));
    for (const [account, link] of saved) {
      if (typeof link?.owner !== "string" || typeof link.activity !== "boolean" || saved.has(link.owner))
        saved.delete(account);
    }
    return saved;
  } catch {
    return new Map();
  }
}

export function setupChoice(did) {
  return links().get(did) || { owner: did, activity: false };
}

export function chooseSetup(account, owner, activity, people) {
  const known = (id) => people.some((p) => p.did === id);
  const map = links();
  if (!known(account) || !known(owner)) throw new Error("Sign in to both accounts first.");
  if (account === owner) map.delete(account);
  else {
    if (map.has(owner) || [...map.values()].some((v) => v.owner === account))
      throw new Error("Stop sharing this setup before choosing another one.");
    map.set(account, { owner, activity });
  }
  localStorage.setItem(key, JSON.stringify([...map]));
}

export async function bindSetup(agent, did, accounts) {
  bindings.delete(agent);
  const { owner, activity } = setupChoice(did);
  if (owner === did) return;
  const person = accounts.list().find((p) => p.did === owner);
  if (!person) throw new Error("The shared setup account is signed out.");
  const source = await accounts.accountAgent(owner);
  bindings.set(agent, { account: did, did: owner, agent: source, activity, label: person.label });
}

export function sharedSetup(agent, did) {
  const source = bindings.get(agent);
  return source?.account === did ? source : null;
}

const gearCollections = new Set([
  ...Object.values(NS.catalog),
  ...[
    "camera",
    "filmBack",
    "lens",
    "filter",
    "scanner",
    "scanSetup",
    "enlarger",
    "enlargingLens",
    "printer",
    "lightSource",
    "meter",
  ].map((kind) => NS.instance[kind]),
  NS.workflow.template,
]);
const activityCollections = new Set([
  ...Object.values(NS.instance),
  ...Object.values(NS.session),
  ...Object.values(NS.process),
  ...Object.values(NS.workflow),
  ...Object.values(NS.meter),
  ...Object.values(NS.print),
  NS.artifact,
]);
export function usesSource(source, collection) {
  return gearCollections.has(collection) || (source.activity && activityCollections.has(collection));
}

export function setupRepo(agent, did, collection) {
  const source = sharedSetup(agent, did);
  return source && usesSource(source, collection) ? source.did : did;
}
