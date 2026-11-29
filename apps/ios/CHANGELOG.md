# Changelog

## 0.1.0

- Creates and logs rolls on this iPhone without an account, with frame history and roll dates kept locally.
- Imports CSV exposures into a selected roll with a preview, duplicate detection, and a single local save.
- Imports Frames archives through the same preview and lets the photographer opt in to carrying over coordinates.
- Adds native Library workspaces for galleries, scan sessions and setups, workflow records, following, and discovery.
- Completes workflow stages in the native Library, links process sessions, and opens dependent stages when their prerequisites are done.
- Edits equipment, catalog models, film reserves, and maintenance records in the native Library.
- Previews and applies gallery batch rules, links capture gear and workflows, and edits gallery order and membership.
- Analyzes selected gallery photos with Claude or Gemini, with a review before saving alt text and scene graphs.
- Advances linked workflows when a finished shoot, roll, or process session syncs.
- Plans print exposures against a reference photo, with drawn dodge and burn regions, split grades, and test-strip notes.
- Keeps exposure controls and logging within reach, with frame details and roll dates available on demand.
- Preserves frame drafts through account refreshes, supports recording past exposures, and exports roll exposures as CSV.
- Adds searchable offline development recipes, favorites, editable device recipes, and a dilution calculator.
- Keeps timer actions visible during development and supports elapsed time, Fahrenheit, and manual handoff between timed stages.
- Reduces timer persistence and widget updates to meaningful state changes.
- Updates Panproto Swift to 0.78.0.

- Initial native companion release.
- Organizes the app around four primary workspaces: Meter, Sessions, Rolls, and Library.
- Moves frame logging and film development into Sessions, with active development kept prominent.
- Gives physical rolls a direct home for finding a roll and checking its processing state.
- Groups reusable equipment, film reserves, chemistry, and development recipes in Library, with equipment first.
- Moves account and app settings into a global toolbar action.
- Preserves existing meter, frame-logging, development-timer, offline-sync, and deep-link workflows under the new hierarchy.
