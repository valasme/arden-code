# Screenshot tests of the design system page

`design-system.spec.ts` takes screenshots of `/dev/design-system`. Run it with `pnpm test:visual`.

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
