# Contributing

Arden Code is a personal open-source project in pre-alpha. Issues and ideas are welcome. For anything
larger than a small fix, please open an issue first so we can agree on the approach.

## Read first

- [`docs/PLAN.md`](docs/PLAN.md): what is being built and why
- [`docs/adr/`](docs/adr/README.md): decision records. To change a decision, write a new record that supersedes the old one.
- [`GLOSSARY.md`](GLOSSARY.md): the project's language. Use its terms in code, commits and UI text.

## Set up

Follow [`docs/dev-setup.md`](docs/dev-setup.md). Then:

```powershell
pnpm install
pnpm dev
```

## Before you commit

```powershell
pnpm check
```

runs the checks that take a few minutes: formatting, linting, type-checking, unused code, hard-coded text, the
generated brand files and license list, and the tests, the bindings check among them. CI also builds the app and
runs the end-to-end, screenshot and performance tests, the spelling check and the dependency audit:
[docs/dev-setup.md](docs/dev-setup.md#checks-and-tools) says how to run each. Git hooks (installed by
`pnpm install`) check the formatting and lint of staged files, changing nothing (run `pnpm format` and
`pnpm format:rust` to fix what they find), and reject commit messages that aren't
[Conventional Commits](https://www.conventionalcommits.org), for example `feat: add the command palette`.

Also worth knowing:

- **Tests first.** Write a failing test, make it pass, repeat. Test behavior through public interfaces.
- **No hard-coded UI text.** Every string goes through i18next (`apps/desktop/src/i18n/locales/en-US.json`).
- **Generated files are committed and checked.** After changing a Rust command, run `pnpm bindings`.
- **Dependencies.** New packages must be at least two days old (pnpm enforces this). Packages that run install scripts need approval in `pnpm-workspace.yaml`.

## Pull requests

Keep them focused, describe what changed and why, and link the issue. CI must be green.

The description comes from a template with a `## Review` section. Run `/code-review` first, its Standards axis and
then its Spec axis, paste what each found, and tick both lines. The `Review section` check fails the pull request
until both are ticked. It reads only the description, which its author writes and can edit, so it records the
author's word that both reviews ran: an attestation, not proof, and not a second person's review. An independent
review would be a required approval in the branch protection of `main`, set to be dismissed when new commits arrive.

## License

By contributing you agree that your contribution is licensed under the [MIT license](LICENSE).
