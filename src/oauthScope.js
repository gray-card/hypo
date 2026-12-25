// oauthScope.js: the exact, minimal OAuth permission scope this app requests.
//
// We move away from the broad transitional `transition:generic` grant (which lets
// an app create/update/delete ANY record in the repo) to granular atproto scopes:
// one `repo:<nsid>` per collection we actually WRITE, plus `blob:*/*` for image
// uploads. Reads of public records need no scope, so none are requested. No
// `rpc:`/`identity:`/`account:` scopes — we only touch the user's own repo and
// read the public appview unauthenticated.
//
// Derived from the namespace map so it can't drift from the code, and mirrored
// verbatim into public/client-metadata.json (asserted equal by a test).

import { NS, CATALOG_KINDS, INSTANCE_KINDS } from "../packages/lexicon/src/namespaces.ts";

// exactly the collections the app creates / updates / deletes.
export const WRITTEN_COLLECTIONS = [
  // catalog "types" created behind gear (cameraType, lensType, … paperType)
  ...CATALOG_KINDS.map((k) => NS.catalog[k]),
  // the user's own gear instances
  ...INSTANCE_KINDS.map((k) => NS.instance[k]),
  // one-release migration scope: replace legacy developer records atomically
  "app.graycard.catalog.developerType",
  "app.graycard.instance.developer",
  // user-authored recipe references are updated during the same migration
  NS.catalog.devRecipe,
  // darkroom / scanning / maintenance sessions
  NS.process.developSession,
  NS.process.developmentPlan,
  NS.process.digitizeSession,
  NS.process.editSession,
  NS.process.maintenanceSession,
  NS.process.printSession,
  NS.print.exposurePlan,
  NS.process.renderSession,
  // shoots
  NS.session.capture,
  // meter readings and instrument calibration profiles
  NS.meter.reading,
  NS.meter.calibration,
  // workflows (template + per-photo runs/stages)
  NS.workflow.template,
  NS.workflow.run,
  NS.workflow.stage,
  // per-photo graycard metadata
  NS.photo.capture,
  NS.photo.link,
  NS.photo.entry,
  NS.photo.identity,
  NS.photo.destination,
  NS.photo.exif,
  NS.gallery.album,
  NS.gallery.item,
  NS.photo.workflow,
  // gallery defaults
  NS.gallery.defaults,
  // batch rules
  NS.rule.batch,
  // scene graph (tags/regions/relations)
  NS.scene.graph,
  NS.scene.node,
  NS.scene.edge,
  NS.scene.region,
  // public "setup" record that opts the user into cross-network Discover
  NS.setup,
  // the grain collections we write to on the user's behalf (upload + EXIF + linking)
  "social.grain.gallery",
  "social.grain.photo",
  "social.grain.gallery.item",
  "social.grain.photo.exif",
];

// the OAuth scope string: base `atproto`, one repo write-scope per collection, and
// blob uploads. (A `repo:` scope covers create+update+delete for that collection.)
// Social posts are create-only. Spaces grant no access to unrelated collections.
export const POST_SCOPES = [
  "app.bsky.feed.post",
  "app.zeens.post",
  "app.zeens.postMeta",
  "blue.flashes.photo.exif",
].map((name) => "repo:" + name + "?action=create");
export const SPACE_TYPES = ["app.graycard.gallery.space", "social.grain.actor.private", "social.grain.group.pool"];
export const DESTINATION_SPACE = "app.graycard.photo.destinations";
export const SPACE_SCOPES = SPACE_TYPES.map((name) => {
  const own = name === SPACE_TYPES[0];
  const collections = own
    ? [NS.gallery.album, NS.gallery.item, NS.photo.entry, NS.photo.exif]
    : ["social.grain.gallery", "social.grain.gallery.item", "social.grain.photo", "social.grain.photo.exif"];
  return (
    "space:" +
    name +
    "?" +
    [
      own ? "manage=create" : name === SPACE_TYPES[2] ? "authority=*" : "authority=self",
      "action=read_self",
      "action=create",
      "action=update",
      ...collections.map((ns) => "collection=" + ns),
    ].join("&")
  );
});
SPACE_SCOPES.push(
  "space:" +
    DESTINATION_SPACE +
    "?authority=self&skey=self&manage=create&action=read_self&action=create&collection=" +
    NS.photo.destination,
);
// Publish a new sequence only after the photographer confirms.
export const OAUTH_SCOPE = [
  "atproto",
  "repo:" + NS.edit.sequence + "?action=create",
  ...WRITTEN_COLLECTIONS.map((c) => `repo:${c}`),
  ...POST_SCOPES,
  ...SPACE_SCOPES,
  "blob:*/*",
].join(" ");
