# @hypo/web

## 1.13.0

### Minor Changes

- 609731a: Explore gallery photos by capture date, camera model and body, film stock, workflow, location, and exposure. Gear and film appear in order of matching photo count. Choose a model or an individual copy to filter the galleries. Compare exposure settings in histograms or a scatterplot. Aperture and ISO share a row when their scales fit. Switch to a list to select exact shutter speeds on small screens. Search captions and scenes, or hide the setup while keeping the current filters.

### Patch Changes

- 609731a: Show saved rolls during refresh, report loading progress, and use compact controls for active workflows. Update the available vision models and correct Gemini’s structured requests for annotation and search.

## 1.12.0

### Minor Changes

- 55ab78f: Start and finish digitization sessions, log past work, and review scanning settings in a wider form. Use capture dates and logged shot times to find matching shoots, rolls, frames, and photos before saving links.
- 802ca72: Link individual images from Bluesky and other supported AT Protocol publications to rolls, shoots, and workflows. Review source metadata before saving it to Hypo.

### Patch Changes

- 55ab78f: Link frames from a gallery, a selection of photos, or a roll. Finishing digitization offers a shortcut for session rolls that still have unlinked frames.
- 55ab78f: Browse galleries by square cover photo and open the editor from anywhere on a photo card. On desktop, a single photo opens alongside its editing fields. The fields scroll with the page.
- 55ab78f: Open Rolls from the Materials section of the Library. The desktop and mobile navigation bars also show Rolls when your library contains at least one roll.
- 130e845: Open a Library section from its inventory count, find gear removal under More, and read session details in chronological rows. Move between photos with the chevrons beside the photo number. The mobile gallery puts settings in one row and highlights the current tab with a heavier icon and label. Choosing a photo for a frame no longer announces a save before you confirm the links.

## 1.11.5

### Patch Changes

- Keep taps on the mobile Library section menu working while data refreshes.
- Open roll, gear, session, and gallery editors from data already on the device. Keep existing lists usable while they refresh.
- Start checking for Following updates as soon as your session is ready.

## 1.11.4

### Patch Changes

- Use the repository record type when saving workflow stages. Workflow starts, stage updates, and imports now use an encoding accepted by the account server.
- Save a loaded roll, its reserve count, and any selected workflow together. If a save fails, retry from the same form without creating a duplicate roll. Loading from reserve requires a connection.

## 1.11.3

### Patch Changes

- 81d3b7a: Count shared gallery gear and film backs in gallery coverage badges using the same inheritance rules as the photo inspector. Preserve photo-specific overrides, including explicitly empty filter stacks.

## 1.11.2

### Patch Changes

- e0921cc: Show film-back make and model in gear labels. When a referenced gear type is unavailable, show a readable label with any saved nickname and serial number instead of a raw AT-URI.

## 1.11.1

### Patch Changes

- Keep the mobile Library section menu open across refreshes so a section can still be selected while refreshed data arrives.
- 9aef5f3: Treat an absent saved OAuth session as a normal signed-out state. First-time visitors no longer see a session-restoration error before signing in.

## 1.11.0

### Minor Changes

- Separate chemistry roles into readable category chips in resource lists and status cards. Avoid duplicate role words in product labels and preserve category distinctions in selectors.
- Separate chemistry volume meters from roll-usage counts. Keep meter widths independent of labels, show both measurements when recorded, and label unknown values and reached or exceeded roll limits explicitly.
- Fix crowded photo toolbars, stretched checkbox spacing, uneven chemistry columns, and misaligned development filters and stage fields. Add screenshot audits and geometry checks across resource, roll, and session screens in both themes.
- Use shared page framing, headings, panel density, and disclosures across gallery, Library, and session screens. Align photo EXIF rows despite missing or wrapped captions, refresh coverage badges after saves, and respect both themes.
- Add a gallery contact sheet with a persistent photo inspector, compact gallery settings, selection-scoped batch controls, and shared gear overrides. Keep drafts when navigating photos and reveal invalid fields on save. Replace gallery autosaving and immediate reordering writes with explicit saving, retain pending changes after failures, and keep mobile save controls above navigation.

## 1.10.0

### Minor Changes

- 97f7555: Add reusable modular camera-scanning setups, film-processing sequences, and image-grounded print exposure plans with brush, polygon, ellipse, gradient, scene-region import, and timed dodge/burn steps. Snapshot the selected plan in development and print sessions, connect plans and scanning setups to workflow defaults and preview-first batch rules, and report broken process links and plans in Data Quality.

## 1.9.0

### Minor Changes

- 8a0a36d: Add sourced enlarger and enlarging-lens catalogues to Library, including Omega
  B-22 equipment, and use those catalogues exclusively for add-gear suggestions.

## 1.8.1

### Patch Changes

- 23aa7b3: Keep gallery uploads from using temporary record URIs, retry writes that race a concurrent outbox flush, and reopen IndexedDB connections that close before a record or schema-custody transaction starts. Never silently replace a failed browser database with a volatile queue. Report failed local queue writes instead of presenting them as saved, and give people clear next steps for common storage, sync, and conflict errors.
