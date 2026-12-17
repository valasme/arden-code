# Screenshot tests of the design system page

`design-system.spec.ts` takes screenshots of `/dev/design-system` and checks how the page behaves: themes, focus,
high contrast, and that nothing runs off a side at the larger zooms. Run it with `pnpm test:visual`.

The screenshots' baselines are Windows' own: fonts and antialiasing differ by platform. The screenshot tests carry the
`@screenshot` tag, and `playwright.visual.config.ts` leaves them out on any other platform, so on Linux
`pnpm test:visual` runs the interaction tests alone. CI runs both on Windows and the interaction tests on Linux.

To get new baselines without a Windows machine, push the change: the Windows check fails on the shots it changes and
keeps what it saw in its `test-results` artifact, where each failed shot has an `-actual.png`. Look at each one before
committing it as the baseline.

## After an intended visual change

- **Rewrite the baselines of the tests the change touches**, and look at the new images before committing them:

  ```powershell
  pnpm --filter @arden/desktop exec playwright test -c playwright.visual.config.ts --update-snapshots=all -g "part of the test's name"
  ```

  `pnpm test:visual:update` rewrites only the shots that fail, and a shot passes within 1% of its pixels
  (`maxDiffPixelRatio`). A whole-page shot passed while it lacked a new sample and a radio button's fix, so the
  baseline kept the old look.

- **Add a new sample below the existing ones.** A sample added above another moves it, perhaps to a fractional
  position, and changes its size by a pixel: the locator shots of the samples below then fail for no real reason.
