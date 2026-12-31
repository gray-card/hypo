import { NS } from "@hypo/lexicon/namespaces";
import { collectionOf, grainPhoto, PHOTO } from "./photoCatalog.js";
import { validateSchemaRecordForWrite } from "./schemaRuntime.js";

const collection = NS.photo.destination;
export const services = { Grain: grainPhoto, Bluesky: "app.bsky.feed.post", Zeens: "app.zeens.post" };
// Never forward arbitrary fields from local storage or private records to a public write.
export function destination(owner, input) {
  if (
    !input ||
    typeof input.photo !== "string" ||
    !input.photo.startsWith("at://" + owner + "/") ||
    input.photo.split("/").length !== 5 ||
    typeof input.account !== "string" ||
    ![grainPhoto, PHOTO].includes(collectionOf(input.photo)) ||
    input.account === owner ||
    !Object.values(services).includes(input.service)
  )
    return null;
  const { photo, account, service, publication, selector, createdAt } = input;
  const record = { $type: collection, photo, account, service, createdAt };
  if (publication != null) {
    if (
      typeof publication !== "string" ||
      !publication.startsWith("at://" + account + "/" + service + "/") ||
      publication.split("/").length !== 5
    )
      return null;
    record.publication = publication;
  }
  if (selector != null) {
    if (
      !publication ||
      service === grainPhoto ||
      typeof selector !== "string" ||
      !/^\/embed\/images\/[0-3]\/image$/.test(selector)
    )
      return null;
    record.selector = selector;
  }
  try {
    return validateSchemaRecordForWrite(collection, record);
  } catch {
    return null;
  }
}
