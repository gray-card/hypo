import { el, field, openModal } from "@hypo/ui";
import { createSequence, readSequence, checkSteps } from "@hypo/domain";
import type { AppGraycardEditSequenceMain as Sequence, AppGraycardEditOperationStep as Step } from "@hypo/lexicon";

interface Stored {
  uri: string;
  value: Record<string, unknown>;
}

export function openEditSequence(
  subject: string,
  records: Record<string, Stored[]>,
  publish?: (value: Sequence) => Promise<string>,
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
  const regions = (records["app.graycard.scene.region"] || []).filter((r) => r.value.photo === subject && r.value.bbox);
  const nodes = records["app.graycard.scene.node"] || [];
  regions.forEach((r, i) =>
    region.append(
      el(
        "option",
        { value: r.uri },
        String(nodes.find((n) => n.value.region === r.uri)?.value.label || "Region " + (i + 1)),
      ),
    ),
  );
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
  const saved = (records["app.graycard.edit.sequence"] || []).filter((r) => r.value.subject === subject);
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
      saved.length ? field("Saved sequences", select) : null,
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
          await publish(createSequence(subject, steps));
        }
      : null,
    { hideSave: !publish, saveLabel: "Publish sequence", cancelLabel: "Close" },
  );
}
