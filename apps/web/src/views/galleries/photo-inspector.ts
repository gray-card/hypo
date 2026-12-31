import { el } from "@hypo/ui";
import { iconButton } from "../icon-button.ts";

export interface InspectorPhoto {
  card: HTMLElement;
  fields: HTMLElement;
  control: HTMLElement;
  prepare?(): void;
}

/** Keep each photo's live form mounted so navigation never discards a draft. */
export function createPhotoInspector(
  photos: HTMLElement,
  entries: InspectorPhoto[],
  icon: (name: string, size?: number) => Node,
) {
  let standaloneMode = false;
  let active: InspectorPhoto | undefined;
  let returnPosition = { left: 0, top: 0 };
  const compact = () => window.matchMedia("(max-width: 899px)").matches;
  const title = el("h2", { id: "photo-inspector-title", tabindex: "-1" });
  const previous = iconButton(icon("chevronLeft", 20), "Previous photo", () => move(-1));
  const next = iconButton(icon("chevronRight", 20), "Next photo", () => move(1));
  const closeButton = iconButton(icon("x", 20), "Back to photos", () => {
    if (standaloneMode) document.getElementById("back")?.click();
    else close();
  });
  const node = el(
    "aside",
    {
      id: "photo-inspector",
      class: "photo-inspector card",
      "aria-labelledby": title.id,
      hidden: true,
    },
    [
      el("div", { class: "inspector-heading" }, [
        title,
        el("div", { class: "inspector-navigation", role: "group", "aria-label": "Photo navigation" }, [previous, next]),
        closeButton,
      ]),
    ],
  );
  const byCard = new Map<Element, InspectorPhoto>(entries.map((entry) => [entry.card, entry]));
  // The inspector participates in page layout. Keep its top beside the
  // current row, even when opening it changes the number of grid columns.
  function alignInspector() {
    if (!active) return;
    const offset =
      compact() || entries.length === 1
        ? 0
        : active.card.getBoundingClientRect().top - photos.getBoundingClientRect().top;
    node.style.marginBlockStart = Math.max(0, offset) + "px";
  }
  const resize = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(alignInspector);
  const ordered = () =>
    [...photos.children].flatMap((card) => {
      const entry = byCard.get(card);
      return entry && !entry.card.hidden ? [entry] : [];
    });
  const sections = (entry: InspectorPhoto) => [
    ...entry.fields.querySelectorAll<HTMLDetailsElement>("details[data-photo-section]"),
  ];
  function open(entry: InspectorPhoto, focus = true) {
    entry.prepare?.();
    if (!active) returnPosition = { left: window.scrollX, top: window.scrollY };
    if (active && active !== entry) {
      const expanded = new Set(
        sections(active)
          .filter((detail) => detail.open)
          .map((detail) => detail.dataset.photoSection),
      );
      sections(entry).forEach((detail) => {
        detail.open = expanded.has(detail.dataset.photoSection);
      });
      const previousActions = node.querySelector(".inspector-heading .photo-toolbar");
      if (previousActions) active.fields.prepend(previousActions);
      active.fields.hidden = true;
      active.card.classList.remove("photo-focused");
      active.control.setAttribute("aria-expanded", "false");
    }
    const actions = entry.fields.querySelector(".photo-toolbar");
    if (actions) closeButton.before(actions);
    active = entry;
    node.hidden = false;
    photos.parentElement?.classList.add("has-inspector");
    entry.fields.hidden = false;
    entry.card.classList.add("photo-focused");
    entry.control.setAttribute("aria-expanded", "true");
    const items = ordered();
    const index = items.indexOf(entry);
    previous.disabled = index <= 0;
    next.disabled = index < 0 || index === items.length - 1;
    title.textContent = `Photo ${entry.card.dataset.frame || index + 1}`;
    alignInspector();
    resize?.observe(photos);
    if (focus) {
      title.focus({ preventScroll: true });
      node.scrollIntoView?.({ block: "start", behavior: "instant" });
    }
  }
  function close(restorePosition = true) {
    const prior = active;
    resize?.disconnect();
    node.hidden = true;
    photos.parentElement?.classList.remove("has-inspector");
    if (prior) {
      const actions = node.querySelector(".inspector-heading .photo-toolbar");
      if (actions) prior.fields.prepend(actions);
      prior.fields.hidden = true;
      prior.card.classList.remove("photo-focused");
      prior.control.setAttribute("aria-expanded", "false");
    }
    active = undefined;
    if (prior && restorePosition) {
      prior.control.focus({ preventScroll: true });
      const position = { ...returnPosition, behavior: "instant" as const };
      window.scrollTo(position);
      // Layout and focus restoration can apply scroll anchoring after this event.
      requestAnimationFrame(() => {
        if (!active && photos.isConnected) window.scrollTo(position);
      });
    }
  }
  function move(direction: number) {
    const items = ordered();
    const index = active ? items.indexOf(active) : -1;
    const entry = items[Math.max(0, Math.min(items.length - 1, index < 0 ? 0 : index + direction))];
    if (entry) open(entry);
  }
  for (const entry of entries) {
    entry.fields.hidden = true;
    node.append(entry.fields);
    entry.control.setAttribute("role", "button");
    entry.control.tabIndex = 0;
    entry.control.setAttribute("aria-controls", node.id);
    entry.control.setAttribute("aria-expanded", "false");
    entry.control.setAttribute("aria-label", `Edit ${entry.control.dataset.gridPhotoLabel || "photo"}`);
    entry.card.addEventListener("click", (event) => {
      if (event.defaultPrevented || !(event.target instanceof Element)) return;
      if (event.target.closest("button, input, label, a, .reorder")) return;
      open(entry);
    });
    entry.control.addEventListener("keydown", (event) => {
      if (event.key !== "Enter" && event.key !== " ") return;
      event.preventDefault();
      open(entry);
    });
    entry.fields.addEventListener("reveal-photo-field", (event) => {
      open(entry, false);
      if (!(event.target instanceof HTMLElement)) return;
      let parent = event.target.parentElement;
      while (parent && parent !== entry.fields) {
        if (parent instanceof HTMLDetailsElement) parent.open = true;
        parent = parent.parentElement;
      }
      event.target.focus();
    });
  }
  photos.addEventListener("photo-order-changed", () => {
    if (active) open(active, false);
  });
  photos.addEventListener("navigate-photo", (event) => move((event as CustomEvent<number>).detail));
  function showSinglePhoto(standalone = false) {
    standaloneMode = standalone;
    if (entries.length === 1 && (standalone || !compact())) open(entries[0], false);
  }
  return { node, close, move, showSinglePhoto, dispose: () => resize?.disconnect() };
}
