import { describe, expect, it } from "vitest";
import type { HomfyEvent, ObjectEvent, PropertyChangedEvent } from "../../src/core/events.js";
import {
  and,
  eq,
  type ClockCronCondition,
  type ClockIsCondition,
  type EventRef,
  type PropertyLookup,
  type PropertyRef,
} from "../../src/core/schema.js";
import { createTriggerEngine } from "../../src/core/triggers.js";
import type { PropertyValue } from "../../src/core/types.js";

// ── Helpers ─────────────────────────────────────────────────

const boolRef = (objectName: string, propertyName: string): PropertyRef<boolean> => ({
  __kind: "propertyRef",
  objectName,
  propertyName,
  propertyType: "boolean",
});

const evtRef = (objectName: string, eventName: string): EventRef => ({
  __kind: "eventRef",
  objectName,
  eventName,
});

const createMockLookup = (values: Record<string, PropertyValue>): PropertyLookup => ({
  getObjectByName(name: string) {
    const props = new Map<string, { value: PropertyValue }>();
    for (const [k, v] of Object.entries(values)) {
      const [objName, propName] = k.split(".", 2);
      if (objName === name) props.set(propName, { value: v });
    }
    return props.size > 0 ? { properties: props } : undefined;
  },
});

interface TestEventBus {
  emit(event: HomfyEvent): void;
  listeners: Array<(event: HomfyEvent) => void>;
}

const createTestEventBus = (): TestEventBus => {
  const listeners: Array<(event: HomfyEvent) => void> = [];
  return {
    listeners,
    emit(event: HomfyEvent) {
      for (const l of listeners) l(event);
    },
  };
};

const propChanged = (
  objectName: string,
  property: string,
  oldValue: PropertyValue,
  newValue: PropertyValue,
): PropertyChangedEvent => ({
  type: "property_changed",
  source: "object",
  objectName,
  pluginId: "test",
  objectId: objectName,
  property,
  oldValue,
  newValue,
  timestamp: new Date().toISOString(),
});

const objEvent = (objectName: string, event: string): ObjectEvent => ({
  type: "object_event",
  objectName,
  pluginId: "test",
  objectId: objectName,
  event,
  attributes: {},
  timestamp: new Date().toISOString(),
});

// ── Tests ───────────────────────────────────────────────────

describe("TriggerEngine", () => {
  it("fires condition trigger on false→true transition", () => {
    const values: Record<string, PropertyValue> = { "door.open": false };
    const lookup = createMockLookup(values);
    const bus = createTestEventBus();

    const engine = createTriggerEngine(
      lookup,
      (l) => bus.listeners.push(l),
      () => {},
    );

    const fired: string[] = [];
    engine.onFired((triggerId) => fired.push(triggerId));
    engine.register("t1", "test-plugin", eq(boolRef("door", "open"), true));

    // Property changes to true → should fire
    values["door.open"] = true;
    bus.emit(propChanged("door", "open", false, true));

    expect(fired.length).toBe(1);
    expect(fired[0]).toBe("t1");
  });

  it("does not fire when condition stays true", () => {
    const values: Record<string, PropertyValue> = { "door.open": true };
    const lookup = createMockLookup(values);
    const bus = createTestEventBus();

    const engine = createTriggerEngine(
      lookup,
      (l) => bus.listeners.push(l),
      () => {},
    );

    const fired: string[] = [];
    engine.onFired((triggerId) => fired.push(triggerId));
    // Initial state is already true
    engine.register("t1", "test-plugin", eq(boolRef("door", "open"), true));

    // Property "changes" but condition stays true
    bus.emit(propChanged("door", "open", true, true));

    expect(fired.length).toBe(0);
  });

  it("does not fire when condition stays false", () => {
    const values: Record<string, PropertyValue> = { "door.open": false };
    const lookup = createMockLookup(values);
    const bus = createTestEventBus();

    const engine = createTriggerEngine(
      lookup,
      (l) => bus.listeners.push(l),
      () => {},
    );

    const fired: string[] = [];
    engine.onFired((triggerId) => fired.push(triggerId));
    engine.register("t1", "test-plugin", eq(boolRef("door", "open"), true));

    // Still false
    bus.emit(propChanged("door", "open", false, false));

    expect(fired.length).toBe(0);
  });

  it("fires event trigger on every matching event", () => {
    const lookup = createMockLookup({});
    const bus = createTestEventBus();

    const engine = createTriggerEngine(
      lookup,
      (l) => bus.listeners.push(l),
      () => {},
    );

    const fired: string[] = [];
    engine.onFired((triggerId) => fired.push(triggerId));
    engine.register("t1", "test-plugin", evtRef("switch", "singlePush"));

    bus.emit(objEvent("switch", "singlePush"));
    bus.emit(objEvent("switch", "singlePush"));

    expect(fired.length).toBe(2);
  });

  it("does not fire event trigger for non-matching events", () => {
    const lookup = createMockLookup({});
    const bus = createTestEventBus();

    const engine = createTriggerEngine(
      lookup,
      (l) => bus.listeners.push(l),
      () => {},
    );

    const fired: string[] = [];
    engine.onFired((triggerId) => fired.push(triggerId));
    engine.register("t1", "test-plugin", evtRef("switch", "singlePush"));

    bus.emit(objEvent("switch", "doublePush"));
    bus.emit(objEvent("other", "singlePush"));

    expect(fired.length).toBe(0);
  });

  it("compound condition: fires when all parts become true", () => {
    const values: Record<string, PropertyValue> = { "door.open": false, "window.open": false };
    const lookup = createMockLookup(values);
    const bus = createTestEventBus();

    const engine = createTriggerEngine(
      lookup,
      (l) => bus.listeners.push(l),
      () => {},
    );

    const fired: string[] = [];
    engine.onFired((triggerId) => fired.push(triggerId));
    engine.register(
      "t1",
      "test-plugin",
      and(eq(boolRef("door", "open"), true), eq(boolRef("window", "open"), true)),
    );

    // Only door opens — and() is still false
    values["door.open"] = true;
    bus.emit(propChanged("door", "open", false, true));
    expect(fired.length).toBe(0);

    // Window opens too — now and() is true
    values["window.open"] = true;
    bus.emit(propChanged("window", "open", false, true));
    expect(fired.length).toBe(1);
  });

  it("ignores irrelevant property changes", () => {
    const values: Record<string, PropertyValue> = { "door.open": false };
    const lookup = createMockLookup(values);
    const bus = createTestEventBus();

    const engine = createTriggerEngine(
      lookup,
      (l) => bus.listeners.push(l),
      () => {},
    );

    const fired: string[] = [];
    engine.onFired((triggerId) => fired.push(triggerId));
    engine.register("t1", "test-plugin", eq(boolRef("door", "open"), true));

    // Unrelated property change
    bus.emit(propChanged("light", "brightness", 0, 100));
    expect(fired.length).toBe(0);
  });

  it("unregisterAll removes all triggers for a plugin", () => {
    const values: Record<string, PropertyValue> = { "door.open": false };
    const lookup = createMockLookup(values);
    const bus = createTestEventBus();

    const engine = createTriggerEngine(
      lookup,
      (l) => bus.listeners.push(l),
      () => {},
    );

    const fired: string[] = [];
    engine.onFired((triggerId) => fired.push(triggerId));
    engine.register("t1", "my-plugin", eq(boolRef("door", "open"), true));

    engine.unregisterAll("my-plugin");

    values["door.open"] = true;
    bus.emit(propChanged("door", "open", false, true));
    expect(fired.length).toBe(0);
  });

  it("does not fire when property transitions from null (initialization)", () => {
    const values: Record<string, PropertyValue> = { "door.open": null };
    const lookup = createMockLookup(values);
    const bus = createTestEventBus();

    const engine = createTriggerEngine(
      lookup,
      (l) => bus.listeners.push(l),
      () => {},
    );

    const fired: string[] = [];
    engine.onFired((triggerId) => fired.push(triggerId));
    engine.register("t1", "test-plugin", eq(boolRef("door", "open"), true));

    // Property initializes from null → true (startup)
    values["door.open"] = true;
    bus.emit(propChanged("door", "open", null, true));
    expect(fired.length).toBe(0);
  });

  it("fires after initialization when value later changes false→true", () => {
    const values: Record<string, PropertyValue> = { "door.open": null };
    const lookup = createMockLookup(values);
    const bus = createTestEventBus();

    const engine = createTriggerEngine(
      lookup,
      (l) => bus.listeners.push(l),
      () => {},
    );

    const fired: string[] = [];
    engine.onFired((triggerId) => fired.push(triggerId));
    engine.register("t1", "test-plugin", eq(boolRef("door", "open"), true));

    // Initialization: null → true
    values["door.open"] = true;
    bus.emit(propChanged("door", "open", null, true));
    expect(fired.length).toBe(0);

    // Real change: true → false → true
    values["door.open"] = false;
    bus.emit(propChanged("door", "open", true, false));
    expect(fired.length).toBe(0);

    values["door.open"] = true;
    bus.emit(propChanged("door", "open", false, true));
    expect(fired.length).toBe(1);
  });

  it("does not fire compound condition when a property initializes from null", () => {
    const values: Record<string, PropertyValue> = { "door.open": false, "window.open": null };
    const lookup = createMockLookup(values);
    const bus = createTestEventBus();

    const engine = createTriggerEngine(
      lookup,
      (l) => bus.listeners.push(l),
      () => {},
    );

    const fired: string[] = [];
    engine.onFired((triggerId) => fired.push(triggerId));
    engine.register(
      "t1",
      "test-plugin",
      and(eq(boolRef("door", "open"), true), eq(boolRef("window", "open"), true)),
    );

    // door opens (real change, but compound still false because window is null)
    values["door.open"] = true;
    bus.emit(propChanged("door", "open", false, true));
    expect(fired.length).toBe(0);

    // window initializes from null → true (should not fire even though compound is now true)
    values["window.open"] = true;
    bus.emit(propChanged("window", "open", null, true));
    expect(fired.length).toBe(0);
  });
});

// ── Clock condition triggers (level-triggered) ──────────────

describe("TriggerEngine — clock conditions", () => {
  const clockRef: PropertyRef<string> = {
    __kind: "propertyRef",
    objectName: "clock",
    propertyName: "time",
    propertyType: "string",
  };

  it("fires clock_is on every matching tick (level-triggered)", () => {
    let currentTime = "2026-03-08 07:59:59";
    const lookup: PropertyLookup = {
      getObjectByName(name) {
        if (name !== "clock") return undefined;
        return { properties: new Map([["time", { value: currentTime as PropertyValue }]]) };
      },
    };
    const bus = createTestEventBus();

    const engine = createTriggerEngine(
      lookup,
      (l) => bus.listeners.push(l),
      () => {},
    );

    const fired: string[] = [];
    engine.onFired((triggerId) => fired.push(triggerId));

    const cond: ClockIsCondition = {
      __kind: "clock_is",
      ref: clockRef,
      matcher: { hour: 8, minute: 0, second: 0 },
    };
    engine.register("t1", "test-plugin", cond);

    // 07:59:59 → doesn't match
    bus.emit(propChanged("clock", "time", "2026-03-08 07:59:58", currentTime));
    expect(fired.length).toBe(0);

    // 08:00:00 → matches, fires
    currentTime = "2026-03-08 08:00:00";
    bus.emit(propChanged("clock", "time", "2026-03-08 07:59:59", currentTime));
    expect(fired.length).toBe(1);

    // 08:00:01 → doesn't match
    currentTime = "2026-03-08 08:00:01";
    bus.emit(propChanged("clock", "time", "2026-03-08 08:00:00", currentTime));
    expect(fired.length).toBe(1);
  });

  it("fires clock_is with empty matcher every tick", () => {
    let currentTime = "2026-03-08 08:00:00";
    const lookup: PropertyLookup = {
      getObjectByName(name) {
        if (name !== "clock") return undefined;
        return { properties: new Map([["time", { value: currentTime as PropertyValue }]]) };
      },
    };
    const bus = createTestEventBus();

    const engine = createTriggerEngine(
      lookup,
      (l) => bus.listeners.push(l),
      () => {},
    );

    const fired: string[] = [];
    engine.onFired((triggerId) => fired.push(triggerId));

    const cond: ClockIsCondition = { __kind: "clock_is", ref: clockRef, matcher: {} };
    engine.register("t1", "test-plugin", cond);

    // Tick 1
    const prev1 = currentTime;
    currentTime = "2026-03-08 08:00:01";
    bus.emit(propChanged("clock", "time", prev1, currentTime));
    expect(fired.length).toBe(1);

    // Tick 2
    const prev2 = currentTime;
    currentTime = "2026-03-08 08:00:02";
    bus.emit(propChanged("clock", "time", prev2, currentTime));
    expect(fired.length).toBe(2);

    // Tick 3
    const prev3 = currentTime;
    currentTime = "2026-03-08 08:00:03";
    bus.emit(propChanged("clock", "time", prev3, currentTime));
    expect(fired.length).toBe(3);
  });

  it("fires clock_cron on every matching tick", () => {
    let currentTime = "2026-03-08 07:59:59";
    const lookup: PropertyLookup = {
      getObjectByName(name) {
        if (name !== "clock") return undefined;
        return { properties: new Map([["time", { value: currentTime as PropertyValue }]]) };
      },
    };
    const bus = createTestEventBus();

    const engine = createTriggerEngine(
      lookup,
      (l) => bus.listeners.push(l),
      () => {},
    );

    const fired: string[] = [];
    engine.onFired((triggerId) => fired.push(triggerId));

    const cond: ClockCronCondition = {
      __kind: "clock_cron",
      ref: clockRef,
      expression: "0 8 * * *", // minute 0, hour 8 → matches at 08:00:00
    };
    engine.register("t1", "test-plugin", cond);

    // 07:59:59 → no match
    bus.emit(propChanged("clock", "time", "2026-03-08 07:59:58", currentTime));
    expect(fired.length).toBe(0);

    // 08:00:00 → matches
    currentTime = "2026-03-08 08:00:00";
    bus.emit(propChanged("clock", "time", "2026-03-08 07:59:59", currentTime));
    expect(fired.length).toBe(1);

    // 08:00:01 → no match (second 1 ≠ 0 for 5-field cron)
    currentTime = "2026-03-08 08:00:01";
    bus.emit(propChanged("clock", "time", "2026-03-08 08:00:00", currentTime));
    expect(fired.length).toBe(1);
  });
});
