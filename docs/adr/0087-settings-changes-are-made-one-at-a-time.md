# 0087. Settings changes are made one at a time

- Status: Accepted
- Date: 2026-12-10
- Adds to [0012](0012-settings-service.md) (issue #297).

## Context

ADR 0012 has one settings service that saves each change and reads `settings.json` again when it is edited by hand.
The two ran side by side, and the page guessed at the outcome:

- Reading the file again could start before a change from the app and finish after it, putting the older settings
  back and announcing them last.
- Listeners were called with their list locked, so a listener that listened for more hung the change, and one that
  failed stopped the change.
- The page showed a change at once and, when it failed, put back everything as it was before it, undoing changes
  saved meanwhile. An answer could also arrive after a newer announcement and undo it.
- Restart now did not wait for the change it was asked for to be saved, so the next start could lack it.
- A save wrote to the one fixed name `settings.json.tmp` and did not flush it to the disk before renaming it.
- An exported backup left out what a person had added to the file by hand.

## Decision

- **One change at a time in Rust.** A change from the app and a read of the file after a hand edit each hold the
  service's writer from reading the settings to announcing them, so neither works from what the other replaces, and
  announcements come in the order of the changes. A listener must not change the settings itself.
- **Listeners are called from a copy of the list**, each on its own: one may listen for more, and one that fails is
  logged and stops neither the others nor the change.
- **The page lays its changes over Rust's settings.** It keeps the settings Rust last announced and shows them with
  the changes not yet answered on top, in the order they were made. A failed change takes back only itself. An answer
  to a change is used only when Rust announced nothing while it was on its way; otherwise the announcements, which
  come in order, are newer.
- **Restart waits for the saves.** Restart now, from the prompt or from a setting's row, waits until every change
  made so far is answered, and does not restart when one of them failed. The prompt's Restart now is off while its
  change is being saved.
- **A save writes to a temporary file of its own**, flushes it to the disk and renames it into place. One Arden Code
  at a time writes a profile's files, since it holds the profile's lock ([0084](0084-the-app-owns-its-folders-before-a-reset-empties-them.md)).
- **An exported backup keeps what a person added**, and importing it brings that back, alongside what the settings
  file has now.

## Consequences

- A slow listener holds up the next settings change, not the reading of the settings.
- A failed change can no longer show the person a state that was never saved.
