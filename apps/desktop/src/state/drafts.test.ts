import { useDraftsStore } from "./drafts";

beforeEach(() => {
  useDraftsStore.setState(useDraftsStore.getInitialState());
});

describe("Drafts (ADR 0046, #289)", () => {
  it("keeps no entry for a message box emptied, or a switch turned off", () => {
    const drafts = useDraftsStore.getState();
    drafts.setText("session-1", "Fix the build");
    drafts.setUltrathink("session-1", true);

    drafts.setText("session-1", "");
    drafts.setUltrathink("session-1", false);

    expect(useDraftsStore.getState().texts).toEqual({});
    expect(useDraftsStore.getState().ultrathink).toEqual({});
  });

  it("forgets the drafts of sessions gone for good, and keeps the others", () => {
    const drafts = useDraftsStore.getState();
    drafts.setText("session-1", "Fix the build");
    drafts.setUltrathink("session-1", true);
    drafts.setText("session-2", "Write the tests");

    drafts.forget(["session-1"]);

    expect(useDraftsStore.getState().texts).toEqual({ "session-2": "Write the tests" });
    expect(useDraftsStore.getState().ultrathink).toEqual({});
  });

  it("gives a message back before what was written since", () => {
    const drafts = useDraftsStore.getState();
    drafts.giveBack("session-1", "Fix the build");
    expect(useDraftsStore.getState().texts["session-1"]).toBe("Fix the build");

    drafts.setText("session-2", "and the tests");
    drafts.giveBack("session-2", "Fix the build");
    expect(useDraftsStore.getState().texts["session-2"]).toBe("Fix the build\n\nand the tests");
  });
});
