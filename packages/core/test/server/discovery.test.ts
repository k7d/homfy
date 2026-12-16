import { EventEmitter } from "node:events";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, vi } from "vitest";
import { addUser, createAuth, removeUser } from "../../src/core/users.js";
import { advertiseServer } from "../../src/server/discovery.js";

const publish = vi.fn();
const withdraw = vi.fn((done: () => void) => done());
vi.mock("bonjour-service", () => ({
  Bonjour: class {
    server = { mdns: new EventEmitter() };
    publish = publish;
    unpublishAll = withdraw;
    destroy(done: () => void) {
      done();
    }
  },
}));

it("only advertises a network listener while remote sign-in is available", async () => {
  const home = await mkdtemp(join(tmpdir(), "homfy-discovery-"));
  const auth = createAuth(home);
  const bound = { family: "IPv4", address: "0.0.0.0", port: 8123 };
  const stop = advertiseServer(bound, home, auth);
  try {
    expect(publish).not.toHaveBeenCalled();
    await addUser(home, "admin", "test-password", "admin");
    await vi.waitFor(
      () => expect(publish).toHaveBeenCalledWith(expect.objectContaining({ type: "homfy", port: 8123 })),
      {
        timeout: 2000,
      },
    );
    expect(advertiseServer({ ...bound, address: "127.0.0.2" }, home, auth)).toBeUndefined();
    expect(publish).toHaveBeenCalledTimes(1);
    removeUser(home, "admin");
    await vi.waitFor(() => expect(withdraw).toHaveBeenCalledOnce(), { timeout: 2000 });
  } finally {
    await stop?.();
    await rm(home, { recursive: true });
  }
});
