import { el } from "@hypo/ui";
import type { ActivityServices } from "./maintenance-types.ts";
import { chemistryRoleChips } from "./chemistry-role-chips.ts";

function metric(label: string, value: number, onOpen?: () => unknown): HTMLElement {
  const number = el("span", { class: "metric-num" }, String(value));
  return el(
    onOpen ? "button" : "div",
    { class: `metric${onOpen ? " metric-link" : ""}`, type: onOpen ? "button" : undefined, onclick: onOpen },
    [el("span", { class: "metric-label" }, label), number],
  );
}

export function renderChemistryStatus(body: HTMLElement, services: ActivityServices): void {
  const chemistry = services.getStore().instance.chemistry || [];
  if (!chemistry.length) return;
  const now = Date.now();
  const rows = el("div", { class: "gear-list" });
  for (const item of chemistry) {
    const value = item.value;
    const capacity = value.volumeMl;
    const remaining = value.volumeRemainingMl;
    const hasCapacity = Number.isFinite(capacity) && capacity > 0;
    const hasRemaining = Number.isFinite(remaining) && remaining >= 0;
    const percent = hasCapacity && hasRemaining ? Math.max(0, Math.min(100, (remaining / capacity) * 100)) : null;
    const used = value.rollsProcessed;
    const limit = value.maxRollsRecommended;
    const hasUsed = Number.isFinite(used) && used >= 0;
    const hasLimit = Number.isFinite(limit) && limit > 0;
    const expired = value.expiresAt && Date.parse(value.expiresAt) < now;
    const ageDays = value.mixedAt ? Math.floor((now - Date.parse(value.mixedAt)) / 86_400_000) : null;
    const details: string[] = [];
    if (ageDays != null) details.push(`${ageDays}d old`);
    if (expired) details.push("past use-by");
    const volumeLabel = hasRemaining
      ? hasCapacity
        ? `${remaining} of ${capacity} mL remaining`
        : `${remaining} mL remaining · total not recorded`
      : hasCapacity
        ? `Remaining not recorded · ${capacity} mL total`
        : "Not recorded";
    const rollLabel = hasUsed
      ? hasLimit
        ? `${used} of ${limit} recommended rolls used`
        : `${used} rolls used · limit not recorded`
      : hasLimit
        ? `Usage not recorded · ${limit} rolls recommended`
        : "Not recorded";
    const limitStatus =
      hasUsed && hasLimit && used >= limit
        ? used > limit
          ? "Recommended limit exceeded"
          : "Recommended limit reached"
        : null;
    rows.append(
      el("div", { class: `gear-row chemistry-status-row${expired ? " warn-row" : ""}` }, [
        el("div", { class: "chemistry-status-copy" }, [
          el("strong", {}, services.instanceLabel("chemistry", value, { includeRoles: false })),
          chemistryRoleChips(value, services.getStore()),
          details.length ? el("span", { class: "muted small" }, details.join(" · ")) : null,
        ]),
        el("div", { class: "chemistry-measures" }, [
          el("div", { class: "chemistry-capacity" }, [
            el("span", { class: "chemistry-measure-heading small" }, "Volume remaining"),
            el("span", { class: "chemistry-capacity-label muted small" }, volumeLabel),
            percent != null
              ? el(
                  "span",
                  {
                    class: "chemistry-capacity-track",
                    role: "meter",
                    "aria-label": "Volume remaining",
                    "aria-valuemin": "0",
                    "aria-valuemax": String(capacity),
                    "aria-valuenow": String(Math.min(capacity, remaining)),
                    "aria-valuetext": volumeLabel,
                  },
                  [el("span", { class: "chemistry-capacity-fill", style: `width:${percent}%` })],
                )
              : null,
          ]),
          el("div", { class: "chemistry-roll-usage" }, [
            el("span", { class: "chemistry-measure-heading small" }, "Roll usage"),
            el("span", { class: "muted small" }, rollLabel),
            limitStatus ? el("span", { class: "chemistry-limit-status small" }, limitStatus) : null,
          ]),
        ]),
      ]),
    );
  }
  body.append(
    el("div", { class: "card" }, [
      el("h3", {}, "Chemistry status"),
      el(
        "p",
        { class: "muted small" },
        "Volume bars show the fraction remaining in each container, not chemical strength. Roll usage is a separate count against the recommended limit; development sessions update it.",
      ),
      rows,
    ]),
  );
}

export function renderLibraryOverview(body: HTMLElement, services: ActivityServices, open: (id: string) => void): void {
  const store = services.getStore();
  const instanceCount = (kind: string) => (store.instance[kind] || []).length;
  const typeCount = (kind: string) => (store.catalog[kind] || []).length;
  const inventory: [string, string, number][] = [
    ["cameras", "Cameras", instanceCount("camera")],
    ["lenses", "Lenses", instanceCount("lens")],
    ["filters", "Filters", instanceCount("filter")],
    ["rolls", "Film rolls", instanceCount("filmRoll")],
    ["film", "Film stocks", typeCount("filmStock")],
    ["chemistry", "Chemistry", instanceCount("chemistry")],
    ["scanning", "Scanners", instanceCount("scanner")],
    ["labs", "Labs", instanceCount("labAccount")],
    ["storage", "Storage locations", instanceCount("storageLocation")],
  ];
  const populated = inventory.filter(([, , count]) => count > 0);
  body.append(
    el("section", { class: "library-inventory" }, [
      el("h2", {}, "Library at a glance"),
      populated.length
        ? el(
            "div",
            { class: "metric-grid" },
            populated.map(([id, label, count]) => metric(label, count, () => open(id))),
          )
        : el(
            "p",
            { class: "muted" },
            "Your library is empty. Choose Cameras or Lenses to add your first piece of equipment.",
          ),
    ]),
  );
  renderChemistryStatus(body, services);

  const rolls = store.instance.filmRoll || [];
  if (!rolls.length) return;
  const byStatus = new Map<string, number>();
  for (const roll of rolls) {
    const status = roll.value.status || "unknown";
    byStatus.set(status, (byStatus.get(status) || 0) + 1);
  }
  const rowData = [...byStatus].sort((left, right) => right[1] - left[1]);
  const maximum = Math.max(...rowData.map(([, count]) => count));
  const chart = el("div", { class: "bar-chart" });
  for (const [label, count] of rowData) {
    const fill = el("div", { class: "bar-fill", style: "width:" + Math.round((count / maximum) * 100) + "%" });
    chart.append(
      el("div", { class: "bar-row" }, [
        el("span", { class: "bar-label mono small" }, services.enumLabel(label)),
        el("div", { class: "bar-track" }, [fill]),
        el("b", { class: "bar-val mono small" }, String(count)),
      ]),
    );
  }
  body.append(el("div", { class: "card" }, [el("h3", {}, "Film rolls by status"), chart]));
}

export function renderInsightsView(body: HTMLElement, services: ActivityServices): void {
  const store = services.getStore();
  const instanceCount = (kind: string) => (store.instance[kind] || []).length;
  const typeCount = (kind: string) => (store.catalog[kind] || []).length;
  body.append(
    el("div", { class: "card" }, [
      el("h2", {}, "Your gear at a glance"),
      el("div", { class: "metric-grid" }, [
        metric("Cameras", instanceCount("camera")),
        metric("Lenses", instanceCount("lens")),
        metric("Film rolls", instanceCount("filmRoll")),
        metric("Developments", (store.developSessions || []).length, () => services.navigateSessions?.("develop")),
        metric("Digitizations", (store.digitizeSessions || []).length, () => services.navigateSessions?.("digitize")),
        metric("Scanners", instanceCount("scanner")),
        metric("Film stocks", typeCount("filmStock")),
        metric("Chemistry", instanceCount("chemistry")),
      ]),
    ]),
  );
  renderChemistryStatus(body, services);

  const rolls = store.instance.filmRoll || [];
  if (rolls.length) {
    const byStatus = new Map<string, number>();
    for (const roll of rolls) {
      const status = roll.value.status || "unknown";
      byStatus.set(status, (byStatus.get(status) || 0) + 1);
    }
    const rowData = [...byStatus].sort((left, right) => right[1] - left[1]);
    const maximum = Math.max(...rowData.map(([, count]) => count));
    const chart = el("div", { class: "bar-chart" });
    for (const [label, count] of rowData) {
      const fill = el("div", { class: "bar-fill", style: `width:${Math.round((count / maximum) * 100)}%` });
      chart.append(
        el("div", { class: "bar-row" }, [
          el("span", { class: "bar-label mono small" }, label),
          el("div", { class: "bar-track" }, [fill]),
          el("b", { class: "bar-val mono small" }, String(count)),
        ]),
      );
    }
    body.append(el("div", { class: "card" }, [el("h3", {}, "Film rolls by status"), chart]));
  }

  const usage = new Map<string, number>();
  for (const capture of store.photoCaptureByPhoto.values()) {
    for (const key of ["camera", "filmBack", "lens", "filmRoll"]) {
      const uri = capture.value[key];
      if (uri) usage.set(uri, (usage.get(uri) || 0) + 1);
    }
    for (const uri of Array.isArray(capture.value.filters) ? capture.value.filters : []) {
      usage.set(uri, (usage.get(uri) || 0) + 1);
    }
  }
  const top = [...usage].sort((left, right) => right[1] - left[1]).slice(0, 6);
  if (!top.length) return;
  const list = el("ul", { class: "gear-list" });
  for (const [uri, count] of top) {
    const entry = store.byUri.get(uri);
    const label = entry
      ? entry.layer === "instance"
        ? services.instanceLabel(entry.kind, entry.item.value)
        : services.catalogLabel(entry.kind, entry.item.value)
      : uri;
    list.append(el("li", { class: "gear-row row between" }, [el("span", {}, label), el("b", {}, `${count}×`)]));
  }
  body.append(el("div", { class: "card" }, [el("h3", {}, "Most used"), list]));
}
