import { describe, it, expect } from "vitest";
import { matchesFilter, parseFilter, matchesValue, filterProps } from "../../src/core/filter.js";

describe("matchesFilter", () => {
  describe("no wildcard – whole-word component matching", () => {
    it("single component matches anywhere in path", () => {
      expect(matchesFilter("test.a.b", "test")).toBe(true);
      expect(matchesFilter("a.test.b", "test")).toBe(true);
      expect(matchesFilter("a.b.test", "test")).toBe(true);
    });

    it("single component does not match partial component", () => {
      expect(matchesFilter("test2.a.b", "test")).toBe(false);
      expect(matchesFilter("a.atest.b", "test")).toBe(false);
    });

    it("multi-component matches contiguous subsequence", () => {
      expect(matchesFilter("test.a", "test.a")).toBe(true);
      expect(matchesFilter("b.test.a", "test.a")).toBe(true);
      expect(matchesFilter("test.a.c", "test.a")).toBe(true);
    });

    it("multi-component does not match partial component", () => {
      expect(matchesFilter("test.aa", "test.a")).toBe(false);
      expect(matchesFilter("test.a2.b", "test.a")).toBe(false);
    });

    it("multi-component does not match non-contiguous", () => {
      expect(matchesFilter("test.x.a", "test.a")).toBe(false);
    });

    it("returns false when filter has more components than path", () => {
      expect(matchesFilter("a.b", "a.b.c")).toBe(false);
    });
  });

  describe("wildcard – applied to full path string", () => {
    it("trailing wildcard matches anything after prefix", () => {
      expect(matchesFilter("test.a", "test*")).toBe(true);
      expect(matchesFilter("test1.a", "test*")).toBe(true);
      expect(matchesFilter("test23.a.b", "test*")).toBe(true);
    });

    it("trailing wildcard does not match different prefix", () => {
      expect(matchesFilter("atest.b", "test*")).toBe(false);
    });

    it("wildcard at start and end", () => {
      expect(matchesFilter("a.test.b", "*test*")).toBe(true);
      expect(matchesFilter("test.b", "*test*")).toBe(true);
      expect(matchesFilter("a.test", "*test*")).toBe(true);
      expect(matchesFilter("a.tes.b", "*test*")).toBe(false);
    });

    it("wildcard between components", () => {
      expect(matchesFilter("test.bbb.a", "test.*.a")).toBe(true);
      expect(matchesFilter("test.x.y.a", "test.*.a")).toBe(true);
      expect(matchesFilter("test.bbb.b", "test.*.a")).toBe(false);
    });

    it("leading wildcard", () => {
      expect(matchesFilter("something.test", "*test")).toBe(true);
      expect(matchesFilter("test", "*test")).toBe(true);
      expect(matchesFilter("testa", "*test")).toBe(false);
    });

    it("wildcard matching across dots", () => {
      expect(matchesFilter("test123.bbb.ccca", "test*a")).toBe(true);
      expect(matchesFilter("test123.bbb.cccb", "test*a")).toBe(false);
    });

    it("multiple wildcards", () => {
      expect(matchesFilter("test.abc.def.end", "test*.*end")).toBe(true);
      expect(matchesFilter("test.end", "test*.*end")).toBe(true);
    });
  });
});

describe("parseFilter", () => {
  it("returns path only when no = present", () => {
    expect(parseFilter("test.on")).toEqual({ path: "test.on", value: undefined });
  });

  it("splits on first = into path and value", () => {
    expect(parseFilter("test*.on=true")).toEqual({ path: "test*.on", value: "true" });
  });

  it("handles value containing =", () => {
    expect(parseFilter("a.b=x=y")).toEqual({ path: "a.b", value: "x=y" });
  });

  it("handles empty value after =", () => {
    expect(parseFilter("a.b=")).toEqual({ path: "a.b", value: "" });
  });
});

describe("matchesValue", () => {
  it("matches boolean true", () => {
    expect(matchesValue(true, "true")).toBe(true);
    expect(matchesValue(false, "true")).toBe(false);
  });

  it("matches boolean false", () => {
    expect(matchesValue(false, "false")).toBe(true);
  });

  it("matches numbers", () => {
    expect(matchesValue(42, "42")).toBe(true);
    expect(matchesValue(43, "42")).toBe(false);
  });

  it("matches strings", () => {
    expect(matchesValue("hello", "hello")).toBe(true);
    expect(matchesValue("world", "hello")).toBe(false);
  });

  it("matches null/undefined as 'unknown'", () => {
    expect(matchesValue(null, "unknown")).toBe(true);
    expect(matchesValue(undefined, "unknown")).toBe(true);
  });
});

describe("filterProps", () => {
  const props = [
    { objectName: "light1", name: "on", value: true },
    { objectName: "light1", name: "brightness", value: 80 },
    { objectName: "light2", name: "on", value: false },
    { objectName: "sensor", name: "temperature", value: 22.5 },
  ];

  it("filters by path", () => {
    const result = filterProps(props, "on");
    expect(result.length).toBe(2);
    expect(result[0].objectName).toBe("light1");
    expect(result[1].objectName).toBe("light2");
  });

  it("filters by path with wildcard", () => {
    const result = filterProps(props, "light*");
    expect(result.length).toBe(3);
  });

  it("filters by path and value", () => {
    const result = filterProps(props, "on=true");
    expect(result.length).toBe(1);
    expect(result[0].objectName).toBe("light1");
  });

  it("returns all when no filter matches", () => {
    const result = filterProps(props, "nonexistent");
    expect(result.length).toBe(0);
  });
});
