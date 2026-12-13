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
  /** The request being answered, if one is: the first of those asked. */
  request: FolderRequest | undefined;
  /** The requests asked while another is answered, in the order they were asked. */
  waiting: FolderRequest[];
  /**
   * Asks for a change, and answers once it is made or given up. One asked meanwhile waits for those
   * before it (#314).
   */
  ask: (request: Omit<FolderRequest, "settle">) => Promise<boolean>;
  /** Clears a request once answered, and answers the next one waiting, if any. */
  done: (request: FolderRequest) => void;
}

export const useFolderRequestsStore = create<FolderRequestsState>()((set, get) => ({
  request: undefined,
  waiting: [],
  ask: (request) =>
    new Promise<boolean>((settle) => {
      const asked = { ...request, settle };
      if (get().request === undefined) set({ request: asked });
      else set({ waiting: [...get().waiting, asked] });
    }),
  done: (request) => {
    if (get().request !== request) return;
    const [next, ...rest] = get().waiting;
    set({ request: next, waiting: rest });
  },
}));
