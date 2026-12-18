// ── Data types ──────────────────────────────────────────────

export type PropertyType = "boolean" | "integer" | "float" | "string" | "color" | "blob";

export type PropertyValue = boolean | number | string | Buffer | null;

/**
 * How history rolls a number up into buckets. `measurement` (the default) keeps a time-weighted mean,
 * min and max. `total` is for counters that only grow, such as energy meters: buckets keep the increase,
 * and a drop counts as a reset. `none` keeps raw changes only.
 */
export type PropertyStatistics = "measurement" | "total" | "none";

export interface PropertyDef {
  readonly type: PropertyType;
  readonly writable: boolean;
  readonly value?: PropertyValue;
  readonly statistics?: PropertyStatistics;
}

export interface Property {
  readonly name: string;
  readonly type: PropertyType;
  readonly writable: boolean;
  readonly statistics?: PropertyStatistics;
  value: PropertyValue;
}

export interface EventDef {
  // Marker interface — declares that an object supports this event.
}

export interface ActionDef {
  readonly params: string[];
}

export interface ObjectMeta {
  readonly name: string;
}

export interface HomfyObject {
  readonly pluginId: string;
  readonly objectId: string;
  name: string;
  meta: ObjectMeta;
  /** Whether the plugin can write a new display name back to the device. */
  displayNameWritable: boolean;
  readonly properties: Map<string, Property>;
  readonly events: Map<string, EventDef>;
  readonly actions: Map<string, ActionDef>;
}

// ── Plugin status ───────────────────────────────────────────

export type PluginStatus = "loading" | "running" | "stopped" | "error";

export interface PluginInfo {
  readonly id: string;
  readonly path: string;
  status: PluginStatus;
  error?: string;
}

// ── Plugin-facing API (used inside worker shim) ─────────────

export interface ObjectHandle {
  defineProperty(name: string, def: PropertyDef): void;
  set(propertyName: string, value: PropertyValue): void;
  onSet(propertyName: string, handler: (value: PropertyValue) => Promise<void> | void): void;
  defineEvent(name: string, def?: EventDef): void;
  emitEvent(name: string, attributes?: Record<string, unknown>): void;
  defineAction(name: string, handler: (...args: unknown[]) => Promise<unknown> | unknown, params?: string[]): void;
  /** Show a new display name (`meta.name`), for example after the device was renamed in its own app. */
  setDisplayName(name: string): void;
  /**
   * Let people change the display name from Homfy. The handler writes the name to the device and
   * throws when it can't; Homfy then shows the new name.
   */
  onDisplayNameSet(handler: (name: string) => Promise<void> | void): void;
}

/**
 * Filesystem-backed JSON store for plugin configuration.
 *
 * Each plugin gets its own directory at `<home>/config/<pluginId>/`.
 * Files are stored as `<objectId>.json`. Plugins use this to persist
 * device configs, credentials, or any data that should survive restarts.
 *
 * Accessible via `plugin.config` in the {@link PluginAPI}.
 */
export interface PluginConfigStore {
  /** Return IDs of all stored configs (filenames without `.json`). */
  list(): string[];

  /** Load a config by object ID. Returns `null` if not found or unparseable. */
  load<T = unknown>(objectId: string): T | null;

  /** Save a config by object ID. Creates the plugin directory if needed. */
  save(objectId: string, config: unknown): void;

  /** Delete a config by object ID. No-op if it doesn't exist. */
  remove(objectId: string): void;

  /** Absolute path to this plugin's config directory. */
  readonly dir: string;
}

// ── Plugin events ───────────────────────────────────────────

export interface PluginStopEvent {
  type: "stop";
}

export type PluginHandler<E> = (event: E) => Promise<void> | void;

// ── Plugin API ──────────────────────────────────────────────

export interface PluginAPI {
  readonly pluginId: string;
  config: PluginConfigStore;
  log: {
    info(msg: string): void;
    warn(msg: string): void;
    error(msg: string): void;
  };
  registerObject(objectId: string, meta: ObjectMeta): ObjectHandle;

  /** Register a lifecycle handler. */
  on(event: "stop", handler: PluginHandler<PluginStopEvent>): void;
}

export type PluginFactory = (plugin: PluginAPI) => Promise<void> | void;

import type { HomfyEvent } from "./events.js";

export type TriggerHandler = (event: HomfyEvent) => Promise<void> | void;

// ── Worker ↔ Main message protocol ─────────────────────────

export type WorkerToMainMessage =
  | { kind: "register-object"; objectId: string; meta: ObjectMeta }
  | { kind: "add-property"; objectId: string; name: string; def: PropertyDef }
  | {
      kind: "set-property";
      objectId: string;
      name: string;
      value: PropertyValue;
      source: "object" | "client";
    }
  | { kind: "define-event"; objectId: string; name: string; def: EventDef }
  | { kind: "emit-event"; objectId: string; name: string; attributes: Record<string, unknown> }
  | { kind: "define-action"; objectId: string; name: string; params: string[] }
  | { kind: "set-display-name"; objectId: string; name: string }
  | { kind: "define-display-name-handler"; objectId: string }
  // Reply to action-invoke and display-name-set-request
  | { kind: "action-result"; requestId: string; value: unknown; error?: string }
  | { kind: "log"; level: "info" | "warn" | "error"; msg: string }
  | { kind: "ready" }
  | { kind: "stopped" };

export type MainToWorkerMessage =
  | { kind: "property-set-request"; objectId: string; name: string; value: PropertyValue }
  | { kind: "action-invoke"; requestId: string; objectId: string; name: string; args: unknown[] }
  | { kind: "display-name-set-request"; requestId: string; objectId: string; name: string }
  | { kind: "stop" };

// ── Script ↔ Main message protocol ─────────────────────────

import type { TriggerTarget } from "./schema.js";

export type ScriptToMainMessage =
  | { kind: "register-trigger"; triggerId: string; target: TriggerTarget }
  | { kind: "set-ref"; objectName: string; propertyName: string; value: PropertyValue }
  | {
      kind: "invoke-action";
      requestId: string;
      objectName: string;
      actionName: string;
      args: unknown[];
    }
  | { kind: "log"; level: "info" | "warn" | "error"; msg: string }
  | { kind: "ready" };

export type MainToScriptMessage =
  | { kind: "trigger-fired"; triggerId: string; event: HomfyEvent }
  | { kind: "property-update"; objectName: string; propertyName: string; value: PropertyValue }
  | { kind: "action-result"; requestId: string; value: unknown; error?: string };
