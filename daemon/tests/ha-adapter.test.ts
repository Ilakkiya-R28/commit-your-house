import { describe, it, expect } from "vitest";
import net from "node:net";
import { HaAdapter } from "../adapters/ha/index.js";

const TOKEN = "SECRET-TOKEN-abc123";

function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.listen(0, "127.0.0.1", () => {
      const { port } = srv.address() as net.AddressInfo;
      srv.close(() => resolve(port));
    });
    srv.on("error", reject);
  });
}

describe("HaAdapter token safety", () => {
  it("never leaks the token when connecting to a closed port", async () => {
    const port = await freePort();
    const logs: string[] = [];
    const logger = {
      info: (m: string) => logs.push(m),
      warn: (m: string) => logs.push(m),
      error: (m: string) => logs.push(m),
    };
    // Token placed in the URL so error text that echoes the URL would leak it.
    const adapter = new HaAdapter({
      url: `ws://127.0.0.1:${port}/${TOKEN}`,
      token: TOKEN,
      logger,
    });

    let thrown: unknown;
    try {
      await adapter.start();
    } catch (e) {
      thrown = e;
    } finally {
      adapter.stop();
    }

    expect(thrown).toBeInstanceOf(Error);
    expect((thrown as Error).message).not.toContain(TOKEN);
    expect(String((thrown as Error).stack)).not.toContain(TOKEN);
    expect(logs.length).toBeGreaterThan(0);
    for (const line of logs) expect(line).not.toContain(TOKEN);
  });
});
