import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, renderHook } from "@testing-library/react";
import type { ReactNode } from "react";

import type { Session } from "@/ipc/bindings";
import { sessionQuery } from "@/ipc/queries";
import { useMinuteClock } from "@/lib/minuteClock";
import { sessionNamed } from "@/test/sessions";

import { useReplyState } from "./replyState";

/** A session whose reply is streaming, with the words it has so far. */
function streaming(words: string): Session {
  return {
    ...sessionNamed("s1", "Fix the build"),
    turns: [
      {
        id: "turn-1",
        prompt: "Fix the build",
        origin: { kind: "message" },
        startedAt: "2026-09-30T14:05:10Z",
        status: "running",
        canRewind: false,
        items: [{ type: "text", id: "text", text: words }],
      },
    ],
  };
}

describe("What a session's row reads of its reply (F-220)", () => {
  it("is drawn again when the reply's state changes, not for each piece of the reply", async () => {
    const client = new QueryClient();
    client.setQueryData(sessionQuery("s1").queryKey, streaming("A"));
    let drawn = 0;
    const { result } = renderHook(
      () => {
        drawn += 1;
        return useReplyState("s1");
      },
      {
        wrapper: ({ children }: { children: ReactNode }) => (
          <QueryClientProvider client={client}>{children}</QueryClientProvider>
        ),
      },
    );
    expect(result.current).toBe("replying");
    const before = drawn;

    for (let piece = 1; piece <= 20; piece += 1) {
      // oxlint-disable-next-line no-await-in-loop -- one piece after the other, as a reply streams
      await act(async () => {
        client.setQueryData(sessionQuery("s1").queryKey, streaming("A".repeat(piece + 1)));
        await new Promise((resolve) => setTimeout(resolve, 0));
      });
    }
    expect(drawn).toBe(before);

    await act(async () => {
      const finished = streaming("Done.");
      for (const turn of finished.turns) turn.status = "done";
      client.setQueryData(sessionQuery("s1").queryKey, finished);
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    expect(result.current).toBeNull();
  });
});

describe("The minute clock (F-220)", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("draws a row again each minute only when the row shows a time", () => {
    let withTime = 0;
    let without = 0;
    renderHook(() => {
      withTime += 1;
      return useMinuteClock();
    });
    renderHook(() => {
      without += 1;
      return useMinuteClock(false);
    });
    const [first, second] = [withTime, without];

    act(() => {
      vi.advanceTimersByTime(3 * 60_000);
    });

    expect(withTime).toBeGreaterThan(first);
    expect(without).toBe(second);
  });
});
