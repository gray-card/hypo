# Changelog

Notable changes to Hypo are recorded here.

## Unreleased

- Link the digital edit sequence editor to a local Gray Card workspace. Preserve native recipe settings through Panproto projections and resolve concurrent edits by record key in Gray Card.
- Upgrade the schema runtime and CLI to Panproto 0.79.0.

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

## [1.11.0] - 2026-11-04

### Added

- Add a gallery contact sheet with a persistent photo inspector, keyboard photo
  navigation, compact settings, and batch tools shown for selected photos.
- Keep photo drafts and expanded sections when moving between photos. Show shared
  gear sources and let individual fields override or return to gallery defaults.

### Changed

- Run the same mobile browser suite locally and in CI, including gallery editing
  and spacing checks. Use reviewed Linux chemistry screenshots and allow longer
  WebKit workflows enough total time without relaxing their assertions.
- Show chemistry roles as separate category chips in lists and status cards,
  avoiding repeated terms such as "Rapid Fixer fixer" in product labels.
- Save gallery details, shared gear, photo edits, and photo order only through an
  explicit save action. Leaving a field keeps the draft without writing records.
- Scope batch previews and writes to selected photos while retaining gallery frame
  numbers. Label the committing action "Apply and save".
- Reveal invalid fields, preserve failed edits for retry, serialize overlapping
  saves, and keep mobile save controls above the bottom navigation.
- Align gallery and session headings, page margins, panel density, and editor
  disclosures with the shared interface. Keep photo EXIF rows aligned across
  missing or wrapped captions, refresh coverage badges after saves, and use theme
  colors for gallery surfaces.
- Separate photo toolbars from their grids, keep checkbox labels beside their
  controls, and align chemistry columns, development filters, and stage timing
  fields across desktop and mobile layouts.
- Give chemistry volume meters equal widths and a consistent remaining-volume
  meaning. Show roll usage separately, including recommended-limit warnings,
  without substituting count bars for missing volume data.

## [1.10.0] - 2026-11-01

### Added

- Add reusable camera-scanning setups that link owned cameras and lenses with
  supports, light sources, carriers, adapters, and other components. Scanning
  sessions retain a snapshot of the setup used.
- Add reusable film-processing sequences and print exposure plans. The print
  editor supports ordered, timed exposures and dodge/burn selections drawn with
  brush, polygon, ellipse, and gradient tools or imported from scene regions.

### Changed

- Connect scanning setups and processing plans to session logging, workflow
  defaults, preview-first batch rules, and Data Quality checks. Sessions keep
  their actual observations separate from the selected plan.
- Commit the current 64-document Panproto schema snapshot and require its
  freshness in release checks.

## [1.9.0] - 2026-11-01

### Added

- Add sourced catalogue entries for 47 enlarger models and 27 enlarging lenses,
  including the Omega B-22 and Rodenstock Rodagon 80mm f/4.
- Carry verified specifications, source documents, and provenance into new
  enlarger and enlarging-lens type records.

### Changed

- Use the new enlarger and enlarging-lens catalogues for make and model
  suggestions in Library and guided setup, while retaining manual entry for
  equipment not yet catalogued.

## [1.8.1] - 2026-11-01

### Fixed

- Recover record writes when a browser closes an idle IndexedDB connection,
  including the schema-complement store used by versioned records.
- Wait for saved AT URIs before linking uploaded photos to a gallery, even when
  another outbox flush is already running.
- Report failed local queue writes instead of treating a temporary or
  memory-only record as saved. Give users actionable storage, sync, and
  conflict messages that prompt them to check for an existing record before
  retrying.

## [1.8.0] - 2026-10-30

### Added

- Add ordered filter stacks to exposures, meter readings, photo and gallery
  capture metadata, workflow defaults, the shot logger, and `.frames` imports.
- Record filter kind, thread size, dimensions, optical effect, and light loss on
  catalog and owned-filter records.

### Changed

- Canonicalize workflow templates on stable `steps` and `connections`, workflow
  publications on `products`, capture stages on `shoot`, output stages on
  `target`, and film-stock availability on `formats`.
- Preserve the distinct meanings of a lens type's primary `mount` and its full
  `mounts` list, and define workflow-run `branches` as the canonical graph edge
  set.
- Advance the checked-in schema suite to `lexicons-v3`. Reviewed Panproto lenses
  now migrate every supported legacy shape before the first current-schema
  store read.

### Fixed

- Preserve legacy grouped film inventory by rewriting a quantity of N as one
  physical roll plus a linked stockpile containing the remaining N−1 rolls.
- Stop new workflow records from writing legacy mirrors alongside their
  canonical fields, eliminating conflicting sources of truth.

## [1.7.0] - 2026-10-29

### Added

- Add catalog and physical-instance records for detachable film backs, with an
  open back-interface identifier shared by compatible camera-body and back
  types.
- Seed 92 manufacturer-sourced film magazines and roll-film holders across
  Bronica, Hasselblad, Mamiya, Fujifilm, Contax, Rollei, Horseman, Linhof,
  Toyo, Sinar, and Cambo systems, including medium-format, panoramic 35 mm,
  instant, and view-camera variants.
- Track the containing film back on a roll and snapshot the camera body, film
  back, lens, and roll together on each exposure.
- Include film backs in shoots, photo and gallery capture metadata, workflow
  defaults, `.frames` imports, and manual frame entry.

### Changed

- Keep the fixed-back camera workflow unchanged while showing film-back
  controls only when a detachable back exists in the library.
- Prevent incompatible body/back pairs in the shot logger and reject film-roll
  records that claim to be loaded directly in a body and in a detachable back
  at the same time.

## [1.6.3] - 2026-10-25

### Changed

- Populate the authenticated store from the generated inventory of every
  `app.graycard.*` record collection, including development recipes and record
  types whose editors live outside Library.

### Fixed

- Refresh Library, Rolls, Sessions, Meter, galleries, and scene data from the
  PDS when their interfaces open, while retaining the saved snapshot for
  offline fallback.
- Keep bundle import, export, and prune operations synchronized with current
  PDS records so an old device cache cannot hide, omit, or delete newer data.
- Scope recent scene terms to the signed-in account and refresh imported
  collections after direct repository writes.

## [1.6.2] - 2026-09-27

### Fixed

- Restore film-roll edits opened from record routes by treating the suppressed
  background renderer as optional after a successful write.
- Wire film-roll photos through the same blob-upload service as other resource
  photos instead of calling a missing production service.
- Exercise create, update, validation, and deletion for every current
  `app.graycard.*` collection Hypo writes, plus the complete browser path for a
  film-roll photo edit.

## [1.6.1] - 2026-09-26

### Changed

- Group the roll library by workflow stage and show each roll's latest named
  event, including logged frame dates, beside its exact status.
- Give roll rows and session cards a shared ledger structure while preserving
  the distinct meaning of roll stages and session dates.

### Fixed

- Align search, sort, and date controls to one field grid instead of inheriting
  an extra search-input margin.
- Anchor session times, durations, and actions to the card's right edge and keep
  roll and session controls contained on desktop, Android-sized, and iPhone-sized
  viewports.
- Align wrapped development-field labels without adding empty label space on
  phones, and show role-choice outlines only during keyboard focus.

## [1.6.0] - 2026-09-25

### Added

- Add a top-level Rolls workspace for managing physical rolls, frames, and
  processing state without mixing that work into the resource Library or the
  session ledger.
- Add a complete Batch Rule editor in Library, with plain-language conditions,
  contextual action fields, and direct reuse from gallery batch editing.

### Changed

- Put equipment before materials in Library and give each resource section its
  own specific add action. Guided setup now remains a first-use experience.
- Limit Following to public Hypo activity, such as adding equipment or logging
  photographic work, instead of showing unrelated Grain gallery activity.
- Rework chemistry status as a labeled remaining-capacity meter and reorganize
  the chemistry and development editors into responsive, scannable sections.
- Align controls, filters, dialogs, chips, navigation, and action areas across
  desktop, tablet, and phone layouts, including mobile Chromium and WebKit.

### Fixed

- Write schema-declared integer fields as integers, including chemistry's
  recommended roll capacity.
- Validate application records before they enter the offline queue and again
  before replay, preventing malformed writes from reaching a PDS.
- Keep development role choices, Batch Rule rows, session filters, long names,
  and modal controls inside their containers at narrow and wide viewport sizes.

### Recovery

- Detect the chemistry integer serialization fault introduced in 1.5.0 and
  swap-repair affected records in place. The repair changes only numeric strings
  in known chemistry integer fields after full schema validation, preserving the
  record key and every other entered value.

## [1.5.0] - 2026-09-25

### Changed

- Replace the mixed Setup workspace with a grouped Library for film, rolls,
  equipment, chemistry, labs, storage, workflow presets, and data quality.
- Move shooting, development, digitization, frame linking, and active workflow
  tools into Sessions, while preserving existing records and routes.
- Present session history as a neutral activity ledger with scoped views and
  clear entry points for starting or resuming work.

### Fixed

- Share initial Library and Sessions data loading so switching workspaces during
  startup cannot temporarily hide cached or remote session records.

## [1.4.0] - 2026-09-23

### Added

- Add a routable Sessions workspace with searchable processing and capture
  history, reusable development and digitization entry, and human-readable
  record details.
- Record field- and relationship-level provenance, including privacy-safe
  references to supporting evidence.

### Changed

- Give capture, development, digitization, printing, and rendering sessions
  independent start and finish controls. Partial historical records may retain
  only the endpoint that is known.

### Fixed

- Upgrade MapLibre GL to its patched ESM release, bundle its worker correctly,
  and render location labels as text instead of unsanitized popup HTML.
- Fall back to accessible location-filter buttons when a browser cannot create
  the WebGL 2 map required by MapLibre GL 6.
- Keep provenance source values extensible and accept legacy evidence entries
  without a kind, so the schema additions remain backward-compatible.
- Present recent darkroom activity as neutral ledger rows, with long roll,
  equipment, software, and process descriptions wrapping inside the panel.
- Show interval chronology errors beside the finish field without clearing the
  user's entries, and reject reversed spans at offline-write and bundle-import
  boundaries.
- Stop manufacturing zero-duration spans for finish-only lab work, workflows,
  or single-frame imports.

## [1.3.3] - 2026-08-18

### Changed

- Use Gemini's current schema-constrained response format for image analysis,
  query parsing, and semantic reranking, with current Flash model choices and
  without deprecated sampling parameters.

### Fixed

- Reject blocked, truncated, and otherwise incomplete Gemini responses before
  they can be parsed or saved, and require every returned bounding box to
  contain four numeric coordinates when it is present.
- Recover from lazy application chunks replaced during a deployment without
  resolving the failed import to `undefined`. Hypo reloads a stale application
  shell once when no edits are pending and offers a guarded reload otherwise.

## [1.3.2] - 2026-08-18

### Fixed

- Restore gallery thumbnails loaded from the local record cache by converting
  structured-cloned blob references back to canonical AT Protocol blob JSON.
- Validate every Grain gallery, item, photo, and EXIF create or update before
  it reaches the PDS, including durable outbox operations created by an older
  session.
- Reject non-image, oversized, malformed, or incomplete Grain photo records
  and keep browser-created uploads within Grain's 1 MB image limit.

## [1.3.1] - 2026-08-18

### Fixed

- Preserve canonical Grain photo blob references when creating or replacing an
  image and when editing photo metadata, preventing the source blob from
  becoming unreferenced and eligible for PDS garbage collection.
- Normalize queued blob references before every PDS write and reject malformed
  CID links instead of publishing a corrupt photo record.

### Recovery

- No metadata migration is required. Images whose source blobs were already
  garbage-collected cannot be restored automatically and must be re-uploaded
  from the original files.

## [1.3.0] - 2026-08-16

### Added

- Import one or more `.frames` files, map them to existing rolls, and match
  cameras and lenses through catalog names, alternative names, and serial
  numbers.
- Infer an unrestricted number of shoot proposals from frame timestamps and
  optional location changes, with sensitivity controls and review actions to
  rename, merge, or split the result before writing records.
- Filter, search, sort, summarize, and page the film-roll and shoot libraries.

### Changed

- Replace the overlapping roll **Open** and **Edit** actions with one **Manage**
  action for roll identity, lifecycle, processing history, and frames.
- Name shoot actions **Add frames** and **Edit details** to distinguish logging
  exposures from changing the capture session.
- Open development history entries in the complete process editor, including
  records entered through the earlier interface.

### Fixed

- Keep both frame-logging actions inside the mobile viewport after **Same
  frame** becomes available.
- Reconcile roll development fields and chemistry usage totals when an existing
  development session changes its rolls, chemistry, dates, or stages.
- Skip source frames already imported without creating empty duplicate shoots.
- Keep `.frames` coordinates and altitude off the PDS unless the user explicitly
  selects location publication; location may still refine shoot boundaries in
  the browser.

### Migration

- This release adds only optional exposure and development-session fields, so
  it requires no new record rewrite. `.frames` imports identify their source in
  each exposure's provenance note.
  Existing legacy development records continue through the Panproto 0.70.1
  summary-to-stage migration before editing.

## [1.2.0] - 2026-08-16

### Added

- Add an ordered development-stage editor for completed sessions, with process
  presets for black-and-white, monobath, C-41, E-6, ECN-2, and
  black-and-white reversal processing.
- Record every bath or physical operation with multiple chemical roles,
  multiple tracked chemistry instances, planned and observed time and
  temperature, optional timestamps, agitation method and schedule, working
  volume, post-use disposition, source, recipe, and notes.
- Track the last use of chemistry and update roll and session usage counts for
  every chemistry instance linked to a completed or timed development.

### Changed

- Model a development session as batch-level facts plus ordered stages instead
  of duplicating developer summaries and stop, fixer, or blix shortcuts on the
  session.
- Show stage sequences in roll processing history and recent darkroom activity.

### Fixed

- Update the selected rolls and all linked chemistry after completed
  development is logged, including development lifecycle dates and the roll's
  primary developer.
- Reject session or stage timestamps that reverse the recorded process order.
- Present photo labs as service providers with an optional account, without
  equipment-only copy, photo, datasheet, or technical-specification fields.
- Let a film roll reference the lab account that developed it directly from
  the roll form, in addition to completed lab-development logging.

### Migration

- Rewrite existing `app.graycard.process.developSession` records in place with
  Panproto 0.70.1. The migration moves legacy summary fields and shortcut baths
  into ordered stages and removes the superseded fields after a successful,
  swap-protected repository write.

## [1.1.1] - 2026-08-16

### Changed

- Cache Following activity on the device, show the saved feed immediately, and
  merge updates without rebuilding unchanged feed entries.
- Refresh known publishers before accounts that have not published Hypo or Grain
  records, ranked by record count and recency.

### Fixed

- Load scene records and image blobs through their public PDS when authenticated
  reads fail, with a final fallback to records already hydrated on the device.
- Allow tagged release gates to call the reusable CI workflow while keeping
  Pages assembly and deployment restricted to direct `main` CI runs.

## [1.1.0] - 2026-08-16

### Added

- Added completed development and scan forms that associate rolls with chemistry
  and scanners without starting a live timer or logging run.
- Added a processing history to each roll, with inspectable development and scan
  sessions.
- Added structured controls for development duration, temperature, agitation
  method, initial agitation, recurring cycles, inversions, and continuous
  agitation.

### Changed

- Preselect the current roll when development or scanning is logged from its
  detail view.
- Show chemistry, duration, and agitation for development sessions, and scanner,
  method, and resolution for scan sessions.

### Fixed

- Validate roll lifecycle chronology and agitation intervals before completed
  processing records are written.

## [1.0.1] - 2026-08-13

### Fixed

- Prevent automatic onboarding and the Guided setup button from opening two
  setup wizards when they are triggered at nearly the same time.

## [1.0.0] - 2026-08-13

### Added

- Structured workflow templates, runs, stages, typed inputs and outputs,
  branching, joins, and repeatable stage occurrences.
- Meter records, calibration, exposure calculations, shoots, and a mobile shot
  logger.
- Optional dated milestones for film and chemistry lifecycles, with chronology
  validation across ordered statuses.
- A Following activity feed assembled from Bluesky and Grain, separate from
  public-setup discovery.
- Offline record caching, an outbox for supported writes, and conflict recovery.
- Generated lexicon types and validators, a browser schema runtime, Panproto
  conformance fixtures, and versioned documentation at `/docs`.

### Changed

- Replaced separate developer records with photographic chemistry records whose
  `roles` array supports developers, stop baths, fixers, bleach, blix, monobaths,
  and other multi-role chemistry.
- Split the application into typed workspace packages for the domain model,
  lexicons, catalog, PDS access, schema runtime, storage, synchronization, and UI.
- Added alternative camera and lens names and use them when matching EXIF values.
- Made workflows first-class throughout setup, library, following, process, and
  mobile interfaces.
- Limited Discover to published setups; Following now names its Bluesky and
  Grain sources and explains local reindexing.
- Reworked profile filters, navigation, dialogs, buttons, and record forms for
  consistent desktop and mobile behavior.
- Consolidated derivative output under `app.graycard.artifact`, capture under
  `app.graycard.session.capture`, and digital rendering under the narrower
  `app.graycard.process.renderSession` schema.

### Fixed

- Resize and re-encode replacement images before Grain upload so oversized
  originals do not bypass the display-image path.
- Restore modal scrolling after a password-manager panel closes.
- Show every owned camera or lens model once a duplicate-copy filter is needed.
- Include film names and useful record links in Following activity entries, and
  use source-specific chip colors.
- Preserve authenticated offline sessions when a lazy onboarding chunk cannot
  load.

### Migration

- Legacy developer types and instances are transformed into chemistry records.
  Dependent references are rewritten, and the old records are deleted only in
  the same successful atomic PDS write that creates their replacements.
- This is the first stable schema baseline. Later breaking lexicon changes must
  provide reviewed Panproto transitions and conformance data.

## [0.2.0] - 2026-07-23

### Added

- Manufacturer-sourced technical specifications and document provenance for
  cameras, lenses, film stocks, developers, and processing chemistry.
- Film-specific development recipes with structured times, temperatures,
  agitation, push/pull guidance, process details, and source locations.
- Expandable technical details in the catalog, development timer, and process
  forms.
- Practice-specific guided setup for digital, home-processed film, lab-processed
  film, instant photography, hybrid scanning, and darkroom printing.
- A separate CC BY-SA 4.0 license for original catalog data and database
  compilations, while application and data-processing code remain MIT licensed.

### Changed

- Development records distinguish published recipe values from observed time
  and temperature.
- Guided setup now creates film reserves, captures useful workflow defaults,
  checks format and mount compatibility, persists progress, and supports
  recovery without duplicating workflows.

### Fixed

- Prevented internal atproto metadata from appearing as user-facing technical
  specifications.
- Treated `135` and `35mm` as equivalent still-film formats during onboarding
  compatibility checks.
- Removed stray conditional values from the guided-setup interface.

[0.2.0]: https://github.com/gray-card/hypo/compare/v0.1.0...v0.2.0
[1.0.0]: https://github.com/gray-card/hypo/compare/v0.2.0...v1.0.0
[1.0.1]: https://github.com/gray-card/hypo/compare/v1.0.0...v1.0.1
[1.1.0]: https://github.com/gray-card/hypo/compare/v1.0.1...v1.1.0
[1.1.1]: https://github.com/gray-card/hypo/compare/v1.1.0...v1.1.1
[1.2.0]: https://github.com/gray-card/hypo/compare/v1.1.1...v1.2.0
[1.3.0]: https://github.com/gray-card/hypo/compare/v1.2.0...v1.3.0
[1.3.1]: https://github.com/gray-card/hypo/compare/v1.3.0...v1.3.1
[1.3.2]: https://github.com/gray-card/hypo/compare/v1.3.1...v1.3.2
[1.3.3]: https://github.com/gray-card/hypo/compare/v1.3.2...v1.3.3
[1.4.0]: https://github.com/gray-card/hypo/compare/v1.3.3...v1.4.0
[1.5.0]: https://github.com/gray-card/hypo/compare/v1.4.0...v1.5.0
[1.6.0]: https://github.com/gray-card/hypo/compare/v1.5.0...v1.6.0
[1.6.1]: https://github.com/gray-card/hypo/compare/v1.6.0...v1.6.1
[1.6.2]: https://github.com/gray-card/hypo/compare/v1.6.1...v1.6.2
[1.6.3]: https://github.com/gray-card/hypo/compare/v1.6.2...v1.6.3
[1.7.0]: https://github.com/gray-card/hypo/compare/v1.6.3...v1.7.0
[1.8.0]: https://github.com/gray-card/hypo/compare/v1.7.0...v1.8.0
[1.8.1]: https://github.com/gray-card/hypo/compare/v1.8.0...v1.8.1
[1.9.0]: https://github.com/gray-card/hypo/compare/v1.8.1...v1.9.0
