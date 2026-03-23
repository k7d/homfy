import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { generateSchemaFiles, type CodegenObject } from "../../src/core/schema-gen.js";

let outputDir: string;

beforeEach(() => {
  outputDir = mkdtempSync(join(tmpdir(), "homfy-schema-test-"));
});

afterEach(() => {
  rmSync(outputDir, { recursive: true, force: true });
});

const readFile = (name: string) => readFileSync(join(outputDir, name), "utf-8");

describe("generateSchemaFiles", () => {
  it("generates per-plugin file and index", () => {
    const objects: CodegenObject[] = [
      {
        pluginId: "shelly",
        name: "livingRoom",
        properties: new Map([
          ["on", { type: "boolean" as const }],
          ["brightness", { type: "integer" as const }],
        ]),
        events: new Map(),
        actions: new Map(),
      },
    ];

    generateSchemaFiles(objects, outputDir);

    const shelly = readFile("shelly.ts");
    expect(shelly).toContain("import type { PropertyHandle, EventRef }");
    expect(shelly).toContain("export interface LivingRoomSchema");
    expect(shelly).toContain("readonly on: PropertyHandle<boolean>");
    expect(shelly).toContain("readonly brightness: PropertyHandle<number>");

    const index = readFile("index.ts");
    expect(index).toContain('import type { LivingRoomSchema } from "./shelly.js"');
    expect(index).toContain("export interface Schema");
    expect(index).toContain("readonly livingRoom: LivingRoomSchema");
  });

  it("generates nested types for dot-separated properties", () => {
    const objects: CodegenObject[] = [
      {
        pluginId: "shelly",
        name: "device",
        properties: new Map([
          ["output0.on", { type: "boolean" as const }],
          ["output0.power", { type: "float" as const }],
          ["temperature", { type: "float" as const }],
        ]),
        events: new Map(),
        actions: new Map(),
      },
    ];

    generateSchemaFiles(objects, outputDir);

    const shelly = readFile("shelly.ts");
    expect(shelly).toContain("readonly output0:");
    expect(shelly).toContain("readonly on: PropertyHandle<boolean>");
    expect(shelly).toContain("readonly power: PropertyHandle<number>");
    expect(shelly).toContain("readonly temperature: PropertyHandle<number>");
  });

  it("generates events as EventRef", () => {
    const objects: CodegenObject[] = [
      {
        pluginId: "shelly",
        name: "switch1",
        properties: new Map(),
        events: new Map([
          ["singlePush", {}],
          ["doublePush", {}],
        ]),
        actions: new Map(),
      },
    ];

    generateSchemaFiles(objects, outputDir);

    const shelly = readFile("shelly.ts");
    expect(shelly).toContain("readonly singlePush: EventRef");
    expect(shelly).toContain("readonly doublePush: EventRef");
  });

  it("handles multiple plugins", () => {
    const objects: CodegenObject[] = [
      {
        pluginId: "shelly",
        name: "light",
        properties: new Map([["on", { type: "boolean" as const }]]),
        events: new Map(),
        actions: new Map(),
      },
      {
        pluginId: "hue",
        name: "bulb",
        properties: new Map([["brightness", { type: "integer" as const }]]),
        events: new Map(),
        actions: new Map(),
      },
    ];

    generateSchemaFiles(objects, outputDir);

    const index = readFile("index.ts");
    expect(index).toContain("readonly light: LightSchema");
    expect(index).toContain("readonly bulb: BulbSchema");
    expect(readFile("shelly.ts")).toContain("LightSchema");
    expect(readFile("hue.ts")).toContain("BulbSchema");
  });

  it("handles object names starting with digits", () => {
    const objects: CodegenObject[] = [
      {
        pluginId: "shelly",
        name: "2ndFloorStairsVirtual",
        properties: new Map([["on", { type: "boolean" as const }]]),
        events: new Map(),
        actions: new Map(),
      },
    ];

    generateSchemaFiles(objects, outputDir);

    const shelly = readFile("shelly.ts");
    // Interface name must not start with a digit
    expect(shelly).toContain("export interface _2ndFloorStairsVirtualSchema");
    expect(shelly).not.toContain("export interface 2nd");

    const index = readFile("index.ts");
    // Object name starting with digit needs quoting
    expect(index).toContain('"2ndFloorStairsVirtual"');
  });

  it("generates runtime default export with buildSchema", () => {
    const objects: CodegenObject[] = [
      {
        pluginId: "shelly",
        name: "livingRoom",
        properties: new Map([
          ["on", { type: "boolean" as const }],
          ["brightness", { type: "integer" as const }],
        ]),
        events: new Map([["singlePush", {}]]),
        actions: new Map(),
      },
    ];

    generateSchemaFiles(objects, outputDir);

    const index = readFile("index.ts");
    // Should import buildSchema
    expect(index).toContain('import { buildSchema } from "homfy"');
    // Should have a default export
    expect(index).toContain("export default schema");
    // Should contain embedded metadata
    expect(index).toContain('"livingRoom"');
    expect(index).toContain('["on", { type: "boolean" }]');
    expect(index).toContain('["brightness", { type: "integer" }]');
    expect(index).toContain('["singlePush", {}]');
  });

  it("generates runtime default export for dot-separated properties", () => {
    const objects: CodegenObject[] = [
      {
        pluginId: "shelly",
        name: "device",
        properties: new Map([
          ["output0.on", { type: "boolean" as const }],
          ["output0.power", { type: "float" as const }],
        ]),
        events: new Map(),
        actions: new Map(),
      },
    ];

    generateSchemaFiles(objects, outputDir);

    const index = readFile("index.ts");
    expect(index).toContain('["output0.on", { type: "boolean" }]');
    expect(index).toContain('["output0.power", { type: "float" }]');
  });
});
