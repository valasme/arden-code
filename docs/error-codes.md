# Error codes

Every error a user can see has a code of the form `ARD-<AREA>-<NNN>`. The same code appears on the
error screen and in the logs, so it can be traced from a screenshot. The codes are defined in
`crates/arden-core/src/error.rs`, and a test checks that this page lists exactly the codes the code defines.

Areas: `APP` (the app itself), `SET` (settings), `IPC` (calls between the UI and Rust), `LOG` (logging and
diagnostics), `PROC` (child processes), `AGT` (agents), `UPD` (updates), `WIN` (Windows integration), `FS`
(files and folders).

To add a code: add it to the enum, give it an entry under `errors` in `en-US.json` (what happened, why, and what to
do), and add a row here. Never reuse or renumber a code.

| Code | What happened | Where it comes from |
|---|---|---|
| `ARD-APP-001` | Something unexpected went wrong inside the app | Any command that fails in a way nobody planned for |
| `ARD-APP-002` | The interface hit an error it could not handle | An uncaught error or rejected promise in the UI |
| `ARD-APP-003` | Arden Code could not get ready to reset itself, or a folder it uses is not its own | Settings → Advanced → Reset Arden Code |
| `ARD-APP-004` | A link was not opened: it is not allowed, or Windows could not open it | Choosing a link in an agent's reply |
| `ARD-APP-005` | A notification could not be shown | Settings → Notifications → Send a test notification |
| `ARD-APP-006` | A reset could not finish, so the settings were kept and the next start tries again | Starting the app after Settings → Advanced → Reset Arden Code |
| `ARD-APP-007` | A reset could not finish after the settings were removed, and the next start tries again | Starting the app after Settings → Advanced → Reset Arden Code |
| `ARD-SET-001` | The settings could not be saved | Changing any setting |
| `ARD-SET-002` | The settings file was not valid, so defaults are in use | Starting the app, or editing `settings.json` by hand |
| `ARD-SET-003` | A settings file could not be imported | Settings → Advanced → Import settings |
| `ARD-SET-004` | The settings could not be exported | Settings → Advanced → Export settings |
| `ARD-SET-005` | `settings.json` could not be opened | Settings → Advanced → Open settings.json |
| `ARD-SET-006` | `settings.json` could not be read or kept aside, so it is left as it is and changes are not saved | Starting the app; changing any setting |
| `ARD-SET-007` | `settings.json` was made by a newer Arden Code, so it is left as it is and changes are not saved | Starting the app; changing any setting |
| `ARD-SET-008` | A shortcut was not changed: another command has it, it cannot be used, or the shortcuts changed meanwhile | Settings → Keyboard |
| `ARD-LOG-001` | The logs folder could not be opened | Settings → Advanced → Open logs; the error screen's "Open logs" |
| `ARD-LOG-002` | The diagnostics bundle could not be written | Settings → Advanced → Export diagnostics; after a crash |
| `ARD-LOG-003` | That the person saw a crash could not be remembered, so it is offered again at the next start | Answering the question after a crash |
| `ARD-AGT-001` | A session or project does not exist any more | Sending a message, or opening a session |
| `ARD-AGT-002` | A message was sent while the agent was still answering the last one | Sending a message |
| `ARD-AGT-003` | The sessions could not be saved, so they last only until Arden Code closes | Starting the app; anything that changes a session |
| `ARD-AGT-004` | The sessions file was damaged, so it was set aside with the files beside it and Arden Code started without them | Starting the app; opening a session |
| `ARD-AGT-005` | The session is archived, so it takes no message, name, pin or rewind until it is unarchived | Sending a message, renaming, pinning or rewinding an archived session |
| `ARD-AGT-006` | A name given to a session is empty or too long | Renaming a session |
| `ARD-AGT-007` | Claude Code is not installed, so Claude cannot start | Sending a message to Claude |
| `ARD-AGT-008` | Claude Code is older than Arden Code needs | Sending a message to Claude |
| `ARD-AGT-009` | Claude Code is not signed in | Sending a message to Claude |
| `ARD-AGT-010` | Claude Code could not start, or stopped in the middle of a reply | Sending a message to Claude |
| `ARD-AGT-011` | Claude Code answered in a way Arden Code does not understand | Sending a message to Claude |
| `ARD-AGT-012` | Claude Code was installed with npm in a way Arden Code cannot start safely | Sending a message to Claude |
| `ARD-AGT-013` | Claude could not answer, for a reason Claude Code gave | A reply from Claude |
| `ARD-AGT-014` | A session's agent or project was to change after its first message | The agent or project menu of a session |
| `ARD-AGT-015` | An approval request was answered when it no longer waited | Answering an approval request |
| `ARD-AGT-016` | Claude was asked to work in a project whose folder is not trusted | Sending a message to Claude |
| `ARD-AGT-017` | The Playground was to be removed; it always stays | Removing a project |
| `ARD-AGT-018` | The agent refused the permission mode chosen, and kept the one it was in | Choosing a permission mode |
| `ARD-AGT-019` | Bypass permissions was chosen while Settings does not allow it | Choosing a permission mode |
| `ARD-AGT-020` | Plugins need a newer Claude Code than the one installed | The Plugins page |
| `ARD-AGT-021` | A plugin command failed, for a reason Claude Code gave | The Plugins page |
| `ARD-AGT-022` | A plugin command answered in a way Arden Code does not understand | The Plugins page |
| `ARD-AGT-023` | A plugin command took too long, and was ended | The Plugins page |
| `ARD-AGT-024` | Arden Code did not run a plugin command: what it names is not one it passes on | The Plugins page |
| `ARD-AGT-025` | Git could not read the changes in a project | Changes, in the inspector |
| `ARD-AGT-026` | A session was to be rewound while its agent was answering or waited for an answer | Rewinding a Claude session |
| `ARD-AGT-027` | A session could not be rewound to a message in the way chosen | Rewinding a Claude session |
| `ARD-AGT-028` | Claude Code did not rewind the files, so nothing was rewound | Rewinding a Claude session with its files |
| `ARD-AGT-045` | A turn that could not be read was not saved to the file chosen | Saving a turn that could not be read |
| `ARD-AGT-029` | Claude Code rewound the files, but the turns could not be saved as cut back | Rewinding a Claude session with its turns and files |
| `ARD-AGT-030` | A session that is not a Claude session was to get an added folder or move | `/add-dir`, `/cd`, Add folder…, Move to folder… |
| `ARD-AGT-031` | A typed folder was not found, or is a file | `/add-dir`, `/cd` |
| `ARD-AGT-032` | A typed folder is a network folder, which Claude Code does not take | `/add-dir`, `/cd` |
| `ARD-AGT-033` | A side question was asked in a session Claude has not answered, or of another agent | `/btw` |
| `ARD-AGT-034` | A session was to be copied before Claude answered a message in it | `/branch`, `/fork`, Copy to linked session |
| `ARD-AGT-035` | A memory file or the auto memory folder could not be created or opened | The Claude Code page's Memory tab: Open, Open auto memory folder |
| `ARD-AGT-036` | A settings file of Claude Code does not parse, so Claude Code skips it, and Arden Code does not write it | The Claude Code page's Hooks, Permissions and Skills tabs, which list the file as broken; Add rule, Remove, and On, Name only and Off |
| `ARD-AGT-037` | A settings file of Claude Code could not be opened | The Claude Code page's Hooks and Permissions tabs: Open file |
| `ARD-AGT-038` | A settings file of Claude Code could not be written, or is a managed one, which Arden Code never writes | The Claude Code page's Permissions tab: Add rule, Remove; its Skills tab: On, Name only and Off |
| `ARD-AGT-039` | The sessions file was made by a newer Arden Code, so it was left as it is and sessions are kept in memory | Starting the app |
| `ARD-AGT-040` | A saved turn could not be read, so a note stands in its place and the rest of the session is kept | Opening a session |
| `ARD-AGT-041` | An answer to an approval request, questions or a plan did not reach the agent, so the request still waits | Answering an approval request, questions or a plan |
| `ARD-AGT-042` | A session's folders did not change, because a reply runs or waits for an answer | Adding, moving to or removing a folder (`/add-dir`, `/cd`) |
| `ARD-AGT-043` | The agent did not take a Stop of a piece of background work: it could not be asked, refused, or did not answer in time, so the work may still run | Stopping a piece of background work |
| `ARD-AGT-044` | Claude Code did not answer a rewind of the files in time and was ended, so some of the files may be back | Rewinding a Claude session with its files |
| `ARD-PROC-001` | Programs cannot be started and supervised on this computer | Settings → Agents; starting an agent |
| `ARD-UPD-001` | The update could not be installed | Choosing "Update ready: restart" |
| `ARD-WIN-001` | Windows' window menu could not be opened | The title bar's Window menu button and Alt+Space |
| `ARD-WIN-002` | The web engine that draws the window stopped and was started again | The web engine's process crashed or stopped answering |

## How an error travels

1. A command fails in Rust with an `AppError`: a code, a translation key, optional details, and the files or
   folders its action names, as they are on this computer (`paths`). An action that names them says `{{paths}}`.
2. The UI receives it as a rejected promise. Through Tauri's isolation pattern it arrives as JSON text, and
   `toAppError` in `src/lib/errors.ts` turns that back into an object. Anything that is not an `AppError` becomes
   `ARD-APP-002`.
3. A failing page shows the error screen with the code, what happened, why and what to do, plus **Copy details**,
   **Reload** and **Open logs**. Errors nobody handled show as a notice instead.
4. Both write the code to the log, so it can be found from a screenshot.
5. **Copy details** asks Rust to remove private information before the text reaches the clipboard.
