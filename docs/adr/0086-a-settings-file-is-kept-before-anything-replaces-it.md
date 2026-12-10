# 0086. A settings file is kept before anything replaces it

- Status: Accepted
- Date: 2026-12-10
- Supersedes the invalid-file part of [0012](0012-settings-service.md) (issue #285).

## Context

ADR 0012 loads the defaults when `settings.json` cannot be used, keeps the bad file as `settings.invalid-<date>.json`,
and saves the defaults in its place. Four cases lost or hid settings:

- When the file could be neither moved nor copied aside, the defaults were saved over it anyway.
- A file from a newer Arden Code was treated as broken: moved aside, with the defaults in its place.
- An editor that deletes the file while it saves made the app write the defaults at once.
- A number outside its limits, such as a zoom of `99999` or `300.6`, made the whole file unreadable.

Imports also took any JSON object, so a file of something else put every setting back to its default, and failures to
write the first file or an upgrade went unsaid.

## Decision

- **The file is kept before anything replaces it.** A file that cannot be used is moved, or else copied, to
  `settings.invalid-<date>.json` first (`ARD-SET-002`). When neither works, or the file cannot be read, it is left as
  it is: the defaults are used and nothing is saved over it (`ARD-SET-006`).
- **A file from a newer Arden Code is left as it is**, the defaults are used and nothing is saved (`ARD-SET-007`).
- While a file is left as it is, a change to a setting is refused with `ARD-SET-006`. Fixing the file by hand, which
  the app picks up at once, lifts it.
- **A file that goes missing while the app runs** is not a first launch: the settings stay as they are, nothing is
  written in its place, and the next change writes them back. Only a first launch writes the defaults.
- **A number setting is brought inside its limits before it is read**: rounded to the nearest whole number, and set
  to the nearest limit however far outside it is. A value that is not a number still makes the file invalid.
- **An import must hold at least one setting**: a group such as `appearance`, or `theme` from before settings were
  grouped. Putting every setting back to its default is Reset settings' job.
- **A failure to write the first file or an upgrade is said** with `ARD-SET-001`, naming the file, and the app starts.

## Consequences

- A person who runs an older version after a newer one keeps the newer settings, and cannot change settings in the
  older one until they update or fix the file.
