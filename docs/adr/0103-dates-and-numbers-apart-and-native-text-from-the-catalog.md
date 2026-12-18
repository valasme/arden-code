# 0103. Dates and numbers apart, and native text from the catalog

- Status: Accepted
- Date: 2026-12-18
- Supersedes the regional format of [0061](0061-the-desktop-settings-linux-reads.md), and adds to the formats and the
  layout of [0014](0014-internationalization-and-input.md) (issue #343).

## Context

ADR 0061 read one locale on Linux, the first of `LC_ALL`, `LC_TIME`, `LC_NUMERIC` and `LANG`, so a person who set
numbers apart from dates got both in one of them. Rust's check of a locale's name lets through tags that `Intl`
refuses. The setting that follows the system's regional format was saved as `windows`, on Linux too, and comments in
code shared by both platforms named Windows.

ADR 0014 said the app was ready for a second language, but Rust wrote the text of desktop notifications and of its
native dialogs in English in the code, where no translation could reach it. It also said the layout used start and end
only, while the shared controls placed their close buttons, shortcuts and check marks on the left or the right.

## Decision

- **Dates and numbers each follow their own category.** On Linux, dates, times, relative times and durations follow
  `LC_ALL`, then `LC_TIME`, then `LANG`; numbers and token counts follow `LC_ALL`, then `LC_NUMERIC`, then `LANG`.
  Windows has one regional format, which both follow. The system preferences carry both (`locale` and
  `numberLocale`); the stand-in file of debug builds may leave the number format out, and then it is the regional
  format.
- **A tag is checked where it is used.** Rust's `normalize_locale` is a first filter, not a full parser of BCP 47. The
  UI writes nothing in a tag before `Intl.getCanonicalLocales` accepts it, and uses English (US) when it does not.
- **The setting says "system".** General → Regional format is saved as `system`, not `windows`. `settings.json`
  moves to version 2, whose migration renames it, and `windows` is still read wherever a regional format is. Code and
  comments shared by both platforms say "the system"; they name Windows or Linux only for what one of them does.
- **Native text comes from the translation catalog.** What Rust shows outside the page (desktop notifications, the
  names of file types in file dialogs, and the dialog shown when the web engine keeps failing) is read from the
  page's catalog, under `native`, which is built into the app (`src-tauri/src/catalog.rs`). The extractor keeps
  those keys. The exceptions are the product's name, which is never translated, and what the system writes itself,
  such as the buttons of its file dialogs.
- **The shared controls use logical sides.** In `components/ui`, padding, margins, insets and text alignment are
  start and end. Left and right stay only for centering and for animations named after the side a control opens
  from. One right-to-left test (`components/ui/rightToLeft.test.tsx`) checks the close button of a dialog, and the
  shortcut and check mark of a menu item.
- **Sizes say what scales.** Sizes in rem follow the zoom and the text size; sizes in pixels do not. A virtual list
  measures its rows in pixels, so it multiplies its row height by the interface scale (`useInterfaceScale`).

## Consequences

- A `settings.json` saved by this version is refused, not damaged, by an older Arden Code, which reads version 1 at
  most.
- Adding a language means adding its JSON file and a picker, and letting Rust choose the catalog of the interface
  language, which today is always English (US).
- A new control in `components/ui` uses start and end, and a new virtual list scales its rows.
