export function installHandleAutocomplete(
  input: HTMLInputElement,
  list: HTMLUListElement,
  endpoint = "https://public.api.bsky.app/xrpc/app.bsky.actor.searchActorsTypeahead",
  fetchImpl: typeof globalThis.fetch = globalThis.fetch,
  delayMs = 200,
) {
  input.setAttribute("role", "combobox");
  input.setAttribute("aria-controls", list.id);
  input.setAttribute("aria-autocomplete", "list");
  input.setAttribute("aria-expanded", "false");
  // A scrollable dialog would clip an absolutely positioned list. Float
  // above its scrollport, keeping the combobox and options in the same DOM.
  const floating = list.hasAttribute("popover");
  const topLayer = floating && typeof list.showPopover === "function";
  let tracking: AbortController | undefined;
  function position() {
    const rect = input.getBoundingClientRect();
    const viewport = window.visualViewport;
    const top = viewport?.offsetTop ?? 0;
    const below = top + (viewport?.height ?? window.innerHeight) - rect.bottom - 10;
    const above = rect.top - top - 10;
    const flip = below < 160 && above > below;
    list.style.maxHeight = Math.min(260, Math.max(0, flip ? above : below)) + "px";
    list.style.left = rect.left + "px";
    list.style.width = rect.width + "px";
    list.style.top = (flip ? rect.top - list.offsetHeight - 5 : rect.bottom + 5) + "px";
  }
  let items: Array<string | { handle: string }> = [];
  let index = -1;
  let debounce: ReturnType<typeof setTimeout> | undefined;
  let abort: AbortController | undefined;

  const nameOf = (item: string | { handle: string }) => (typeof item === "string" ? item : item.handle);
  const hide = () => {
    clearTimeout(debounce);
    abort?.abort();
    input.setAttribute("aria-expanded", "false");
    input.removeAttribute("aria-activedescendant");
    tracking?.abort();
    tracking = undefined;
    if (topLayer && list.matches(":popover-open")) list.hidePopover();
    list.classList.add("hidden");
    list.replaceChildren();
    index = -1;
    items = [];
  };
  const choose = (itemIndex: number) => {
    const item = items[itemIndex];
    if (!item) return;
    input.value = nameOf(item);
    hide();
  };
  const render = () => {
    list.replaceChildren(
      ...items.map((item, itemIndex) => {
        const option = document.createElement("li");
        option.className = "handle-option" + (itemIndex === index ? " active" : "");
        option.id = list.id + "-" + itemIndex;
        option.setAttribute("role", "option");
        option.setAttribute("aria-selected", String(itemIndex === index));
        option.textContent = nameOf(item);
        option.addEventListener("mousedown", (event) => event.preventDefault());
        option.addEventListener("click", () => choose(itemIndex));
        return option;
      }),
    );
    list.classList.toggle("hidden", !items.length);
    input.setAttribute("aria-expanded", String(!!items.length));
    if (topLayer && items.length && list.isConnected) {
      if (!tracking) {
        tracking = new AbortController();
        const options = { signal: tracking.signal, capture: true };
        window.addEventListener("scroll", position, options);
        window.addEventListener("resize", position, options);
        window.visualViewport?.addEventListener("resize", position, options);
        window.visualViewport?.addEventListener("scroll", position, options);
        list.showPopover();
      }
      position();
    }
    if (index >= 0) {
      const current = list.children[index];
      input.setAttribute("aria-activedescendant", current.id);
      current.scrollIntoView?.({ block: "nearest" });
    }
  };

  input.addEventListener("blur", hide);
  input.addEventListener("input", () => {
    hide();
    const query = input.value.trim().replace(/^@/, "");
    if (query.length < 2 || query.startsWith("did:")) return;
    debounce = setTimeout(async () => {
      const request = (abort = new AbortController());
      try {
        const response = await fetchImpl(`${endpoint}?q=${encodeURIComponent(query)}&limit=8`, {
          signal: request.signal,
        });
        const payload = (await response.json()) as { actors?: Array<string | { handle: string }> };
        if (request.signal.aborted) return;
        items = payload.actors || [];
        index = -1;
        render();
      } catch {
        // An aborted or offline lookup leaves the current input untouched.
      }
    }, delayMs);
  });

  input.addEventListener("keydown", (event) => {
    if (list.classList.contains("hidden") || !items.length) return;
    if (event.key === "ArrowDown") {
      event.preventDefault();
      index = (index + 1) % items.length;
      render();
    } else if (event.key === "ArrowUp") {
      event.preventDefault();
      index = index < 0 ? items.length - 1 : (index - 1 + items.length) % items.length;
      render();
    } else if (event.key === "Enter" && index >= 0) {
      event.preventDefault();
      choose(index);
    } else if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      hide();
    }
  });
  return hide;
}
