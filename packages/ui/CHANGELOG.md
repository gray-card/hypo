# @hypo/ui

## 1.4.2

### Patch Changes

- 130e845: Open a Library section from its inventory count, find gear removal under More, and read session details in chronological rows. Move between photos with the chevrons beside the photo number. The mobile gallery puts settings in one row and highlights the current tab with a heavier icon and label. Choosing a photo for a frame no longer announces a save before you confirm the links.

## 1.4.1

### Patch Changes

- 23aa7b3: Keep gallery uploads from using temporary record URIs, retry writes that race a concurrent outbox flush, and reopen IndexedDB connections that close before a record or schema-custody transaction starts. Never silently replace a failed browser database with a volatile queue. Report failed local queue writes instead of presenting them as saved, and give people clear next steps for common storage, sync, and conflict errors.
