import { el, field } from "@hypo/ui";
import { icon } from "./icons.js";
import type { PhotoFacetMetadata, PhotoIndex, PhotoFilterState } from "@hypo/domain";
import { photoMatches } from "../profileFilter.js";

type Axis = "aperture" | "shutter" | "iso";
const axes = { aperture: "Aperture", shutter: "Shutter speed", iso: "ISO" };
const keys = Object.keys(axes) as Axis[];
const plural = { aperture: "apertures", shutter: "shutters", iso: "isos" } as const;
export interface PlotOptions {
  mode: "Histograms" | "Scatterplot";
  x: Axis;
  y: Axis;
  size: boolean;
  shutterList?: boolean;
}
const dayMs = 86400000;
const day = (date: string) => Date.parse(date.slice(0, 10) + "T00:00:00Z") / dayMs;
const dateOf = (n: number) => new Date(n * dayMs).toISOString().slice(0, 10);
const countLabel = (n: number) => n + (n === 1 ? " photo" : " photos");

export function cohort(index: PhotoIndex, state: PhotoFilterState, omit: Partial<PhotoFilterState> = {}) {
  const filters = { ...state, ...omit };
  return [...index.meta.values()].filter((m) => photoMatches(m, filters));
}

export function dateHistogram(index: PhotoIndex, state: PhotoFilterState, update: () => void) {
  const dates = cohort(index, state, { from: null, to: null })
    .flatMap((m) => (m.date ? [day(m.date)] : []))
    .filter(Number.isFinite);
  const bounds = [...dates];
  if (state.from) bounds.push(day(state.from));
  if (state.to) bounds.push(day(state.to));
  const box = el("section", { class: "profile-timeline" }, [el("h4", {}, "Date taken")]);
  const from = el("input", { type: "date", value: state.from || "", "aria-label": "From" });
  const to = el("input", { type: "date", value: state.to || "", "aria-label": "To" });
  const apply = () => {
    if (from.value && to.value && from.value > to.value) {
      const later = from.value;
      from.value = to.value;
      to.value = later;
    }
    state.from = from.value || null;
    state.to = to.value || null;
    update();
  };
  for (const input of [from, to]) input.addEventListener("change", apply);
  if (dates.length) {
    const first = bounds.reduce((a, b) => Math.min(a, b)),
      last = bounds.reduce((a, b) => Math.max(a, b));
    const span = last - first + 1;
    const n = Math.min(span, 48);
    const counts = Array<number>(n).fill(0);
    for (const d of dates) counts[Math.floor(((d - first) * n) / span)]++;
    const max = Math.max(...counts);
    const chart = el("div", { class: "profile-dates" });
    const bars = counts.map((count, i) => {
      const low = dateOf(first + Math.ceil((i * span) / n)),
        high = dateOf(first + Math.ceil(((i + 1) * span) / n) - 1);
      const label = (low === high ? low : low + " to " + high) + ", " + countLabel(count);
      const bar = el(
        "button",
        {
          type: "button",
          title: label,
          "aria-label": label,
          onclick: () => {
            from.value = low;
            to.value = high;
            apply();
          },
        },
        [el("span", { style: "height:" + (100 * count) / max + "%" })],
      );
      chart.append(bar);
      return { low, high, bar };
    });
    const mark = () => {
      for (const { low, high, bar } of bars)
        bar.classList.toggle("outside", Boolean((from.value && high < from.value) || (to.value && low > to.value)));
    };
    mark();
    box.append(chart);
    if (first !== last) {
      const slider = (name: string, v: number) =>
        el("input", {
          type: "range",
          min: String(first),
          max: String(last),
          value: String(v),
          "aria-label": name,
          "aria-valuetext": dateOf(v),
        });
      const start = slider("Start date", state.from ? day(state.from) : first);
      const end = slider("End date", state.to ? day(state.to) : last);
      for (const input of [start, end]) {
        input.addEventListener("input", () => {
          const isStart = input === start;
          if (+start.value > +end.value) input.value = isStart ? end.value : start.value;
          const date = dateOf(+input.value);
          (isStart ? from : to).value = date;
          input.setAttribute("aria-valuetext", date);
          mark();
        });
        input.addEventListener("change", apply);
      }
      box.append(el("div", { class: "profile-range" }, [start, end]));
    }
    box.append(
      el("div", { class: "row between muted small" }, [
        el("span", {}, dateOf(first)),
        el("span", {}, countLabel(dates.length)),
        first === last ? null : el("span", {}, dateOf(last)),
      ]),
    );
  } else box.append(el("p", { class: "muted small" }, "No capture dates in this selection."));
  box.append(
    el("div", { class: "profile-date-fields" }, [
      field("From", from),
      field("To", to),
      state.from || state.to
        ? el(
            "button",
            {
              type: "button",
              class: "ghost small-btn",
              onclick: () => {
                from.value = to.value = "";
                apply();
              },
            },
            "All dates",
          )
        : null,
    ]),
  );
  return box;
}

function numeric(value: string) {
  const [a, b] = value
    .replace(/^([fƒ]\/?)|s$/gi, "")
    .split("/")
    .map(Number);
  return b ? a / b : a;
}
function display(key: Axis, value: string) {
  return key === "aperture" ? "ƒ/" + value : key === "iso" ? "ISO " + value : value;
}

// Keep the extremes and only draw intermediate ticks that fit between
// their neighbours. Every bar still has a full accessible name.
function fitShutterLabels(chart: HTMLElement) {
  if (typeof ResizeObserver === "undefined") return;
  const labels = [...chart.querySelectorAll<HTMLElement>(".plot-label")];
  const observer = new ResizeObserver(() => {
    if (!chart.clientWidth) return;
    // Measure text, since the end labels also span their entire buttons.
    const range = document.createRange();
    const boxes = labels.map((label) => {
      range.selectNodeContents(label);
      return range.getBoundingClientRect();
    });
    const limit = boxes[boxes.length - 1].left - 6;
    let next = boxes[0].right + 6;
    for (let i = 1; i < boxes.length - 1; i++) {
      const fits = boxes[i].left >= next && boxes[i].right <= limit;
      labels[i].style.visibility = fits ? "" : "hidden";
      if (fits) next = boxes[i].right + 6;
    }
  });
  observer.observe(chart);
}

function histogram(index: PhotoIndex, state: PhotoFilterState, key: Axis, update: () => void, plot: PlotOptions) {
  const counts = new Map<string, number>();
  for (const m of cohort(index, state, { [key]: new Set<string>() }))
    for (const v of m[plural[key]]) counts.set(v, (counts.get(v) || 0) + 1);
  const selected = state[key];
  for (const v of selected) if (!counts.has(v)) counts.set(v, 0);
  const values = [...counts.keys()].sort((a, b) => (numeric(a) || Infinity) - (numeric(b) || Infinity));
  const max = [...counts.values()].reduce((a, b) => Math.max(a, b), 1);
  const heading = el("div", { class: "row between" }, [el("h4", {}, axes[key])]);
  const group = el("section", { class: "histogram-" + key }, [heading]);
  if (!values.length) {
    group.append(el("span", { class: "muted small" }, "No values"));
    return group;
  }
  const shutter = key === "shutter";
  const list = shutter && Boolean(plot.shutterList);
  if (shutter && (values.length > 5 || list)) {
    const title = list ? "Show shutter speed histogram" : "List shutter speeds";
    heading.append(
      el(
        "button",
        {
          type: "button",
          class: "icon-btn",
          title,
          "aria-label": title,
          "data-focus": "shutter-view",
          onclick: () => {
            plot.shutterList = !list;
            update();
          },
        },
        [icon(list ? "histogram" : "list")],
      ),
    );
  }
  if (!shutter) {
    // Reserve space for both the value and the photo count before flex
    // wrapping. A long digital ISO scale can use a row of its own.
    const width = values.reduce(
      (sum, value) => sum + Math.max(5, value.length + 2, String(counts.get(value)).length + 2),
      0,
    );
    group.style.setProperty("--scale-width", width / 2 + "rem");
  }
  const chart = el("div", { class: list ? "shutter-list" : "profile-bars" });
  if (shutter && !list && selected.size) {
    heading.insertBefore(
      el(
        "span",
        { class: "shutter-selection muted small" },
        values
          .filter((v) => selected.has(v))
          .map((v) => v + " (" + counts.get(v) + ")")
          .join(", "),
      ),
      heading.children[1] || null,
    );
  }
  for (const value of values) {
    const count = counts.get(value)!;
    const label = display(key, value) + ", " + countLabel(count);
    chart.append(
      el(
        "button",
        {
          type: "button",
          "aria-label": label,
          title: label,
          "data-focus": key + "-" + value,
          "aria-pressed": String(selected.has(value)),
          onclick: () => {
            if (selected.has(value)) selected.delete(value);
            else selected.add(value);
            update();
          },
        },
        [
          el("span", { class: "plot-count" }, String(count)),
          el("span", { class: "plot-bar", style: "height:" + (count * 54) / max + "px" }),
          el("span", { class: "plot-label" }, value),
        ],
      ),
    );
  }
  if (shutter && !list) fitShutterLabels(chart);
  group.append(chart);
  return group;
}

function scatter(rows: PhotoFacetMetadata[], plot: PlotOptions, update: () => void) {
  const axis = (key: "x" | "y") => {
    const select = el(
      "select",
      { "aria-label": key.toUpperCase() + " axis" },
      keys.map((k) => el("option", { value: k }, axes[k])),
    );
    select.value = plot[key];
    select.addEventListener("change", () => {
      const other = key === "x" ? "y" : "x";
      if (select.value === plot[other]) plot[other] = plot[key];
      plot[key] = select.value as Axis;
      update();
    });
    return field(key.toUpperCase(), select);
  };
  const z = keys.find((key) => key !== plot.x && key !== plot.y)!;
  const size = el("select", { "aria-label": "Point size" }, [
    el("option", { value: "uniform" }, "Uniform"),
    el("option", { value: z }, axes[z]),
  ]);
  size.value = plot.size ? z : "uniform";
  size.onchange = () => {
    plot.size = size.value !== "uniform";
    update();
  };
  const box = el("div", {}, [el("div", { class: "plot-controls" }, [axis("x"), axis("y"), field("Size", size)])]);
  const points = new Map<string, { x: number; y: number; size: number; count: number; label: string }>();
  for (const m of rows) {
    const dimensions = plot.size ? [plot.x, plot.y, z] : [plot.x, plot.y];
    const values = dimensions.map((key) => m[plural[key]].values().next().value || "");
    const numbers = values.map(numeric);
    if (!numbers.every((n) => Number.isFinite(n) && n > 0)) continue;
    const label = dimensions.map((key, i) => display(key, values[i])).join(", ");
    const [x, y, r = 0] = numbers.map((n) => Math.log2(n));
    const point = points.get(label) || { x, y, size: r, count: 0, label };
    point.count++;
    points.set(label, point);
  }
  if (!points.size) {
    box.append(el("p", { class: "muted small" }, "No photos have all the selected values."));
    return box;
  }
  const list = [...points.values()];
  const scale = (k: "x" | "y" | "size") => {
    const values = list.map((p) => p[k]);
    const min = values.reduce((a, b) => Math.min(a, b)),
      max = values.reduce((a, b) => Math.max(a, b));
    return { min, max, at: (n: number) => (max === min ? 0.5 : (n - min) / (max - min)) };
  };
  const x = scale("x"),
    y = scale("y"),
    r = scale("size");
  const tick = (k: Axis, n: number) =>
    display(
      k,
      k === "shutter" && n < 0
        ? "1/" + Math.round(2 ** -n)
        : String(+(2 ** n).toPrecision(3)) + (k === "shutter" ? "s" : ""),
    );
  const panel = el("div", {
    class: "profile-scatter",
    role: "group",
    "aria-label": axes[plot.y] + " by " + axes[plot.x] + ", logarithmic axes",
  });
  const detail = el("output", { class: "muted small" }, "Logarithmic axes");
  for (const p of list.sort((a, b) => b.size - a.size)) {
    const title = p.label + ", " + countLabel(p.count);
    const diameter = plot.size ? 8 + 16 * r.at(p.size) : 10;
    const show = () => {
      detail.textContent = title;
    };
    panel.append(
      el("button", {
        type: "button",
        title,
        "aria-label": title,
        onfocus: show,
        onpointerenter: show,
        onclick: show,
        style:
          "left:" +
          100 * x.at(p.x) +
          "%;bottom:" +
          100 * y.at(p.y) +
          "%;width:" +
          diameter +
          "px;height:" +
          diameter +
          "px",
      }),
    );
  }
  box.append(
    el("div", { class: "plot-axes" }, [
      el("span", {}, tick(plot.y, y.max)),
      panel,
      el("span", {}, tick(plot.y, y.min)),
      el("div", { class: "row between" }, [el("span", {}, tick(plot.x, x.min)), el("span", {}, tick(plot.x, x.max))]),
    ]),
    detail,
  );
  return box;
}

export function exposurePlots(index: PhotoIndex, state: PhotoFilterState, plot: PlotOptions, update: () => void) {
  const mode = el(
    "select",
    { "aria-label": "Exposure chart" },
    ["Histograms", "Scatterplot"].map((name) => el("option", { value: name }, name)),
  );
  mode.value = plot.mode;
  mode.onchange = () => {
    plot.mode = mode.value as PlotOptions["mode"];
    update();
  };
  return el("section", { class: "profile-exposure" }, [
    el("div", { class: "row between" }, [el("h4", {}, "Exposure"), mode]),
    plot.mode === "Histograms"
      ? el(
          "div",
          { class: "profile-charts" },
          (["aperture", "iso", "shutter"] as const).map((k) => histogram(index, state, k, update, plot)),
        )
      : scatter(cohort(index, state), plot, update),
  ]);
}
