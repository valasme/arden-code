import { create } from "zustand";

/**
 * A request to change a session's folders that the app-wide folder flow answers (ADR 0074): from
 * the message box, the session's menu or the command palette. `typed` is the path typed after the
 * command, or empty for the folder dialog. `settle` says whether the change was made.
 */
export interface FolderRequest {
  sessionId: string;
  /** Add the folder, or move the session to it. */
  kind: "add" | "move";
  typed: string;
  settle: (made: boolean) => void;
}

interface FolderRequestsState {
  /** The request being answered, if one is. */
  request: FolderRequest | undefined;
  /** Asks for a change, and answers once it is made or given up. One asked meanwhile waits. */
  ask: (request: Omit<FolderRequest, "settle">) => Promise<boolean>;
  /** Clears a request once answered, unless another has taken its place. */
  done: (request: FolderRequest) => void;
}

export const useFolderRequestsStore = create<FolderRequestsState>()((set, get) => ({
  request: undefined,
  ask: (request) =>
    new Promise<boolean>((settle) => {
      // A second request while one is being answered is given up rather than lost in silence.
      if (get().request !== undefined) {
        settle(false);
        return;
      }
      set({ request: { ...request, settle } });
    }),
  done: (request) => {
    if (get().request === request) set({ request: undefined });
  },
}));
