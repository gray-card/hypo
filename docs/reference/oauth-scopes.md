---
title: OAuth scopes
description: The production and loopback OAuth contracts used by Hypo.
---

# OAuth scopes

Hypo enumerates write permissions in `src/oauthScope.js`. Public reads require no session.

- `WRITTEN_COLLECTIONS` lists the Gray Card and Grain collections the client may create, update and delete. These include photo entries, destinations, EXIF, identity links and mixed galleries.
- `repo:app.graycard.edit.sequence?action=create` permits creating a public sequence after **Publish sequence**. It grants neither updates nor deletion. Existing sessions may require reauthorization.
- `POST_SCOPES` lists create-only social writes. `SPACE_SCOPES` limits Space actions by collection and authority. The client also requests `atproto` and `blob:*/*`.

A lexicon defines record shape independently of permission to write it. Plans, presets, revisions, operations, selections and engine recipes in the edit namespace have no write grant.

## Production client metadata

The production `client_id` is the metadata URL:

```text
https://hypo.graycard.app/client-metadata.json
```

`public/client-metadata.json` declares the same scope, the site-root redirect URI, authorization-code and refresh-token grants, DPoP-bound access tokens, and no client secret. `tests/oauthScope.test.js` asserts that its scope matches `OAUTH_SCOPE` exactly.

When a writable collection changes, update the namespace table or explicit set in `src/oauthScope.js`, then run:

```bash
node scripts/gen-client-metadata.mjs
npm test -- tests/oauthScope.test.js
```

Changing the hosted metadata URL changes the client identifier and invalidates existing sessions. A scope change may also require users to authorize the new grant.

## Loopback development

At `http://127.0.0.1:5173`, Hypo uses atproto's loopback client behavior. A hosted metadata document is not required. Use the numeric loopback address, not `localhost`; the development server and preview server are configured accordingly.

The fixture-PDS end-to-end runtime uses a test-only scope and auth stub. It is not evidence that a production deployment may request `repo:*`.
