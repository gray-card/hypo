---
title: Record a digital edit sequence
description: Keep a local sequence for a scan or digital photograph and render it with Gray Card.
---

# Record a digital edit sequence

1. Open the photograph and select **Digital edit sequence** next to the scene graph. To continue earlier work, select a saved sequence or load its JSON file. The subject URI must match this photo.
2. Choose the entire image or a region with a bounding box. Add exposure in stops, contrast or saturation as a multiplier, or inversion. A selected region retains its input coordinates even if the scene graph changes.
3. Move an adjustment earlier, disable it, or remove it. Each dependency must precede the adjustment that uses it. Hypo records the instructions. To inspect pixels, render the sequence locally.
4. Choose **Download sequence** before closing. Closing discards the unsaved draft. With the Gray Card developer archive unpacked, run the following commands from its directory, using the matching source image.

```sh
node graycard.mjs metadata validate sequence.json
node graycard.mjs edit apply sequence.json frame.tif --output proof.png
```

Rendering writes a new image and prints the render session as JSON. Keep the original, sequence and session together. A scan of a negative may need inversion first. Use the [darkroom plan](./plan-darkroom-processing.md) to record physical exposures separately.

## Publish a copy

**Publish sequence** creates a new public record, including the subject, operations, selection links and any additional fields on imported steps. Inspect the step data before publishing. Downloading a file does not publish it. An existing session may need reauthorization for [create access](../reference/oauth-scopes.md). Editing a saved sequence and publishing it again leaves the earlier record intact.

## Exchange records

A [sequence](../reference/lexicons/app.graycard.edit.sequence.md) orders steps with stable IDs. For instance, `value: -1` with `scale: 2` and unit `EV` represents half a stop less light. Box coordinates use millionths of the input dimensions. External tools can also record a plan, reusable preset, independent selection, operation or frozen revision. An edit or render session can reference a sequence and revision. Engine-specific graphs remain in `edit.recipe`.
