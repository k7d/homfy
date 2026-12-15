import { once } from "node:events";
import { mkdtemp, rm } from "node:fs/promises";
import { request } from "node:http";
import { createServer } from "node:net";
import { networkInterfaces, tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createEventBus } from "../../src/core/events.js";
import { createObjectRegistry } from "../../src/core/registry.js";
import { addUser, createAuth, createToken, revokeToken, setPassword } from "../../src/core/users.js";
import { createPluginManager } from "../../src/plugins/plugin-manager.js";
import { createHttpServer, type HomfyServer } from "../../src/server/http-server.js";

const lanAddress = Object.values(networkInterfaces())
  .flat()
  .find((i) => i?.family === "IPv4" && !i.internal)?.address;

const freePort = async () => {
  const socket = createServer();
  socket.listen(0, "127.0.0.1");
  await once(socket, "listening");
  const address = socket.address();
  if (!address || typeof address === "string") throw new Error("Expected a TCP address");
  await new Promise<void>((resolve) => socket.close(() => resolve()));
  return address.port;
};

describe("logins", () => {
  let home: string;
  let port: number;
  let server: HomfyServer;
  let registry: ReturnType<typeof createObjectRegistry>;

  /** POST with full control over Host, Origin and Cookie, as browsers and other clients send them. */
  const post = (
    path: string,
    {
      body = {},
      headers = {},
      address = "127.0.0.1",
    }: { body?: unknown; headers?: Record<string, string>; address?: string } = {},
  ) =>
    new Promise<{ status: number; body: { error?: string } & Record<string, unknown>; cookie?: string }>(
      (resolve, reject) => {
        const payload = JSON.stringify(body);
        const req = request(
          { host: address, port, path, method: "POST", headers: { "Content-Type": "application/json", ...headers } },
          (res) => {
            let text = "";
            res.on("data", (chunk) => (text += chunk));
            res.on("end", () =>
              resolve({
                status: res.statusCode ?? 0,
                body: JSON.parse(text || "{}"),
                cookie: res.headers["set-cookie"]?.[0],
              }),
            );
          },
        );
        req.on("error", reject);
        req.end(payload);
      },
    );

  // A page served by Homfy on a LAN address, as a phone's browser would load it.
  const browser = (cookie?: string) => ({
    Host: `homfy.lan:${port}`,
    Origin: `http://homfy.lan:${port}`,
    ...(cookie ? { Cookie: cookie } : {}),
  });

  const login = async (name: string, password: string) => {
    const res = await post("/api/auth.login", { body: { name, password }, headers: browser() });
    return { ...res, cookie: res.cookie?.split(";")[0] };
  };

  beforeEach(async () => {
    home = await mkdtemp(join(tmpdir(), "homfy-auth-"));
    port = await freePort();
    const bus = createEventBus();
    registry = createObjectRegistry(bus);
    const plugins = createPluginManager(registry, home);
    registry.registerObject("mock", "lamp", { name: "Lamp" }, "kitchenLamp");
    registry.defineProperty("mock", "lamp", "brightness", { type: "integer", writable: true, value: 17 });
    registry.defineProperty("mock", "lamp", "config.host", { type: "string", writable: true, value: "10.0.0.5" });
    plugins.registerBuiltinHandler("mock", (objectId, name, value) =>
      registry.setProperty("mock", objectId, name, value),
    );
    server = createHttpServer(registry, plugins, bus, { auth: createAuth(home) });
    await server.listen("0.0.0.0", port);
  });

  afterEach(async () => {
    await server.close();
    await rm(home, { recursive: true, force: true });
  });

  it("keeps the API to this machine's browsers until users exist", async () => {
    expect((await post("/api/objects.list", { headers: browser() })).status).toBe(403);
    expect((await post("/api/objects.list", { headers: { Origin: `http://localhost:${port}` } })).status).toBe(200);
    expect((await post("/api/auth.me", { headers: browser() })).status).toBe(403);
    expect((await post("/api/auth.me")).body).toEqual({ authRequired: false, user: null, role: "admin" });
  });

  it("requires a session from browsers, and gives members no admin rights", async () => {
    await addUser(home, "alice", "correct horse", "admin");
    await addUser(home, "bob", "battery staple", "member");

    expect((await post("/api/objects.list", { headers: browser() })).status).toBe(401);
    expect((await post("/api/auth.me", { headers: browser() })).body).toEqual({
      authRequired: true,
      user: null,
      role: null,
    });
    expect((await login("bob", "wrong password")).status).toBe(401);

    const bob = await login("bob", "battery staple");
    expect(bob.status).toBe(200);
    expect(bob.body).toEqual({ user: { name: "bob", role: "member" } });
    expect(bob.cookie).toMatch(/^homfy_session=/);
    expect((await post("/api/auth.me", { headers: browser(bob.cookie) })).body).toMatchObject({ role: "member" });
    expect((await post("/api/objects.list", { headers: browser(bob.cookie) })).status).toBe(200);
    // Another site can't use the session, even if the browser sent the cookie.
    expect(
      (await post("/api/objects.list", { headers: { ...browser(bob.cookie), Origin: "https://evil.example" } })).status,
    ).toBe(403);

    // Members control devices but can't change settings or rename objects.
    const setBrightness = { filter: "kitchenLamp.brightness", value: 40 };
    expect((await post("/api/props.set", { body: setBrightness, headers: browser(bob.cookie) })).status).toBe(200);
    const setHost = { filter: "kitchenLamp.config.host", value: "10.0.0.9" };
    expect((await post("/api/props.set", { body: setHost, headers: browser(bob.cookie) })).status).toBe(403);
    const rename = { oldName: "kitchenLamp", newName: "lamp" };
    expect((await post("/api/objects.rename", { body: rename, headers: browser(bob.cookie) })).status).toBe(403);
    expect(registry.getProperty("mock", "lamp", "config.host")?.value).toBe("10.0.0.5");

    const alice = await login("alice", "correct horse");
    expect((await post("/api/props.set", { body: setHost, headers: browser(alice.cookie) })).status).toBe(200);

    // A password change ends existing sessions; logging out ends one.
    await setPassword(home, "bob", "new battery staple");
    expect((await post("/api/objects.list", { headers: browser(bob.cookie) })).status).toBe(401);
    await post("/api/auth.logout", { headers: browser(alice.cookie) });
    expect((await post("/api/objects.list", { headers: browser(alice.cookie) })).status).toBe(401);
  });

  it.skipIf(!lanAddress)("refuses other machines until users exist, even without a browser", async () => {
    const remote = { address: lanAddress };
    expect((await post("/api/objects.list", remote)).status).toBe(403);
    expect((await post("/api/plugins.install", { ...remote, body: { source: "evil" } })).status).toBe(403);
    expect((await post("/api/health-check", remote)).status).toBe(200);
  });

  it("refuses plugin installs from web pages, even with an admin's session", async () => {
    await addUser(home, "alice", "correct horse", "admin");
    const alice = await login("alice", "correct horse");
    // Another app on localhost: its Origin passes the API's check, and the session cookie is same-site.
    const otherApp = { Origin: "http://localhost:3000", Cookie: alice.cookie! };
    expect((await post("/api/objects.list", { headers: otherApp })).status).toBe(200);
    for (const path of ["/api/plugins.install", "/api/plugins.uninstall", "/api/plugins.update"]) {
      const res = await post(path, { headers: otherApp, body: { source: "evil", name: "evil" } });
      expect(res.status).toBe(403);
      expect(res.body.error).toMatch(/Browsers can't/);
    }
  });

  it("trusts clients without an Origin on this machine, such as the CLI", async () => {
    await addUser(home, "alice", "correct horse", "admin");
    expect((await post("/api/objects.list")).status).toBe(200);
    expect((await post("/api/auth.me")).body).toEqual({ authRequired: true, user: null, role: "admin" });
  });

  it("rejects an unknown API token, even from this machine", async () => {
    await addUser(home, "alice", "correct horse", "admin");
    expect((await post("/api/objects.list", { headers: { Authorization: "Bearer homfy_bogus" } })).status).toBe(401);
  });

  it.skipIf(!lanAddress)("accepts API tokens from other machines, with their user's role, until revoked", async () => {
    await addUser(home, "alice", "correct horse", "admin");
    await addUser(home, "bob", "battery staple", "member");
    const { id, token } = createToken(home, "bob", "laptop");
    const remote = { address: lanAddress, headers: { Authorization: `Bearer ${token}` } };

    expect((await post("/api/auth.me", remote)).body).toEqual({
      authRequired: true,
      user: { name: "bob", role: "member" },
      role: "member",
    });
    const setBrightness = { filter: "kitchenLamp.brightness", value: 40 };
    expect((await post("/api/props.set", { ...remote, body: setBrightness })).status).toBe(200);
    const rename = { oldName: "kitchenLamp", newName: "lamp" };
    expect((await post("/api/objects.rename", { ...remote, body: rename })).status).toBe(403);

    revokeToken(home, id);
    expect((await post("/api/objects.list", remote)).status).toBe(401);
  });

  it.skipIf(!lanAddress)("trades a password for an API token, which logout revokes", async () => {
    await addUser(home, "bob", "battery staple", "member");
    const requestToken = (password: string) =>
      post("/api/auth.token", { address: lanAddress, body: { name: "bob", password, label: "laptop" } });
    expect((await requestToken("wrong password")).status).toBe(401);

    const created = await requestToken("battery staple");
    expect(created.body).toMatchObject({ user: { name: "bob", role: "member" } });
    const remote = { address: lanAddress, headers: { Authorization: `Bearer ${String(created.body.token)}` } };
    expect((await post("/api/objects.list", remote)).status).toBe(200);

    await post("/api/auth.logout", remote);
    expect((await post("/api/objects.list", remote)).status).toBe(401);
  });

  it.skipIf(!lanAddress)("requires a session from clients on other machines", async () => {
    await addUser(home, "alice", "correct horse", "admin");
    expect((await post("/api/objects.list", { address: lanAddress })).status).toBe(401);
    const alice = await login("alice", "correct horse");
    expect((await post("/api/objects.list", { address: lanAddress, headers: { Cookie: alice.cookie! } })).status).toBe(
      200,
    );
  });
});
