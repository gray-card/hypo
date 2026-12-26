import { el, field, openModal } from "@hypo/ui";
import { loadPanproto } from "@hypo/schema-runtime";
import { linkDirectory, readLinked, sendLinked, draftRow } from "../linkedWorkspace.ts";
import { projectRecipe, restoreRecipe, createSequence, readSequence, checkSteps } from "@hypo/domain";
import type { AppGraycardEditSequenceMain as Sequence, AppGraycardEditOperationStep as Step } from "@hypo/lexicon";

interface Stored {
  uri: string;
  value: Record<string, unknown>;
}

export function openEditSequence(
  subject: string,
  records: Record<string, Stored[]>,
  publish?: (value: Sequence) => Promise<string>,
  did?: string,
) {
  let steps: Step[] = [];
  let original: Sequence | undefined;
  const timeline = el("ol");
  const status = el("div", { role: "status", class: "muted small" });
  const kind = el(
    "select",
    {},
    ["exposure", "contrast", "saturation", "invert"].map((k) => el("option", { value: k }, k)),
  );
  const amount = el("input", { type: "number", value: 0.5, step: 0.05, min: -8, max: 8 });
  const region = el("select", {}, [el("option", { value: "" }, "Entire image")]);
  let regions = (records["app.graycard.scene.region"] || []).filter((r) => r.value.photo === subject && r.value.bbox);
  let nodes = records["app.graycard.scene.node"] || [];
  const showRegions = () =>
    regions.forEach((r, i) =>
      region.append(
        el(
          "option",
          { value: r.uri },
          String(nodes.find((n) => n.value.region === r.uri)?.value.label || "Region " + (i + 1)),
        ),
      ),
    );
  showRegions();
  kind.onchange = () => {
    amount.disabled = kind.value === "invert";
    amount.value = kind.value === "exposure" ? "0.5" : "1";
    amount.min = kind.value === "exposure" ? "-8" : "0";
  };
  const button = (label: string, action: () => void) =>
    el("button", { type: "button", class: "ghost small-btn", onclick: action }, label);
  const showError = (e: unknown) => {
    status.textContent = e instanceof Error ? e.message : String(e);
  };
  const sequence = () =>
    readSequence({
      ...original,
      ...createSequence(subject, steps, original?.createdAt),
      ...(original ? { updatedAt: new Date().toISOString() } : {}),
      recipe: undefined,
    });
  const commit = (next: Step[]) => {
    try {
      checkSteps(next);
      steps = next;
      draw();
    } catch (e) {
      showError(e);
    }
  };
  const details = el("pre", { class: "inspect-json" });
  const draw = () => {
    details.textContent = JSON.stringify(steps, null, 2);
    status.textContent = steps.length ? "" : "Add an adjustment or load a saved sequence.";
    timeline.replaceChildren(
      ...steps.map((s, i) => {
        const name = [
          s.kind,
          ...s.parameters.map((p) => String(p.value / p.scale) + " " + p.unit),
          s.selectionSnapshot ? "selected area" : "",
          s.enabled === false ? "disabled" : "",
        ].join(" ");
        return el("li", {}, [
          el("span", {}, name),
          el("div", { class: "row wrap" }, [
            i
              ? button("Move earlier", () => {
                  const copy = steps.slice();
                  copy.splice(i, 1);
                  copy.splice(i - 1, 0, s);
                  commit(copy);
                })
              : null,
            button(s.enabled === false ? "Enable" : "Disable", () =>
              commit(steps.map((t) => (t === s ? { ...s, enabled: s.enabled === false } : t))),
            ),
            button("Remove", () => commit(steps.filter((t) => t !== s))),
          ]),
        ]);
      }),
    );
  };
  const add = button("Add adjustment", () => {
    if (!amount.disabled && (!amount.value || !amount.reportValidity())) return;
    const r = regions.find((r) => r.uri === region.value);
    const exposure = kind.value === "exposure";
    const next: Step = {
      id: crypto.randomUUID(),
      kind: kind.value,
      parameters: amount.disabled
        ? []
        : [
            {
              name: exposure ? "ev" : "factor",
              unit: exposure ? "EV" : "ratio",
              value: Math.round(Number(amount.value) * 1000),
              scale: 1000,
            },
          ],
    };
    if (r)
      next.selectionSnapshot = {
        basis: "input",
        sourceRegion: r.uri,
        targetNode: nodes.find((n) => n.value.region === r.uri)?.uri,
        bbox: structuredClone(r.value.bbox) as { x: number; y: number; w: number; h: number },
      };
    commit([...steps, next]);
  });
  const load = (data: unknown) => {
    const source = readSequence(data);
    if (source.subject !== subject) throw Error("This sequence belongs to another image.");
    original = source;
    commit(source.steps);
  };
  const file = el("input", { type: "file", accept: ".json,application/json" });
  file.onchange = async () => {
    try {
      if (file.files?.[0]) load(JSON.parse(await file.files[0].text()));
    } catch (e) {
      showError(e);
    } finally {
      file.value = "";
    }
  };
  let saved = (records["app.graycard.edit.sequence"] || []).filter((r) => r.value.subject === subject);
  const select = el("select", {}, [
    el("option", { value: "" }, "Choose a sequence"),
    ...saved.map((r) => el("option", { value: r.uri }, String(r.value.createdAt))),
  ]);
  select.onchange = () => {
    try {
      if (select.value) load(saved.find((r) => r.uri === select.value)?.value);
    } catch (e) {
      showError(e);
    }
  };
  const linkedStatus = el("p", { class: "muted small", role: "status" });
  let directory: FileSystemDirectoryHandle | undefined;
  const send = button("Save local copy", async () => {
    try {
      if (!directory || !did) throw Error("Connect the Gray Card folder first.");
      const value = sequence();
      if (value.steps.some((s) => s.kind.startsWith("graycard."))) restoreRecipe(await loadPanproto(), value);
      await sendLinked(directory, did, [draftRow(value)]);
      linkedStatus.textContent = "Local sequence saved in hypo.json.";
    } catch (e) {
      showError(e);
    }
  });
  send.hidden = true;
  const link = button("Connect Gray Card folder", async () => {
    try {
      if (!did) return;
      directory = await linkDirectory();
      send.hidden = false;
      link.disabled = true;
      let previous = "";
      const poll = async () => {
        if (!linkedStatus.isConnected || !directory) return;
        try {
          const data = await readLinked(directory, did);
          const current = JSON.stringify(data.records);
          if (current !== previous) {
            const get = (name: string) =>
              data.records
                .filter((row) => row.collection === name)
                .map((row) => ({ uri: "at://" + did + "/" + name + "/" + row.rkey, value: row.value }));
            const recipes = get("app.graycard.edit.recipe").filter(
              (r) => r.value.subject === subject && r.value.engine === "graycard",
            );
            const views: Stored[] = [];
            for (const r of recipes)
              views.push({ uri: r.uri, value: { ...projectRecipe(await loadPanproto(), r.value) } });
            const merge = (name: string, extra: Stored[] = []) => [
              ...new Map([...(records[name] || []), ...get(name), ...extra].map((r) => [r.uri, r])).values(),
            ];
            saved = merge("app.graycard.edit.sequence", views).filter((r) => r.value.subject === subject);
            select.replaceChildren(
              el("option", { value: "" }, "Choose a sequence"),
              ...saved.map((r) =>
                el("option", { value: r.uri }, String(r.value.createdAt) + " · " + r.uri.split("/").pop()),
              ),
            );
            regions = merge("app.graycard.scene.region").filter((r) => r.value.photo === subject && r.value.bbox);
            nodes = merge("app.graycard.scene.node");
            const target = region.value;
            region.replaceChildren(el("option", { value: "" }, "Entire image"));
            showRegions();
            if (regions.some((r) => r.uri === target)) region.value = target;
            previous = current;
          }
          linkedStatus.textContent =
            "Connected · " +
            saved.length +
            " sequences and recipes · " +
            regions.length +
            " regions. Select a sequence to load it.";
        } catch (e) {
          linkedStatus.textContent = String(e);
        }
        if (linkedStatus.isConnected) window.setTimeout(poll, 2000);
      };
      await poll();
    } catch (e) {
      showError(e);
    }
  });
  const download = button("Download sequence", () => {
    try {
      const url = URL.createObjectURL(new Blob([JSON.stringify(sequence(), null, 2)], { type: "application/json" }));
      const a = el("a", { download: "sequence.json", href: url });
      a.click();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    } catch (e) {
      showError(e);
    }
  });
  draw();
  openModal(
    "Digital edit sequence",
    [
      el(
        "p",
        { class: "muted small" },
        "Record adjustments in execution order. Exposure uses stops. Contrast and saturation use multipliers. Download to render with Gray Card. Closing discards unsaved changes.",
      ),
      field("Saved sequences", select),
      did ? link : null,
      linkedStatus,
      send,
      field("Load sequence", file),
      el("div", { class: "row wrap" }, [
        field("Operation", kind),
        field("Amount", amount),
        field("Apply to", region),
        add,
      ]),
      timeline,
      el("details", {}, [el("summary", {}, "Inspect steps"), details]),
      status,
      download,
      publish
        ? el(
            "p",
            { class: "muted small" },
            "Publishing creates a public record including the photo link, selected regions and all fields on imported steps.",
          )
        : null,
    ],
    publish
      ? async () => {
          if (!steps.length) throw Error("Add an adjustment first.");
          if (steps.some((s) => s.kind.startsWith("graycard.")))
            throw Error("Native passes require local recipe data. Save this sequence locally.");
          await publish(createSequence(subject, steps));
        }
      : null,
    { hideSave: !publish, saveLabel: "Publish sequence", cancelLabel: "Close" },
  );
}
