# 0111. Keeping the computer awake while agents work

- Status: Accepted
- Date: 2026-12-22
- Decides [#423](https://github.com/valasme/arden-code/issues/423). Narrows a consequence of
  [0061](0061-the-desktop-settings-linux-reads.md): the app now talks to D-Bus itself, for this and to find the
  running copy ([0112](0112-a-start-gives-d-bus-a-limit-and-never-shares-the-folders.md)).

## Context

A long reply ends early when the computer goes to sleep because nobody touched the mouse. Both platforms let an app ask
for the computer, or its screen, to stay awake, as video players do. The questions are when an app like this one may
ask, and whom it asks on Linux, where each desktop's own power manager decides about sleep.

## Decision

- **A setting, off by default:** Keep awake while agents work, in Settings → Agents, with Off, Computer and Computer
  and screen. It is the same on battery. Nothing outside Settings shows it.
- **What counts as working** is the session store's answer, `SessionStore::working`:
  - A reply that runs and does not wait for the person. One open request is enough for it to wait, whatever else stands
    as running in it: Claude asks for several tool calls at once and starts the next only once the first is allowed, so
    counting those would keep a computer awake all night over a question.
  - A subagent, a workflow or an MCP call in the background. A command does not count: Claude Code reports a build and
    a dev server the same way, and a dev server may never end. Nor does work of a kind Arden Code does not know.
- **It lets go half a minute after the last agent stopped working.** When background work ends, Claude Code starts a
  turn by itself a moment later, and Windows may sleep as soon as the last request is gone. Turning the setting off lets
  go at once, and so does closing the app. A change between Computer and Computer and screen takes the new hold before
  it drops the old.
- **Never in the way of the person.** Only sleep that comes by itself is held off. Sleep, the lid and the power button
  work as always.
- **Windows:** a power request (`PowerCreateRequest`), which names its reason in `powercfg /requests`:
  `PowerRequestSystemRequired`, and with the screen `PowerRequestDisplayRequired`. Windows ends it itself when the
  person puts the computer to sleep, and on battery with Modern Standby 5 minutes after the computer would have slept
  ([PowerSetRequest](https://learn.microsoft.com/en-us/windows/win32/api/winbase/nf-winbase-powersetrequest)). The
  setting's description says that the computer may still go to sleep on battery.
- **Linux:** the desktop's own service on D-Bus, the first that takes the request:

  | Service                                               | Desktops              | Computer | Screen |
  | ----------------------------------------------------- | --------------------- | -------- | ------ |
  | `org.gnome.SessionManager`                            | GNOME, Cinnamon, MATE | flag 4   | flag 8 |
  | `org.freedesktop.PowerManagement`                     | KDE, Xfce, LXQt       | yes      | no     |
  | `org.freedesktop.ScreenSaver`                         | KDE and most others   | no       | yes    |
  | logind's `idle` lock, where one of those two is missing | Hyprland with hypridle | yes      | yes    |

  The connection is GLib's, which GTK has open already, and a thread of its own asks over it: a service that does not
  answer never holds the app. A service that is not running is not started for this. Each request ends
  with the connection that made it, so nothing outlives the app, however it ends.
- **A system that takes no request** is written to the log, once for each stretch of work. It does not disturb a reply.
- **Tests can see what is held.** In a debug build, `ARDEN_CODE_KEEP_AWAKE_FILE` makes the app write what it holds and
  lets go to a file instead of asking the system.

Turned down:

- **logind's `sleep` lock:** it stops the person's own Sleep too.
- **logind's `idle` lock alone:** GNOME's
  [power manager](https://gitlab.gnome.org/GNOME/gnome-settings-daemon/-/blob/master/plugins/power/gsd-power-manager.c)
  asks its session manager and not logind, and KDE's
  [PowerDevil](https://invent.kde.org/plasma/powerdevil/-/blob/master/daemon/powerdevilpolicyagent.cpp) keeps only the
  screen on for it.
- **The desktop portal's `Inhibit`:** KDE shows it with no app name for an app outside a sandbox, and
  [Hyprland's portal](https://github.com/hyprwm/xdg-desktop-portal-hyprland/blob/master/hyprland.portal) does not serve
  it.
- **`SetThreadExecutionState`:** it belongs to a thread and gives no reason, so the person cannot see what keeps the
  computer awake.
- **`zbus`, which finds the running copy (ADR 0112):** it would open a connection of its own beside GTK's, for the same
  calls.

## Consequences

- On a desktop reached only through logind, Computer keeps the screen on as well: logind has no finer request.
- A start that goes without the session bus, as it did not answer (ADR 0112), has only logind left to ask, which not
  every desktop follows.
- KDE counts a request 5 seconds after it was made, so its battery popup shows it only then.
- An agent waiting for an answer lets the computer sleep. Its reply goes on when the person comes back and answers.
- Checked on a real desktop only on KDE Plasma 6.8 on Wayland, by asking it what it lists while the app ran. The tests
  play the other desktops' services on a bus of their own, and a test on the CI runner reads Windows' own list.
