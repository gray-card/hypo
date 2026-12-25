import { NS } from "@hypo/lexicon/namespaces";
import { blobBytes, blobCid, keepPublication, writeHypo } from "../grain.js";
import { deleteRecord } from "../graycard.js";
import { photoOrigin, sourceName } from "../photoCatalog.js";
import { el, userFacingError } from "./dom.js";
import { iconButton } from "../../apps/web/src/views/icon-button.ts";
import { icon } from "./icons.js";
import { lazyThumb } from "./lazy.js";
import "../styles/views/composer.css";

export function similar(a, b) {
  if (!a || !b || Math.abs(a.ratio / b.ratio - 1) > 0.012 || a.range < 35 || b.range < 35) return false;
  let difference = 0;
  for (let i = 0; i < a.pixels.length; i++) {
    difference += (a.pixels[i] - b.pixels[i]) ** 2;
    if (difference > a.pixels.length * 16) return false;
  }
  return true;
}
async function signature(agent, did, photo) {
  const { bytes, type } = await blobBytes(agent, did, photo.value.photo);
  const image = await createImageBitmap(new Blob([bytes], { type }));
  try {
    const canvas = document.createElement("canvas");
    canvas.width = canvas.height = 24;
    const ctx = canvas.getContext("2d");
    ctx.imageSmoothingQuality = "high";
    ctx.drawImage(image, 0, 0, 24, 24);
    const pixels = ctx.getImageData(0, 0, 24, 24).data;
    const range = Math.max(...pixels.filter((_, i) => i % 4 === 0)) - Math.min(...pixels.filter((_, i) => i % 4 === 0));
    return { pixels, ratio: image.width / image.height, range };
  } finally {
    image.close();
  }
}
export async function review(ctx, collect, selected, library, label, discovery) {
  const { panel, did, agent } = ctx;
  panel.querySelector(".composer")?.remove();
  const root = el("section", { class: "composer" });
  panel.prepend(root);
  const rows = el("div"),
    existing = el("details", {}, [el("summary", {}, "Linked copies")]);
  const pairs = new Set();
  const kept = new Map();
  async function ensureSaved(p) {
    if (!p.publication) return p.uri;
    if (!kept.has(p.uri)) kept.set(p.uri, await keepPublication(agent, did, p.publication));
    return kept.get(p.uri);
  }
  const status = el("p", { role: "status", class: "small muted" });
  const button = (label, onclick) => el("button", { class: "small-btn", onclick }, label);
  const accept = button("Accept all", async () => {
    accept.disabled = true;
    rows.inert = true;
    for (const pair of [...pairs]) {
      if (!root.isConnected || !(await pair.save(true))) break;
    }
    rows.inert = false;
    await ctx.refreshPhotos();
    accept.disabled = !pairs.size;
  });
  accept.disabled = true;
  function add(a, b, reason) {
    let primary = a,
      alternate = b;
    const row = el("div", { class: "match-pair" });
    const display = (p) =>
      el("div", {}, [
        lazyThumb(agent, did, p.value.photo, "post-thumb", p.value.alt || ""),
        el("strong", {}, photoOrigin(p)),
        el("span", { class: "small" }, label(p).title),
      ]);
    const remove = () => {
      row.remove();
      pairs.delete(pair);
      accept.disabled = !pairs.size;
    };
    const pair = {
      save: async (batch = false) => {
        row.inert = true;
        try {
          const first = await ensureSaved(primary);
          const second = await ensureSaved(alternate);
          if (first === second) throw new Error("These photos are already linked.");
          await writeHypo(agent, did, NS.photo.identity, {
            primary: first,
            alternate: second,
            createdAt: new Date().toISOString(),
          });
          remove();
          if (!batch) ctx.refreshPhotos();
          status.textContent = "Linked. Reopen review to separate copies.";
          return true;
        } catch (err) {
          status.textContent = userFacingError(err);
          row.inert = false;
          return false;
        }
      },
    };
    pairs.add(pair);
    const draw = () =>
      row.replaceChildren(
        display(primary),
        display(alternate),
        el("span", { class: "muted small" }, reason),
        el("span", { class: "photo-icon-group" }, [
          iconButton(icon("reorder"), "Swap primary photo", () => {
            [primary, alternate] = [alternate, primary];
            draw();
          }),
          iconButton(icon("check"), "Link these photos", () => pair.save()),
          iconButton(icon("x"), "Skip this pair", remove),
        ]),
      );
    draw();
    rows.append(row);
    accept.disabled = false;
  }
  const close = iconButton(icon("x"), "Close duplicate review", () => root.remove());
  const scan = button("Compare appearance", async () => {
    scan.disabled = true;
    const seen = [];
    let skipped = 0;
    for (const [i, p] of unique.entries()) {
      if (!root.isConnected) return;
      status.textContent = "Comparing on this device · " + (i + 1) + " / " + unique.length;
      try {
        const sig = await signature(agent, did, p);
        const match = seen.find((s) => similar(sig, s.sig));
        if (match) add(match.p, p, "Very similar");
        else seen.push({ p, sig });
      } catch {
        skipped++;
      }
    }
    status.textContent = pairs.size + " suggestions · " + skipped + " unavailable";
  });
  root.append(
    el("div", { class: "row between" }, [el("h2", {}, "Review copies"), close]),
    el(
      "p",
      { class: "muted small" },
      "The first photo will represent both copies. Linking adds public references to your Hypo profile and leaves the originals unchanged.",
    ),
    el("div", { class: "photo-actions" }, [scan, accept]),
    status,
    rows,
    existing,
  );
  root.scrollIntoView({ block: "start" });
  scan.disabled = true;
  status.textContent = "Checking your posts…";
  const photos = selected.length > 1 ? selected : await collect(root, status);
  if (!root.isConnected) return;
  scan.disabled = false;
  const known = new Map(),
    unique = [];
  if (selected.length > 1) {
    scan.hidden = true;
    for (const p of selected.slice(1)) add(selected[0], p, "Selected");
  } else {
    for (const p of [...photos].sort((a, b) => Number(!!a.publication) - Number(!!b.publication))) {
      const cid = blobCid(p.value.photo);
      if (!cid) continue;
      if (known.has(cid)) {
        const first = known.get(cid);
        add(first, p, photoOrigin(first) === photoOrigin(p) ? "Same file in separate records" : "Identical file");
      } else {
        known.set(cid, p);
        unique.push(p);
      }
    }
    status.textContent =
      (discovery.incomplete ? "Some sources couldn’t load. " : "") +
      (pairs.size ? pairs.size + " exact " + (pairs.size === 1 ? "match. " : "matches. ") : "No identical files. ") +
      "Compare appearance checks resized or compressed copies on this device.";
  }
  const { identities } = library;
  const records = new Map([...library.records, ...discovery.photos.values()].map((p) => [p.uri, p]));
  const describe = (uri) =>
    records.has(uri) ? photoOrigin(records.get(uri)) + " · " + label(records.get(uri)).title : sourceName(uri);
  existing.hidden = !identities.length;
  for (const { value, uri, cid } of identities) {
    const row = el("div", { class: "row" }, [
      el(
        "span",
        { class: "small", title: value.primary },
        describe(value.primary) + " ↔ " + describe(value.publication || value.alternate),
      ),
      button("Unlink", async () => {
        try {
          await deleteRecord(agent, did, uri, cid);
          row.remove();
          ctx.refreshPhotos();
        } catch (err) {
          status.textContent = userFacingError(err);
        }
      }),
    ]);
    row.dataset.alternate = value.publication || value.alternate;
    existing.append(row);
  }
}
