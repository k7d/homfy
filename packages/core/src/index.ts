// Public API for plugins and scripts
//
// Plugins import from "homfy":
//   import { type PluginAPI, type ObjectHandle } from "homfy";
//
// Scripts import from "homfy":
//   import { trigger, log } from "homfy";

// Types
export type {
  ActionDef,
  EventDef,
  ObjectHandle,
  ObjectMeta,
  PluginAPI,
  PluginConfigStore,
  PluginFactory,
  PluginHandler,
  PluginStopEvent,
  PropertyDef,
  PropertyStatistics,
  PropertyType,
  PropertyValue,
  TriggerHandler,
} from "./core/types.js";

// Events
export { createEventBus } from "./core/events.js";
export type {
  EventBus,
  EventListener,
  EventSource,
  HomfyEvent,
  ObjectChangedEvent,
  ObjectEvent,
  PropertyChangedEvent,
  PropertyCurrentEvent,
} from "./core/events.js";

// Schema & triggers
export {
  _setSchemaRuntime,
  and,
  buildSchema,
  createActionHandle,
  createColorPropertyHandle,
  createPropertyHandle,
  createTimePropertyHandle,
  eq,
  evaluateCondition,
  extractPropertyRefs,
  gt,
  gte,
  isActionRef,
  isClockCondition,
  isCondition,
  isEventRef,
  isPropertyHandle,
  isPropertyRef,
  lt,
  lte,
  neq,
  not,
  or,
  parseTimeComponents,
  toPlainTarget,
  wrapCondition,
} from "./core/schema.js";
export type {
  ActionHandle,
  ClockCronCondition,
  ClockIsCondition,
  ClockIsMatch,
  ColorPropertyHandle,
  Condition,
  ConditionBuilder,
  EventRef,
  ObjectSchema,
  PropertyHandle,
  PropertyRef,
  PropertyTsType,
  Schema,
  SchemaEntry,
  SchemaRuntime,
  TimePropertyHandle,
  TriggerTarget,
} from "./core/schema.js";

// Script API (trigger, log — for use in scripts)
export {
  _handleActionResult,
  _handlePropertyUpdate,
  _handleTriggerFired,
  _initPropertyValues,
  _initScriptContext,
  _setCurrentScript,
  log,
  trigger,
} from "./core/script-api.js";

// Utilities
export { isValidName, toCamelCase } from "./core/names.js";

// Color utilities
export {
  hexToHsl,
  hexToRgb,
  hexToXy,
  hslToHex,
  hslToRgb,
  rgbToHex,
  rgbToHsl,
  rgbToXy,
  xyToHex,
  xyToRgb,
} from "./core/color.js";
export type { CieXy, HSL, RGB } from "./core/color.js";
