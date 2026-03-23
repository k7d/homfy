/**
 * Script API — module-level functions for use in Homfy scripts.
 *
 * These functions are initialized by the script worker before any
 * scripts are loaded. They communicate with the main thread via
 * a send function injected at init time.
 *
 * Scripts import them from "homfy":
 *
 *   import { trigger, log } from "homfy";
 */

import type { HomfyEvent } from "./events.js";
import type { TriggerTarget } from "./schema.js";
import {
  _setSchemaRuntime,
  extractPropertyRefs,
  isCondition,
  isEventRef,
  toPlainTarget,
} from "./schema.js";
import type { PropertyValue, ScriptToMainMessage, TriggerHandler } from "./types.js";

// ── Module-level state ──────────────────────────────────────

let sendFn: ((msg: ScriptToMainMessage) => void) | null = null;
let nextTriggerId = 0;
let nextActionRequestId = 0;
let currentScript: string | null = null;
const triggerHandlers = new Map<string, { handler: TriggerHandler; scriptName: string | null }>();
const pendingActionInvocations = new Map<
  string,
  { resolve: (v: unknown) => void; reject: (e: Error) => void }
>();

/**
 * Local property value cache — kept in sync with the main thread via
 * property-update messages so that PropertyHandle.get() works
 * synchronously inside script handlers.
 *
 * Key: "objectName", Value: Map<propertyName, PropertyValue>
 */
const valueCache = new Map<string, Map<string, PropertyValue>>();

// ── Initialization (called by script-worker) ────────────────

/**
 * Initialize the script context. Must be called before any script is loaded.
 * @internal
 */
export const _initScriptContext = (send: (msg: ScriptToMainMessage) => void): void => {
  sendFn = send;

  // Wire up the schema runtime so PropertyHandle.get/set and ActionHandle work
  _setSchemaRuntime({
    get(objectName: string, propertyName: string): PropertyValue {
      const props = valueCache.get(objectName);
      return props?.get(propertyName) ?? null;
    },
    set(objectName: string, propertyName: string, value: PropertyValue): void {
      send({ kind: "set-ref", objectName, propertyName, value });
    },
    invokeAction(objectName: string, actionName: string, args: unknown[]): Promise<unknown> {
      const requestId = `sa_${nextActionRequestId++}`;
      return new Promise((resolve, reject) => {
        pendingActionInvocations.set(requestId, { resolve, reject });
        send({ kind: "invoke-action", requestId, objectName, actionName, args });
      });
    },
  });
};

/**
 * Load initial property values into the local cache.
 * Called by the script worker with data from workerData.
 * @internal
 */
export const _initPropertyValues = (
  values: Record<string, Record<string, PropertyValue>>,
): void => {
  valueCache.clear();
  for (const [objectName, props] of Object.entries(values)) {
    const map = new Map<string, PropertyValue>();
    for (const [propName, value] of Object.entries(props)) {
      map.set(propName, value);
    }
    valueCache.set(objectName, map);
  }
};

/**
 * Update a single property value in the local cache.
 * Called when the main thread sends a property-update message.
 * @internal
 */
export const _handlePropertyUpdate = (
  objectName: string,
  propertyName: string,
  value: PropertyValue,
): void => {
  let props = valueCache.get(objectName);
  if (!props) {
    props = new Map();
    valueCache.set(objectName, props);
  }
  props.set(propertyName, value);
};

/**
 * Set the name of the script currently being loaded (for log attribution).
 * @internal
 */
export const _setCurrentScript = (name: string | null): void => {
  currentScript = name;
};

/**
 * Look up and invoke a trigger handler by ID.
 * Restores the script name for the duration of the handler so that
 * `log.info()` etc. inside handlers are correctly attributed.
 * @internal
 */
export const _handleTriggerFired = async (triggerId: string, event: HomfyEvent): Promise<void> => {
  const entry = triggerHandlers.get(triggerId);
  if (!entry) return;
  const prev = currentScript;
  currentScript = entry.scriptName;
  try {
    await entry.handler(event);
  } finally {
    currentScript = prev;
  }
};

/**
 * Handle an action result from the main thread.
 * Resolves or rejects the pending action invocation promise.
 * @internal
 */
export const _handleActionResult = (requestId: string, value: unknown, error?: string): void => {
  const pending = pendingActionInvocations.get(requestId);
  if (!pending) return;
  pendingActionInvocations.delete(requestId);
  if (error) {
    pending.reject(new Error(error));
  } else {
    pending.resolve(value);
  }
};

// ── Public script functions ─────────────────────────────────

const requireContext = (): ((msg: ScriptToMainMessage) => void) => {
  if (!sendFn)
    throw new Error("Script API not initialized — trigger/log/set can only be used inside scripts");
  return sendFn;
};

/**
 * Extract a human-readable expression string from a factory function's source.
 * `() => eq($.foo.bar, true)` → `eq($.foo.bar, true)`
 */
const extractExpression = (factory: () => TriggerTarget): string => {
  const src = factory.toString();
  // Arrow: () => expr
  const arrow = src.replace(/^\s*\(\)\s*=>\s*/, "");
  if (arrow !== src) return arrow.trim();
  // function() { return expr; }
  const fn = src.replace(/^\s*function\s*\(\)\s*\{\s*return\s+/, "").replace(/;\s*}\s*$/, "");
  if (fn !== src) return fn.trim();
  return src;
};

/**
 * Extract the call site of `trigger()` from a stack trace captured inside
 * `trigger()`.  Returns a string like `(scripts/script5.ts:19)` or empty.
 */
const extractCallSite = (stack: string | undefined): string => {
  if (!stack) return "";
  for (const line of stack.split("\n").slice(1)) {
    // Skip frames from within this module
    if (line.includes("script-api")) continue;
    // Match: "  at X (/path/file.ts:19:5)" or "  at /path/file.ts:19:5"
    const m = line.match(/\((.+?):(\d+):\d+\)|at\s+(.+?):(\d+):\d+/);
    if (m) {
      const file = m[1] || m[3];
      const lineNum = m[2] || m[4];
      const idx = file.lastIndexOf("/scripts/");
      const display = idx >= 0 ? file.slice(idx + 1) : file.split("/").pop() || file;
      return `(${display}:${lineNum})`;
    }
  }
  return "";
};

/**
 * Given an expression that produced an undefined result, describe the
 * likely culprit.  Looks for `$.object.path.leaf` and reports that
 * `leaf` is not defined on the parent path.
 */
const describeUndefined = (expr: string): string => {
  const pathMatch = expr.match(/(\$(?:\.[a-zA-Z0-9_]+)+)/);
  if (pathMatch) {
    const path = pathMatch[1];
    const lastDot = path.lastIndexOf(".");
    if (lastDot > 0) {
      const parent = path.slice(0, lastDot);
      const leaf = path.slice(lastDot + 1);
      return `\`${leaf}\` is not defined on \`${parent}\``;
    }
  }
  return "evaluated to undefined — check for typos in property/event names";
};

/**
 * Validate a trigger target returned by the factory.  Returns an error
 * description if invalid, or `null` if valid.
 */
const validateTarget = (target: unknown, expr: string): string | null => {
  if (target == null) {
    return describeUndefined(expr);
  }

  if (typeof target !== "object" || !("__kind" in target)) {
    return "did not return a valid trigger target";
  }

  const t = target as TriggerTarget;
  if (isEventRef(t)) return null;

  if (isCondition(t)) {
    try {
      for (const ref of extractPropertyRefs(t)) {
        if (!ref || typeof ref !== "object" || !ref.objectName || !ref.propertyName) {
          return describeUndefined(expr);
        }
      }
    } catch {
      return "contains an invalid expression";
    }
    return null;
  }

  return "did not return a valid trigger target";
};

/** Format a log message with the current script name prefix. */
const formatMsg = (msg: string): string => (currentScript ? `${currentScript}: ${msg}` : msg);

/**
 * Register a trigger.
 *
 * - `when` — factory function returning a trigger target (condition or
 *   event ref). Using a factory allows graceful handling of missing
 *   schema entries — if the factory throws (e.g. because an object was
 *   removed from the schema), the error is logged and the trigger is
 *   skipped instead of crashing the entire script.
 * - `then` — handler invoked when a condition transitions false→true
 *   (edge-triggered) or when an event is emitted.
 */
export const trigger = (opts: { when: () => TriggerTarget; then: TriggerHandler }): void => {
  const send = requireContext();
  const callSite = extractCallSite(new Error().stack);

  let target: TriggerTarget;
  try {
    target = opts.when();
  } catch (err) {
    const expr = extractExpression(opts.when);
    const errMsg = err instanceof Error ? err.message : String(err);
    send({
      kind: "log",
      level: "warn",
      msg: formatMsg(`trigger \`${expr}\`: ${errMsg} ${callSite}`.trimEnd()),
    });
    return;
  }

  const expr = extractExpression(opts.when);
  const error = validateTarget(target, expr);
  if (error) {
    send({
      kind: "log",
      level: "warn",
      msg: formatMsg(`trigger \`${expr}\`: ${error} ${callSite}`.trimEnd()),
    });
    return;
  }

  const triggerId = `st_${nextTriggerId++}`;
  triggerHandlers.set(triggerId, { handler: opts.then, scriptName: currentScript });
  send({ kind: "register-trigger", triggerId, target: toPlainTarget(target) });
};

/**
 * Logger for scripts. Messages appear in the server log with script
 * attribution, e.g. `[scripts:automations] some message`.
 */
export const log = {
  info(msg: string): void {
    requireContext()({ kind: "log", level: "info", msg: formatMsg(msg) });
  },
  warn(msg: string): void {
    requireContext()({ kind: "log", level: "warn", msg: formatMsg(msg) });
  },
  error(msg: string): void {
    requireContext()({ kind: "log", level: "error", msg: formatMsg(msg) });
  },
};
