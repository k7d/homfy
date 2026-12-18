import type { PropertyValue } from "./types.js";

// ── Event types ─────────────────────────────────────────────

export type EventSource = "object" | "client";

export interface PropertyChangedEvent {
  type: "property_changed";
  source: EventSource;
  objectName: string;
  pluginId: string;
  objectId: string;
  property: string;
  oldValue: PropertyValue;
  newValue: PropertyValue;
  timestamp: string;
}

export interface PropertyCurrentEvent {
  type: "property_current";
  objectName: string;
  pluginId: string;
  objectId: string;
  property: string;
  value: PropertyValue;
  timestamp: string;
}

export interface ObjectEvent {
  type: "object_event";
  objectName: string;
  pluginId: string;
  objectId: string;
  event: string;
  attributes: Record<string, unknown>;
  timestamp: string;
}

/** An object was added, removed or renamed, or got a new property, event or action. */
export interface ObjectChangedEvent {
  type: "object_changed";
  change: "added" | "removed" | "renamed" | "updated";
  objectName: string;
  /** The previous name, for renames. */
  oldName?: string;
  pluginId: string;
  objectId: string;
  timestamp: string;
}

export type HomfyEvent = PropertyChangedEvent | PropertyCurrentEvent | ObjectEvent | ObjectChangedEvent;

// ── Event bus ───────────────────────────────────────────────

export type EventListener = (event: HomfyEvent) => void;

export interface EventBus {
  emit(event: HomfyEvent): void;
  on(listener: EventListener): void;
  off(listener: EventListener): void;
}

export const createEventBus = (): EventBus => {
  const listeners = new Set<EventListener>();

  return {
    emit(event) {
      for (const listener of listeners) {
        try {
          listener(event);
        } catch {
          // Don't let a bad listener break the bus
        }
      }
    },

    on(listener) {
      listeners.add(listener);
    },

    off(listener) {
      listeners.delete(listener);
    },
  };
};
