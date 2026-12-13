import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { CLOCK_PLUGIN_ID, createClock } from "../../src/builtins/clock.js";
import { createEventBus } from "../../src/core/events.js";
import { createObjectRegistry } from "../../src/core/registry.js";
import type { HistorySettings } from "../../src/core/settings.js";
import { createHistoryRecorder } from "../../src/history/recorder.js";

const defaults: HistorySettings = {
  enabled: true,
  rawRetentionDays: 14,
  fiveMinuteRetentionDays: 90,
  exclude: [],
  include: [],
};

describe("history recorder", () => {
  let home: string;
  let bus: ReturnType<typeof createEventBus>;
  let registry: ReturnType<typeof createObjectRegistry>;

  const rows = () => {
    const db = new DatabaseSync(join(home, "history.db"), { readOnly: true });
    try {
      return db
        .prepare(
          `SELECT s.plugin_id || '.' || s.object_id || '.' || s.property AS series, s.name, r.ts, r.value
           FROM raw r JOIN series s ON s.id = r.series_id ORDER BY r.ts, r.rowid`,
        )
        .all() as Array<{ series: string; name: string; ts: number; value: unknown }>;
    } finally {
      db.close();
    }
  };

  beforeEach(async () => {
    home = await mkdtemp(join(tmpdir(), "homfy-history-"));
    bus = createEventBus();
    registry = createObjectRegistry(bus);
    registry.registerObject("mock", "lamp", { name: "Lamp" }, "kitchenLamp");
    registry.defineProperty("mock", "lamp", "brightness", { type: "integer", writable: true, value: 17 });
    registry.defineProperty("mock", "lamp", "on", { type: "boolean", writable: true, value: false });
    registry.defineProperty("mock", "lamp", "rssi", { type: "integer", writable: false, value: -60 });
    registry.defineProperty("mock", "lamp", "power", { type: "float", writable: false });
    registry.defineProperty("mock", "lamp", "config.host", { type: "string", writable: true, value: "10.0.0.5" });
    registry.defineProperty("mock", "lamp", "snapshot", { type: "blob", writable: false });
  });

  afterEach(async () => {
    await rm(home, { recursive: true, force: true });
  });

  it("records startup values and changes, skipping the clock, config, blobs and exclusions", async () => {
    const clock = createClock(registry);
    registry.setProperty(CLOCK_PLUGIN_ID, "clock", "time", "12:00:00");
    const recorder = createHistoryRecorder(home, { ...defaults, exclude: ["*.rssi"] }, registry, bus);
    registry.setProperty("mock", "lamp", "brightness", 42);
    registry.setProperty("mock", "lamp", "on", true);
    registry.setProperty("mock", "lamp", "power", 7.5);
    registry.setProperty("mock", "lamp", "rssi", -70);
    registry.setProperty("mock", "lamp", "config.host", "10.0.0.6");
    registry.setProperty("mock", "lamp", "snapshot", Buffer.from("jpeg"));
    registry.setProperty(CLOCK_PLUGIN_ID, "clock", "time", "12:00:01");
    await recorder.stop();
    clock.stop();

    // Startup snapshot first (17 and false; power was null), then the changes in order.
    expect(rows().map((r) => [r.series, r.value])).toEqual([
      ["mock.lamp.brightness", 17],
      ["mock.lamp.on", 0],
      ["mock.lamp.brightness", 42],
      ["mock.lamp.on", 1],
      ["mock.lamp.power", 7.5],
    ]);
  });

  it("include overrides default and explicit exclusions", async () => {
    const recorder = createHistoryRecorder(
      home,
      { ...defaults, exclude: ["*.rssi"], include: ["kitchenLamp.rssi", "kitchenLamp.config.host"] },
      registry,
      bus,
    );
    await recorder.stop();
    expect(
      rows()
        .map((r) => r.series)
        .toSorted(),
    ).toEqual(["mock.lamp.brightness", "mock.lamp.config.host", "mock.lamp.on", "mock.lamp.rssi"]);
  });

  it("keeps one series across renames and restarts, and purges changes past retention", async () => {
    let recorder = createHistoryRecorder(home, defaults, registry, bus);
    const old = Date.now() - 20 * 24 * 60 * 60 * 1000;
    bus.emit({
      type: "property_changed",
      source: "object",
      objectName: "kitchenLamp",
      pluginId: "mock",
      objectId: "lamp",
      property: "brightness",
      oldValue: 17,
      newValue: 5,
      timestamp: new Date(old).toISOString(),
    });
    registry.renameObject("kitchenLamp", "hallLamp");
    registry.setProperty("mock", "lamp", "brightness", 60);
    await recorder.stop();
    expect(rows().some((r) => r.ts === old)).toBe(true);

    // A restart purges the 20-day-old change and keeps the rest under the same series.
    recorder = createHistoryRecorder(home, defaults, registry, bus);
    registry.setProperty("mock", "lamp", "brightness", 61);
    await recorder.stop();
    const brightness = rows().filter((r) => r.series === "mock.lamp.brightness");
    expect(brightness.map((r) => r.value)).toEqual([17, 60, 60, 61]);
    expect(new Set(brightness.map((r) => r.name))).toEqual(new Set(["hallLamp"]));
  });
});
