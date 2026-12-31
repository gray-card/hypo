import { sharedSetup } from "../sharedSetup.js";
// publishUI.js: the modal for a user's cross-network Discover listing — the
// small app.graycard.setup record that lists them in Discover. Lives here rather
// than in main.js because two surfaces open it: the command palette, and the
// "Publish to Discover" / "Edit profile" button on your own public profile.

import { el, field, toast, openModal } from "./dom.js";
import { getMySetup, publishSetup, unpublishSetup } from "../publish.js";

// Open the listing editor. `existing` may be passed by a caller that already
// loaded it (the profile button does, to label itself); otherwise it is fetched.
// `onChange(setupOrNull)` fires after a successful publish, update, or removal.
export async function openPublishSetup(agent, did, { handle = null, existing = undefined, onChange } = {}) {
  let current = existing;
  if (current === undefined) {
    try {
      current = await getMySetup(agent, did);
    } catch {
      toast("Couldn’t check your public profile. Reconnect and try again.", "err");
      return;
    }
  }

  const nameInput = el("input", {
    type: "text",
    maxlength: "100",
    value: current?.value?.name || (handle ? `@${handle}'s setup` : "My setup"),
    placeholder: "My setup",
  });
  const summaryInput = el(
    "textarea",
    { rows: "3", maxlength: "1000", placeholder: "What's in this setup? (optional)" },
    current?.value?.summary || "",
  );

  const body = [
    el(
      "p",
      { class: "muted small" },
      current
        ? "Your setup is listed in cross-network Discover. Anyone can find it and view your public gear."
        : "List your public gear setup in cross-network Discover so other photographers can find it. Your listing will be public.",
    ),
    field("Name", nameInput),
    el("label", { class: "field" }, [el("span", {}, "Summary"), summaryInput]),
  ];

  const source = sharedSetup(agent, did);
  const published = current?.value?.setupOwner;
  const owner = el("select", {}, [el("option", { value: "" }, "This account")]);
  if (source) owner.append(el("option", { value: source.did }, source.label));
  if (published && published !== source?.did) owner.append(el("option", { value: published }, published));
  if (source || published) {
    owner.value = published || "";
    body.push(
      field("Public equipment and workflows", owner),
      el(
        "p",
        { class: "muted small" },
        "Choosing another account publicly links both profiles. Photos and sessions stay separate.",
      ),
    );
  }

  let modal;
  if (current) {
    const unpub = el("button", { type: "button", class: "ghost small-btn danger" }, "Remove from Discover");
    unpub.addEventListener("click", async () => {
      if (!confirm("Remove your setup from Discover? Your gear and profile stay untouched.")) return;
      try {
        await unpublishSetup(agent, did, current.rkey);
        toast("Removed from Discover", "ok");
        onChange?.(null);
        modal?.close();
      } catch (err) {
        toast(err.message || String(err), "err", 4200);
      }
    });
    body.push(el("div", { class: "row subtle-actions" }, [unpub]));
  }

  modal = openModal(
    current ? "Edit profile" : "Publish to Discover",
    body,
    async () => {
      const saved = await publishSetup(
        agent,
        did,
        { name: nameInput.value, summary: summaryInput.value, setupOwner: owner.value },
        current,
      );
      onChange?.(saved);
    },
    { saveLabel: current ? "Save changes" : "Publish to Discover" },
  );

  return modal;
}
