import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import { once } from "node:events";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { request } from "node:http";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createEventBus } from "../../src/core/events.js";
import { createObjectRegistry } from "../../src/core/registry.js";
import { loadSettings } from "../../src/core/settings.js";
import { createPluginManager } from "../../src/plugins/plugin-manager.js";
import { createHttpServer, type HomfyServer } from "../../src/server/http-server.js";

describe("MCP over HTTP", () => {
  let home: string;
  let port: number;
  let server: HomfyServer;
  let client: Client | undefined;
  let registry: ReturnType<typeof createObjectRegistry>;
  let plugins: ReturnType<typeof createPluginManager>;
  let bus: ReturnType<typeof createEventBus>;

  beforeEach(async () => {
    home = await mkdtemp(join(tmpdir(), "homfy-mcp-"));
    const socket = createServer();
    socket.listen(0, "127.0.0.1");
    await once(socket, "listening");
    const address = socket.address();
    if (!address || typeof address === "string") throw new Error("Expected a TCP address");
    port = address.port;
    await new Promise<void>((resolve) => socket.close(() => resolve()));

    bus = createEventBus();
    registry = createObjectRegistry(bus);
    plugins = createPluginManager(registry, home);
    registry.registerObject("mock", "lamp", { name: "Kitchen lamp" }, "kitchenLamp");
    registry.defineProperty("mock", "lamp", "brightness", { type: "integer", writable: true, value: 17 });
    registry.defineProperty("mock", "lamp", "temperature", { type: "float", writable: false, value: 21.5 });
    registry.defineAction("mock", "lamp", "adjust", { params: ["delta"] });
    registry.registerObject("other", "lamp", { name: "Hall lamp" }, "hallLamp");
    registry.defineProperty("other", "lamp", "brightness", { type: "integer", writable: true, value: 83 });
    plugins.registerBuiltinHandler("mock", (objectId, name, value) => {
      registry.setProperty("mock", objectId, name, value, "client");
    });
    // Stand in for the device worker, keeping the real HTTP validation and registry.
    plugins.invokeAction = async (pluginId, objectId, _name, args) => {
      if (typeof args[0] !== "number") throw new Error("delta must be a number");
      const brightness = Number(registry.getProperty(pluginId, objectId, "brightness")?.value) + args[0];
      registry.setProperty(pluginId, objectId, "brightness", brightness);
      return { brightness };
    };
    server = createHttpServer(registry, plugins, bus, { mcp: true });
  });

  afterEach(async () => {
    await client?.close();
    client = undefined;
    await server.close();
    await plugins.stopAll();
    await rm(home, { recursive: true, force: true });
  });

  it("stays disabled for existing settings and leaves the HTTP API available", async () => {
    expect((await loadSettings(home)).mcp.enabled).toBe(false);
    await writeFile(join(home, "settings.json"), JSON.stringify({ server: { port } }));
    const settings = await loadSettings(home);
    expect(settings.mcp.enabled).toBe(false);
    expect(settings.server).toEqual({ host: "127.0.0.1", port });
    await server.close();
    server = createHttpServer(registry, plugins, bus);
    await server.listen(settings.server.host, port);
    expect((await fetch(`http://127.0.0.1:${port}/mcp`)).status).toBe(404);
    const health = await fetch(`http://127.0.0.1:${port}/api/health-check`, { method: "POST" });
    expect(await health.json()).toMatchObject({ status: "ok" });
    await writeFile(join(home, "settings.json"), JSON.stringify({ mcp: { enabled: true } }));
    expect((await loadSettings(home)).mcp.enabled).toBe(true);
  });

  it.each([false, true])("discovers and controls devices (modern negotiation: %s)", async (modern) => {
    await server.listen("127.0.0.1", port);
    client = new Client(
      { name: "homfy-test", version: "1.0.0" },
      modern ? { versionNegotiation: { mode: "auto" } } : {},
    );
    await client.connect(new StreamableHTTPClientTransport(new URL(`http://127.0.0.1:${port}/mcp`)));
    expect(client.getServerVersion()?.name).toBe("homfy");
    expect(Boolean(client.getDiscoverResult())).toBe(modern);
    const { tools } = await client.listTools();
    expect(tools.map((tool) => tool.name).toSorted()).toEqual([
      "get_history",
      "get_object",
      "get_properties",
      "list_actions",
      "list_objects",
      "list_plugins",
      "run_action",
      "set_properties",
    ]);
    expect(tools.find((tool) => tool.name === "get_properties")?.annotations?.readOnlyHint).toBe(true);
    expect(tools.find((tool) => tool.name === "run_action")?.annotations?.destructiveHint).toBe(true);

    const call = async (name: string, args: Record<string, unknown> = {}) => {
      const result = await client!.callTool({ name, arguments: args });
      expect(result.isError).toBe(false);
      const block = result.content[0];
      if (block?.type !== "text") throw new Error("Expected JSON text content");
      return JSON.parse(block.text) as unknown;
    };
    expect(await call("list_plugins")).toEqual([]);
    expect(await call("list_objects", { pluginId: "mock" })).toEqual([
      expect.objectContaining({ name: "kitchenLamp" }),
    ]);
    expect(await call("get_object", { name: "hallLamp" })).toMatchObject({ name: "hallLamp" });
    expect(await call("get_properties", { filter: "*.brightness=17" })).toEqual([
      expect.objectContaining({ objectName: "kitchenLamp", value: 17 }),
    ]);
    expect(await call("set_properties", { filter: "kitchenLamp.brightness", value: "39" })).toEqual([
      { objectName: "kitchenLamp", name: "brightness", value: 39 },
    ]);
    expect(await call("list_actions", { filter: "kitchenLamp.*" })).toEqual([
      { objectName: "kitchenLamp", name: "adjust", params: ["delta"] },
    ]);
    expect(await call("run_action", { name: "kitchenLamp.adjust", args: [-7] })).toEqual({
      result: { brightness: 32 },
    });
    expect(await call("get_properties", { filter: "*.brightness" })).toEqual([
      expect.objectContaining({ objectName: "kitchenLamp", value: 32 }),
      expect.objectContaining({ objectName: "hallLamp", value: 83 }),
    ]);

    for (const [name, args] of [
      ["get_object", { name: "missing" }],
      ["set_properties", { filter: "kitchenLamp.temperature", value: 22 }],
      ["set_properties", { filter: "kitchenLamp.brightness", value: 2.5 }],
      ["set_properties", { filter: "kitchenLamp.brightness" }],
      ["run_action", { name: "kitchenLamp.missing" }],
      ["run_action", { name: "kitchenLamp.adjust", args: ["invalid"] }],
    ] as const) {
      const result = await client.callTool({ name, arguments: args });
      expect(result.isError).toBe(true);
    }
    expect(registry.getProperty("mock", "lamp", "brightness")?.value).toBe(32);
    expect(registry.getProperty("mock", "lamp", "temperature")?.value).toBe(21.5);
  });

  // Node fetch normalizes Host; use a raw HTTP request to exercise rebinding protection.
  const post = (path: string, headers: Record<string, string>, body = "") =>
    new Promise<number | undefined>((resolve, reject) => {
      const req = request({ hostname: "127.0.0.1", port, path, method: "POST", headers }, (res) => {
        res.resume();
        resolve(res.statusCode);
      });
      req.on("error", reject);
      req.end(body);
    });

  it("rejects requests from web pages on both MCP and the HTTP API", async () => {
    expect(() => server.listen("0.0.0.0", port)).toThrow(/MCP requires/);
    await server.listen("127.0.0.1", port);
    // A cross-site page can send this without a CORS preflight.
    const attack = JSON.stringify({ filter: "kitchenLamp.brightness", value: 99 });
    for (const path of ["/mcp", "/api/props.set"]) {
      for (const headers of [{ Host: "evil.example" }, { Origin: "https://evil.example" }, { Origin: "null" }]) {
        const status = await post(path, { "Content-Type": "text/plain", ...headers }, attack);
        expect(status, `${path} ${JSON.stringify(headers)}`).toBe(403);
      }
    }
    expect(registry.getProperty("mock", "lamp", "brightness")?.value).toBe(17);
    expect(await post("/api/props.set", { "Content-Type": "application/json" }, attack)).toBe(200);
    expect(registry.getProperty("mock", "lamp", "brightness")?.value).toBe(99);
  });

  it("keeps the HTTP API reachable by LAN hostnames when bound to all interfaces", async () => {
    await server.close();
    server = createHttpServer(registry, plugins, bus);
    await server.listen("0.0.0.0", port);
    expect(await post("/api/health-check", { Host: `homfy.lan:${port}` })).toBe(200);
    expect(await post("/api/health-check", { Origin: "https://evil.example" })).toBe(403);
  });
});
