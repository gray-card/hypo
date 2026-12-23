import { el } from "@hypo/ui";

export function iconButton(glyph: Node, label: string, onclick: () => void): HTMLButtonElement {
  return el("button", { type: "button", class: "icon-btn", title: label, "aria-label": label, onclick }, [glyph]);
}
