import { el, field } from "@hypo/ui";
import { photoSuggestions, type PhotoHints } from "./metadata-matches.ts";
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
  photosByUri?: ReadonlyMap<string, LibraryRecord>;
  markDirty: () => void;
  hints?: () => PhotoHints;
  applyShot?: (shot: LibraryRecord) => void;
}

// Keep the original option nodes for inherited gear, copy-from-previous, and manual overrides.
export function suggestedSelect(select: HTMLSelectElement, noun: string) {
  const options = [...select.options];
  const labels = new Map(options.map((option) => [option.value, option.text]));
  const toggle = el("button", { type: "button", class: "ghost small-btn" });
  const note = el("span", { class: "muted small" });
  const controls = el("div", { class: "capture-options" }, [note, toggle]);
  let expanded = false;
  let matches = { ids: new Set<string>(), reason: "" };
  function replace(list: HTMLOptionElement[]) {
    const value = select.value;
    select.replaceChildren(...list);
    select.value = value;
  }
  function render(match: typeof matches) {
    matches = match;
    const { ids, reason } = match;
    const relevant = options.filter(
      (option) => !option.value || ids.has(option.value) || option.value === select.value,
    );
    const count = options.filter((option) => ids.has(option.value)).length;
    controls.hidden = !count;
    toggle.hidden = relevant.length === options.length;
    note.textContent = count + (count === 1 ? " match by " : " matches by ") + reason;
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
  let previous: string | undefined;
  const elsewhere = (shot: LibraryRecord) => shot.value.photo && shot.value.photo !== photo;
  const missing = (shot: LibraryRecord) =>
    elsewhere(shot) && options.photosByUri && !options.photosByUri.has(shot.value.photo);
  const linked = (shot: LibraryRecord) => (missing(shot) ? "Photo unavailable" : "Linked to another photo");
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
    restore();
    setSelection(shoot, shot.value.shoot);
    const number = shot.value.frameNumber;
    if (number > 0) {
      frame.value = String(number);
      frame.dispatchEvent(new Event("input", { bubbles: true }));
    }
    options.applyShot?.(shot);
    if (shot.value.photo !== photo) {
      previous = shot.value.photo;
      pending = shot;
      options.markDirty();
    }
    render();
  }
  function render() {
    const {
      roll: rollMatches,
      shoot: shootMatches,
      available,
      results,
    } = photoSuggestions(
      date.value,
      rolls,
      shoots,
      shots,
      { roll: roll.value, shoot: shoot.value, frame: frame.value, photo },
      options.hints?.() || {},
      options.photosByUri,
    );
    rollChoices.render(rollMatches);
    shootChoices.render(shootMatches);
    links.replaceChildren();
    if (pending) {
      links.append(
        el(
          "span",
          { class: "small", role: "status" },
          previous
            ? "Saving will link this shot to the new photo and remove its previous link."
            : "Saving will also link this photo to the logged shot.",
        ),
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
    const reasons = new Map(results.map((r) => [r.shot.uri, r.reason]));
    const matches = results.map((r) => r.shot);
    const filtered = matches.length > 0 && !showAll;
    if (!shots.length) return;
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
    const suggested = matches.length ? matches : available;
    const choices = showAll || !suggested.length ? shots : suggested;
    const picker = el("select", {}, [
      el("option", { value: "" }, filtered ? "Choose a matching shot" : "Choose a logged shot"),
      ...choices.map((shot) => {
        const { uri, value } = shot;
        const parts = [
          value.frameNumber != null ? "Frame " + value.frameNumber : "Shot",
          elsewhere(shot) ? linked(shot) : reasons.get(uri),
          value.roll && rollChoices.labels.get(value.roll),
          value.shoot && shootChoices.labels.get(value.shoot),
          value.takenAt && new Date(value.takenAt).toLocaleString(),
        ];
        return el("option", { value: uri }, parts.filter(Boolean).join(" · "));
      }),
    ]);
    const use = el("button", { type: "button", class: "ghost small-btn", disabled: true }, "Use shot and link on save");
    const note = el("span", { class: "muted small", role: "status", hidden: true });
    picker.onchange = () => {
      const selected = choices.find((s) => s.uri === picker.value);
      use.disabled = !selected;
      note.hidden = !selected || !elsewhere(selected);
      if (selected && elsewhere(selected)) {
        const title = options.photosByUri?.get(selected.value.photo)?.value.alt?.trim();
        note.textContent = missing(selected)
          ? "The previous photo is unavailable."
          : title
            ? "Currently linked to “" + title.slice(0, 90) + "”"
            : "This shot is linked to another photo.";
        use.textContent = "Replace link on save";
      } else use.textContent = selected?.value.photo ? "Use shot details" : "Use shot and link on save";
    };
    use.onclick = () => {
      const shot = choices.find((s) => s.uri === picker.value);
      if (shot) choose(shot);
    };
    if (filtered && choices.length === 1) {
      picker.value = choices[0].uri;
      picker.dispatchEvent(new Event("change"));
    }
    const label = results.every((r) => r.delta != null) ? "Shots within 5 minutes" : "Matching shots";
    links.append(field(filtered ? label : "Logged shots", picker), note, use);
    if (suggested.length && suggested.length < shots.length)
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
          showAll ? "Show suggested shots" : "Show all shots",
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
  frame.addEventListener("input", reset);
  render();
  return {
    rollControls: rollChoices.controls,
    shootControls: shootChoices.controls,
    links,
    restore,
    refresh: render,
    reset,
    pending: () => pending,
    check: () => {
      if (pending && pending.value.photo !== previous)
        throw new Error("The shot’s photo link changed. Reopen the photo to review it.");
    },
  };
}
