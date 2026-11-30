# Changelog

## 0.1.0

- Runs locally saved print plans while they are waiting to sync.

- Shows a dim red countdown by default when entering the print darkroom, including exposure cues and tray bath times. Black cue-only mode remains available.

- Opens Discover results directly to the photographer’s profile, with public gear first in the profile actions.
- Shows gallery covers and photo grids, with the map and filter controls visible on arrival.

- Runs ordinary and f-stop print exposures, test strips, and saved print plans in a black-screen timer with audible and haptic cues.
- Adds native development sequence editing, timer selection, and home and lab development history. A saved log updates linked roll milestones and chemistry usage together.
- Removes the Library’s legacy web editor prompts and web tools menu.

- Creates and logs rolls on this iPhone without an account, with frame history and roll dates kept locally.
- Imports shot logs from CSV and TSV exports with a preview and duplicate detection.
- Selects several shot logs or Frames archives at once, with a destination roll and review for each file.
- Imports Frames archives with matching owned equipment, previews suggested shoots, and lets photographers rename, split, or merge them before saving. Location-based grouping and saving coordinates have separate controls.
- Browses public galleries and searches gallery and photographer photos by caption, scene objects, and relationships, with optional Wikidata expansion.
- Filters profile photos by gear, film, shoot, exposure, date, and coarse location on a native map.
- Optionally reranks photo search results with Claude or Gemini using text descriptions.
- Starts the camera preview before taking a meter reading, aligns spot readings with the reticle, and accelerates luminance decoding.
- Adds native Library insights for gear use, film roll status, and remaining chemistry.
- Adds native Library workspaces for galleries, scan sessions and setups, workflow records, following, and discovery.
- Completes workflow stages in the native Library, links process sessions, and opens dependent stages when their prerequisites are done.
- Edits equipment, catalog models, film reserves, and maintenance records in the native Library.
- Previews and applies gallery batch rules, links capture gear and workflows, and edits gallery order and membership.
- Opens an individual photo from its gallery to edit the caption, EXIF, capture gear, or workflow.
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
