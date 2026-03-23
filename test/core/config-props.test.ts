import { describe, it, expect } from "vitest";
import { flattenConfig, parseConfigPath, setNestedValue } from "../../src/core/config-props.js";

describe("flattenConfig", () => {
  it("flattens a simple object", () => {
    const config = { host: "10.0.42.1", port: 80, enabled: true };
    const props = flattenConfig(config);
    expect(props).toEqual([
      { name: "config.host", type: "string", writable: false, value: "10.0.42.1" },
      { name: "config.port", type: "integer", writable: false, value: 80 },
      { name: "config.enabled", type: "boolean", writable: false, value: true },
    ]);
  });

  it("flattens nested objects", () => {
    const config = { network: { ip: "10.0.0.1", mask: 24 } };
    const props = flattenConfig(config);
    expect(props).toEqual([
      { name: "config.network.ip", type: "string", writable: false, value: "10.0.0.1" },
      { name: "config.network.mask", type: "integer", writable: false, value: 24 },
    ]);
  });

  it("flattens arrays with [index] syntax", () => {
    const config = { items: ["a", "b"] };
    const props = flattenConfig(config);
    expect(props).toEqual([
      { name: "config.items[0]", type: "string", writable: false, value: "a" },
      { name: "config.items[1]", type: "string", writable: false, value: "b" },
    ]);
  });

  it("flattens arrays of objects", () => {
    const config = {
      components: [
        { type: "input", id: 0 },
        { type: "switch", id: 1, metering: true },
      ],
    };
    const props = flattenConfig(config);
    expect(props).toEqual([
      { name: "config.components[0].type", type: "string", writable: false, value: "input" },
      { name: "config.components[0].id", type: "integer", writable: false, value: 0 },
      { name: "config.components[1].type", type: "string", writable: false, value: "switch" },
      { name: "config.components[1].id", type: "integer", writable: false, value: 1 },
      { name: "config.components[1].metering", type: "boolean", writable: false, value: true },
    ]);
  });

  it("handles null values", () => {
    const config = { name: null };
    const props = flattenConfig(config);
    expect(props).toEqual([{ name: "config.name", type: "string", writable: false, value: null }]);
  });

  it("handles float values", () => {
    const config = { temperature: 23.5 };
    const props = flattenConfig(config);
    expect(props).toEqual([{ name: "config.temperature", type: "float", writable: false, value: 23.5 }]);
  });

  it("skips empty arrays", () => {
    const config = { items: [], other: "x" };
    const props = flattenConfig(config);
    expect(props).toEqual([{ name: "config.other", type: "string", writable: false, value: "x" }]);
  });

  it("skips empty objects", () => {
    const config = { empty: {}, other: "x" };
    const props = flattenConfig(config);
    expect(props).toEqual([{ name: "config.other", type: "string", writable: false, value: "x" }]);
  });

  it("flattens a real Shelly config", () => {
    const config = {
      host: "10.0.42.246",
      model: "SNSW-001P16EU",
      mac: "80646FE254C8",
      components: [
        { type: "input", id: 0, name: null },
        { type: "switch", id: 0, name: null, metering: true },
      ],
      name: "stairLights",
    };
    const props = flattenConfig(config);

    expect(props.find((p) => p.name === "config.host")?.value).toBe("10.0.42.246");
    expect(props.find((p) => p.name === "config.components[0].type")?.value).toBe("input");
    expect(props.find((p) => p.name === "config.components[1].metering")?.value).toBe(true);
    expect(props.find((p) => p.name === "config.name")?.value).toBe("stairLights");
  });
});

describe("parseConfigPath", () => {
  it("parses a simple path", () => {
    expect(parseConfigPath("config.host")).toEqual(["config", "host"]);
  });

  it("parses a nested path", () => {
    expect(parseConfigPath("config.network.ip")).toEqual(["config", "network", "ip"]);
  });

  it("parses array indices", () => {
    expect(parseConfigPath("config.components[0].type")).toEqual(["config", "components", 0, "type"]);
  });

  it("parses multiple array indices", () => {
    expect(parseConfigPath("config.matrix[0][1]")).toEqual(["config", "matrix", 0, 1]);
  });
});

describe("setNestedValue", () => {
  it("sets a top-level value", () => {
    const obj: Record<string, unknown> = { host: "old" };
    setNestedValue(obj, ["host"], "new");
    expect(obj.host).toBe("new");
  });

  it("sets a nested value", () => {
    const obj: Record<string, unknown> = { network: { ip: "old" } };
    setNestedValue(obj, ["network", "ip"], "10.0.0.1");
    expect((obj.network as Record<string, unknown>).ip).toBe("10.0.0.1");
  });

  it("sets an array element value", () => {
    const obj: Record<string, unknown> = {
      components: [
        { type: "input", id: 0 },
        { type: "switch", id: 1 },
      ],
    };
    setNestedValue(obj, ["components", 0, "type"], "output");
    expect((obj.components as Array<Record<string, unknown>>)[0]!.type).toBe("output");
  });

  it("throws on null intermediate", () => {
    const obj: Record<string, unknown> = { a: null };
    expect(() => setNestedValue(obj, ["a", "b"], "x")).toThrow(/Cannot navigate/);
  });

  it("throws on empty segments", () => {
    const obj: Record<string, unknown> = {};
    expect(() => setNestedValue(obj, [], "x")).toThrow(/Empty path/);
  });
});
