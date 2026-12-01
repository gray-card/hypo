import { buildPhotoIndex } from "../../../packages/domain/src/profileFilter.ts";

export function build(serialized: string) {
  const batches = JSON.parse(serialized);
  const get = (name: string) => batches[name] ?? [];
  const catalog = Object.fromEntries(
    ["cameraType", "lensType", "filterType", "filmStock"].map((key) => [key, get("app.graycard.catalog." + key)]),
  );
  const instance = Object.fromEntries(
    ["camera", "lens", "filter", "exposure"].map((key) => [key, get("app.graycard.instance." + key)]),
  );
  const byUri = new Map(
    [...get("app.graycard.instance.filmRoll"), ...catalog.filmStock].map((item) => [item.uri, { item }]),
  );
  const { meta } = buildPhotoIndex({
    store: { catalog, instance, byUri },
    captures: get("app.graycard.photo.capture"),
    galleryItems: get("social.grain.gallery.item"),
    exif: get("social.grain.photo.exif"),
    shoots: get("app.graycard.session.capture"),
    galleryDefaults: get("app.graycard.gallery.defaults"),
  });
  return JSON.stringify(Object.fromEntries(meta), (_, value) => (value instanceof Set ? [...value] : value));
}
