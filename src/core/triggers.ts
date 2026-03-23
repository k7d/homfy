/**
 * Trigger engine — evaluates registered triggers against live events.
 *
 * Condition-based triggers use **edge detection**: the handler fires
 * only when the condition transitions from `false` to `true`.
 *
 * Event-based triggers fire on every matching event emission.
 */

import type { HomfyEvent, ObjectEvent, PropertyChangedEvent } from "./events.js";
import type { Condition, PropertyLookup, TriggerTarget } from "./schema.js";
import {
  evaluateCondition,
  extractPropertyRefs,
  isClockCondition,
  isCondition,
  isEventRef,
} from "./schema.js";

// ── Types ───────────────────────────────────────────────────

export interface TriggerFiredCallback {
  (triggerId: string, pluginId: string, event: HomfyEvent): void;
}

interface RegisteredTrigger {
  readonly triggerId: string;
  readonly pluginId: string;
  readonly target: TriggerTarget;
  /** Pre-computed set of "objectName\0propertyName" keys for fast relevance checks. */
  readonly watchedProperties: Set<string>;
  /** Last evaluated condition result — used for edge detection. */
  previousResult: boolean;
}

export interface TriggerEngine {
  /** Register a new trigger. Returns immediately; evaluation is async via EventBus. */
  register(triggerId: string, pluginId: string, target: TriggerTarget): void;
  /** Remove all triggers registered by a plugin (e.g. on reload). */
  unregisterAll(pluginId: string): void;
  /** Subscribe to trigger-fire notifications. */
  onFired(callback: TriggerFiredCallback): void;
  /** Unsubscribe from the event bus and release resources. */
  destroy(): void;
}

// ── Factory ─────────────────────────────────────────────────

export const createTriggerEngine = (
  lookup: PropertyLookup,
  onEvent: (listener: (event: HomfyEvent) => void) => void,
  offEvent: (listener: (event: HomfyEvent) => void) => void,
): TriggerEngine => {
  const triggers = new Map<string, RegisteredTrigger>();
  const callbacks: TriggerFiredCallback[] = [];

  const fire = (trigger: RegisteredTrigger, event: HomfyEvent) => {
    for (const cb of callbacks) {
      try {
        cb(trigger.triggerId, trigger.pluginId, event);
      } catch {
        /* don't let a bad callback break the engine */
      }
    }
  };

  // ── Event listener ──────────────────────────────────────

  const eventListener = (event: HomfyEvent) => {
    for (const trigger of triggers.values()) {
      const { target } = trigger;

      // Event-ref triggers: fire on every matching object_event
      if (isEventRef(target)) {
        if (event.type === "object_event") {
          const oe = event as ObjectEvent;
          if (oe.objectName === target.objectName && oe.event === target.eventName) {
            fire(trigger, event);
          }
        }
        continue;
      }

      // Clock conditions: level-triggered — fire on every matching tick.
      // This matches cron semantics: a condition fires each time the
      // current second satisfies the matcher or cron expression.
      if (isClockCondition(target)) {
        if (event.type === "property_changed") {
          const pe = event as PropertyChangedEvent;
          const key = `${pe.objectName}\0${pe.property}`;
          if (!trigger.watchedProperties.has(key)) continue;

          const now = evaluateCondition(target as Condition, lookup);
          if (now) {
            fire(trigger, event);
          }
        }
        continue;
      }

      // Condition triggers: edge-detect false→true
      if (isCondition(target)) {
        // Only re-evaluate when a relevant property changes
        if (event.type === "property_changed") {
          const pe = event as PropertyChangedEvent;
          const key = `${pe.objectName}\0${pe.property}`;
          if (!trigger.watchedProperties.has(key)) continue;

          const now = evaluateCondition(target as Condition, lookup);
          const prev = trigger.previousResult;
          trigger.previousResult = now;

          // Don't fire when a property transitions from unknown (null) —
          // this is initialization (e.g. startup), not a real state change.
          if (pe.oldValue === null) continue;

          if (!prev && now) {
            fire(trigger, event);
          }
        }
      }
    }
  };

  onEvent(eventListener);

  // ── Public API ──────────────────────────────────────────

  return {
    register(triggerId, pluginId, target) {
      const watchedProperties = new Set<string>();
      for (const ref of extractPropertyRefs(target)) {
        watchedProperties.add(`${ref.objectName}\0${ref.propertyName}`);
      }

      let previousResult = false;
      if (isCondition(target)) {
        previousResult = evaluateCondition(target as Condition, lookup);
      }

      triggers.set(triggerId, { triggerId, pluginId, target, watchedProperties, previousResult });
    },

    unregisterAll(pluginId) {
      for (const [id, trigger] of triggers) {
        if (trigger.pluginId === pluginId) triggers.delete(id);
      }
    },

    onFired(callback) {
      callbacks.push(callback);
    },

    destroy() {
      offEvent(eventListener);
      triggers.clear();
      callbacks.length = 0;
    },
  };
};
