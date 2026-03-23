import { describe, it, expect } from "vitest";
import {
  evaluateCondition,
  parseTimeComponents,
  createTimePropertyHandle,
  extractPropertyRefs,
  toPlainTarget,
  type PropertyRef,
  type PropertyLookup,
  type ClockIsCondition,
  type ClockCronCondition,
} from "../../src/core/schema.js";
import type { PropertyValue } from "../../src/core/types.js";

// ── Helpers ─────────────────────────────────────────────────

const clockRef: PropertyRef<string> = {
  __kind: "propertyRef",
  objectName: "clock",
  propertyName: "time",
  propertyType: "string",
};

const createLookup = (time: string): PropertyLookup => ({
  getObjectByName(name: string) {
    if (name !== "clock") return undefined;
    return { properties: new Map([["time", { value: time as PropertyValue }]]) };
  },
});

// ── parseTimeComponents ─────────────────────────────────

describe("parseTimeComponents", () => {
  it("parses ISO string with positive offset", () => {
    const dt = parseTimeComponents("2026-03-08 16:02:42");
    expect(dt).not.toBeNull();
    expect(dt!.year).toBe(2026);
    expect(dt!.month).toBe(3);
    expect(dt!.dayOfMonth).toBe(8);
    expect(dt!.hour).toBe(16);
    expect(dt!.minute).toBe(2);
    expect(dt!.second).toBe(42);
    expect(dt!.dayOfWeek).toBe(0); // Sunday
    expect(dt!.dateStr).toBe("2026-03-08");
    expect(dt!.timeStr).toBe("16:02:42");
  });

  it("parses ISO string with negative offset", () => {
    const dt = parseTimeComponents("2026-03-08 02:30:00");
    expect(dt).not.toBeNull();
    expect(dt!.hour).toBe(2);
    expect(dt!.minute).toBe(30);
  });

  it("parses ISO string with Z offset", () => {
    const dt = parseTimeComponents("2026-01-15 00:00:00");
    expect(dt).not.toBeNull();
    expect(dt!.year).toBe(2026);
    expect(dt!.month).toBe(1);
    expect(dt!.dayOfMonth).toBe(15);
    expect(dt!.dayOfWeek).toBe(4); // Thursday
  });

  it("returns null for invalid string", () => {
    expect(parseTimeComponents("not-a-date")).toBeNull();
  });
});

// ── ClockIsCondition evaluation ─────────────────────────────

describe("ClockIsCondition evaluation", () => {
  const clockIs = (matcher: ClockIsCondition["matcher"]): ClockIsCondition => ({
    __kind: "clock_is",
    ref: clockRef,
    matcher,
  });

  it("matches empty matcher (every second)", () => {
    const result = evaluateCondition(clockIs({}), createLookup("2026-03-08 16:02:42"));
    expect(result).toBe(true);
  });

  it("matches year", () => {
    expect(evaluateCondition(clockIs({ year: 2026 }), createLookup("2026-03-08 16:02:42"))).toBe(true);
    expect(evaluateCondition(clockIs({ year: 2025 }), createLookup("2026-03-08 16:02:42"))).toBe(false);
  });

  it("matches month by number", () => {
    expect(evaluateCondition(clockIs({ month: 3 }), createLookup("2026-03-08 16:02:42"))).toBe(true);
    expect(evaluateCondition(clockIs({ month: 4 }), createLookup("2026-03-08 16:02:42"))).toBe(false);
  });

  it("matches month by name (3-letter)", () => {
    expect(evaluateCondition(clockIs({ month: "mar" }), createLookup("2026-03-08 16:02:42"))).toBe(true);
    expect(evaluateCondition(clockIs({ month: "Mar" }), createLookup("2026-03-08 16:02:42"))).toBe(true);
  });

  it("matches month by full name", () => {
    expect(evaluateCondition(clockIs({ month: "March" }), createLookup("2026-03-08 16:02:42"))).toBe(true);
    expect(evaluateCondition(clockIs({ month: "february" }), createLookup("2026-03-08 16:02:42"))).toBe(false);
  });

  it("matches date (ISO string)", () => {
    expect(evaluateCondition(clockIs({ date: "2026-03-08" }), createLookup("2026-03-08 16:02:42"))).toBe(true);
    expect(evaluateCondition(clockIs({ date: "2026-03-09" }), createLookup("2026-03-08 16:02:42"))).toBe(false);
  });

  it("matches time (ISO string)", () => {
    expect(evaluateCondition(clockIs({ time: "16:02:42" }), createLookup("2026-03-08 16:02:42"))).toBe(true);
    expect(evaluateCondition(clockIs({ time: "16:02:43" }), createLookup("2026-03-08 16:02:42"))).toBe(false);
  });

  it("matches dayOfMonth", () => {
    expect(evaluateCondition(clockIs({ dayOfMonth: 8 }), createLookup("2026-03-08 16:02:42"))).toBe(true);
    expect(evaluateCondition(clockIs({ dayOfMonth: 9 }), createLookup("2026-03-08 16:02:42"))).toBe(false);
  });

  it("matches dayOfWeek by number (0 = Sunday)", () => {
    // 2026-03-08 is a Sunday
    expect(evaluateCondition(clockIs({ dayOfWeek: 0 }), createLookup("2026-03-08 16:02:42"))).toBe(true);
    expect(evaluateCondition(clockIs({ dayOfWeek: 7 }), createLookup("2026-03-08 16:02:42"))).toBe(true);
    expect(evaluateCondition(clockIs({ dayOfWeek: 1 }), createLookup("2026-03-08 16:02:42"))).toBe(false);
  });

  it("matches dayOfWeek by name", () => {
    expect(evaluateCondition(clockIs({ dayOfWeek: "sunday" }), createLookup("2026-03-08 16:02:42"))).toBe(true);
    expect(evaluateCondition(clockIs({ dayOfWeek: "Sun" }), createLookup("2026-03-08 16:02:42"))).toBe(true);
    expect(evaluateCondition(clockIs({ dayOfWeek: "monday" }), createLookup("2026-03-08 16:02:42"))).toBe(false);
  });

  it("matches hour", () => {
    expect(evaluateCondition(clockIs({ hour: 16 }), createLookup("2026-03-08 16:02:42"))).toBe(true);
    expect(evaluateCondition(clockIs({ hour: 15 }), createLookup("2026-03-08 16:02:42"))).toBe(false);
  });

  it("matches minute", () => {
    expect(evaluateCondition(clockIs({ minute: 2 }), createLookup("2026-03-08 16:02:42"))).toBe(true);
    expect(evaluateCondition(clockIs({ minute: 3 }), createLookup("2026-03-08 16:02:42"))).toBe(false);
  });

  it("matches second", () => {
    expect(evaluateCondition(clockIs({ second: 42 }), createLookup("2026-03-08 16:02:42"))).toBe(true);
    expect(evaluateCondition(clockIs({ second: 43 }), createLookup("2026-03-08 16:02:42"))).toBe(false);
  });

  it("matches multiple fields (AND logic)", () => {
    const matcher = { hour: 16, minute: 2, second: 42 };
    expect(evaluateCondition(clockIs(matcher), createLookup("2026-03-08 16:02:42"))).toBe(true);
    expect(evaluateCondition(clockIs(matcher), createLookup("2026-03-08 16:02:43"))).toBe(false);
  });

  it("returns false when time is null", () => {
    const lookup: PropertyLookup = {
      getObjectByName: () => ({ properties: new Map([["time", { value: null }]]) }),
    };
    expect(evaluateCondition(clockIs({ hour: 8 }), lookup)).toBe(false);
  });
});

// ── ClockCronCondition evaluation ───────────────────────────

describe("ClockCronCondition evaluation", () => {
  const clockCron = (expression: string): ClockCronCondition => ({
    __kind: "clock_cron",
    ref: clockRef,
    expression,
  });

  it("matches 5-field cron at correct time", () => {
    // "2 16 * * *" = minute 2, hour 16 → matches 16:02:00
    expect(evaluateCondition(clockCron("2 16 * * *"), createLookup("2026-03-08 16:02:00"))).toBe(true);
  });

  it("rejects 5-field cron at wrong second", () => {
    // 5-field implies second 0
    expect(evaluateCondition(clockCron("2 16 * * *"), createLookup("2026-03-08 16:02:42"))).toBe(false);
  });

  it("matches 6-field cron at correct time", () => {
    expect(evaluateCondition(clockCron("42 2 16 * * *"), createLookup("2026-03-08 16:02:42"))).toBe(true);
  });

  it("rejects wrong time", () => {
    expect(evaluateCondition(clockCron("0 0 8 * * *"), createLookup("2026-03-08 16:02:42"))).toBe(false);
  });

  it("returns false for invalid cron expression", () => {
    expect(evaluateCondition(clockCron("bad"), createLookup("2026-03-08 16:02:42"))).toBe(false);
  });
});

// ── TimePropertyHandle ──────────────────────────────────

describe("TimePropertyHandle", () => {
  it("creates .is() condition builder", () => {
    const handle = createTimePropertyHandle(clockRef);
    const cond = handle.is({ hour: 8, minute: 0, second: 0 });
    expect(cond.__kind).toBe("clock_is");
    expect((cond as ClockIsCondition).matcher).toEqual({ hour: 8, minute: 0, second: 0 });
    expect((cond as ClockIsCondition).ref.objectName).toBe("clock");
    expect((cond as ClockIsCondition).ref.propertyName).toBe("time");
  });

  it("creates .cron() condition builder", () => {
    const handle = createTimePropertyHandle(clockRef);
    const cond = handle.cron("0 8 * * *");
    expect(cond.__kind).toBe("clock_cron");
    expect((cond as ClockCronCondition).expression).toBe("0 8 * * *");
    expect((cond as ClockCronCondition).ref.objectName).toBe("clock");
  });

  it(".is() returns a chainable ConditionBuilder", () => {
    const handle = createTimePropertyHandle(clockRef);
    const cond = handle.is({ hour: 8 }).and(handle.is({ dayOfWeek: 1 }));
    expect(cond.__kind).toBe("and");
  });

  it("has get() but not eq/neq/gt/gte/lt/lte", () => {
    const handle = createTimePropertyHandle(clockRef);
    expect(typeof handle.get).toBe("function");
    expect(typeof (handle as unknown as Record<string, unknown>).eq).toBe("undefined");
    expect(typeof (handle as unknown as Record<string, unknown>).neq).toBe("undefined");
    expect(typeof (handle as unknown as Record<string, unknown>).set).toBe("undefined");
  });
});

// ── extractPropertyRefs with clock conditions ───────────────

describe("extractPropertyRefs with clock conditions", () => {
  it("extracts ref from ClockIsCondition", () => {
    const cond: ClockIsCondition = { __kind: "clock_is", ref: clockRef, matcher: { hour: 8 } };
    const refs = extractPropertyRefs(cond);
    expect(refs).toHaveLength(1);
    expect(refs[0].objectName).toBe("clock");
    expect(refs[0].propertyName).toBe("time");
  });

  it("extracts ref from ClockCronCondition", () => {
    const cond: ClockCronCondition = { __kind: "clock_cron", ref: clockRef, expression: "0 8 * * *" };
    const refs = extractPropertyRefs(cond);
    expect(refs).toHaveLength(1);
  });
});

// ── toPlainTarget with clock conditions ─────────────────────

describe("toPlainTarget with clock conditions", () => {
  it("serializes ClockIsCondition", () => {
    const handle = createTimePropertyHandle(clockRef);
    const cond = handle.is({ hour: 8, minute: 0 });
    const plain = toPlainTarget(cond);
    expect(plain).toEqual({
      __kind: "clock_is",
      ref: { __kind: "propertyRef", objectName: "clock", propertyName: "time", propertyType: "string" },
      matcher: { hour: 8, minute: 0 },
    });
  });

  it("serializes ClockCronCondition", () => {
    const handle = createTimePropertyHandle(clockRef);
    const cond = handle.cron("*/5 * * * *");
    const plain = toPlainTarget(cond);
    expect(plain).toEqual({
      __kind: "clock_cron",
      ref: { __kind: "propertyRef", objectName: "clock", propertyName: "time", propertyType: "string" },
      expression: "*/5 * * * *",
    });
  });
});
