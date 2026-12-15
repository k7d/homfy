import { describe, it, expect } from "vitest";
import {
  eq,
  neq,
  gt,
  gte,
  lt,
  lte,
  and,
  or,
  not,
  evaluateCondition,
  extractPropertyRefs,
  buildSchema,
  isPropertyRef,
  isPropertyHandle,
  isEventRef,
  isCondition,
  wrapCondition,
  createPropertyHandle,
  _setSchemaRuntime,
  type PropertyRef,
  type PropertyHandle,
  type EventRef,
  type PropertyLookup,
} from "../../src/core/schema.js";
import type { PropertyValue } from "../../src/core/types.js";

// ── Helpers ─────────────────────────────────────────────────

const boolRef = (objectName: string, propertyName: string): PropertyRef<boolean> => ({
  __kind: "propertyRef",
  objectName,
  propertyName,
  propertyType: "boolean",
});

const numRef = (objectName: string, propertyName: string): PropertyRef<number> => ({
  __kind: "propertyRef",
  objectName,
  propertyName,
  propertyType: "integer",
});

const strRef = (objectName: string, propertyName: string): PropertyRef<string> => ({
  __kind: "propertyRef",
  objectName,
  propertyName,
  propertyType: "string",
});

const evtRef = (objectName: string, eventName: string): EventRef => ({
  __kind: "eventRef",
  objectName,
  eventName,
});

/** Create a mock PropertyLookup from a flat map of "objectName.propertyName" → value. */
const mockLookup = (values: Record<string, PropertyValue>): PropertyLookup => ({
  getObjectByName(name: string) {
    const props = new Map<string, { value: PropertyValue }>();
    for (const [k, v] of Object.entries(values)) {
      const [objName, propName] = k.split(".", 2);
      if (objName === name) {
        props.set(propName, { value: v });
      }
    }
    return props.size > 0 ? { properties: props } : undefined;
  },
});

// ── Type guards ─────────────────────────────────────────────

describe("type guards", () => {
  it("isPropertyRef matches PropertyRef and PropertyHandle", () => {
    expect(isPropertyRef(boolRef("a", "b"))).toBe(true);
    const handle = createPropertyHandle(boolRef("a", "b"));
    expect(isPropertyRef(handle)).toBe(true);
    expect(isPropertyRef(evtRef("a", "b"))).toBe(false);
    expect(isPropertyRef({ __kind: "other" })).toBe(false);
    expect(isPropertyRef(null)).toBe(false);
    expect(isPropertyRef("stop")).toBe(false);
  });

  it("isPropertyHandle", () => {
    const handle = createPropertyHandle(boolRef("a", "b"));
    expect(isPropertyHandle(handle)).toBe(true);
    expect(isPropertyHandle(boolRef("a", "b"))).toBe(false);
    expect(isPropertyHandle(null)).toBe(false);
  });

  it("isEventRef", () => {
    expect(isEventRef(evtRef("a", "b"))).toBe(true);
    expect(isEventRef(boolRef("a", "b"))).toBe(false);
    expect(isEventRef(null)).toBe(false);
  });

  it("isCondition matches both plain conditions and ConditionBuilder", () => {
    expect(isCondition(eq(boolRef("a", "b"), true))).toBe(true);
    expect(isCondition(and(eq(boolRef("a", "b"), true)))).toBe(true);
    const handle = createPropertyHandle(boolRef("a", "b"));
    expect(isCondition(handle.eq(true))).toBe(true);
    expect(isCondition(evtRef("a", "b"))).toBe(false);
    expect(isCondition({ __kind: "propertyRef" })).toBe(false);
  });
});

// ── ConditionBuilder chaining ───────────────────────────────

describe("ConditionBuilder", () => {
  it("wrapCondition adds and/or/not methods", () => {
    const c = wrapCondition({ __kind: "eq", ref: boolRef("a", "b"), value: true });
    expect(typeof c.and).toBe("function");
    expect(typeof c.or).toBe("function");
    expect(typeof c.not).toBe("function");
    expect(c.__kind).toBe("eq");
  });

  it(".and() creates an AndCondition", () => {
    const c1 = eq(boolRef("door", "open"), true);
    const c2 = gte(strRef("clock", "time"), "20:00:00");
    const combined = c1.and(c2);
    expect(combined.__kind).toBe("and");
    expect(isCondition(combined)).toBe(true);
  });

  it(".or() creates an OrCondition", () => {
    const c1 = eq(boolRef("door", "open"), true);
    const c2 = eq(boolRef("window", "open"), true);
    const combined = c1.or(c2);
    expect(combined.__kind).toBe("or");
    expect(isCondition(combined)).toBe(true);
  });

  it(".not() creates a NotCondition", () => {
    const c = eq(boolRef("door", "open"), true).not();
    expect(c.__kind).toBe("not");
    expect(isCondition(c)).toBe(true);
  });

  it("chained conditions evaluate correctly", () => {
    const lookup = mockLookup({ "door.open": true, "clock.time": "21:00:00" });
    const cond = eq(boolRef("door", "open"), true).and(gte(strRef("clock", "time"), "20:00:00"));
    expect(evaluateCondition(cond, lookup)).toBe(true);
  });

  it("variadic .and() with multiple conditions", () => {
    const lookup = mockLookup({ "door.open": true, "clock.time": "21:00:00", "sensor.temp": 25 });
    const cond = eq(boolRef("door", "open"), true).and(
      gte(strRef("clock", "time"), "20:00:00"),
      gt(numRef("sensor", "temp"), 20),
    );
    expect(evaluateCondition(cond, lookup)).toBe(true);
  });

  it("standalone functions return ConditionBuilder", () => {
    const c = eq(boolRef("a", "b"), true);
    // Should have chaining methods
    expect(typeof c.and).toBe("function");
    expect(typeof c.or).toBe("function");
    expect(typeof c.not).toBe("function");
  });
});

// ── PropertyHandle ──────────────────────────────────────────

describe("PropertyHandle", () => {
  it("has condition builder methods", () => {
    const handle = createPropertyHandle(boolRef("door", "open"));
    expect(typeof handle.eq).toBe("function");
    expect(typeof handle.neq).toBe("function");
    expect(typeof handle.get).toBe("function");
    expect(typeof handle.set).toBe("function");
  });

  it(".eq() creates an eq condition", () => {
    const handle = createPropertyHandle(boolRef("door", "open"));
    const cond = handle.eq(true);
    expect(cond.__kind).toBe("eq");
    expect(isCondition(cond)).toBe(true);
    // Should have chaining methods
    expect(typeof cond.and).toBe("function");
  });

  it(".neq() creates a neq condition", () => {
    const handle = createPropertyHandle(boolRef("door", "open"));
    const cond = handle.neq(false);
    expect(cond.__kind).toBe("neq");
  });

  it(".gt/.gte/.lt/.lte create comparison conditions", () => {
    const handle = createPropertyHandle(numRef("sensor", "temp"));
    expect(handle.gt(20).__kind).toBe("gt");
    expect(handle.gte(20).__kind).toBe("gte");
    expect(handle.lt(20).__kind).toBe("lt");
    expect(handle.lte(20).__kind).toBe("lte");
  });

  it("conditions from handles evaluate correctly", () => {
    const handle = createPropertyHandle(boolRef("door", "open"));
    const lookup = mockLookup({ "door.open": true });
    expect(evaluateCondition(handle.eq(true), lookup)).toBe(true);
    expect(evaluateCondition(handle.eq(false), lookup)).toBe(false);
  });

  it("fluent chaining: handle.eq().and(handle.gte())", () => {
    const door = createPropertyHandle(boolRef("door", "open"));
    const clock = createPropertyHandle(strRef("clock", "time"));

    const cond = door.eq(true).and(clock.gte("20:00:00"));
    const lookup = mockLookup({ "door.open": true, "clock.time": "21:00:00" });
    expect(evaluateCondition(cond, lookup)).toBe(true);
  });

  it("preserves PropertyRef fields", () => {
    const handle = createPropertyHandle(boolRef("door", "open"));
    expect(handle.__kind).toBe("propertyRef");
    expect(handle.objectName).toBe("door");
    expect(handle.propertyName).toBe("open");
    expect(handle.propertyType).toBe("boolean");
  });

  it(".get() throws without runtime", () => {
    _setSchemaRuntime(null);
    const handle = createPropertyHandle(boolRef("door", "open"));
    expect(() => handle.get()).toThrow("Schema runtime not initialized");
  });

  it(".set() throws without runtime", () => {
    _setSchemaRuntime(null);
    const handle = createPropertyHandle(boolRef("door", "open"));
    expect(() => handle.set(true)).toThrow("Schema runtime not initialized");
  });

  it(".get() reads from runtime", () => {
    _setSchemaRuntime({
      get: (obj, prop) => (obj === "door" && prop === "open" ? true : null),
      set: () => {},
    });
    const handle = createPropertyHandle(boolRef("door", "open"));
    expect(handle.get()).toBe(true);
    _setSchemaRuntime(null);
  });

  it(".set() delegates to runtime", () => {
    const calls: Array<[string, string, unknown]> = [];
    _setSchemaRuntime({
      get: () => null,
      set: (obj, prop, val) => {
        calls.push([obj, prop, val]);
      },
    });
    const handle = createPropertyHandle(boolRef("door", "open"));
    handle.set(true);
    expect(calls).toEqual([["door", "open", true]]);
    _setSchemaRuntime(null);
  });
});

// ── Condition evaluation ────────────────────────────────────

describe("evaluateCondition", () => {
  it("eq: matches when equal", () => {
    const lookup = mockLookup({ "door.open": true });
    expect(evaluateCondition(eq(boolRef("door", "open"), true), lookup)).toBe(true);
  });

  it("eq: does not match when different", () => {
    const lookup = mockLookup({ "door.open": false });
    expect(evaluateCondition(eq(boolRef("door", "open"), true), lookup)).toBe(false);
  });

  it("eq: null property does not match non-null", () => {
    const lookup = mockLookup({});
    expect(evaluateCondition(eq(boolRef("door", "open"), true), lookup)).toBe(false);
  });

  it("neq: matches when different", () => {
    const lookup = mockLookup({ "door.open": false });
    expect(evaluateCondition(neq(boolRef("door", "open"), true), lookup)).toBe(true);
  });

  it("gt: numeric comparison", () => {
    const lookup = mockLookup({ "sensor.temp": 25 });
    expect(evaluateCondition(gt(numRef("sensor", "temp"), 20), lookup)).toBe(true);
    expect(evaluateCondition(gt(numRef("sensor", "temp"), 25), lookup)).toBe(false);
    expect(evaluateCondition(gt(numRef("sensor", "temp"), 30), lookup)).toBe(false);
  });

  it("gte: numeric comparison", () => {
    const lookup = mockLookup({ "sensor.temp": 25 });
    expect(evaluateCondition(gte(numRef("sensor", "temp"), 25), lookup)).toBe(true);
    expect(evaluateCondition(gte(numRef("sensor", "temp"), 20), lookup)).toBe(true);
    expect(evaluateCondition(gte(numRef("sensor", "temp"), 30), lookup)).toBe(false);
  });

  it("lt / lte: numeric comparison", () => {
    const lookup = mockLookup({ "sensor.temp": 10 });
    expect(evaluateCondition(lt(numRef("sensor", "temp"), 20), lookup)).toBe(true);
    expect(evaluateCondition(lt(numRef("sensor", "temp"), 10), lookup)).toBe(false);
    expect(evaluateCondition(lte(numRef("sensor", "temp"), 10), lookup)).toBe(true);
  });

  it("gte: string comparison", () => {
    const lookup = mockLookup({ "clock.time": "21:00:00" });
    expect(evaluateCondition(gte(strRef("clock", "time"), "20:00:00"), lookup)).toBe(true);
    expect(evaluateCondition(gte(strRef("clock", "time"), "22:00:00"), lookup)).toBe(false);
  });

  it("and: all conditions must be true", () => {
    const lookup = mockLookup({ "door.open": true, "clock.time": "21:00:00" });
    const cond = and(eq(boolRef("door", "open"), true), gte(strRef("clock", "time"), "20:00:00"));
    expect(evaluateCondition(cond, lookup)).toBe(true);
  });

  it("and: fails when one condition is false", () => {
    const lookup = mockLookup({ "door.open": false, "clock.time": "21:00:00" });
    const cond = and(eq(boolRef("door", "open"), true), gte(strRef("clock", "time"), "20:00:00"));
    expect(evaluateCondition(cond, lookup)).toBe(false);
  });

  it("or: at least one condition must be true", () => {
    const lookup = mockLookup({ "door.open": false, "window.open": true });
    const cond = or(eq(boolRef("door", "open"), true), eq(boolRef("window", "open"), true));
    expect(evaluateCondition(cond, lookup)).toBe(true);
  });

  it("or: fails when all conditions are false", () => {
    const lookup = mockLookup({ "door.open": false, "window.open": false });
    const cond = or(eq(boolRef("door", "open"), true), eq(boolRef("window", "open"), true));
    expect(evaluateCondition(cond, lookup)).toBe(false);
  });

  it("not: negates the condition", () => {
    const lookup = mockLookup({ "door.open": false });
    expect(evaluateCondition(not(eq(boolRef("door", "open"), true)), lookup)).toBe(true);
    expect(evaluateCondition(not(eq(boolRef("door", "open"), false)), lookup)).toBe(false);
  });

  it("null values: gt/gte/lt/lte return false", () => {
    const lookup = mockLookup({});
    expect(evaluateCondition(gt(numRef("x", "y"), 0), lookup)).toBe(false);
    expect(evaluateCondition(gte(numRef("x", "y"), 0), lookup)).toBe(false);
    expect(evaluateCondition(lt(numRef("x", "y"), 0), lookup)).toBe(false);
    expect(evaluateCondition(lte(numRef("x", "y"), 0), lookup)).toBe(false);
  });
});

// ── extractPropertyRefs ─────────────────────────────────────

describe("extractPropertyRefs", () => {
  it("extracts refs from simple condition", () => {
    const ref = boolRef("door", "open");
    const refs = extractPropertyRefs(eq(ref, true));
    expect(refs.length).toBe(1);
    expect(refs[0].objectName).toBe("door");
    expect(refs[0].propertyName).toBe("open");
  });

  it("extracts refs from compound condition", () => {
    const r1 = boolRef("door", "open");
    const r2 = strRef("clock", "time");
    const cond = and(eq(r1, true), gte(r2, "20:00:00"));
    const refs = extractPropertyRefs(cond);
    expect(refs.length).toBe(2);
  });

  it("extracts refs from chained ConditionBuilder", () => {
    const door = createPropertyHandle(boolRef("door", "open"));
    const clock = createPropertyHandle(strRef("clock", "time"));
    const cond = door.eq(true).and(clock.gte("20:00:00"));
    const refs = extractPropertyRefs(cond);
    expect(refs.length).toBe(2);
  });

  it("returns empty for event ref", () => {
    const refs = extractPropertyRefs(evtRef("switch", "pressed"));
    expect(refs.length).toBe(0);
  });

  it("extracts refs through not", () => {
    const ref = numRef("sensor", "temp");
    const refs = extractPropertyRefs(not(gt(ref, 30)));
    expect(refs.length).toBe(1);
    expect(refs[0].propertyName).toBe("temp");
  });
});

// ── buildSchema ─────────────────────────────────────────────

describe("buildSchema", () => {
  it("builds PropertyHandle entries for flat properties", () => {
    const registry = {
      getAllObjects: () => [
        {
          name: "light",
          properties: new Map([
            ["on", { type: "boolean" as const }],
            ["brightness", { type: "integer" as const }],
          ]),
          events: new Map(),
          actions: new Map(),
        },
      ],
    };

    const schema = buildSchema(registry);
    expect(schema.light).toBeTruthy();
    expect(isPropertyRef(schema.light.on)).toBe(true);
    expect(isPropertyHandle(schema.light.on)).toBe(true);

    const on = schema.light.on as PropertyHandle<boolean>;
    expect(on.objectName).toBe("light");
    expect(on.propertyName).toBe("on");
    expect(on.propertyType).toBe("boolean");
    expect(typeof on.eq).toBe("function");
    expect(typeof on.get).toBe("function");
    expect(typeof on.set).toBe("function");

    expect(isPropertyHandle(schema.light.brightness)).toBe(true);
  });

  it("nests dot-separated properties as PropertyHandles", () => {
    const registry = {
      getAllObjects: () => [
        {
          name: "device",
          properties: new Map([
            ["output0.on", { type: "boolean" as const }],
            ["output0.power", { type: "float" as const }],
            ["output1.on", { type: "boolean" as const }],
          ]),
          events: new Map(),
          actions: new Map(),
        },
      ],
    };

    const schema = buildSchema(registry);
    const dev = schema.device as Record<string, any>;
    expect(dev.output0).toBeTruthy();
    expect(isPropertyRef(dev.output0)).toBe(false); // it's a branch
    expect(isPropertyHandle(dev.output0.on)).toBe(true);
    expect((dev.output0.on as PropertyHandle).propertyName).toBe("output0.on");
    expect(isPropertyHandle(dev.output0.power)).toBe(true);
    expect(isPropertyHandle(dev.output1.on)).toBe(true);
  });

  it("includes events", () => {
    const registry = {
      getAllObjects: () => [
        {
          name: "sw",
          properties: new Map([["state", { type: "boolean" as const }]]),
          events: new Map([["singlePush", {}]]),
          actions: new Map(),
        },
      ],
    };

    const schema = buildSchema(registry);
    expect(isEventRef(schema.sw.singlePush)).toBe(true);
    expect((schema.sw.singlePush as EventRef).eventName).toBe("singlePush");
  });

  it("nests dot-separated events", () => {
    const registry = {
      getAllObjects: () => [
        {
          name: "sw",
          properties: new Map(),
          events: new Map([
            ["input0.singlePush", {}],
            ["input0.doublePush", {}],
          ]),
          actions: new Map(),
        },
      ],
    };

    const schema = buildSchema(registry);
    const sw = schema.sw as Record<string, any>;
    expect(sw.input0).toBeTruthy();
    expect(isEventRef(sw.input0.singlePush)).toBe(true);
    expect((sw.input0.singlePush as EventRef).eventName).toBe("input0.singlePush");
  });

  it("schema PropertyHandles produce evaluable conditions", () => {
    const registry = {
      getAllObjects: () => [
        {
          name: "door",
          properties: new Map([["open", { type: "boolean" as const }]]),
          events: new Map(),
          actions: new Map(),
        },
        {
          name: "sensor",
          properties: new Map([["time", { type: "string" as const }]]),
          events: new Map(),
          actions: new Map(),
        },
      ],
    };

    const schema = buildSchema(registry);
    const doorOpen = schema.door.open as PropertyHandle<boolean>;
    const sensorTime = schema.sensor.time as PropertyHandle<string>;

    // Fluent condition: $.door.open.eq(true).and($.sensor.time.gte("20:00:00"))
    const cond = doorOpen.eq(true).and(sensorTime.gte("20:00:00"));

    const lookup = mockLookup({ "door.open": true, "sensor.time": "21:00:00" });
    expect(evaluateCondition(cond, lookup)).toBe(true);

    const lookup2 = mockLookup({ "door.open": true, "sensor.time": "19:00:00" });
    expect(evaluateCondition(cond, lookup2)).toBe(false);
  });
});
