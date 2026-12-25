export const bytes = (text) => new TextEncoder().encode(text).length;
export function facets(text) {
  const matches = [];
  for (const match of text.matchAll(/(?:^|\s)(https?:\/\/[^\s]+|#[\p{L}\p{N}_-]+)/gu)) {
    const token = match[1].replace(/[.,!?;:]+$/, "");
    const tag = token.startsWith("#");
    if (tag && (bytes(token) > 640 || Array.from(token).length > 65)) continue;
    const byteStart = bytes(text.slice(0, match.index + match[0].length - match[1].length));
    matches.push({
      index: { byteStart, byteEnd: byteStart + bytes(token) },
      features: [
        tag
          ? { $type: "app.bsky.richtext.facet#tag", tag: token.slice(1) }
          : { $type: "app.bsky.richtext.facet#link", uri: token },
      ],
    });
  }
  return matches;
}

// Grain uses UTF-8 byte offsets. Preserve unique link labels and mentions
// only when their original text can still be located without ambiguity.
export function editedFacets(before, text) {
  const result = facets(text);
  const old = new TextEncoder().encode(before.description || "");
  for (const facet of before.facets || []) {
    if (!facet?.index || !Array.isArray(facet.features)) continue;
    const { byteStart, byteEnd } = facet.index;
    const token = new TextDecoder().decode(old.slice(byteStart, byteEnd));
    const start = text.indexOf(token);
    if (!token || start < 0 || start !== text.lastIndexOf(token)) continue;
    if (
      facet.features.some((f) => f?.$type === "app.bsky.richtext.facet#mention") &&
      (/[\w.-]/.test(text[start + token.length] || "") || /[\w.-]/.test(text[start - 1] || ""))
    )
      continue;
    const first = bytes(text.slice(0, start)),
      last = first + bytes(token);
    if (result.some(({ index }) => index.byteStart < last && index.byteEnd > first)) continue;
    result.push({ ...facet, index: { byteStart: first, byteEnd: last } });
  }
  return result.sort((a, b) => a.index.byteStart - b.index.byteStart);
}
