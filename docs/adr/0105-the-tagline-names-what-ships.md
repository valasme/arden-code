# 0105. The tagline names what ships

- Status: Accepted
- Date: 2026-12-19
- Supersedes the tagline of [0002](0002-product-identity.md) and of
  [0057](0057-linux-x64-as-a-second-platform.md), not their other decisions (issue #344).

## Context

ADR 0002 made the tagline "A Windows cockpit for Claude Code and Codex," and ADR 0057 changed it to "A desktop
cockpit for Claude Code and Codex" when Linux became a second platform. Both name Codex, which the app detects but
cannot run a session with: the Codex driver was reverted (#203) and has not returned. The social preview still
said "A Windows cockpit", because nothing regenerated it after ADR 0057. A tagline is read as a statement of what the
app does today, on the repository's page, in the packages and on the social preview, and these said more than the
app does.

## Decision

- **The tagline names the agents a person can run a session with and the platforms the app ships for:** "A desktop
  cockpit for Claude Code, on Windows and Linux." It changes in the same pull request as the driver that makes it
  untrue, Codex's included.
- **The tagline is the README's subtitle, the root package's description and the social preview's text.** The
  packages' own descriptions (Tauri's `shortDescription`, the Cargo packages) say the same about the agents.
- **Where the project is going is said apart from it,** in the README's roadmap paragraph and in the plan.

## Consequences

- The social preview and the Affinity script are generated again from the new tagline, and `pnpm brand:check` keeps
  them in step with `brand/src/assets.ts`.
- When the Codex driver returns, its pull request changes the tagline, the descriptions and the README's table of
  agents, and regenerates the social preview.
