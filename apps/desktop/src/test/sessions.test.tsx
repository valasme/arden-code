import { Channel, invoke } from "@tauri-apps/api/core";
import { z } from "zod";

import { commands, type Session, TURN_PAGE, type TurnEvent } from "@/ipc/bindings";

import {
  archivedAt,
  folderProject,
  sessionNamed,
  startSessionsRust,
  takeUnexpectedCommands,
} from "./sessions";

/** The error code a command failed with, as Rust's errors reach the page. */
async function failsWith(call: Promise<unknown>): Promise<string> {
  try {
    await call;
  } catch (error) {
    return z.object({ code: z.string() }).parse(JSON.parse(String(error))).code;
  }
  throw new Error("the command did not fail");
}

afterEach(() => {
  Reflect.deleteProperty(globalThis, "isTauri");
});

// The stand-in for Rust's sessions answers as `crates/arden-agents/src/store.rs` does; each case
// here is one where it once answered otherwise.
describe("The stand-in for Rust's sessions", () => {
  it("starts a linked session with the agent, model, effort, mode and added folders of the original", async () => {
    const original: Session = {
      ...sessionNamed("s1", "Original", "p1", "claude"),
      model: "opus",
      effort: "high",
      permissionMode: "plan",
      addedFolders: [String.raw`C:\Work\shared`],
    };
    startSessionsRust({ folders: [folderProject("p1", "app")], sessions: [original] });

    const linked = await commands.createLinkedSession("s1");

    expect(await commands.getSession(linked.id, TURN_PAGE)).toMatchObject({
      projectId: "p1",
      agent: "claude",
      model: "opus",
      effort: "high",
      permissionMode: "plan",
      addedFolders: [String.raw`C:\Work\shared`],
      linkedFrom: "s1",
    });
  });

  it("starts a linked session of one in Bypass permissions in Manual, as Rust does not pass Bypass on", async () => {
    startSessionsRust({
      allowBypassPermissions: true,
      sessions: [
        {
          ...sessionNamed("s1", "Original", undefined, "claude"),
          permissionMode: "bypassPermissions",
        },
      ],
    });

    const linked = await commands.createLinkedSession("s1");

    expect((await commands.getSession(linked.id, TURN_PAGE)).permissionMode).toBe("manual");
  });

  it("refuses to pin an archived session", async () => {
    startSessionsRust({ sessions: [{ ...sessionNamed("s1", "Old"), archivedAt }] });

    expect(await failsWith(commands.setSessionPinned("s1", true))).toBe("ARD-AGT-005");
    expect((await commands.listSessions()).pinned).toEqual([]);
  });

  it("unlinks the sessions linked from those of a removed project", async () => {
    startSessionsRust({
      folders: [folderProject("p1", "app")],
      sessions: [
        sessionNamed("s1", "In the project", "p1"),
        { ...sessionNamed("s2", "Linked from it"), linkedFrom: "s1" },
      ],
    });

    await commands.removeProject("p1");

    expect((await commands.getSession("s2", TURN_PAGE)).linkedFrom).toBeNull();
  });

  it("streams each reply into its own session's channel", async () => {
    const rust = startSessionsRust({
      sessions: [sessionNamed("s1", "One"), sessionNamed("s2", "Two")],
    });
    const heard: [string, TurnEvent][] = [];
    for (const id of ["s1", "s2"]) {
      const channel = new Channel<TurnEvent>((event) => heard.push([id, event]));
      // oxlint-disable-next-line no-await-in-loop -- one message after the other, as a person sends them
      await commands.sendMessage(id, "Hello", null, channel);
    }

    expect(() => rust.emit({ type: "finished", turnId: "turn-1" })).toThrow(
      /messages were sent in 2 sessions: say which session/,
    );
    rust.emit({ type: "finished", turnId: "turn-1" }, "s1");

    expect(heard).toEqual([["s1", { type: "finished", turnId: "turn-1" }]]);
  });

  it("fails a command it does not know, and says which", async () => {
    startSessionsRust();

    await expect(invoke("no_such_command")).rejects.toThrow(/no_such_command/);
    expect(takeUnexpectedCommands()).toEqual(["no_such_command"]);
  });
});
