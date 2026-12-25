import { captureMatches, captureTime, shotDistance } from "../../apps/web/src/views/capture-time.ts";
import { shotExif } from "../../apps/web/src/views/galleries/metadata-matches.ts";
import { NS } from "@hypo/lexicon/namespaces";
import { el, field, userFacingError } from "./dom.js";
import { iconButton } from "../../apps/web/src/views/icon-button.ts";
import { icon } from "./icons.js";
import { lazyThumb } from "./lazy.js";
import { spaceClient, platforms, templates, checkPost, renderPost, planPosts, submitPosts } from "../publishing.js";
import { accountChoice, addAccountForm } from "./accounts.js";
import { SPACE_TYPES } from "../oauthScope.js";
import { TID } from "@atproto/common-web";
import { PHOTO, ALBUM, EXIF, collectionOf } from "../photoCatalog.js";
import { photoDestinations, confirmedDestinations } from "../photoDestinations.js";
import { COLLECTIONS, listPhotoCollections, blobBytes, blobCid, exifToForm, formToExifValue } from "../grain.js";
import { readLibraryStore } from "./library.js";
import { fileToExifForm } from "../readExif.js";
import { prepareAndUploadPhoto } from "./uploadUI.js";
import "../styles/views/composer.css";

const option = (value, label) => el("option", { value }, label);
const button = (label, onclick) => el("button", { type: "button", class: "small-btn", onclick }, label);
const join = (...parts) => parts.filter(Boolean).join(" ");
const processTypes = {
  developSession: "Development",
  digitizeSession: "Digitization",
  printSession: "Print",
  editSession: "Editing",
  renderSession: "Export",
  maintenanceSession: "Maintenance",
  capture: "Shoot",
};
function recordName(store, uri) {
  const item = store.byUri.get(uri)?.item.value;
  if (!item) return "";
  const model = store.byUri.get(item.type || item.stock)?.item.value || item;
  return join(model.manufacturer || model.make || model.brand, model.model || model.name || model.title || model.label);
}
function summarize(store, value) {
  const steps = (Array.isArray(value.steps) ? value.steps : [])
    .map((step) =>
      join(
        step.name || step.kind,
        recordName(store, step.recipe),
        step.dilution,
        step.durationSeconds && step.durationSeconds + "s",
      ),
    )
    .join(", ");
  return join(
    value.name || value.title,
    value.process,
    steps,
    recordName(store, value.scanner),
    value.software,
    value.resolution && value.resolution + " dpi",
    value.fileFormat,
    value.printProcess,
    value.printMethod,
    recordName(store, value.paper),
    recordName(store, value.printer),
    value.size,
    value.labService,
  );
}
function metadata(store, photo, exif, selected) {
  const gallery = store.recordsByCollection[NS.gallery.item]?.find((r) => r.value.item === photo?.uri)?.value.gallery;
  const capture = photo?.capture || {
    ...store.galleryDefaultsByGallery.get(gallery)?.value,
    ...store.photoCaptureByPhoto.get(photo?.uri)?.value,
  };
  const shot = photo?.shot || (photo?.uri && store.instance.exposure?.find((r) => r.value.photo === photo.uri)?.value);
  const roll = store.byUri.get(capture.filmRoll || shot?.roll)?.item.value;
  const form = exifToForm(exif);
  const logged = shotExif(shot || {});
  const process = { development: "", digitization: "", printing: "", processing: "" };
  const records = {};
  for (const record of selected) {
    const type = collectionOf(record.uri).split(".").pop();
    const field =
      { developSession: "development", digitizeSession: "digitization", printSession: "printing" }[type] ||
      "processing";
    process[field] = join(process[field], summarize(store, record.value));
    records[type] = record.value;
  }
  return {
    ...process,
    records,
    selected: [...selected].map((r) => r.value),
    caption: photo?.value.caption || "",
    alt: photo?.value.alt || "",
    camera: recordName(store, capture.camera || shot?.camera || roll?.camera) || join(form.make, form.model),
    lens: recordName(store, capture.lens || shot?.lens) || join(form.lensMake, form.lensModel),
    film: recordName(store, roll?.stock),
    aperture: form.fNumber || logged.fNumber,
    shutter: form.exposureTime || logged.exposureTime,
    iso: form.iSO || logged.iSO || roll?.shotAtIso || "",
    date: form.dateTimeOriginal || shot?.takenAt || "",
    focalLength: form.focalLengthIn35mmFormat,
    exif: form,
    capture,
    shot: shot || {},
    roll: roll || {},
  };
}

function processChooser(store, photos, exposures, change) {
  const selected = new Set();
  const allowed = new Set([
    ...Object.values(NS.process),
    NS.session.capture,
    ...Object.values(NS.workflow),
    NS.meter.reading,
    NS.print.exposurePlan,
    ...Object.values(NS.catalog),
    ...Object.values(NS.instance),
  ]);
  const records = [...store.byUri.values()].map((v) => v.item).filter((r) => allowed.has(collectionOf(r.uri)));
  const uris = new Set(photos.map((p) => p.uri).filter(Boolean));
  const direct = new Set(uris);
  const rolls = new Set();
  const gear = new Set();
  const frames = new Map();
  const dates = [];
  const byTime = new Set();
  for (const [i, photo] of photos.entries()) {
    const { capture, shot, roll, date } = metadata(store, photo, exposures[i], []);
    const filmRoll = capture.filmRoll || shot.roll;
    if (filmRoll) {
      rolls.add(filmRoll);
      const number = capture.frameIndex || shot.frameNumber;
      if (number) {
        if (!frames.has(filmRoll)) frames.set(filmRoll, new Set());
        frames.get(filmRoll).add(number);
      }
    }
    for (const uri of [capture.shoot, shot.shoot, ...(shot.meterReadings || [])]) if (uri) direct.add(uri);
    for (const uri of [
      capture.camera,
      shot.camera,
      roll.camera,
      capture.lens,
      shot.lens,
      capture.filmBack,
      roll.filmBack,
      roll.stock,
      ...(capture.filters || []),
    ])
      if (uri) gear.add(uri);
    const {
      photo: time,
      rollIds,
      shootIds,
    } = captureMatches(date, store.instance.filmRoll || [], store.shoots || [], []);
    if (time) dates.push(time);
    for (const id of [...rollIds, ...shootIds]) byTime.add(id);
  }
  const rank = ({ uri, value: v }) => {
    if (direct.has(uri) || uris.has(v.photo) || uris.has(v.sourcePhoto) || v.photos?.some?.((p) => uris.has(p)))
      return 4;
    if (
      rolls.has(uri) ||
      v.filmRolls?.some?.((r) => rolls.has(r)) ||
      v.rolls?.some?.((r) => rolls.has(r)) ||
      (rolls.has(v.filmRoll) && (!v.frameNumber || frames.get(v.filmRoll)?.has(v.frameNumber))) ||
      (v.frameNumber && frames.get(v.roll)?.has(v.frameNumber))
    )
      return 3;
    if (gear.has(uri)) return 2;
    if (
      byTime.has(uri) ||
      (!v.photo && v.takenAt && dates.some((t) => Number.isFinite(shotDistance(t, captureTime(v.takenAt)))))
    )
      return 1;
    return 0;
  };
  const scores = new Map(records.map((r) => [r.uri, rank(r)]));
  const eventDate = (v) => v.takenAt || v.startedAt || v.finishedAt || v.endedAt || v.loadedAt || "";
  records.sort((a, b) => scores.get(b.uri) - scores.get(a.uri) || eventDate(b.value).localeCompare(eventDate(a.value)));
  const picker = el("select", { "aria-label": "Add process or shoot" });
  const search = el("input", {
    type: "search",
    placeholder: "Find work, gear or a record",
    "aria-label": "Filter metadata records",
  });
  const options = records.map((r) => {
    const kind = collectionOf(r.uri).split(".").pop();
    const date = eventDate(r.value).slice(0, 10);
    return {
      uri: r.uri,
      label: join(
        ["", "Time match ·", "Gear ·", "Same roll ·", "Linked ·"][scores.get(r.uri)],
        processTypes[kind] || kind,
        date,
        r.value.frameNumber && "Frame " + r.value.frameNumber,
        summarize(store, r.value) || r.value.label || recordName(store, r.uri),
      ).slice(0, 140),
    };
  });
  function filter() {
    const term = search.value.trim().toLowerCase();
    picker.replaceChildren(
      option("", "Add process or record…"),
      ...options.filter((o) => o.label.toLowerCase().includes(term)).map((o) => option(o.uri, o.label)),
    );
  }
  search.oninput = filter;
  filter();
  const rows = el("div");
  picker.onchange = () => {
    const record = records.find((r) => r.uri === picker.value);
    const text = picker.selectedOptions[0].text;
    picker.value = "";
    if (!record || selected.has(record)) return;
    selected.add(record);
    const row = el("div", { class: "row" }, [
      el("span", {}, text),
      iconButton(icon("x"), "Remove " + text, () => {
        row.remove();
        selected.delete(record);
        change();
      }),
    ]);
    rows.append(row);
    change();
  };
  return { node: el("div", {}, [el("div", { class: "photo-actions" }, [search, picker]), rows]), selected };
}
const error = (err) => userFacingError(err) || "Couldn’t complete that action.";
export async function compose(ctx, photos = [], space = null, files = []) {
  const { panel, agent, did, accounts } = ctx;
  const root = el("section", { class: "composer" });
  const close =
    ctx.dialog?.querySelector(".modal-actions button") || iconButton(icon("x"), "Close composer", () => root.remove());
  const status = el("p", { class: "small muted", role: "status" }, "Loading metadata…");
  panel.querySelector(".composer")?.remove();
  panel.prepend(root);
  if (!ctx.dialog) {
    root.append(el("div", { class: "row between" }, [el("h2", {}, space ? "Share in space" : "New post"), close]));
    root.scrollIntoView({ block: "start" });
  }
  root.append(status);
  try {
    await ctx.prepareLibrary?.();
    const [store, [exposures]] = await Promise.all([
      readLibraryStore({ refreshIfCold: true }),
      listPhotoCollections(agent, did, [COLLECTIONS.exif], { refresh: false }),
    ]);
    if (!root.isConnected) return;
    const exifByPhoto = new Map(exposures.map((r) => [r.value.photo, r.value]));
    if (files.length > 30) throw new Error("Choose up to 30 photos.");
    const items = [...photos];
    for (const file of files) {
      const form = await fileToExifForm(file);
      if (!root.isConnected) return;
      const item = { file, value: { alt: "" } };
      if (Object.values(form).some(Boolean)) item.exif = formToExifValue(form);
      items.push(item);
    }
    const exposuresByItem = items.map((item) => item.exif ?? exifByPhoto.get(item.uri));
    const alt = items.map((item, i) =>
      el("input", {
        type: "text",
        "aria-label": "Image " + (i + 1) + " alt text",
        value: item.value.alt || "",
        placeholder: "Describe image " + (i + 1),
      }),
    );
    const attach = el(
      "div",
      { class: "composer-photos" },
      items.map((item, i) =>
        el("div", {}, [
          item.file
            ? el("span", {}, item.file.name)
            : lazyThumb(agent, did, item.value.photo, "post-thumb", item.value.alt || ""),
          alt[i],
        ]),
      ),
    );
    const choose = el(
      "select",
      { "aria-label": "Photo for metadata" },
      items.map((p, i) => option(String(i), p.file?.name || p.value.alt || "Photo " + (i + 1))),
    );
    const picker = processChooser(store, items, exposuresByItem, update);
    const templateKey = "hypo:post-templates:" + did;
    let custom = {};
    try {
      custom = JSON.parse(localStorage.getItem(templateKey) || "{}") || {};
    } catch {
      /* defaults remain available */
    }
    const formats = { ...templates, ...custom };
    const preset = el(
      "select",
      { "aria-label": "Metadata format" },
      Object.keys(formats).map((k) => option(k, k)),
    );
    preset.value = items.length ? "Camera and lens" : "Process notes";
    const pattern = el(
      "textarea",
      { rows: 3, "aria-label": "Liquid template", maxlength: 4000 },
      formats[preset.value],
    );
    preset.onchange = () => {
      pattern.value = formats[preset.value];
      update();
    };
    const storeTemplate = iconButton(icon("book"), "Save template on this device", () => {
      const name = prompt("Template name")?.trim();
      if (!name || Object.hasOwn(templates, name) || name === "__proto__") return;
      if (!Object.hasOwn(custom, name)) preset.append(option(name, name));
      formats[name] = custom[name] = pattern.value;
      localStorage.setItem(templateKey, JSON.stringify(custom));
      preset.value = name;
    });
    const film = el("input", { type: "checkbox" });
    const include = el("input", { type: "checkbox" });
    const details = el("pre", { class: "sample-fields" });
    const destinations = el("div", { class: "post-destinations", role: "group", "aria-label": "Post to" });
    const drafts = new Map(),
      savedText = new Map();
    const accountRows = el("div", { class: "destination-accounts" });
    const previews = el("div", { class: "post-drafts" });
    const libraryAccount = { did, label: did };
    const successes = new Set();
    const preparedPosts = new Map();
    const plans = new Map();
    const results = el("div", { role: "status", class: "publication-results" });
    const summary = el("div", { class: "publication-summary small", "aria-live": "polite" });
    const destinationsByAccount = () => {
      const targets = new Map();
      for (const draft of drafts.values()) {
        for (const account of draft.choice?.values() || [libraryAccount]) {
          if (!targets.has(account.did)) targets.set(account.did, { ...account, posts: [] });
          targets.get(account.did).posts.push({ provider: draft.provider, text: draft.text, title: draft.title.value });
        }
      }
      return [...targets.values()];
    };
    const describe = (target) =>
      space || target.posts.map((p) => platforms[p.provider]).join(", ") + " · " + target.label;
    let locked = false;
    const submit = button(space ? "Publish in this space" : "Publish", async () => {
      if (!locked) update();
      if (submit.disabled) return;
      const targets = destinationsByAccount().filter((target) => !successes.has(target.did));
      if (
        !targets.length ||
        !confirm(space ? "Publish to " + space + "?" : "Publish publicly?\n\n" + targets.map(describe).join("\n"))
      )
        return;
      submit.disabled = close.disabled = true;
      const options = { space, film: drafts.has("zeens") && film.checked, includeExif: include.checked };
      const descriptions = alt.map((a) => a.value);
      root.inert = true;
      status.textContent = "Checking accounts…";
      try {
        // Resolve every destination before uploading or publishing anything.
        const clients = await Promise.all(targets.map((t) => (t.did === did ? agent : accounts.accountAgent(t.did))));
        const originals = [];
        if (targets.some((t) => !preparedPosts.has(t.did))) {
          for (const [i, p] of items.entries()) {
            status.textContent = "Reading photo " + (i + 1) + " of " + items.length + "…";
            if (p.file) originals.push(p.file);
            else {
              const data = await blobBytes(agent, did, p.value.photo);
              if (!data) throw new Error("Image unavailable");
              originals.push(new File([data.bytes], "image", { type: data.type }));
            }
          }
        }
        const messages = targets.map((t) => el("p", { class: "small" }, describe(t) + " …"));
        results.append(...messages);
        status.textContent = "Publishing…";
        const outcomes = await Promise.allSettled(
          targets.map(async (target, index) => {
            const client = clients[index];
            if (!preparedPosts.has(target.did)) {
              const images = [];
              for (const [i, file] of originals.entries()) {
                const prepared = await prepareAndUploadPhoto(client, file);
                images.push({
                  ...prepared,
                  primary: items[i].publication ? undefined : items[i].uri,
                  alt: descriptions[i],
                  exif: exposuresByItem[i],
                });
              }
              // Retry with the exact same record keys if a response is lost.
              const destinations = [];
              preparedPosts.set(
                target.did,
                await planPosts(target.did, target.posts, images, { ...options, destinations }),
              );
              plans.set(target.did, destinations);
            }
            await submitPosts(client, target.did, preparedPosts.get(target.did), space);
            successes.add(target.did);
            if (!space) {
              const services = target.posts.map((post) => platforms[post.provider]);
              ctx.onPublished?.(target, services);
            }
            messages[index].textContent = "Published to " + describe(target);
          }),
        );
        const links = confirmedDestinations(did, items, plans, successes);
        let note = "";
        if (links.length) {
          status.textContent = "Saving photo links…";
          try {
            const store = photoDestinations(agent, did);
            await store.remember(links);
            note = store.problem
              ? (store.durable
                  ? "Photo links saved only on this device. "
                  : "Photo links kept for this session only. ") + store.problem
              : "Photo links synced privately.";
            ctx.onLinksChanged?.();
          } catch {
            note = "Couldn’t save the photo links. Your posts succeeded.";
          }
        }
        if (outcomes.some((o) => o.status === "rejected")) {
          outcomes.forEach((o, i) => {
            if (o.status === "rejected") messages[i].textContent = describe(targets[i]) + " — " + error(o.reason);
          });
          locked = true;
          for (const child of root.children)
            if (![ctx.dialog ? null : root.firstChild, results, status, submit].includes(child)) child.inert = true;
          status.textContent = "Check unconfirmed posts before retrying. Confirmed accounts will be skipped. " + note;
          submit.textContent = "Retry unconfirmed posts";
          submit.disabled = false;
          return;
        }
        root.replaceChildren(
          el(
            "h2",
            {},
            space ? "Published in this space" : "Published to " + destinationsByAccount().map(describe).join(" · "),
          ),
          ...(note ? [el("p", { role: "status", class: "small" }, note)] : []),
          ...(ctx.dialog ? [] : [close]),
        );
        if (space) ctx.refresh?.();
        else ctx.refreshPhotos?.();
      } catch (err) {
        status.textContent = error(err);
        submit.disabled = false;
      } finally {
        root.inert = false;
        close.disabled = false;
      }
    });
    function update() {
      if (locked) return;
      let valid = drafts.size > 0;
      const index = Number(choose.value);
      const data = metadata(store, items[index], exposuresByItem[index], picker.selected);
      data.alt = alt[index]?.value || "";
      details.textContent = JSON.stringify(data, null, 2);
      status.textContent = items.length > 30 ? "Choose up to 30 photos." : "";
      if (items.length > 30) valid = false;
      for (const draft of drafts.values()) {
        if (draft.choice && !draft.choice.values().length) valid = false;
        try {
          draft.text = renderPost(pattern.value, { ...data, service: draft.provider }, draft.body.value);
          const result = checkPost(draft.provider, draft.text, draft.title.value, items.length);
          draft.preview.textContent = draft.text;
          draft.count.textContent = join(result.count, result.problem);
          if (result.problem) valid = false;
          if (draft.choice && !draft.choice.values().length)
            draft.count.textContent = "Choose an account for " + platforms[draft.provider] + ".";
        } catch (err) {
          draft.count.textContent = error(err);
          draft.preview.textContent = "";
          valid = false;
        }
      }
      if (!space) summary.replaceChildren(...destinationsByAccount().map((t) => el("div", {}, describe(t))));
      submit.disabled = !valid;
    }
    function toggle(provider, label, control) {
      if (drafts.has(provider)) {
        savedText.set(provider, drafts.get(provider));
        drafts.get(provider).choice?.node.remove();
        drafts.get(provider).node.remove();
        drafts.delete(provider);
        control.setAttribute("aria-pressed", "false");
      } else {
        if (savedText.has(provider)) {
          const prior = savedText.get(provider);
          if (prior.choice) accountRows.append(prior.choice.node);
          previews.append(prior.node);
          drafts.set(provider, prior);
          control.setAttribute("aria-pressed", "true");
        } else {
          const gallery = provider === "grain" || provider === "space";
          const title = el("input", { "aria-label": label + " gallery title", placeholder: "Gallery title" });
          const body = el("textarea", { rows: 2, placeholder: "Write a caption…", "aria-label": label + " text" });
          const preview = el("p", { class: "post-preview" });
          const count = el("span", { class: "small muted", role: "status" });
          const choice = !space && accounts ? accountChoice(accounts, did, provider, label, update) : null;
          if (choice) accountRows.append(choice.node);
          const node = el("section", {}, [el("h3", {}, label), gallery ? title : null, body, preview, count]);
          previews.append(node);
          drafts.set(provider, { node, provider, title, body, preview, count, choice });
          control?.setAttribute("aria-pressed", "true");
        }
      }
      include.parentElement.hidden = !(drafts.size && exposuresByItem.some(Boolean));
      film.parentElement.hidden = !drafts.has("zeens");
      update();
    }
    root.append(
      attach,
      ...(space ? [] : [el("strong", {}, "Post to")]),
      destinations,
      !space && accounts
        ? addAccountForm(accounts, () => {
            for (const d of [...drafts.values(), ...savedText.values()]) d.choice?.render();
            update();
          })
        : null,
      accountRows,
      items.length > 1 ? choose : null,
      picker.node,
      el("div", { class: "photo-actions field-actions" }, [preset, storeTemplate]),
      pattern,
      el("details", {}, [
        el("summary", {}, "Available Liquid fields"),
        el(
          "p",
          { class: "small muted" },
          "Use {{ camera }} or {{ records.digitizeSession.software }}. Check the preview for sensitive details before sharing.",
        ),
        details,
      ]),
      el("label", { hidden: true }, [film, " Mark as film on Zeens"]),
      el("label", { hidden: true }, [
        include,
        space
          ? " Include camera, lens and exposure records in this space"
          : " Include camera, lens and exposure records (Grain, Zeens or Flashes for Bluesky)",
      ]),
      previews,
      summary,
      results,
      status,
      submit,
    );
    root.oninput = update;
    root.onchange = update;
    if (space) toggle("space", space);
    else
      for (const [provider, label] of Object.entries(platforms)) {
        if (!items.length && provider === "grain") continue;
        const control = button(label, () => {
          toggle(provider, label, control);
          control.replaceChildren(icon(drafts.has(provider) ? "check" : "plus", 16), label);
        });
        control.prepend(icon("plus", 16));
        control.setAttribute("aria-pressed", "false");
        destinations.append(control);
      }
    update();
  } catch (err) {
    status.textContent = error(err);
  }
}

export async function spaces(ctx) {
  const { panel, agent, did } = ctx;
  const client = spaceClient(agent);
  const status = el("p", { role: "status", class: "muted small" }, "Loading spaces…");
  const list = el("select", { "aria-label": "Space", hidden: true });
  const body = el("div");
  const create = button("Create personal space", async () => {
    if (!confirm("Create a personal photo space on your PDS? Your PDS and authorized apps can read its contents."))
      return;
    create.disabled = true;
    try {
      const ref = await client.create();
      add(ref);
      list.value = ref;
      await show();
    } catch (err) {
      status.textContent = error(err);
    } finally {
      create.disabled = false;
    }
  });
  const group = el("input", {
    placeholder: "Group DID or space reference",
    "aria-label": "Grain group DID or space reference",
  });
  const openGroup = button("Open group", async () => {
    const match = /^(?:at:space\/)?(did:(?:plc|web):[a-zA-Z0-9._:%-]+)(?:\/social\.grain\.group\.pool\/self)?$/.exec(
      group.value.trim(),
    );
    if (!match) {
      status.textContent = "Enter the group’s DID or Grain pool reference.";
      return;
    }
    const ref = "at:space/" + match[1] + "/social.grain.group.pool/self";
    add(ref);
    list.value = ref;
    await show();
  });
  const grainSetup = el("details", {}, [
    el("summary", {}, "Grain groups and private accounts"),
    el("p", { class: "muted small" }, [
      el("a", { href: "https://grain.social/groups", target: "_blank", rel: "noopener" }, "Start a group on Grain"),
      " · ",
      el(
        "a",
        { href: "https://grain.social/settings/private", target: "_blank", rel: "noopener" },
        "Set up a private account on Grain",
      ),
    ]),
    el("div", { class: "photo-actions field-actions" }, [group, openGroup]),
  ]);
  const files = el("input", { type: "file", accept: "image/*", multiple: true, hidden: true });
  const upload = iconButton(icon("upload", 20), "Upload to space", () => files.click());
  files.onchange = () => {
    if (files.files.length) compose({ ...ctx, refresh: show }, [], list.value, [...files.files]);
    files.value = "";
  };
  let urls = [];
  function add(ref) {
    list.hidden = false;
    if (Array.from(list.options).some((o) => o.value === ref)) return;
    const [, authority, type, key] = ref.split("/");
    list.append(
      option(
        ref,
        type === SPACE_TYPES[0]
          ? "Personal · " + key
          : type === SPACE_TYPES[1]
            ? "Grain · approved followers"
            : "Grain group · " + authority,
      ),
    );
  }
  async function show() {
    const space = list.value;
    upload.hidden = !space;
    upload.disabled = true;
    panel.querySelector(".composer")?.remove();
    panel.querySelector(".space-editor")?.remove();
    body.replaceChildren();
    urls.forEach((url) => URL.revokeObjectURL(url));
    urls = [];
    if (!space) {
      status.textContent = "No photo spaces found.";
      return;
    }
    const native = space.split("/")[2] === SPACE_TYPES[0];
    status.textContent = "Loading your space photos…";
    try {
      const photoNS = native ? PHOTO : COLLECTIONS.photo,
        exifNS = native ? EXIF : COLLECTIONS.exif;
      const [images, albums, exposures] = await Promise.all([
        client.records(space, did, photoNS),
        client.records(space, did, native ? ALBUM : COLLECTIONS.gallery),
        client.records(space, did, exifNS),
      ]);
      if (list.value !== space) return;
      upload.disabled = false;
      status.textContent = images.length ? albums.map((a) => a.value.title).join(" · ") : "No photos here yet.";
      const inspector = el("div");
      body.before(inspector);
      inspector.className = "space-editor";
      for (const { value, rkey, cid: revision } of images) {
        const image = el("img", { class: "catalog-thumb", alt: value.alt || "" });
        const uri = space + "/" + did + "/" + photoNS + "/" + rkey;
        const exif = exposures.find((e) => e.value.photo === uri);
        const control = button(value.alt || "Edit photo", () => {
          const alt = el("textarea", { rows: 2 }, value.alt || "");
          const form = exifToForm(exif?.value);
          const inputs = {};
          const grid = el("div", { class: "space-fields" });
          for (const [name, label] of Object.entries({
            make: "Camera make",
            model: "Camera model",
            lensMake: "Lens make",
            lensModel: "Lens model",
            fNumber: "Aperture",
            exposureTime: "Exposure",
            iSO: "ISO",
            focalLengthIn35mmFormat: "Focal length (35mm)",
            flash: "Flash",
            dateTimeOriginal: "Capture date and time",
          })) {
            const input = el("input", { value: form[name], type: "text" });
            inputs[name] = input;
            grid.append(field(label, input));
          }
          const result = el("p", { role: "status" });
          const save = button("Save in space", async () => {
            save.disabled = true;
            try {
              const current = await client.records(space, did, photoNS);
              if (current.find((r) => r.rkey === rkey)?.cid !== revision)
                throw new Error("This photo has changed. Reopen it to review.");
              const updates = [
                {
                  $type: "com.atproto.space.applyWrites#update",
                  collection: photoNS,
                  rkey,
                  value: { ...value, alt: alt.value },
                },
              ];
              if (Object.keys(form).some((k) => inputs[k].value !== form[k])) {
                const currentExif = await client.records(space, did, exifNS);
                if (currentExif.find((e) => e.value.photo === uri)?.cid !== exif?.cid)
                  throw new Error("Exposure metadata changed. Reopen this space before saving.");
                const metadata = formToExifValue(
                  Object.fromEntries(Object.entries(inputs).map(([k, node]) => [k, node.value])),
                  uri,
                  exif?.value.createdAt,
                );
                updates.push({
                  $type: exif ? "com.atproto.space.applyWrites#update" : "com.atproto.space.applyWrites#create",
                  collection: exifNS,
                  rkey: exif?.rkey || TID.nextStr(),
                  value: { ...metadata, $type: exifNS },
                });
              }
              await client.write(space, did, updates);
              if (list.value === space) await show();
            } catch (err) {
              result.textContent = error(err);
              save.disabled = false;
            }
          });
          inspector.replaceChildren(
            el("div", { class: "row between" }, [
              el("h2", {}, "Space photo"),
              iconButton(icon("x"), "Close editor", () => inspector.replaceChildren()),
            ]),
            field("Alt text", alt),
            grid,
            result,
            save,
          );
          inspector.scrollIntoView({ block: "start" });
        });
        control.className = "photo-tile";
        control.prepend(image);
        body.append(control);
        const cid = blobCid(value.image || value.photo);
        if (cid)
          client
            .blob(space, did, cid)
            .then((blob) => {
              if (!image.isConnected) return;
              image.src = URL.createObjectURL(blob);
              urls.push(image.src);
            })
            .catch(() => {
              image.alt = "Image unavailable";
            });
      }
    } catch (err) {
      if (list.value !== space) return;
      status.textContent = error(err);
      retry.hidden = false;
    }
  }
  const retry = button("Retry", () => spaces(ctx));
  const warning = el("p", { class: "muted small", role: "status", hidden: true });
  list.onchange = show;
  body.className = "photo-catalog";
  retry.hidden = create.hidden = upload.hidden = grainSetup.hidden = true;
  panel.replaceChildren(
    el(
      "p",
      { class: "muted small" },
      "Space photos stay off your public profile. Anyone with access to the space can see them.",
    ),
    el("div", { class: "photo-actions" }, [
      el("div", { class: "field-actions space-choice" }, [list, upload]),
      create,
      files,
    ]),
    status,
    warning,
    retry,
    grainSetup,
    body,
  );
  const results = await Promise.allSettled(SPACE_TYPES.map((type) => client.list(did, type)));
  if (!panel.isConnected) return;
  const names = ["personal spaces", "Grain private spaces", "Grain groups"];
  const missing = [];
  for (const [index, result] of results.entries()) {
    if (result.status === "fulfilled") {
      for (const ref of result.value) add(ref);
    } else missing.push(names[index]);
  }
  retry.hidden = !missing.length;
  if (missing.length === results.length) {
    status.textContent = error(results[0].reason);
    return;
  }
  create.hidden = results[0].status === "rejected";
  grainSetup.hidden = false;
  if (missing.length) {
    warning.textContent = "Couldn’t load " + missing.join(" or ") + ".";
    warning.hidden = false;
  }
  if (list.options.length) await show();
  else if (!missing.length) status.textContent = "No photo spaces found.";
  else status.textContent = "";
}
