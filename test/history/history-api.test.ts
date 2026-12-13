import { once } from "node:events";
import { mkdtemp, rm } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createEventBus } from "../../src/core/events.js";
import { createObjectRegistry } from "../../src/core/registry.js";
import { createHistoryRecorder, type HistoryRecorder } from "../../src/history/recorder.js";
import { createPluginManager } from "../../src/plugins/plugin-manager.js";
import { createHttpServer, type HomfyServer } from "../../src/server/http-server.js";

const minutes = (n: number) => n * 60 * 1000;
const hours = (n: number) => n * 60 * 60 * 1000;
const iso = (ms: number) => new Date(ms).toISOString();

const freePort = async () => {
  const socket = createServer();
  socket.listen(0, "127.0.0.1");
  await once(socket, "listening");
  const address = socket.address();
  if (!address || typeof address === "string") throw new Error("Expected a TCP address");
  await new Promise<void>((resolve) => socket.close(() => resolve()));
  return address.port;
};

describe("history.get", () => {
  let home: string;
  let port: number;
  let server: HomfyServer;
  let recorder: HistoryRecorder;
  let registry: ReturnType<typeof createObjectRegistry>;
  let bus: ReturnType<typeof createEventBus>;
  let start: number;

  const emitBrightness = (ago: number, value: number) => {
    bus.emit({
      type: "property_changed",
      source: "object",
      objectName: "kitchenLamp",
      pluginId: "mock",
      objectId: "lamp",
      property: "brightness",
      oldValue: null,
      newValue: value,
      timestamp: new Date(start - ago).toISOString(),
    });
  };

  const get = async (body: Record<string, unknown>) => {
    const res = await fetch(`http://127.0.0.1:${port}/api/history.get`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    return { status: res.status, body: (await res.json()) as unknown };
  };

  beforeEach(async () => {
    home = await mkdtemp(join(tmpdir(), "homfy-history-api-"));
    port = await freePort();

    bus = createEventBus();
    registry = createObjectRegistry(bus);
    registry.registerObject("mock", "lamp", { name: "Lamp" }, "kitchenLamp");
    registry.defineProperty("mock", "lamp", "brightness", { type: "integer", writable: true, value: 17 });
    registry.defineProperty("mock", "lamp", "on", { type: "boolean", writable: true, value: false });
    start = Date.now();
    recorder = createHistoryRecorder(
      home,
      { enabled: true, rawRetentionDays: 14, fiveMinuteRetentionDays: 90, exclude: [], include: [] },
      registry,
      bus,
    );
    // Older changes, recorded after the startup snapshot but timestamped before it.
    emitBrightness(hours(4), 3);
    emitBrightness(hours(3), 5);
    emitBrightness(hours(2), 8);
    server = createHttpServer(registry, createPluginManager(registry, home), bus, { history: recorder });
    await server.listen("127.0.0.1", port);
  });

  afterEach(async () => {
    await server.close();
    await recorder.stop();
    await rm(home, { recursive: true, force: true });
  });

  // Buckets close on the recorder's next maintenance run, and a restart runs one.
  const restart = async () => {
    await server.close();
    await recorder.stop();
    recorder = createHistoryRecorder(
      home,
      { enabled: true, rawRetentionDays: 14, fiveMinuteRetentionDays: 90, exclude: [], include: [] },
      registry,
      bus,
    );
    server = createHttpServer(registry, createPluginManager(registry, home), bus, { history: recorder });
    port = await freePort();
    await server.listen("127.0.0.1", port);
  };

  it("returns changes in range, led by the value at its start, under the object's current name", async () => {
    registry.renameObject("kitchenLamp", "hallLamp");
    // Not yet flushed when the query arrives.
    registry.setProperty("mock", "lamp", "on", true);

    const { status, body } = await get({ filter: "hallLamp", from: "150m" });
    expect(status).toBe(200);
    expect(body).toEqual([
      {
        pluginId: "mock",
        objectId: "lamp",
        objectName: "hallLamp",
        property: "brightness",
        type: "integer",
        statistics: "measurement",
        resolution: "raw",
        points: [
          [new Date(start - hours(3)).toISOString(), 5],
          [new Date(start - hours(2)).toISOString(), 8],
          [expect.any(String), 17],
        ],
        truncated: false,
      },
      {
        pluginId: "mock",
        objectId: "lamp",
        objectName: "hallLamp",
        property: "on",
        type: "boolean",
        statistics: "measurement",
        resolution: "raw",
        points: [
          [expect.any(String), false],
          [expect.any(String), true],
        ],
        truncated: false,
      },
    ]);
    expect((await get({ filter: "kitchenLamp" })).body).toEqual([]);
  });

  it("keeps the latest points when the limit is reached, and honours an absolute range", async () => {
    const latest = await get({ filter: "brightness", from: "5h", limit: 2, resolution: "raw" });
    expect(latest.body).toMatchObject([
      {
        points: [
          [expect.any(String), 8],
          [expect.any(String), 17],
        ],
        truncated: true,
      },
    ]);

    const range = await get({
      filter: "brightness",
      from: start - hours(3.5),
      to: new Date(start - hours(1)).toISOString(),
    });
    expect(range.body).toMatchObject([
      {
        points: [
          [expect.any(String), 3],
          [expect.any(String), 5],
          [expect.any(String), 8],
        ],
      },
    ]);
  });

  it("rolls changes up into time-weighted 5-minute and hourly buckets", async () => {
    registry.registerObject("mock", "meter", { name: "Meter" }, "meter");
    registry.defineProperty("mock", "meter", "power", { type: "float", writable: false });
    registry.defineProperty("mock", "meter", "relay", { type: "boolean", writable: false });
    const h = Math.floor(start / hours(1)) * hours(1) - hours(3);
    const emit = (at: number, property: string, value: number | boolean) => {
      bus.emit({
        type: "property_changed",
        source: "object",
        objectName: "meter",
        pluginId: "mock",
        objectId: "meter",
        property,
        oldValue: null,
        newValue: value,
        timestamp: iso(at),
      });
    };
    emit(h, "power", 10);
    emit(h + minutes(15), "power", 40);
    emit(h + minutes(16), "power", 100);
    emit(h + minutes(18), "power", 40);
    emit(h + minutes(45), "power", 20);
    emit(h, "relay", false);
    emit(h + minutes(30), "relay", true);

    await restart();

    // 10 for 15m, 40 for 1m, 100 for 2m, 40 for 27m, 20 for 15m: 29.5, where a plain average gives 42.
    // The next hour carries 20 forward, and no bucket precedes the first change.
    const hourly = await get({ filter: "meter", from: h - hours(1), to: h + hours(1), resolution: "1h" });
    expect(hourly.body).toMatchObject([
      {
        property: "power",
        resolution: "1h",
        points: [
          [iso(h), 29.5, 10, 100],
          [iso(h + hours(1)), 20, 20, 20],
        ],
      },
      {
        property: "relay",
        resolution: "1h",
        points: [
          [iso(h), 0.5, 0, 1],
          [iso(h + hours(1)), 1, 1, 1],
        ],
      },
    ]);

    const fiveMinute = await get({
      filter: "meter.power",
      from: h + minutes(10),
      to: h + minutes(20),
      resolution: "5m",
    });
    expect(fiveMinute.body).toMatchObject([
      {
        resolution: "5m",
        points: [
          [iso(h + minutes(10)), 10, 10, 10],
          [iso(h + minutes(15)), 64, 40, 100],
          [iso(h + minutes(20)), 40, 40, 40],
        ],
      },
    ]);

    // Auto stays raw while the range fits, then skips 5-minute buckets that would exceed the limit.
    const range = { filter: "meter.power", from: h, to: h + hours(2) };
    expect((await get(range)).body).toMatchObject([{ resolution: "raw" }]);
    expect((await get({ ...range, limit: 3 })).body).toMatchObject([{ resolution: "1h", truncated: false }]);
  });

  it("sums increases of totals across disconnects, jitter and resets", async () => {
    registry.registerObject("mock", "plug", { name: "Plug" }, "plug");
    registry.defineProperty("mock", "plug", "energy", { type: "float", writable: false, statistics: "total" });
    const h = Math.floor(start / hours(1)) * hours(1) - hours(3);
    const readings: Array<[number, number | null]> = [
      [h, 100],
      [h + minutes(10), 103], // +3
      [h + minutes(20), null], // disconnected
      [h + minutes(30), 106], // +3 since the last reading before the disconnect
      [h + minutes(40), 105.5], // jitter, ignored
      [h + minutes(45), 107], // +1 over 106, not +1.5 over 105.5
      [h + minutes(50), 2], // reset: +2
      [h + hours(1) + minutes(10), 5], // +3 in the next hour
    ];
    for (const [at, value] of readings) {
      bus.emit({
        type: "property_changed",
        source: "object",
        objectName: "plug",
        pluginId: "mock",
        objectId: "plug",
        property: "energy",
        oldValue: null,
        newValue: value,
        timestamp: iso(at),
      });
    }
    await restart();

    const hourly = await get({ filter: "plug.energy", from: h, to: h + hours(1), resolution: "1h" });
    expect(hourly.body).toMatchObject([
      {
        statistics: "total",
        resolution: "1h",
        points: [
          [iso(h), 9],
          [iso(h + hours(1)), 3],
        ],
      },
    ]);
    const measurement = await get({ filter: "kitchenLamp.brightness", from: h, resolution: "1h" });
    expect(measurement.body).toMatchObject([{ statistics: "measurement" }]);
  });

  it("rejects invalid requests and reports disabled history", async () => {
    expect((await get({ from: "yesterday" })).status).toBe(400);
    expect((await get({ filter: "*.on=true" })).status).toBe(400);
    expect((await get({ from: "1h", to: "2h" })).status).toBe(400);
    expect((await get({ limit: 0 })).status).toBe(400);

    await server.close();
    server = createHttpServer(registry, createPluginManager(registry, home), bus);
    port = await freePort();
    await server.listen("127.0.0.1", port);
    expect(await get({})).toEqual({ status: 404, body: { error: "History is disabled in settings" } });
  });
});
