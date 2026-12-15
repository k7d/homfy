/**
 * Utilities for flattening/unflattening JSON config files into
 * property-like entries that can be listed alongside plugin properties.
 *
 * Config paths use dot notation for objects and `[index]` for arrays:
 *   config.host             → string leaf
 *   config.components[0].type → nested array element
 */

import type { PropertyType, PropertyValue } from "./types.js";

// ── Types ───────────────────────────────────────────────────

export interface ConfigProperty {
  name: string; // e.g. "config.host", "config.components[0].type"
  type: PropertyType;
  writable: boolean;
  value: PropertyValue;
}

// ── Flatten ─────────────────────────────────────────────────

const inferType = (value: unknown): PropertyType => {
  if (typeof value === "boolean") return "boolean";
  if (typeof value === "number") return Number.isInteger(value) ? "integer" : "float";
  return "string";
};

/**
 * Flatten a JSON config object into a list of leaf properties.
 *
 * Objects are traversed with dot notation, arrays with `[index]`.
 * Only primitive leaves (string, number, boolean, null) produce entries.
 * Empty arrays and empty objects are skipped.
 */
export const flattenConfig = (config: unknown): ConfigProperty[] => {
  const result: ConfigProperty[] = [];

  const walk = (obj: unknown, path: string): void => {
    if (obj === null || obj === undefined) {
      result.push({ name: path, type: "string", writable: false, value: null });
      return;
    }
    if (typeof obj === "boolean" || typeof obj === "number" || typeof obj === "string") {
      result.push({ name: path, type: inferType(obj), writable: false, value: obj });
      return;
    }
    if (Array.isArray(obj)) {
      for (let i = 0; i < obj.length; i++) {
        walk(obj[i], `${path}[${i}]`);
      }
      return;
    }
    if (typeof obj === "object") {
      for (const [key, val] of Object.entries(obj as Record<string, unknown>)) {
        walk(val, path ? `${path}.${key}` : key);
      }
    }
  };

  walk(config, "config");
  return result;
};

// ── Path parsing ────────────────────────────────────────────

/**
 * Parse a config property path into navigation segments.
 *
 *   "config.components[0].type" → ["config", "components", 0, "type"]
 */
export const parseConfigPath = (path: string): (string | number)[] => {
  const segments: (string | number)[] = [];
  const regex = /([^.[{\]}]+)|\[(\d+)\]/g;
  let match;
  while ((match = regex.exec(path)) !== null) {
    if (match[1] !== undefined) {
      segments.push(match[1]);
    } else if (match[2] !== undefined) {
      segments.push(Number(match[2]));
    }
  }
  return segments;
};

// ── Nested set ──────────────────────────────────────────────

/**
 * Navigate into a nested object and set a value.
 *
 * @param obj       The root JSON object.
 * @param segments  Path segments *without* the "config" prefix.
 * @param value     The value to set.
 */
export const setNestedValue = (obj: Record<string, unknown>, segments: (string | number)[], value: unknown): void => {
  if (segments.length === 0) throw new Error("Empty path");

  let current: unknown = obj;
  for (let i = 0; i < segments.length - 1; i++) {
    const seg = segments[i]!;
    const next = (current as Record<string | number, unknown>)[seg];
    if (next === null || next === undefined) {
      throw new Error(`Cannot navigate path: ${segments.slice(0, i + 1).join(".")}`);
    }
    current = next;
  }
  (current as Record<string | number, unknown>)[segments[segments.length - 1]!] = value;
};
