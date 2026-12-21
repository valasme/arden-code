import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";

/** The part of the script in Vitest's test pages that this test uses. */
interface TesterClient {
  client: { waitForConnection(): Promise<void> };
  channel: BroadcastChannel;
  globalChannel: BroadcastChannel;
}

/** A WebSocket that connects or drops when the test says so. */
class FakeSocket extends EventTarget {
  static readonly OPEN = 1;
  static opened: FakeSocket[] = [];
  readyState = 0;

  constructor() {
    super();
    FakeSocket.opened.push(this);
  }

  connect() {
    this.readyState = 1;
    this.dispatchEvent(new Event("open"));
  }

  drop() {
    this.readyState = 3;
    this.dispatchEvent(new Event("close"));
  }
}

/** Loads the installed client as a test page does: it opens its WebSocket at once. */
async function loadTesterClient(): Promise<TesterClient> {
  vi.useFakeTimers();
  vi.stubGlobal("WebSocket", FakeSocket);
  vi.stubGlobal("location", new URL("http://localhost:63315/"));
  vi.stubGlobal("window", {
    __vitest_browser_runner__: {
      type: "tester",
      sessionId: "session",
      testerId: "tester",
      method: "run",
      config: { name: "components" },
    },
  });
  onTestFinished(() => {
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });
  // The provider depends on @vitest/browser, this app does not, so it is found from the provider.
  const provider = createRequire(import.meta.url).resolve("@vitest/browser-playwright");
  const path = createRequire(provider).resolve("@vitest/browser/client");
  const loaded: TesterClient = await import(pathToFileURL(path).href);
  onTestFinished(() => {
    loaded.channel.close();
    loaded.globalChannel.close();
  });
  return loaded;
}

describe("Vitest's test page", () => {
  // Vitest 5.1.2 left whatever was waiting on the first attempt to time out after 60 seconds, though
  // the page had reconnected, and a test file failed without running (#381). A patch fixes it:
  // pnpm-workspace.yaml says when it goes.
  it("is connected once it reconnects, for what was waiting since its first attempt", async () => {
    const { client } = await loadTesterClient();
    const waiting = client.waitForConnection().then(
      () => "connected",
      (error: Error) => error.message,
    );

    FakeSocket.opened[0]?.drop();
    await vi.advanceTimersToNextTimerAsync();
    expect(FakeSocket.opened).toHaveLength(2);
    FakeSocket.opened[1]?.connect();
    await vi.runAllTimersAsync();

    expect(await waiting).toBe("connected");
  });
});
