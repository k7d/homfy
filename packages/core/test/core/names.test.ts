import { describe, it, expect } from "vitest";
import { toCamelCase, generateUniqueName, isValidName } from "../../src/core/names.js";

describe("isValidName", () => {
  it("accepts alphanumeric names", () => {
    expect(isValidName("livingRoom")).toBe(true);
    expect(isValidName("device1")).toBe(true);
    expect(isValidName("ABC")).toBe(true);
  });

  it("accepts underscores", () => {
    expect(isValidName("living_room")).toBe(true);
    expect(isValidName("_private")).toBe(true);
  });

  it("rejects empty string", () => {
    expect(isValidName("")).toBe(false);
  });

  it("rejects spaces", () => {
    expect(isValidName("living room")).toBe(false);
  });

  it("rejects hyphens", () => {
    expect(isValidName("living-room")).toBe(false);
  });

  it("rejects dots", () => {
    expect(isValidName("a.b")).toBe(false);
  });

  it("rejects names starting with a digit", () => {
    expect(isValidName("1stFloor")).toBe(false);
    expect(isValidName("123")).toBe(false);
  });
});

describe("toCamelCase", () => {
  it("converts space-separated words", () => {
    expect(toCamelCase("something cool")).toBe("somethingCool");
  });

  it("converts hyphen-separated words", () => {
    expect(toCamelCase("living-room-light")).toBe("livingRoomLight");
  });

  it("converts underscore-separated words", () => {
    expect(toCamelCase("living_room_light")).toBe("livingRoomLight");
  });

  it("handles mixed separators", () => {
    expect(toCamelCase("living room-light_switch")).toBe("livingRoomLightSwitch");
  });

  it("lowercases first word", () => {
    expect(toCamelCase("Living Room")).toBe("livingRoom");
  });

  it("handles multiple spaces", () => {
    expect(toCamelCase("living   room")).toBe("livingRoom");
  });

  it("strips special characters", () => {
    expect(toCamelCase("hello! world?")).toBe("helloWorld");
  });

  it("returns empty string for no alphanumeric content", () => {
    expect(toCamelCase("---")).toBe("");
    expect(toCamelCase("")).toBe("");
  });

  it("handles single word", () => {
    expect(toCamelCase("kitchen")).toBe("kitchen");
  });

  it("handles all-caps words", () => {
    expect(toCamelCase("LED STRIP")).toBe("ledStrip");
  });

  it("prefixes with underscore when first word starts with a digit", () => {
    expect(toCamelCase("1st Floor Light")).toBe("_1stFloorLight");
    expect(toCamelCase("123 abc")).toBe("_123Abc");
  });
});

describe("generateUniqueName", () => {
  it("returns camelCase name when no conflicts", () => {
    expect(generateUniqueName("Living Room", new Set())).toBe("livingRoom");
  });

  it("appends number on conflict", () => {
    expect(generateUniqueName("Living Room", new Set(["livingRoom"]))).toBe("livingRoom2");
  });

  it("increments until free", () => {
    expect(generateUniqueName("Living Room", new Set(["livingRoom", "livingRoom2", "livingRoom3"]))).toBe(
      "livingRoom4",
    );
  });

  it("falls back to sanitized source when camelCase produces empty", () => {
    expect(generateUniqueName("abc_123", new Set())).toBe("abc123");
  });

  it("returns empty string when source has no usable characters", () => {
    expect(generateUniqueName("---", new Set())).toBe("");
  });

  it("prefixes with underscore when source starts with digit", () => {
    expect(generateUniqueName("1st Floor", new Set())).toBe("_1stFloor");
  });
});
