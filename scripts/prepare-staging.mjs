import assert from "node:assert/strict";
import { readFile, readdir, writeFile, unlink } from "node:fs/promises";

const domain = "staging.hypo.graycard.app";
const site = "https://" + domain;
const client = JSON.parse(await readFile("dist/client-metadata.json", "utf8"));
const entry = (await readdir("dist/assets")).find((file) => /^app-.*\.js$/.test(file));
assert(entry && (await readFile("dist/assets/" + entry, "utf8")).includes(site), "Expected a staging bundle");
assert(client.scope.startsWith("atproto "));
Object.assign(client, {
  client_id: site + "/client-metadata.json",
  client_name: "Hypo Staging",
  client_uri: site + "/",
  logo_uri: site + "/icon.svg",
  redirect_uris: [site + "/"],
});

const html = (await readFile("dist/index.html", "utf8"))
  .replaceAll("https://hypo.graycard.app/", site + "/")
  .replace("<title>Hypo</title>", '<title>Hypo Staging</title><meta name="robots" content="noindex,nofollow">')
  .replace('aria-label="Hypo home"', 'aria-label="Hypo staging home" title="Staging uses live accounts"')
  .replace("</i></span>", '</i></span><small style="font-size:11px;color:var(--accent)">Staging</small>')
  .replace("Sign in to Hypo</h2>", "Sign in to Hypo Staging</h2><p>Edits and posts affect your live account.</p>");
assert(html.includes("noindex,nofollow") && html.includes(">Staging</small>") && html.includes("live account."));
assert(!html.includes("https://hypo.graycard.app/"));
await Promise.all([
  writeFile("dist/CNAME", domain + "\n"),
  writeFile("dist/client-metadata.json", JSON.stringify(client, null, 2) + "\n"),
  writeFile("dist/index.html", html),
  writeFile("dist/404.html", html),
  unlink("dist/ios-client-metadata.json"),
]);
