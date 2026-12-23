import { el, field } from "@hypo/ui";
import { captureMatches } from "../capture-time.ts";
import type { LibraryRecord } from "../library/maintenance-types.ts";

interface CaptureOptions {
  date: HTMLInputElement;
  roll: HTMLSelectElement;
  shoot: HTMLSelectElement;
  frame: HTMLInputElement;
  rolls: readonly LibraryRecord[];
  shoots: readonly LibraryRecord[];
  shots: readonly LibraryRecord[];
  photo: string;
  markDirty: () => void;
}

// Keep the original option nodes for inherited gear, copy-from-previous, and manual overrides.
function suggestedSelect(select: HTMLSelectElement, noun: string) {
  const options = [...select.options];
  const labels = new Map(options.map((option) => [option.value, option.text]));
  const toggle = el("button", { type: "button", class: "ghost small-btn" });
  const note = el("span", { class: "muted small" });
  const controls = el("div", { class: "capture-options" }, [note, toggle]);
  let expanded = false;
  let matches = new Set<string>();
  function replace(list: HTMLOptionElement[]) {
    const value = select.value;
    select.replaceChildren(...list);
    select.value = value;
  }
  function render(ids: Set<string>) {
    matches = ids;
    const relevant = options.filter(
      (option) => !option.value || ids.has(option.value) || option.value === select.value,
    );
    const count = options.filter((option) => ids.has(option.value)).length;
    controls.hidden = !count;
    toggle.hidden = relevant.length === options.length;
    note.textContent = count + (count === 1 ? " match by date" : " matches by date");
    toggle.textContent = expanded ? "Show matches" : "Show all " + noun;
    replace(expanded || !count ? options : relevant);
  }
  toggle.onclick = () => {
    expanded = !expanded;
    render(matches);
    select.focus();
  };
  return { controls, render, labels, restore: () => replace(options) };
}

export function captureSuggestions(options: CaptureOptions) {
  const { date, roll, shoot, frame, rolls, shoots, shots, photo } = options;
  const rollChoices = suggestedSelect(roll, "rolls");
  const shootChoices = suggestedSelect(shoot, "shoots");
  const links = el("div", { class: "capture-links" });
  let pending: LibraryRecord | undefined;
  let showAll = false;
  const restore = () => {
    rollChoices.restore();
    shootChoices.restore();
  };
  const setSelection = (control: HTMLSelectElement, uri?: string) => {
    if (!uri || uri === control.value || ![...control.options].some((o) => o.value === uri)) return;
    control.value = uri;
    control.dispatchEvent(new Event("change", { bubbles: true }));
  };
  function choose(shot: LibraryRecord) {
    restore();
    setSelection(roll, shot.value.roll);
    setSelection(shoot, shot.value.shoot);
    const number = shot.value.frameNumber;
    if (number > 0) {
      frame.value = String(number);
      frame.dispatchEvent(new Event("input", { bubbles: true }));
    }
    if (!shot.value.photo) {
      pending = shot;
      options.markDirty();
    }
    render();
  }
  function render() {
    const { nearby, rollIds, shootIds } = captureMatches(date.value, rolls, shoots, shots);
    rollChoices.render(rollIds);
    shootChoices.render(shootIds);
    links.replaceChildren();
    if (pending) {
      links.append(
        el("span", { class: "small", role: "status" }, "Saving will also link this photo to the logged shot."),
        el(
          "button",
          {
            type: "button",
            class: "ghost small-btn",
            onclick: () => {
              pending = undefined;
              render();
            },
          },
          "Keep fields only",
        ),
      );
      return;
    }
    const available = shots.filter(
      ({ value }) =>
        (!value.photo || value.photo === photo) &&
        (!roll.value || value.roll === roll.value) &&
        (!shoot.value || !value.shoot || value.shoot === shoot.value),
    );
    const distances = new Map(nearby.map(({ shot, delta }) => [shot.uri, delta]));
    const matches = available
      .filter((shot) => distances.has(shot.uri))
      .sort((a, b) => distances.get(a.uri)! - distances.get(b.uri)!);
    const filtered = matches.length > 0 && !showAll;
    if (!available.length) return;
    if (!matches.length && !roll.value && !shoot.value && !showAll) {
      links.append(
        el(
          "button",
          {
            class: "ghost small-btn",
            type: "button",
            onclick: () => {
              showAll = true;
              render();
              links.querySelector("select")?.focus();
            },
          },
          "Browse logged shots",
        ),
      );
      return;
    }
    const choices = filtered ? matches : available;
    const picker = el("select", {}, [
      el("option", { value: "" }, filtered ? "Choose a matching shot" : "Choose a logged shot"),
      ...choices.map(({ uri, value }) => {
        const delta = distances.get(uri);
        const parts = [
          value.frameNumber != null ? "Frame " + value.frameNumber : "Shot",
          delta === 0 ? "Exact time" : delta != null ? Math.ceil(delta / 1000) + "s apart" : "",
          value.roll && rollChoices.labels.get(value.roll),
          value.shoot && shootChoices.labels.get(value.shoot),
          value.takenAt && new Date(value.takenAt).toLocaleString(),
          value.photo === photo ? "Already linked" : "",
        ];
        return el("option", { value: uri }, parts.filter(Boolean).join(" · "));
      }),
    ]);
    const use = el("button", { type: "button", class: "ghost small-btn", disabled: true }, "Use shot and link on save");
    picker.onchange = () => {
      use.disabled = !picker.value;
      use.textContent = choices.find((s) => s.uri === picker.value)?.value.photo
        ? "Use shot details"
        : "Use shot and link on save";
    };
    use.onclick = () => {
      const shot = choices.find((s) => s.uri === picker.value);
      if (shot) choose(shot);
    };
    if (filtered && choices.length === 1) {
      picker.value = choices[0].uri;
      picker.dispatchEvent(new Event("change"));
    }
    links.append(field(filtered ? "Shots within 5 minutes" : "Logged shots", picker), use);
    if (matches.length && matches.length < available.length)
      links.append(
        el(
          "button",
          {
            type: "button",
            class: "ghost small-btn",
            onclick: () => {
              showAll = !showAll;
              render();
            },
          },
          showAll ? "Show matches" : "Show all shots",
        ),
      );
  }
  function reset() {
    pending = undefined;
    showAll = false;
    render();
  }
  date.addEventListener("input", reset);
  roll.addEventListener("change", reset);
  shoot.addEventListener("change", reset);
  frame.addEventListener("input", () => {
    if (pending) reset();
  });
  render();
  return {
    rollControls: rollChoices.controls,
    shootControls: shootChoices.controls,
    links,
    restore,
    reset,
    pending: () => pending,
    check: () => {
      if (pending?.value.photo && pending.value.photo !== photo)
        throw new Error("This shot is already linked to another photo. Choose another shot.");
    },
  };
}
