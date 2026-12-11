import { createServer, type Server } from "node:http";

import { afterEach, describe, expect, it } from "vitest";

import { Session } from "./webdriver";

/** A WebDriver server that takes every request and never answers it. */
function silentServer(): Promise<{ url: string; server: Server }> {
  return new Promise((resolve) => {
    const server = createServer(() => {});
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      const port = typeof address === "object" && address ? address.port : 0;
      resolve({ url: `http://127.0.0.1:${port}`, server });
    });
  });
}

describe("A WebDriver request", () => {
  let server: Server | undefined;
  afterEach(() => {
    server?.closeAllConnections();
    server?.close();
  });

  it("fails once its time is up when the driver never answers", async () => {
    const silent = await silentServer();
    server = silent.server;
    const started = Date.now();

    await expect(Session.start(silent.url, {}, { timeout: 300 })).rejects.toThrow(
      /no answer within 300 ms/,
    );
    expect(Date.now() - started).toBeLessThan(5000);
  });
});
