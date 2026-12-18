# 0102. One shortcut grammar, and a shortcut changes in one go

- Status: Accepted
- Date: 2026-12-18
- Adds to [0012](0012-settings-service.md), [0014](0014-internationalization-and-input.md) and
  [0087](0087-settings-changes-are-made-one-at-a-time.md) (issue #307).

## Context

The UI and Rust each had their own idea of a shortcut. Rust took `Ctrl+shift` as a shortcut whose key was "shift",
which made the UI fail when it drew the commands, and it dropped a hand-edited typo silently, leaving the command with
no shortcut at all. Rust did not know the default shortcuts, so it could not tell when a change gave two commands the
same one.

Settings → Keyboard changed shortcuts in pieces. "Use it here instead" took the shortcut from the other command and
then gave it to this one, two saves; when the second failed, neither had it. A reset could bring back a default that
another command had been given since. Recording listened to every key in the window, kept listening once the focus
had left it, and could start a second save while the first was on its way.

When a person bound a key to a command, the key could still do something else: Ctrl, Shift and = types the plus that
also zooms in, and in the Windows release build the keys the browser uses for itself (Ctrl+P, Ctrl+F, F5, and Ctrl+O,
which opens a folder) were kept from the page, so a command bound to one of them never ran.

## Decision

- **One grammar.** A shortcut is any of Ctrl, Alt and Shift, once each, in any case or order, then a key: one
  character, or a key's name such as `ArrowLeft` or `F11`. It is written one way: Ctrl, Alt, Shift, then a letter in
  upper case or a name in its own case. Rust (`arden-settings/src/shortcuts.rs`) and the UI
  (`features/commands/shortcuts.ts`) each read it, and both are tested against one file,
  `crates/arden-settings/shortcut-grammar.json`, which also holds the shortcuts that cannot be used and when two
  shortcuts are the same.
- **Rust has the default shortcuts.** `DEFAULT_SHORTCUTS` lists every command and its defaults. It is written into
  `defaults.gen.ts`, and a test holds the UI's registry and the plan's table to it.
- **A change is one transaction.** Assigning a shortcut, removing one and resetting a command are each one settings
  change (ADR 0087): saved once, announced once, or refused with nothing changed (`ARD-SET-008`). Rust checks the
  shortcut against every command's shortcuts as they are now. Taking a shortcut from another command, or a default
  back from one, happens in the same change, and only when the person asked for it.
- **The cannot-use rules are Rust's too.** Ctrl with Alt, what Windows or a Linux desktop keeps (one list for both,
  since settings can move between them), Ctrl with a key that edits text, and a typed key with no Ctrl or Alt
  are refused, except a command's own default, such as Esc for stopping a reply.
- **A hand edit is tidied, not lost.** Each shortcut is written one way; one that is not a shortcut or cannot be used
  is dropped and said in the log. A list left empty by that is taken out, so the command keeps its defaults; a list
  written empty means no shortcut, as before. The UI leaves out what it cannot read too, and logs it.
- **The exact keys win.** A command bound to exactly the keys pressed runs before one the keys only stand for, such as
  zoom in for the plus. A key that a control already handled is left to it.
- **The browser's keys reach the page.** In the Windows release build the web engine is told not to act on its own
  shortcuts (`IsBrowserAcceleratorKeyEnabled`), but the page still gets them, so any of them can be bound. The
  release tests press real keys through Windows and check that the page got them before checking that nothing
  opened, and they run in CI. They attach to the web engine's debugging endpoint, which a release build opens only
  when it is built with the `debug-endpoint` feature (`pnpm build:release-tests`): the engine's own variable for it
  is ignored on CI's runners. CI builds that one after the performance gates have measured the build that ships.
- **Recording belongs to its button.** Keys are recorded only while the button being recorded has the focus. Tab and
  Esc leave it, as does a Cancel button, and so does moving the focus anywhere else. A key held down counts once.
  While a change is saved, nothing else can start; on a failure the recording goes on, and on success the focus goes
  to the new shortcut, or to the nearest control still there.

## Consequences

- A rule about shortcuts changes in two languages, with the shared file and both test suites keeping them in step.
- Adding a command means adding it to `DEFAULT_SHORTCUTS` and to the registry, which a test checks.
- A `settings.json` edited by hand may be rewritten in the one way of writing shortcuts the next time it is saved.
