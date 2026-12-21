import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useLayoutEffect } from "react";

import type { Project } from "@/ipc/bindings";
import { expectFadesOutWithItsWords } from "@/test/animations";
import { folderProject, startSessionsRust } from "@/test/sessions";
import { settled } from "@/test/settled";

import { useTrustGate } from "./useTrustGate";

import "@/styles/global.css";

const work = folderProject("work", "arden-code");
const docs = folderProject("docs", "handbook");

type Gate = ReturnType<typeof useTrustGate>;

/** A page that asks with the trust gate, and hands the gate to the test each time it draws. */
function Page({ onDraw }: { onDraw: (gate: Gate) => void }) {
  const gate = useTrustGate();
  useLayoutEffect(() => {
    onDraw(gate);
  });
  return gate.dialog;
}

function renderGate() {
  let latest: Gate | undefined;
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const view = render(
    <QueryClientProvider client={client}>
      <Page
        onDraw={(gate) => {
          latest = gate;
        }}
      />
    </QueryClientProvider>,
  );
  const current = () => {
    if (!latest) throw new Error("the page did not draw");
    return latest;
  };
  return {
    ask: (project: Project) => {
      let answer: Promise<boolean> | undefined;
      act(() => {
        answer = current().ask(project);
      });
      if (!answer) throw new Error("nothing was asked");
      return answer;
    },
    gate: (project: Project, go: () => boolean) => {
      let answer: boolean | Promise<boolean> = false;
      act(() => {
        answer = current().gate("claude", project, go);
      });
      return answer;
    },
    unmount: view.unmount,
  };
}

/** Whether a promise has settled yet, and how. */
function watch<T>(promise: Promise<T>) {
  const seen: { value?: T; settled: boolean } = { settled: false };
  void promise.then((value) => {
    seen.value = value;
    seen.settled = true;
  });
  return seen;
}

afterEach(() => {
  Reflect.deleteProperty(globalThis, "isTauri");
});

describe("The trust gate (#324)", () => {
  it("fades the question out as it closes, with what it says still in it", async () => {
    startSessionsRust({ folders: [work, docs] });
    const { ask } = renderGate();
    void ask(work);

    await expectFadesOutWithItsWords(userEvent.setup(), await screen.findByRole("alertdialog"));
  });

  it("answers no to a question that another one replaces, and asks the new one", async () => {
    startSessionsRust({ folders: [work, docs] });
    const { ask } = renderGate();

    const first = ask(work);
    await screen.findByRole("alertdialog", { name: /arden-code/ });
    const second = watch(ask(docs));

    expect(await first).toBe(false);
    expect(await screen.findByRole("alertdialog", { name: /handbook/ })).toBeInTheDocument();
    expect(second.settled).toBe(false);
  });

  it("answers no when the page goes while it asks", async () => {
    startSessionsRust({ folders: [work] });
    const { ask, unmount } = renderGate();

    const answer = ask(work);
    await screen.findByRole("alertdialog", { name: /arden-code/ });
    unmount();

    expect(await answer).toBe(false);
  });

  it("answers no, and sends nothing, when the page goes before the trust is saved", async () => {
    const rust = startSessionsRust({ folders: [work], holding: ["trust_project"] });
    const user = userEvent.setup();
    const { gate, unmount } = renderGate();
    const go = vi.fn<() => boolean>(() => true);

    const answer = watch(Promise.resolve(gate(work, go)));
    const question = await screen.findByRole("alertdialog", { name: /arden-code/ });
    await user.click(within(question).getByRole("button", { name: "Trust folder" }));
    // Trust was asked of Rust as the dialog closed; its answer is held.
    await waitFor(() => {
      expect(screen.queryByRole("alertdialog")).toBeNull();
    });
    unmount();
    await waitFor(() => {
      expect(answer.settled).toBe(true);
    });
    rust.release("trust_project");
    await settled();

    expect(rust.callsTo("trust_project")).toEqual([{ projectId: "work" }]);
    expect(answer.value).toBe(false);
    expect(go).not.toHaveBeenCalled();
  });
});
