import { chooseSetup, setupChoice } from "../sharedSetup.js";
import { el, openModal, userFacingError } from "./dom.js";
import { icon } from "./icons.js";
import { iconButton } from "../../apps/web/src/views/icon-button.ts";
import { installHandleAutocomplete } from "../../apps/web/src/views/handle-autocomplete.ts";
import "../styles/views/accounts.css";

export function addAccountForm(accounts, added, signal) {
  const input = el("input", {
    type: "text",
    required: true,
    autocomplete: "off",
    placeholder: "handle.example",
    "aria-label": "Account handle",
    autocapitalize: "none",
    spellcheck: "false",
  });
  const submit = el("button", { type: "submit", class: "small-btn" }, "Sign in");
  const status = el("div", { role: "status", class: "small muted" });
  const list = el("ul", {
    class: "handle-suggestions hidden",
    popover: "manual",
    role: "listbox",
    id: "handles-" + crypto.randomUUID(),
  });
  const hide = installHandleAutocomplete(input, list);
  const start = el("button", { type: "button", class: "add-account-btn" }, [icon("plus"), "Add another account"]);
  const cancel = iconButton(icon("x"), "Cancel adding account", () => reset());
  const form = el("form", { class: "account-form", hidden: true }, [input, list, submit, cancel]);
  const container = el("div", { class: "add-account" }, [start, form, status]);
  let pending;
  signal?.addEventListener("abort", () => pending?.abort(), { once: true });
  start.onclick = () => {
    start.hidden = true;
    form.hidden = false;
    input.focus();
  };
  function reset() {
    pending?.abort();
    hide();
    form.hidden = true;
    start.hidden = false;
    input.value = status.textContent = "";
    start.focus();
  }
  form.onsubmit = async (event) => {
    event.preventDefault();
    if (!input.value.trim() || pending) return;
    const controller = (pending = new AbortController());
    hide();
    status.textContent = "Finish signing in on the account page.";
    input.disabled = submit.disabled = true;
    try {
      const id = await accounts.addAccount(input.value, controller.signal);
      if (!container.isConnected || controller.signal.aborted) return;
      reset();
      added(id);
    } catch (error) {
      status.textContent = controller.signal.aborted ? "" : userFacingError(error);
    } finally {
      pending = null;
      input.disabled = submit.disabled = false;
    }
  };
  return container;
}

export function setupPicker(accounts, guard = () => true, publicProfile) {
  const people = accounts.list();
  const current = people.find((person) => person.active);
  if (!current) return null;
  const previous = setupChoice(current.did);
  const missing = !people.some((person) => person.did === previous.owner);
  if (!missing && people.length < 2) return null;

  const select = el(
    "select",
    {},
    people.map(({ did, label }) => el("option", { value: did }, did === current.did ? "My own setup" : label)),
  );
  select.value = missing ? current.did : previous.owner;
  const activity = el("input", { type: "checkbox" });
  activity.checked = previous.activity;
  const extra = el("label", {}, [activity, "Include rolls, shoots and processing sessions"]);
  const explanation = el("p", { class: "small muted" });
  const status = el("div", { role: "status", class: "small" });
  const apply = el("button", { class: "small-btn", type: "button" }, "Use setup");
  const profile = el("button", { type: "button", class: "linkbtn", onclick: publicProfile }, "Public profile settings");
  const group = el("div", { class: "setup-picker" }, [
    el("label", {}, ["Setup for " + current.label, select]),
    extra,
    explanation,
    apply,
    publicProfile ? profile : null,
    status,
  ]);
  function update() {
    const own = select.value === current.did;
    extra.hidden = own;
    const account = select.selectedOptions[0].textContent;
    explanation.textContent = own
      ? (missing ? "The shared account is signed out. " : "") +
        "Use this account’s own equipment and workflows on this device."
      : "Edit gear, film stocks and workflow templates" +
        (activity.checked ? " and record activity" : "") +
        " as " +
        account +
        " on this device. Existing records stay in place. Public metadata can link the accounts.";
    const unchanged = select.value === previous.owner && (own || activity.checked === previous.activity);
    apply.hidden = unchanged;
    profile.hidden = !unchanged || own;
    apply.disabled = unchanged;
    apply.textContent = own ? "Use my own setup" : "Use shared setup";
    status.textContent = "";
  }
  select.onchange = activity.onchange = update;
  apply.onclick = async () => {
    if (!guard()) return;
    const owner = select.value;
    select.disabled = activity.disabled = apply.disabled = true;
    try {
      if (owner !== current.did) await accounts.accountAgent(owner);
      if (!group.isConnected || !accounts.list().some((person) => person.active && person.did === current.did)) return;
      chooseSetup(current.did, owner, activity.checked, accounts.list());
      window.location.reload();
    } catch (error) {
      select.disabled = activity.disabled = apply.disabled = false;
      status.textContent = userFacingError(error);
    }
  };
  update();
  return group;
}

export function manageAccounts(accounts, guard) {
  const list = el("div", { class: "account-list" });
  const status = el("p", { role: "status", class: "small muted" });
  const controller = new AbortController();
  const add = addAccountForm(accounts, render, controller.signal);
  const modal = openModal("Accounts", [list, add, status], null, {
    hideSave: true,
    cancelLabel: "Done",
    onClose: () => controller.abort(),
  });
  async function run(action) {
    status.textContent = "";
    try {
      await action();
      render();
    } catch (error) {
      status.textContent = userFacingError(error);
    }
  }
  function render() {
    list.replaceChildren(
      ...accounts.list().map(({ did, label, active }) =>
        el("div", { class: "account-line" }, [
          el("strong", {}, label),
          active
            ? el("span", { class: "muted small" }, "Current library")
            : el(
                "button",
                {
                  class: "ghost small-btn",
                  onclick: () => {
                    if (guard()) run(() => accounts.switchAccount(did));
                  },
                },
                "Switch",
              ),
          active
            ? null
            : iconButton(icon("x"), "Sign out " + label, () => {
                const current = accounts.list().find((person) => person.active);
                if (current && setupChoice(current.did).owner === did) {
                  status.textContent = "Choose your own setup before signing out of " + label + ".";
                  return;
                }
                if (confirm("Sign out " + label + " on this device?")) run(() => accounts.removeAccount(did));
              }),
        ]),
      ),
    );
    const picker = setupPicker(
      accounts,
      guard,
      accounts.editPublicProfile &&
        (() => {
          modal.close();
          accounts.editPublicProfile();
        }),
    );
    if (picker) list.append(picker);
  }
  render();
}

const key = (owner, provider) => "hypo:post-as:" + owner + ":" + provider;

// A missing preferred account must never silently reroute a post to another DID.
export function accountChoice(accounts, owner, provider, label, change, setup = false) {
  const node = el("fieldset", { class: "post-as" });
  let preferred;
  try {
    preferred = JSON.parse(localStorage.getItem(key(owner, provider)) || "null");
  } catch {
    /* private browsing */
  }
  const selected = new Set(Array.isArray(preferred) ? preferred : [owner]);
  function save() {
    localStorage.setItem(key(owner, provider), JSON.stringify([...selected]));
  }
  const remember = el(
    "button",
    {
      type: "button",
      class: "ghost small-btn",
      onclick: () => {
        try {
          save();
          remember.textContent = "Saved";
          remember.disabled = true;
        } catch {
          remember.textContent = "Couldn’t save";
        }
      },
    },
    "Use by default",
  );
  function values() {
    return accounts.list().filter((a) => selected.has(a.did));
  }
  function render() {
    const people = accounts.list();
    const missing = [...selected].some((id) => !people.some((person) => person.did === id));
    if (missing) selected.clear();
    node.replaceChildren(
      el("legend", {}, setup ? label : "Post to " + label + " as"),
      ...people.map((person) => {
        const control = el(
          "button",
          {
            type: "button",
            "aria-pressed": String(selected.has(person.did)),
            onclick: () => {
              if (!selected.delete(person.did)) selected.add(person.did);
              control.setAttribute("aria-pressed", String(selected.has(person.did)));
              control.firstChild.replaceWith(icon(selected.has(person.did) ? "check" : "plus", 16));
              node.querySelector(".missing-account")?.remove();
              remember.disabled = !selected.size;
              remember.textContent = "Use by default";
              change();
            },
          },
          [icon(selected.has(person.did) ? "check" : "plus", 16), el("span", {}, person.label)],
        );
        return control;
      }),
    );
    if (missing)
      node.append(
        el("p", { class: "missing-account muted small" }, "A saved account is signed out. Choose where to post."),
      );
    if (people.length > 1)
      node.append(
        el(
          "button",
          {
            type: "button",
            class: "ghost small-btn",
            onclick: () => {
              for (const person of people) selected.add(person.did);
              remember.textContent = "Use by default";
              render();
              change();
            },
          },
          "All accounts",
        ),
      );
    if (!setup && (people.length > 1 || missing)) node.append(remember);
    remember.disabled = !selected.size;
  }
  render();
  return { node, values, render, save };
}
