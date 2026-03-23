/**
 * Schema types, condition builders, and runtime schema construction.
 *
 * PropertyHandle is a typed reference to a property that carries
 * methods for reading/writing values and building trigger conditions.
 * EventRef is a plain reference to an event.
 *
 * Condition builder methods (`.eq()`, `.gte()`, …) on PropertyHandle
 * produce a chainable ConditionBuilder — a serializable expression
 * tree that the trigger engine evaluates against live registry values.
 *
 * ConditionBuilder extends Condition with `.and()`, `.or()`, `.not()`
 * for fluent composition:
 *
 *   $.door.open.eq(true).and($.clock.time.gte("20:00:00"))
 */

import type { CieXy, HSL, RGB } from "./color.js";
import { hexToHsl, hexToRgb, hexToXy, hslToHex, rgbToHex, xyToHex } from "./color.js";
import { matchesCron, parseCron } from "./cron.js";
import type { PropertyType, PropertyValue } from "./types.js";

// ── TypeScript type mapping ─────────────────────────────────

/** Maps a Homfy PropertyType to its TypeScript value type. */
export type PropertyTsType<T extends PropertyType> = T extends "boolean"
  ? boolean
  : T extends "integer"
    ? number
    : T extends "float"
      ? number
      : T extends "string"
        ? string
        : T extends "color"
          ? string
          : T extends "blob"
            ? Buffer
            : never;

// ── References ──────────────────────────────────────────────

/**
 * A typed reference to a property on a specific object.
 *
 * The generic parameter `T` carries the TypeScript value type so that
 * condition builders like `.eq(value)` enforce type safety at compile
 * time.  At runtime the generic is erased — only `propertyType` survives.
 */
// eslint-disable-next-line @typescript-eslint/no-unused-vars -- T is used at the type level
export interface PropertyRef<T = unknown> {
  readonly __kind: "propertyRef";
  readonly objectName: string;
  readonly propertyName: string;
  readonly propertyType: PropertyType;
}

/**
 * A reference to an event on a specific object.
 * Can be used directly as a trigger target (fires on every emit).
 */
export interface EventRef {
  readonly __kind: "eventRef";
  readonly objectName: string;
  readonly eventName: string;
}

/**
 * A callable reference to an action on a specific object.
 * Invokes the action asynchronously and returns its result.
 */
export interface ActionHandle {
  (...args: unknown[]): Promise<unknown>;
  readonly __kind: "actionRef";
  readonly objectName: string;
  readonly actionName: string;
}

/** Type guard for PropertyRef (also matches PropertyHandle). */
export const isPropertyRef = (v: unknown): v is PropertyRef =>
  v !== null && typeof v === "object" && (v as Record<string, unknown>).__kind === "propertyRef";

/** Type guard for EventRef. */
export const isEventRef = (v: unknown): v is EventRef =>
  v !== null && typeof v === "object" && (v as Record<string, unknown>).__kind === "eventRef";

/** Type guard for ActionHandle. */
export const isActionRef = (v: unknown): v is ActionHandle =>
  typeof v === "function" && (v as unknown as Record<string, unknown>).__kind === "actionRef";

// ── Conditions ──────────────────────────────────────────────

export interface ComparisonCondition {
  readonly __kind: "eq" | "neq" | "gt" | "gte" | "lt" | "lte";
  readonly ref: PropertyRef;
  readonly value: unknown;
}

export interface AndCondition {
  readonly __kind: "and";
  readonly conditions: readonly Condition[];
}

export interface OrCondition {
  readonly __kind: "or";
  readonly conditions: readonly Condition[];
}

export interface NotCondition {
  readonly __kind: "not";
  readonly condition: Condition;
}

// ── Clock conditions ────────────────────────────────────────

/**
 * Structured matcher for clock `.is()` conditions.
 * All fields are optional. Unspecified fields match any value.
 * If no fields are specified the condition matches every second.
 */
export interface ClockIsMatch {
  /** Full year, e.g. 2026. */
  year?: number;
  /** Month: 1-12, or name ("jan"/"january", case-insensitive). */
  month?: number | string;
  /** ISO date string, e.g. "2026-03-08". */
  date?: string;
  /** ISO time string, e.g. "16:02:42". */
  time?: string;
  /** Day of month: 1-31. */
  dayOfMonth?: number;
  /** Day of week: 0 or 7 = Sunday, 1-6 = Mon-Sat, or name (case-insensitive). */
  dayOfWeek?: number | string;
  /** Hour: 0-23. */
  hour?: number;
  /** Minute: 0-59. */
  minute?: number;
  /** Second: 0-59. */
  second?: number;
}

export interface ClockIsCondition {
  readonly __kind: "clock_is";
  readonly ref: PropertyRef;
  readonly matcher: ClockIsMatch;
}

export interface ClockCronCondition {
  readonly __kind: "clock_cron";
  readonly ref: PropertyRef;
  readonly expression: string;
}

export type Condition =
  | ComparisonCondition
  | AndCondition
  | OrCondition
  | NotCondition
  | ClockIsCondition
  | ClockCronCondition;

const CONDITION_KINDS = new Set([
  "eq",
  "neq",
  "gt",
  "gte",
  "lt",
  "lte",
  "and",
  "or",
  "not",
  "clock_is",
  "clock_cron",
]);

/** Type guard for Condition (also matches ConditionBuilder). */
export const isCondition = (v: unknown): v is Condition =>
  v !== null &&
  typeof v === "object" &&
  CONDITION_KINDS.has((v as Record<string, unknown>).__kind as string);

/** Type guard for clock-specific conditions (level-triggered). */
export const isClockCondition = (v: unknown): v is ClockIsCondition | ClockCronCondition =>
  v !== null &&
  typeof v === "object" &&
  ((v as Record<string, unknown>).__kind === "clock_is" ||
    (v as Record<string, unknown>).__kind === "clock_cron");

/** A trigger target: a condition (edge-triggered on false→true) or an event ref (fires on every emit). */
export type TriggerTarget = Condition | EventRef;

// ── ConditionBuilder ────────────────────────────────────────

/**
 * A Condition with chainable `.and()`, `.or()`, `.not()` methods.
 *
 * All condition-producing APIs (property handle methods, standalone
 * builder functions) return ConditionBuilder for fluent composition.
 */
export type ConditionBuilder = Condition & {
  and(...others: ConditionBuilder[]): ConditionBuilder;
  or(...others: ConditionBuilder[]): ConditionBuilder;
  not(): ConditionBuilder;
};

/** Wrap a plain Condition into a ConditionBuilder with chainable methods. */
export const wrapCondition = (c: Condition): ConditionBuilder => {
  const b: Record<string, unknown> = {};
  for (const k of Object.keys(c)) {
    b[k] = (c as unknown as Record<string, unknown>)[k];
  }
  b.and = (...others: ConditionBuilder[]): ConditionBuilder =>
    wrapCondition({ __kind: "and", conditions: [c, ...others] });
  b.or = (...others: ConditionBuilder[]): ConditionBuilder =>
    wrapCondition({ __kind: "or", conditions: [c, ...others] });
  b.not = (): ConditionBuilder => wrapCondition({ __kind: "not", condition: c });
  return b as unknown as ConditionBuilder;
};

// ── Standalone condition builder functions ───────────────────

/** Test that a property equals a value. */
export const eq = <T>(ref: PropertyRef<T>, value: T): ConditionBuilder =>
  wrapCondition({ __kind: "eq", ref, value });

/** Test that a property does not equal a value. */
export const neq = <T>(ref: PropertyRef<T>, value: T): ConditionBuilder =>
  wrapCondition({ __kind: "neq", ref, value });

/** Test that a numeric property is greater than a value. */
export const gt = (ref: PropertyRef<number>, value: number): ConditionBuilder =>
  wrapCondition({ __kind: "gt", ref, value });

/** Test that a property is greater than or equal to a value. */
export const gte = <T extends number | string>(ref: PropertyRef<T>, value: T): ConditionBuilder =>
  wrapCondition({ __kind: "gte", ref, value });

/** Test that a numeric property is less than a value. */
export const lt = (ref: PropertyRef<number>, value: number): ConditionBuilder =>
  wrapCondition({ __kind: "lt", ref, value });

/** Test that a property is less than or equal to a value. */
export const lte = <T extends number | string>(ref: PropertyRef<T>, value: T): ConditionBuilder =>
  wrapCondition({ __kind: "lte", ref, value });

/** Combine conditions with AND. All must be true. */
export const and = (...conditions: Condition[]): ConditionBuilder =>
  wrapCondition({ __kind: "and", conditions });

/** Combine conditions with OR. At least one must be true. */
export const or = (...conditions: Condition[]): ConditionBuilder =>
  wrapCondition({ __kind: "or", conditions });

/** Negate a condition. */
export const not = (condition: Condition): ConditionBuilder =>
  wrapCondition({ __kind: "not", condition });

// ── Serialization ───────────────────────────────────────────

/**
 * Strip ConditionBuilder methods and PropertyHandle methods from a
 * trigger target so it can be sent over `postMessage` (structured
 * clone does not support functions).
 */
export const toPlainTarget = (target: TriggerTarget): TriggerTarget => {
  if (isEventRef(target))
    return { __kind: "eventRef", objectName: target.objectName, eventName: target.eventName };
  return toPlainCondition(target as Condition);
};

const toPlainCondition = (c: Condition): Condition => {
  switch (c.__kind) {
    case "eq":
    case "neq":
    case "gt":
    case "gte":
    case "lt":
    case "lte":
      return {
        __kind: c.__kind,
        ref: {
          __kind: "propertyRef",
          objectName: c.ref.objectName,
          propertyName: c.ref.propertyName,
          propertyType: c.ref.propertyType,
        },
        value: c.value,
      };
    case "and":
      return { __kind: "and", conditions: c.conditions.map(toPlainCondition) };
    case "or":
      return { __kind: "or", conditions: c.conditions.map(toPlainCondition) };
    case "not":
      return { __kind: "not", condition: toPlainCondition(c.condition) };
    case "clock_is":
      return {
        __kind: "clock_is",
        ref: {
          __kind: "propertyRef",
          objectName: c.ref.objectName,
          propertyName: c.ref.propertyName,
          propertyType: c.ref.propertyType,
        },
        matcher: { ...c.matcher },
      };
    case "clock_cron":
      return {
        __kind: "clock_cron",
        ref: {
          __kind: "propertyRef",
          objectName: c.ref.objectName,
          propertyName: c.ref.propertyName,
          propertyType: c.ref.propertyType,
        },
        expression: c.expression,
      };
  }
};

// ── Condition evaluation ────────────────────────────────────

/**
 * A minimal property lookup interface — avoids importing the full
 * ObjectRegistry type so this module has no circular value-level deps.
 */
export interface PropertyLookup {
  getObjectByName(name: string): { properties: Map<string, { value: PropertyValue }> } | undefined;
}

/** Evaluate a condition against live property values. */
export const evaluateCondition = (condition: Condition, lookup: PropertyLookup): boolean => {
  switch (condition.__kind) {
    case "eq": {
      const v = resolveValue(condition.ref, lookup);
      return v === condition.value;
    }
    case "neq": {
      const v = resolveValue(condition.ref, lookup);
      return v !== condition.value;
    }
    case "gt": {
      const v = resolveValue(condition.ref, lookup);
      return v !== null && (v as number) > (condition.value as number);
    }
    case "gte": {
      const v = resolveValue(condition.ref, lookup);
      return v !== null && (v as number) >= (condition.value as number);
    }
    case "lt": {
      const v = resolveValue(condition.ref, lookup);
      return v !== null && (v as number) < (condition.value as number);
    }
    case "lte": {
      const v = resolveValue(condition.ref, lookup);
      return v !== null && (v as number) <= (condition.value as number);
    }
    case "and":
      return condition.conditions.every((c) => evaluateCondition(c, lookup));
    case "or":
      return condition.conditions.some((c) => evaluateCondition(c, lookup));
    case "not":
      return !evaluateCondition(condition.condition, lookup);
    case "clock_is":
      return evaluateClockIs(condition, lookup);
    case "clock_cron":
      return evaluateClockCron(condition, lookup);
  }
};

const resolveValue = (ref: PropertyRef, lookup: PropertyLookup): PropertyValue => {
  const obj = lookup.getObjectByName(ref.objectName);
  if (!obj) return null;
  const prop = obj.properties.get(ref.propertyName);
  return prop?.value ?? null;
};

// ── Clock condition evaluation ──────────────────────────────

/** Parse local date/time components from a datetime string (e.g. "2026-03-08 16:02:42"). */
export const parseTimeComponents = (
  iso: string,
): {
  year: number;
  month: number;
  dayOfMonth: number;
  hour: number;
  minute: number;
  second: number;
  dayOfWeek: number;
  dateStr: string;
  timeStr: string;
} | null => {
  // Match: YYYY-MM-DD HH:MM:SS or YYYY-MM-DDTHH:MM:SS (with optional offset)
  const m = iso.match(/^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2}):(\d{2})/);
  if (!m) return null;

  const year = parseInt(m[1], 10);
  const month = parseInt(m[2], 10);
  const dayOfMonth = parseInt(m[3], 10);
  const hour = parseInt(m[4], 10);
  const minute = parseInt(m[5], 10);
  const second = parseInt(m[6], 10);

  // Compute day of week from the date components.
  // We construct a Date at UTC noon for the given Y-M-D to avoid DST issues.
  const d = new Date(Date.UTC(year, month - 1, dayOfMonth, 12, 0, 0));
  const dayOfWeek = d.getUTCDay(); // 0 = Sunday

  return {
    year,
    month,
    dayOfMonth,
    hour,
    minute,
    second,
    dayOfWeek,
    dateStr: `${m[1]}-${m[2]}-${m[3]}`,
    timeStr: `${m[4]}:${m[5]}:${m[6]}`,
  };
};

// ── Month/day name resolution ───────────────────────────────

const MONTH_MAP: Record<string, number> = {
  jan: 1,
  january: 1,
  feb: 2,
  february: 2,
  mar: 3,
  march: 3,
  apr: 4,
  april: 4,
  may: 5,
  jun: 6,
  june: 6,
  jul: 7,
  july: 7,
  aug: 8,
  august: 8,
  sep: 9,
  september: 9,
  oct: 10,
  october: 10,
  nov: 11,
  november: 11,
  dec: 12,
  december: 12,
};

const DAY_MAP: Record<string, number> = {
  sun: 0,
  sunday: 0,
  mon: 1,
  monday: 1,
  tue: 2,
  tuesday: 2,
  wed: 3,
  wednesday: 3,
  thu: 4,
  thursday: 4,
  fri: 5,
  friday: 5,
  sat: 6,
  saturday: 6,
};

const resolveMonth = (v: number | string): number => {
  if (typeof v === "number") return v;
  const resolved = MONTH_MAP[v.toLowerCase()];
  if (resolved === undefined) throw new Error(`Invalid month: "${v}"`);
  return resolved;
};

const resolveDayOfWeek = (v: number | string): number => {
  if (typeof v === "number") return v === 7 ? 0 : v;
  const resolved = DAY_MAP[v.toLowerCase()];
  if (resolved === undefined) throw new Error(`Invalid day of week: "${v}"`);
  return resolved;
};

const evaluateClockIs = (condition: ClockIsCondition, lookup: PropertyLookup): boolean => {
  const iso = resolveValue(condition.ref, lookup);
  if (typeof iso !== "string") return false;

  const dt = parseTimeComponents(iso);
  if (!dt) return false;

  const m = condition.matcher;

  if (m.year !== undefined && dt.year !== m.year) return false;
  if (m.month !== undefined && dt.month !== resolveMonth(m.month)) return false;
  if (m.date !== undefined && dt.dateStr !== m.date) return false;
  if (m.time !== undefined && dt.timeStr !== m.time) return false;
  if (m.dayOfMonth !== undefined && dt.dayOfMonth !== m.dayOfMonth) return false;
  if (m.dayOfWeek !== undefined && dt.dayOfWeek !== resolveDayOfWeek(m.dayOfWeek)) return false;
  if (m.hour !== undefined && dt.hour !== m.hour) return false;
  if (m.minute !== undefined && dt.minute !== m.minute) return false;
  if (m.second !== undefined && dt.second !== m.second) return false;

  return true;
};

const evaluateClockCron = (condition: ClockCronCondition, lookup: PropertyLookup): boolean => {
  const iso = resolveValue(condition.ref, lookup);
  if (typeof iso !== "string") return false;

  const dt = parseTimeComponents(iso);
  if (!dt) return false;

  try {
    const fields = parseCron(condition.expression);
    return matchesCron(fields, dt);
  } catch {
    return false;
  }
};

// ── Property-ref extraction ─────────────────────────────────

/** Collect all PropertyRefs referenced by a condition tree. */
export const extractPropertyRefs = (target: TriggerTarget): PropertyRef[] => {
  if (isEventRef(target)) return [];
  const refs: PropertyRef[] = [];
  const walk = (c: Condition): void => {
    switch (c.__kind) {
      case "eq":
      case "neq":
      case "gt":
      case "gte":
      case "lt":
      case "lte":
        refs.push(c.ref);
        break;
      case "and":
      case "or":
        for (const sub of c.conditions) walk(sub);
        break;
      case "not":
        walk(c.condition);
        break;
      case "clock_is":
      case "clock_cron":
        refs.push(c.ref);
        break;
    }
  };
  walk(target as Condition);
  return refs;
};

// ── SchemaRuntime (get/set delegation) ──────────────────────

/**
 * Runtime provider for PropertyHandle.get() and .set().
 *
 * In script workers this is wired up by the script-api module to
 * read from a local value cache and send set-ref messages to the
 * main thread.
 */
export interface SchemaRuntime {
  get(objectName: string, propertyName: string): PropertyValue;
  set(objectName: string, propertyName: string, value: PropertyValue): void;
  invokeAction(objectName: string, actionName: string, args: unknown[]): Promise<unknown>;
}

let _runtime: SchemaRuntime | null = null;

/** @internal Inject the runtime provider (called by script-api init). */
export const _setSchemaRuntime = (runtime: SchemaRuntime | null): void => {
  _runtime = runtime;
};

// ── PropertyHandle ──────────────────────────────────────────

/**
 * A typed property reference with methods for reading/writing values
 * and building trigger conditions.
 *
 * Extends PropertyRef with:
 * - `.get()` / `.set()` — read/write the property value at runtime
 * - `.eq()`, `.neq()`, `.gt()`, `.gte()`, `.lt()`, `.lte()` — create
 *   conditions that return a chainable ConditionBuilder
 */
export interface PropertyHandle<T = unknown> extends PropertyRef<T> {
  /** Get the current property value. Only works inside script handlers. */
  get(): T;
  /** Set the property value. Only works inside script handlers. */
  set(value: T): void;
  /** Condition: property equals value. */
  eq(value: T): ConditionBuilder;
  /** Condition: property does not equal value. */
  neq(value: T): ConditionBuilder;
  /** Condition: property is greater than value (numeric/string). */
  gt(value: T & (number | string)): ConditionBuilder;
  /** Condition: property is greater than or equal to value (numeric/string). */
  gte(value: T & (number | string)): ConditionBuilder;
  /** Condition: property is less than value (numeric/string). */
  lt(value: T & (number | string)): ConditionBuilder;
  /** Condition: property is less than or equal to value (numeric/string). */
  lte(value: T & (number | string)): ConditionBuilder;
}

/** Type guard for PropertyHandle. */
export const isPropertyHandle = (v: unknown): v is PropertyHandle =>
  isPropertyRef(v) && typeof (v as unknown as Record<string, unknown>).get === "function";

/** Create a PropertyHandle from a plain PropertyRef. */
export const createPropertyHandle = <T>(ref: PropertyRef<T>): PropertyHandle<T> => {
  const handle: Record<string, unknown> = {
    __kind: ref.__kind,
    objectName: ref.objectName,
    propertyName: ref.propertyName,
    propertyType: ref.propertyType,
  };

  handle.get = (): T => {
    if (!_runtime)
      throw new Error("Schema runtime not initialized — get() can only be used inside scripts");
    return _runtime.get(ref.objectName, ref.propertyName) as T;
  };

  handle.set = (value: T): void => {
    if (!_runtime)
      throw new Error("Schema runtime not initialized — set() can only be used inside scripts");
    _runtime.set(ref.objectName, ref.propertyName, value as PropertyValue);
  };

  handle.eq = (value: T): ConditionBuilder => wrapCondition({ __kind: "eq", ref, value });
  handle.neq = (value: T): ConditionBuilder => wrapCondition({ __kind: "neq", ref, value });
  handle.gt = (value: unknown): ConditionBuilder => wrapCondition({ __kind: "gt", ref, value });
  handle.gte = (value: unknown): ConditionBuilder => wrapCondition({ __kind: "gte", ref, value });
  handle.lt = (value: unknown): ConditionBuilder => wrapCondition({ __kind: "lt", ref, value });
  handle.lte = (value: unknown): ConditionBuilder => wrapCondition({ __kind: "lte", ref, value });

  return handle as unknown as PropertyHandle<T>;
};

// ── TimePropertyHandle ──────────────────────────────────

/**
 * A read-only property handle for the clock time.
 *
 * Only exposes `.get()` for reading and `.is()` / `.cron()` for
 * building trigger conditions — comparison operators like `.eq()`
 * are intentionally omitted because they don't make sense for a
 * value that changes every second.
 */
export interface TimePropertyHandle extends PropertyRef<string> {
  /** Get the current time value. Only works inside script handlers. */
  get(): string;
  /**
   * Structured time-matching condition.  Every key is optional.
   * Fires when the current time matches all specified fields.
   * If no fields are specified the condition matches every second.
   */
  is(matcher: ClockIsMatch): ConditionBuilder;
  /** Cron expression condition. Fires when the current second matches the expression. */
  cron(expression: string): ConditionBuilder;
}

/** Create a TimePropertyHandle from a plain PropertyRef. */
export const createTimePropertyHandle = (ref: PropertyRef<string>): TimePropertyHandle => {
  const handle: Record<string, unknown> = {
    __kind: ref.__kind,
    objectName: ref.objectName,
    propertyName: ref.propertyName,
    propertyType: ref.propertyType,
  };

  handle.get = (): string => {
    if (!_runtime)
      throw new Error("Schema runtime not initialized — get() can only be used inside scripts");
    return _runtime.get(ref.objectName, ref.propertyName) as string;
  };

  handle.is = (matcher: ClockIsMatch): ConditionBuilder =>
    wrapCondition({ __kind: "clock_is", ref, matcher });
  handle.cron = (expression: string): ConditionBuilder =>
    wrapCondition({ __kind: "clock_cron", ref, expression });
  return handle as unknown as TimePropertyHandle;
};

// ── ColorPropertyHandle ─────────────────────────────────

/**
 * A property handle for color values stored as 6-digit hex (e.g. "ff8800").
 *
 * Extends PropertyHandle<string> with convenience getters and setters
 * for common color formats:
 * - `.getRgb()` / `.setRgb({r, g, b})` — RGB 0–255
 * - `.getHsl()` / `.setHsl({h, s, l})` — HSL (h: 0–360, s: 0–100, l: 0–100)
 * - `.getXy()` / `.setXy({x, y, brightness})` — CIE 1931 xy + brightness 0–100
 */
export interface ColorPropertyHandle extends PropertyHandle<string> {
  /** Get the current color as RGB {r, g, b} (0–255). */
  getRgb(): RGB;
  /** Set the color from RGB {r, g, b} (0–255). */
  setRgb(rgb: RGB): void;
  /** Get the current color as HSL {h, s, l} (h: 0–360, s/l: 0–100). */
  getHsl(): HSL;
  /** Set the color from HSL {h, s, l}. */
  setHsl(hsl: HSL): void;
  /** Get the current color as CIE xy {x, y, brightness} (brightness: 0–100). */
  getXy(): CieXy;
  /** Set the color from CIE xy {x, y, brightness}. */
  setXy(xy: CieXy): void;
}

/** Create a ColorPropertyHandle from a plain PropertyRef. */
export const createColorPropertyHandle = (ref: PropertyRef<string>): ColorPropertyHandle => {
  // Start with a regular PropertyHandle<string>
  const base = createPropertyHandle(ref);
  const handle = base as unknown as Record<string, unknown>;

  handle.getRgb = (): RGB => hexToRgb(base.get());
  handle.setRgb = (rgb: RGB): void => base.set(rgbToHex(rgb));

  handle.getHsl = (): HSL => hexToHsl(base.get());
  handle.setHsl = (hsl: HSL): void => base.set(hslToHex(hsl));

  handle.getXy = (): CieXy => hexToXy(base.get());
  handle.setXy = (xy: CieXy): void => base.set(xyToHex(xy));

  return handle as unknown as ColorPropertyHandle;
};

/** Create an ActionHandle — a callable that invokes the action via the runtime. */
export const createActionHandle = (objectName: string, actionName: string): ActionHandle => {
  const fn = (...args: unknown[]): Promise<unknown> => {
    if (!_runtime)
      throw new Error(
        "Schema runtime not initialized — actions can only be invoked inside scripts",
      );
    return _runtime.invokeAction(objectName, actionName, args);
  };
  return Object.assign(fn, {
    __kind: "actionRef" as const,
    objectName,
    actionName,
  }) as unknown as ActionHandle;
};

// ── Schema types ────────────────────────────────────────────

/** A node in the schema tree — either a leaf (handle/event/action) or a branch (nested object). */
export type SchemaEntry =
  | PropertyHandle
  | TimePropertyHandle
  | ColorPropertyHandle
  | EventRef
  | ActionHandle
  | { readonly [key: string]: SchemaEntry };

/** Schema for a single registered object. */
export type ObjectSchema = { readonly [key: string]: SchemaEntry };

/** Full schema — maps object names to their per-object schemas. */
export type Schema = { readonly [objectName: string]: ObjectSchema };

// ── Runtime schema builder ──────────────────────────────────

interface RegistryView {
  getAllObjects(): readonly {
    name: string;
    properties: Map<string, { type: PropertyType }>;
    events: Map<string, unknown>;
    actions: Map<string, unknown>;
  }[];
}

/**
 * Build a runtime schema from the current registry state.
 *
 * Property entries are PropertyHandle instances with get/set and
 * condition-builder methods.  Dot-separated property/event names are
 * expanded into a nested object tree so that `$.device.output0.on`
 * works instead of requiring `$.device["output0.on"]`.
 */
export const buildSchema = (registry: RegistryView): Schema => {
  const schema: Record<string, ObjectSchema> = {};

  for (const obj of registry.getAllObjects()) {
    const entries: Array<
      [string, PropertyHandle | TimePropertyHandle | ColorPropertyHandle | EventRef | ActionHandle]
    > = [];

    for (const [name, prop] of obj.properties) {
      const ref: PropertyRef = {
        __kind: "propertyRef" as const,
        objectName: obj.name,
        propertyName: name,
        propertyType: prop.type,
      };
      // Use TimePropertyHandle for clock.time
      if (obj.name === "clock" && name === "time") {
        entries.push([name, createTimePropertyHandle(ref as PropertyRef<string>)]);
      } else if (prop.type === "color") {
        entries.push([name, createColorPropertyHandle(ref as PropertyRef<string>)]);
      } else {
        entries.push([name, createPropertyHandle(ref)]);
      }
    }

    for (const [name] of obj.events) {
      entries.push([name, { __kind: "eventRef" as const, objectName: obj.name, eventName: name }]);
    }

    for (const [name] of obj.actions) {
      entries.push([name, createActionHandle(obj.name, name)]);
    }

    schema[obj.name] = nestEntries(entries);
  }

  return schema;
};

/**
 * Convert a flat list of dot-separated key → leaf pairs into a nested
 * object tree.  Keys without dots stay flat.
 */
const nestEntries = (
  entries: Array<
    [string, PropertyHandle | TimePropertyHandle | ColorPropertyHandle | EventRef | ActionHandle]
  >,
): ObjectSchema => {
  const root: Record<string, SchemaEntry> = {};

  for (const [name, leaf] of entries) {
    const parts = name.split(".");
    if (parts.length === 1) {
      root[name] = leaf;
      continue;
    }

    // Walk / create intermediate branch nodes
    let current: Record<string, SchemaEntry> = root;
    for (let i = 0; i < parts.length - 1; i++) {
      const key = parts[i];
      const existing = current[key];
      if (!existing || isPropertyRef(existing) || isEventRef(existing) || isActionRef(existing)) {
        const branch: Record<string, SchemaEntry> = {};
        current[key] = branch;
        current = branch;
      } else {
        current = existing as Record<string, SchemaEntry>;
      }
    }
    current[parts[parts.length - 1]] = leaf;
  }

  return root;
};
