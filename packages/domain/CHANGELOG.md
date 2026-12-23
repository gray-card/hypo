# @hypo/domain

## 1.8.0

### Minor Changes

- 609731a: Explore gallery photos by capture date, camera model and body, film stock, workflow, location, and exposure. Gear and film appear in order of matching photo count. Choose a model or an individual copy to filter the galleries. Compare exposure settings in histograms or a scatterplot. Aperture and ISO share a row when their scales fit. Switch to a list to select exact shutter speeds on small screens. Search captions and scenes, or hide the setup while keeping the current filters.

## 1.7.0

### Minor Changes

- 802ca72: Link individual images from Bluesky and other supported AT Protocol publications to rolls, shoots, and workflows. Review source metadata before saving it to Hypo.

### Patch Changes

- Updated dependencies [802ca72]
  - @hypo/lexicon@1.8.0

## 1.6.1

### Patch Changes

- 81d3b7a: Count shared gallery gear and film backs in gallery coverage badges using the same inheritance rules as the photo inspector. Preserve photo-specific overrides, including explicitly empty filter stacks.

## 1.6.0

### Minor Changes

- 97f7555: Add reusable modular camera-scanning setups, film-processing sequences, and image-grounded print exposure plans with brush, polygon, ellipse, gradient, scene-region import, and timed dodge/burn steps. Snapshot the selected plan in development and print sessions, connect plans and scanning setups to workflow defaults and preview-first batch rules, and report broken process links and plans in Data Quality.

### Patch Changes

- Updated dependencies [97f7555]
  - @hypo/lexicon@1.7.0
