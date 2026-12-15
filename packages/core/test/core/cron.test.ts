import { describe, it, expect } from "vitest";
import { parseCron, matchesCron } from "../../src/core/cron.js";

describe("parseCron", () => {
  it("parses 5-field expression", () => {
    const fields = parseCron("0 8 * * *");
    expect(fields.seconds).toEqual(new Set([0]));
    expect(fields.minutes).toEqual(new Set([0]));
    expect(fields.hours).toEqual(new Set([8]));
    expect(fields.daysOfMonth.size).toBe(31);
    expect(fields.months.size).toBe(12);
    expect(fields.daysOfWeek.size).toBe(7);
  });

  it("parses 6-field expression", () => {
    const fields = parseCron("30 0 8 * * *");
    expect(fields.seconds).toEqual(new Set([30]));
    expect(fields.minutes).toEqual(new Set([0]));
    expect(fields.hours).toEqual(new Set([8]));
  });

  it("parses ranges", () => {
    const fields = parseCron("0 9-17 * * 1-5");
    expect(fields.hours).toEqual(new Set([9, 10, 11, 12, 13, 14, 15, 16, 17]));
    expect(fields.daysOfWeek).toEqual(new Set([1, 2, 3, 4, 5]));
  });

  it("parses step expressions", () => {
    const fields = parseCron("*/15 * * * *");
    expect(fields.minutes).toEqual(new Set([0, 15, 30, 45]));
  });

  it("parses comma-separated values", () => {
    const fields = parseCron("0 8,12,18 * * *");
    expect(fields.hours).toEqual(new Set([8, 12, 18]));
  });

  it("normalizes day-of-week 7 to 0 (Sunday)", () => {
    const fields = parseCron("0 0 * * 7");
    expect(fields.daysOfWeek).toEqual(new Set([0]));
  });

  it("parses range with step", () => {
    const fields = parseCron("0 8-20/4 * * *");
    expect(fields.hours).toEqual(new Set([8, 12, 16, 20]));
  });

  it("throws on invalid field count", () => {
    expect(() => parseCron("0 0 *")).toThrow("expected 5 or 6 fields");
  });

  it("throws on out-of-range value", () => {
    expect(() => parseCron("0 25 * * *")).toThrow();
  });
});

describe("matchesCron", () => {
  it("matches exact time", () => {
    const fields = parseCron("0 8 * * *");
    expect(matchesCron(fields, { second: 0, minute: 0, hour: 8, dayOfMonth: 1, month: 1, dayOfWeek: 3 })).toBe(true);
  });

  it("rejects non-matching time", () => {
    const fields = parseCron("0 8 * * *");
    expect(matchesCron(fields, { second: 0, minute: 0, hour: 9, dayOfMonth: 1, month: 1, dayOfWeek: 3 })).toBe(false);
  });

  it("rejects wrong second for 5-field (implied second 0)", () => {
    const fields = parseCron("0 8 * * *");
    expect(matchesCron(fields, { second: 30, minute: 0, hour: 8, dayOfMonth: 1, month: 1, dayOfWeek: 3 })).toBe(false);
  });

  it("matches day-of-week", () => {
    const fields = parseCron("0 8 * * 1"); // Monday only
    expect(matchesCron(fields, { second: 0, minute: 0, hour: 8, dayOfMonth: 1, month: 1, dayOfWeek: 1 })).toBe(true);
    expect(matchesCron(fields, { second: 0, minute: 0, hour: 8, dayOfMonth: 1, month: 1, dayOfWeek: 2 })).toBe(false);
  });

  it("matches 6-field with specific second", () => {
    const fields = parseCron("30 0 8 * * *");
    expect(matchesCron(fields, { second: 30, minute: 0, hour: 8, dayOfMonth: 1, month: 1, dayOfWeek: 3 })).toBe(true);
    expect(matchesCron(fields, { second: 0, minute: 0, hour: 8, dayOfMonth: 1, month: 1, dayOfWeek: 3 })).toBe(false);
  });
});
