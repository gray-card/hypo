import { MEMBER, EXIF } from "./photoCatalog.js";
import { canonicalizeAndValidateGrainRecord } from "./grainValidation.js";
import { validateSchemaRecordForWrite } from "./schemaRuntime.js";
import { SPACE_TYPES, DESTINATION_SPACE } from "./oauthScope.js";
import { NS } from "@hypo/lexicon/namespaces";
// Existing schema validators recognize the repository-local part of an
// AT URI. Check the space boundary before validating those references.
export function validateSpaceValue(space, did, collection, value) {
  if ((collection === NS.photo.destination) !== (space === "at:space/" + did + "/" + DESTINATION_SPACE + "/self"))
    throw new Error("Photo links require a dedicated personal Space.");
  const local = { ...value };
  const refs = [MEMBER, "social.grain.gallery.item"].includes(collection)
    ? ["gallery", "item"]
    : [EXIF, "social.grain.photo.exif"].includes(collection)
      ? ["photo"]
      : [];
  const prefix = space + "/" + did + "/";
  for (const key of refs) {
    if (!local[key]?.startsWith(prefix)) throw new Error("The referenced record belongs to another space.");
    local[key] = "at://" + local[key].slice(space.length + 1);
  }
  if (collection.startsWith("social.grain.")) canonicalizeAndValidateGrainRecord(collection, local);
  else validateSchemaRecordForWrite(collection, local);
  return value;
}
export function spaceClient(agent) {
  async function call(method, data, write = false, blob = false) {
    if (!agent.sessionManager?.fetchHandler)
      throw new Error("Spaces require a signed-in account and a compatible PDS.");
    const personal =
      method === "getSpace" ||
      data.spaceType === DESTINATION_SPACE ||
      data.space?.includes("/" + DESTINATION_SPACE + "/");
    const signal = personal ? AbortSignal.timeout(8000) : undefined;
    const res = await agent.sessionManager.fetchHandler(
      "/xrpc/com.atproto.space." + method + (write ? "" : "?" + new URLSearchParams(data)),
      write
        ? { signal, method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(data) }
        : { signal, method: "GET" },
    );
    if (!res.ok) {
      if (personal) {
        const { error } = await res.json().catch(() => ({}));
        throw Object.assign(new Error("Photo link sync failed"), { status: res.status, code: error });
      }
      if (res.status === 401 || (res.status === 403 && method === "listSpaces"))
        throw new Error(
          "Your server denied access to Spaces (" + res.status + "). Sign out and sign in again to review permissions.",
        );
      if (res.status === 403) throw new Error("Your server denied this action (403). Check your access to this space.");
      if (method === "listSpaces" && [404, 501].includes(res.status))
        throw new Error("Your account’s server doesn’t offer Spaces.");
      throw new Error("Couldn’t complete the Spaces request (" + res.status + ").");
    }
    return blob ? res.blob() : res.json();
  }
  async function pages(method, params, key) {
    const result = [];
    const seen = new Set();
    let cursor;
    do {
      const page = await call(method, { ...params, ...(cursor ? { cursor } : {}) });
      result.push(...page[key]);
      cursor = page.cursor;
      if (cursor && seen.has(cursor)) throw new Error("Invalid Spaces cursor.");
      seen.add(cursor);
    } while (cursor);
    return result;
  }
  return {
    async personalLinks(did, create) {
      const space = "at:space/" + did + "/" + DESTINATION_SPACE + "/self";
      const policy = { $type: "com.atproto.personalspace.policy" };
      let result;
      try {
        result = await call("getSpace", { space });
      } catch (error) {
        if (error.code !== "SpaceNotFound") throw error;
        if (!create) return null;
        try {
          const created = await call("createSpace", { spaceType: DESTINATION_SPACE, skey: "self", policy }, true);
          if (created.space !== space) throw new Error("Unexpected Space.");
        } catch (err) {
          if (err.code !== "SpaceAlreadyExists") throw err;
        }
        result = await call("getSpace", { space });
      }
      if (result.space !== space || result.policy?.$type !== policy.$type)
        throw new Error("Could not verify personal Space.");
      return space;
    },
    create: async () =>
      (
        await call(
          "createSpace",
          { spaceType: SPACE_TYPES[0], policy: { $type: "com.atproto.personalspace.policy" } },
          true,
        )
      ).space,
    // The PDS checks the query filters against the OAuth grant. An omitted
    // filter requests a wildcard, which only group authorities allow.
    list: async (did, spaceType) => {
      if (!did || !SPACE_TYPES.includes(spaceType)) throw new Error("Choose a supported space type and account.");
      const group = spaceType === SPACE_TYPES[2];
      const params = group ? { spaceType } : { spaceType, spaceDid: did };
      const entries = await pages("listSpaces", params, "spaces");
      return entries
        .map((s) => s.space)
        .filter((ref) => {
          const [scheme, authority, type, key, ...rest] = ref.split("/");
          return (
            scheme === "at:space" &&
            authority &&
            (group || authority === did) &&
            type === spaceType &&
            key &&
            !rest.length
          );
        });
    },
    records: (space, repo, collection) => pages("listRecords", { space, repo, collection }, "records"),
    blob: (space, repo, cid) => call("getBlob", { space, repo, cid }, false, true),
    write: (space, repo, writes) => {
      for (const { collection, value } of writes) validateSpaceValue(space, repo, collection, value);
      return call("applyWrites", { space, repo, writes, validate: false }, true);
    },
  };
}
