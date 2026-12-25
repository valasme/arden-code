# Architecture decision records

Each record captures one decision: its context, the choice, and the consequences. Accepted records
are never edited. To change a decision, write a new record that supersedes the old one, then
update [the plan](../PLAN.md).

To add a record, copy [the template](0000-template.md) and give it the next number.

| # | Decision | Status |
|---|---|---|
| [0001](0001-record-architecture-decisions.md) | Record architecture decisions | Accepted |
| [0002](0002-product-identity.md) | Product identity: Arden Code | Accepted; the tagline superseded by [0105](0105-the-tagline-names-what-ships.md) |
| [0003](0003-license-privacy-and-vendor-posture.md) | MIT license, zero telemetry, hands off credentials | Accepted |
| [0004](0004-platform-windows-11-x64-tauri-2.md) | Windows 11 x64 on Tauri 2 | Superseded by [0057](0057-linux-x64-as-a-second-platform.md) |
| [0005](0005-repository-layout.md) | Light monorepo | Accepted |
| [0006](0006-frontend-stack.md) | Frontend stack | Accepted; Motion added by [0054](0054-what-moves-and-how.md); the Radix base superseded by [0108](0108-base-ui-under-the-components.md) |
| [0007](0007-typescript-7-oxlint-oxfmt.md) | TypeScript 7 with Oxlint and oxfmt | Accepted; the jsx-a11y rules superseded by [0056](0056-the-stock-theme-and-a-lighter-accessibility-bar.md) |
| [0008](0008-typed-ipc-and-error-codes.md) | Typed IPC and error codes | Accepted |
| [0009](0009-custom-title-bar-and-snap-layouts.md) | Custom title bar with our own Snap Layouts module | Accepted; the fallback superseded by [0107](0107-the-app-always-draws-its-title-bar.md) |
| [0010](0010-visual-design-system.md) | Visual design system | Accepted; motion superseded by [0110](0110-motion-where-it-says-something.md), tokens and radius by [0056](0056-the-stock-theme-and-a-lighter-accessibility-bar.md) |
| [0011](0011-brand-assets-from-code.md) | Brand assets generated from code | Accepted |
| [0012](0012-settings-service.md) | Settings service | Accepted; an invalid file superseded by [0086](0086-settings-json-is-kept-before-anything-replaces-it.md) |
| [0013](0013-logging-diagnostics-crash-handling.md) | Logging, diagnostics and crash handling | Accepted |
| [0014](0014-internationalization-and-input.md) | Internationalization and input | Accepted; the formats, native text and layout added to by [0103](0103-dates-and-numbers-apart-and-native-text-from-the-catalog.md) |
| [0015](0015-accessibility-bar.md) | Accessibility bar | Superseded by [0056](0056-the-stock-theme-and-a-lighter-accessibility-bar.md) |
| [0016](0016-chat-placeholder-and-demo-agent.md) | Chat placeholder and Demo agent | Accepted; storage superseded by [0035](0035-saving-sessions.md) |
| [0017](0017-agent-integration-direction.md) | Agent integration direction | Accepted; Claude's approval route superseded by [0038](0038-claude-through-its-own-protocol.md) |
| [0018](0018-distribution-updates-signing.md) | Distribution, updates and code signing | Accepted |
| [0019](0019-testing-and-quality-gates.md) | Testing and quality gates | Accepted; the warm start's gate superseded by [0055](0055-the-warm-start-gate-is-on-the-pages-share.md), axe by [0056](0056-the-stock-theme-and-a-lighter-accessibility-bar.md), the best of the rounds by [0082](0082-the-start-up-gates-take-the-median-round.md), coverage by [0083](0083-test-coverage-is-not-measured.md), size budgets by [0104](0104-the-page-ships-what-it-uses-and-its-entry-chunk-has-a-budget.md) |
| [0020](0020-security-and-supply-chain.md) | Security and supply chain | Accepted |
| [0021](0021-terminal-command.md) | The `arden-code` terminal command | Accepted |
| [0022](0022-high-contrast-and-component-adjustments.md) | High contrast and component adjustments | Accepted; motion superseded by [0110](0110-motion-where-it-says-something.md), component adjustments and high contrast by [0056](0056-the-stock-theme-and-a-lighter-accessibility-bar.md) |
| [0023](0023-zoom-and-the-root-size.md) | Zoom, and the size of one rem | Accepted; reduced motion superseded by [0110](0110-motion-where-it-says-something.md) |
| [0024](0024-areas-context-menus-and-browser-features.md) | Areas, context menus and the browser's own features | Accepted; resetting superseded by [0031](0031-restarts-and-reset.md), the Windows title bar as a live switch by [0107](0107-the-app-always-draws-its-title-bar.md), how a context menu is built by [0108](0108-base-ui-under-the-components.md) |
| [0025](0025-diagnostics.md) | Diagnostics: logs, bundles and crash recovery | Accepted; limits added by [0088](0088-crash-and-web-engine-recovery-say-what-happened.md) |
| [0026](0026-markdown-links-and-images.md) | Markdown, links and images in an agent's reply | Accepted; the highlighting package superseded by [0104](0104-the-page-ships-what-it-uses-and-its-entry-chunk-has-a-budget.md) |
| [0027](0027-long-sessions-and-announcements.md) | Long sessions, stopping a reply, and what screen readers hear | Accepted |
| [0028](0028-process-supervisor.md) | The process supervisor and agent detection | Accepted; logging an agent's protocol changed by [0038](0038-claude-through-its-own-protocol.md) |
| [0029](0029-notifications.md) | Notifications | Accepted |
| [0030](0030-updates.md) | Updates | Accepted |
| [0031](0031-restarts-and-reset.md) | Starting the app again, and resetting it | Accepted; which folders a reset removes, and its order, superseded by [0084](0084-the-app-owns-its-folders-before-a-reset-empties-them.md) |
| [0032](0032-the-redesign.md) | The redesign: a calm frame, and the session in the middle | Accepted; motion superseded by [0110](0110-motion-where-it-says-something.md), the components' shapes by [0056](0056-the-stock-theme-and-a-lighter-accessibility-bar.md), a settings page's width by [0109](0109-black-the-corner-radius-and-one-page-layout.md) |
| [0033](0033-layout-controls-in-the-title-bar.md) | Layout controls in the title bar | Accepted; the bar with the title bar of Windows superseded by [0107](0107-the-app-always-draws-its-title-bar.md) |
| [0034](0034-the-logo-and-the-window-menu.md) | The logo and the window menu, apart | Accepted; the bar with the title bar of Windows superseded by [0107](0107-the-app-always-draws-its-title-bar.md) |
| [0035](0035-saving-sessions.md) | Saving sessions | Accepted; an unreadable file superseded by [0085](0085-only-a-damaged-sessions-file-is-set-aside.md); the save when a request waits is in [0039](0039-working-with-claude.md) |
| [0036](0036-managing-sessions.md) | Managing sessions | Accepted; Undo of archiving superseded by [0094](0094-archiving-asks-before-it-stops-background-work.md); what a name's characters are and what Rename shows set by [0097](0097-a-session-name-records-who-chose-it-and-counts-code-points.md) |
| [0037](0037-the-window-buttons-keep-the-arrow.md) | The window buttons keep the arrow | Accepted |
| [0038](0038-claude-through-its-own-protocol.md) | Claude through its own protocol | Accepted |
| [0039](0039-working-with-claude.md) | Working with Claude | Accepted; who is told of a request waiting in a session not on screen superseded by [0095](0095-a-request-waiting-in-a-session-not-on-screen-is-told-in-the-window.md) |
| [0040](0040-finding-sessions-and-removing-projects.md) | Finding sessions in the command palette, and removing a project | Accepted |
| [0041](0041-choosing-how-a-session-starts.md) | Choosing how a session starts: agent, project, model and effort | Accepted |
| [0042](0042-slash-commands-and-exact-models.md) | Slash commands, exact models and Ultrathink | Accepted |
| [0043](0043-usage-limits.md) | Usage limits | Accepted |
| [0044](0044-permission-modes-the-context-window-and-the-agents-icon.md) | Permission modes, the context window and the agent's icon | Accepted |
| [0045](0045-the-message-box-on-one-row.md) | The message box on one row | Accepted |
| [0046](0046-the-message-box-keeps-its-draft.md) | The message box keeps its draft | Accepted |
| [0047](0047-holding-the-smallest-window-size.md) | Holding the smallest window size | Accepted |
| [0048](0048-the-restart-note-across-a-settings-row.md) | The restart note across a setting's row | Accepted |
| [0049](0049-a-reply-streams-at-a-steady-pace.md) | A reply streams at a steady pace | Accepted |
| [0050](0050-claude-names-its-sessions.md) | Claude names its sessions | Accepted; how the person's name is known set by [0097](0097-a-session-name-records-who-chose-it-and-counts-code-points.md) |
| [0051](0051-transcript-views.md) | Transcript views | Accepted |
| [0052](0052-several-slash-commands-and-file-mentions.md) | Several slash commands and file mentions in a message | Accepted |
| [0053](0053-plugins-through-the-agent-cli.md) | Plugins through the agent CLI | Accepted; its line "Arden Code writes none of them" is superseded by [0079](0079-claude-codes-configuration-on-a-page-of-its-own.md) |
| [0054](0054-what-moves-and-how.md) | What moves, and how | Superseded by [0110](0110-motion-where-it-says-something.md) |
| [0055](0055-the-warm-start-gate-is-on-the-pages-share.md) | The warm start's gate is on the page's share | Accepted; the best of the rounds superseded by [0082](0082-the-start-up-gates-take-the-median-round.md) |
| [0056](0056-the-stock-theme-and-a-lighter-accessibility-bar.md) | The stock theme and a lighter accessibility bar | Accepted, accessibility superseded by 0067, the radii by [0109](0109-black-the-corner-radius-and-one-page-layout.md) |
| [0057](0057-linux-x64-as-a-second-platform.md) | Linux x64 as a second platform | Accepted; the tagline superseded by [0105](0105-the-tagline-names-what-ships.md) |
| [0058](0058-what-replaces-the-job-object-on-linux.md) | What replaces the Job Object on Linux | Accepted |
| [0059](0059-where-files-live-on-linux.md) | Where files live on Linux | Accepted |
| [0060](0060-the-linux-window-frame.md) | The Linux window frame | Accepted; the fallback superseded by [0107](0107-the-app-always-draws-its-title-bar.md) |
| [0061](0061-the-desktop-settings-linux-reads.md) | The desktop settings Linux reads | Accepted; the regional format superseded by [0103](0103-dates-and-numbers-apart-and-native-text-from-the-catalog.md) |
| [0062](0062-linux-packages-and-updates.md) | Linux packages and updates | Accepted |
| [0063](0063-the-linux-end-to-end-test.md) | The Linux end-to-end test | Accepted |
| [0064](0064-vendor-logos-for-agent-identification.md) | Vendor logos for agent identification | Accepted |
| [0067](0067-accessibility-comes-back.md) | Accessibility comes back | Accepted |
| [0068](0068-the-app-icon-on-a-dark-tile.md) | The app icon on a dark tile | Accepted |
| [0069](0069-slash-commands-claude-code-keeps-to-its-terminal.md) | Slash commands Claude Code keeps to its terminal | Accepted |
| [0070](0070-changes-in-the-inspector.md) | Changes in the inspector | Accepted; the inspector without a session superseded by [0109](0109-black-the-corner-radius-and-one-page-layout.md) |
| [0071](0071-rewinding-a-claude-session.md) | Rewinding a Claude session | Accepted |
| [0072](0072-the-rest-of-claude-codes-terminal-only-commands.md) | The rest of Claude Code's terminal-only commands | Accepted |
| [0073](0073-each-file-change-keeps-its-lines.md) | Each file change keeps its lines | Accepted |
| [0074](0074-more-folders-or-another-folder-for-a-session.md) | More folders, or another folder, for a session | Accepted; its "Not here" line is superseded by [0078](0078-allow-and-add-the-folder.md) |
| [0075](0075-side-questions.md) | Side questions | Accepted |
| [0076](0076-copying-a-session.md) | Copying a session | Accepted; where the copy is cut, its name and the `/fork` notice superseded by [0096](0096-a-copy-is-cut-at-the-last-answer-and-kept-whole.md) |
| [0077](0077-background-work.md) | Background work | Accepted; its list of actions that ask first is superseded by [0080](0080-removing-an-added-folder-asks-first-too.md) |
| [0078](0078-allow-and-add-the-folder.md) | Allow and add the folder | Accepted |
| [0079](0079-claude-codes-configuration-on-a-page-of-its-own.md) | Claude Code's configuration on a page of its own | Accepted; a rule's tool name superseded by [0081](0081-a-permission-rules-tool-name-may-have-a-hyphen.md) |
| [0080](0080-removing-an-added-folder-asks-first-too.md) | Removing an added folder asks first too | Accepted |
| [0081](0081-a-permission-rules-tool-name-may-have-a-hyphen.md) | A permission rule's tool name may have a hyphen | Accepted |
| [0082](0082-the-start-up-gates-take-the-median-round.md) | The start-up gates take the median round | Accepted |
| [0083](0083-test-coverage-is-not-measured.md) | Test coverage is not measured | Accepted |
| [0084](0084-the-app-owns-its-folders-before-a-reset-empties-them.md) | The app owns its folders before a reset empties them | Accepted; when the lock is taken superseded by [0112](0112-a-start-gives-d-bus-a-limit-and-never-shares-the-folders.md) |
| [0085](0085-only-a-damaged-sessions-file-is-set-aside.md) | Only a damaged sessions file is set aside | Accepted |
| [0086](0086-settings-json-is-kept-before-anything-replaces-it.md) | `settings.json` is kept before anything replaces it | Accepted |
| [0087](0087-settings-changes-are-made-one-at-a-time.md) | Settings changes are made one at a time | Accepted |
| [0088](0088-crash-and-web-engine-recovery-say-what-happened.md) | Crash and web-engine recovery say what happened | Accepted |
| [0089](0089-a-program-and-everything-it-started-end-together.md) | A program and everything it started end together | Accepted |
| [0090](0090-a-program-runs-only-once-it-is-in-the-job.md) | A program runs only once it is in the job | Accepted |
| [0091](0091-a-reply-belongs-to-the-claude-code-that-runs-it.md) | A reply belongs to the Claude Code that runs it | Accepted |
| [0092](0092-the-terminal-command-says-why-it-did-not-open-a-folder.md) | The terminal command says why it did not open a folder | Accepted |
| [0093](0093-the-installer-takes-off-only-the-path-entry-it-added.md) | The installer takes off only the PATH entry it added | Accepted |
| [0094](0094-archiving-asks-before-it-stops-background-work.md) | Archiving asks before it stops background work | Accepted |
| [0095](0095-a-request-waiting-in-a-session-not-on-screen-is-told-in-the-window.md) | A request waiting in a session not on screen is told in the window | Accepted |
| [0096](0096-a-copy-is-cut-at-the-last-answer-and-kept-whole.md) | A copy is cut at the last answer, and kept whole | Accepted |
| [0097](0097-a-session-name-records-who-chose-it-and-counts-code-points.md) | A session's name records who chose it, and counts code points | Accepted |
| [0098](0098-changes-reads-one-diff-and-says-what-else-changed.md) | Changes reads one diff, and says what else changed | Accepted |
| [0099](0099-a-rewind-is-settled-before-it-is-reported.md) | A rewind is settled before it is reported | Accepted |
| [0100](0100-a-side-question-is-numbered-and-ends-with-its-session.md) | A side question is numbered, and ends with its session | Accepted |
| [0101](0101-saves-run-in-order-off-the-main-thread-and-a-long-session-comes-by-page.md) | Saves run in order off the main thread, and a long session comes by page | Accepted |
| [0102](0102-one-shortcut-grammar-and-a-shortcut-changes-in-one-go.md) | One shortcut grammar, and a shortcut changes in one go | Accepted |
| [0103](0103-dates-and-numbers-apart-and-native-text-from-the-catalog.md) | Dates and numbers apart, and native text from the catalog | Accepted |
| [0104](0104-the-page-ships-what-it-uses-and-its-entry-chunk-has-a-budget.md) | The page ships what it uses, and its entry chunk has a budget | Accepted |
| [0105](0105-the-tagline-names-what-ships.md) | The tagline names what ships | Accepted |
| [0106](0106-the-narrow-session-view.md) | The narrow session view | Accepted |
| [0107](0107-the-app-always-draws-its-title-bar.md) | The app always draws its title bar | Accepted |
| [0108](0108-base-ui-under-the-components.md) | Base UI under the components | Accepted |
| [0109](0109-black-the-corner-radius-and-one-page-layout.md) | Black, the corner radius, and one page layout | Accepted; a slider's round thumb superseded by [0114](0114-sliders-follow-the-corner-radius.md) |
| [0110](0110-motion-where-it-says-something.md) | Motion wherever it says something | Accepted; the mark of the choice that reduces motion excepted by [0115](0115-the-choice-that-reduces-motion-lets-its-own-mark-arrive.md) |
| [0111](0111-keeping-the-computer-awake-while-agents-work.md) | Keeping the computer awake while agents work | Accepted |
| [0112](0112-a-start-gives-d-bus-a-limit-and-never-shares-the-folders.md) | A start gives D-Bus a limit, and never shares the folders | Accepted |
| [0113](0113-the-window-is-named-after-a-desktop-entry.md) | The window is named after a desktop entry | Accepted |
| [0114](0114-sliders-follow-the-corner-radius.md) | Sliders follow the corner radius | Accepted |
| [0115](0115-the-choice-that-reduces-motion-lets-its-own-mark-arrive.md) | The choice that reduces motion lets its own mark arrive | Accepted |
| [0116](0116-ask-for-a-name-on-replay.md) | Ask for a name when Claude Code accepts the first message | Accepted |
| [0117](0117-request-thinking-summaries.md) | Request thinking summaries | Accepted |
| [0118](0118-smooth-scrolling-in-the-open-view.md) | Smooth scrolling in the open view | Accepted |
