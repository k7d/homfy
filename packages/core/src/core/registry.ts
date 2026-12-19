import type { EventBus, EventSource, ObjectChangedEvent } from "./events.js";
import { isValidName } from "./names.js";
import type {
  ActionDef,
  EventDef,
  HomfyObject,
  ObjectMeta,
  Property,
  PropertyDef,
  PropertyType,
  PropertyValue,
} from "./types.js";

// ── Validation helpers ──────────────────────────────────────

const HEX_COLOR_RE = /^[0-9a-f]{6}$/i;

const validateValue = (value: PropertyValue, type: PropertyType): boolean => {
  if (value === null) return true;
  switch (type) {
    case "boolean":
      return typeof value === "boolean";
    case "integer":
      return typeof value === "number" && Number.isInteger(value);
    case "float":
      return typeof value === "number";
    case "string":
      return typeof value === "string";
    case "color":
      return typeof value === "string" && HEX_COLOR_RE.test(value);
    case "blob":
      return Buffer.isBuffer(value);
  }
};

// ── Registry ────────────────────────────────────────────────

export interface ObjectRegistry {
  registerObject(pluginId: string, objectId: string, meta: ObjectMeta, name: string): void;
  removeObject(pluginId: string, objectId: string): void;
  removeAllObjects(pluginId: string): void;
  /** Drop the values kept from a plugin's removed objects, so registering them again starts from defaults. */
  forgetValues(pluginId: string): void;

  defineProperty(pluginId: string, objectId: string, name: string, def: PropertyDef): void;
  defineEvent(pluginId: string, objectId: string, name: string, def: EventDef): void;
  defineAction(pluginId: string, objectId: string, name: string, def: ActionDef): void;
  emitEvent(pluginId: string, objectId: string, name: string, attributes: Record<string, unknown>): void;

  getObject(pluginId: string, objectId: string): HomfyObject | undefined;
  getObjectByName(name: string): HomfyObject | undefined;
  getAllObjects(): readonly HomfyObject[];
  getObjectsByPlugin(pluginId: string): readonly HomfyObject[];

  getProperty(pluginId: string, objectId: string, propertyPath: string): Property | undefined;
  setProperty(
    pluginId: string,
    objectId: string,
    propertyPath: string,
    value: PropertyValue,
    source?: EventSource,
  ): void;

  renameObject(oldName: string, newName: string): void;
  setDisplayName(pluginId: string, objectId: string, name: string): void;
  setDisplayNameWritable(pluginId: string, objectId: string): void;
}

const key = (pluginId: string, objectId: string) => `${pluginId}.${objectId}`;

export const createObjectRegistry = (eventBus?: EventBus): ObjectRegistry => {
  // Keyed by "pluginId.objectId"
  const objects = new Map<string, HomfyObject>();

  // Stashed property values from removed objects — used to preserve state across plugin reloads.
  // Key: "pluginId.objectId.propertyName", Value: last known property value.
  const stash = new Map<string, PropertyValue>();

  const getObject = (pluginId: string, objectId: string): HomfyObject | undefined =>
    objects.get(key(pluginId, objectId));

  const requireObject = (pluginId: string, objectId: string): HomfyObject => {
    const obj = getObject(pluginId, objectId);
    if (!obj) throw new Error(`Object not found: ${pluginId}.${objectId}`);
    return obj;
  };

  const getObjectByName = (name: string): HomfyObject | undefined => [...objects.values()].find((o) => o.name === name);

  const emitChanged = (obj: HomfyObject, change: ObjectChangedEvent["change"], oldName?: string) =>
    eventBus?.emit({
      type: "object_changed",
      change,
      objectName: obj.name,
      ...(oldName !== undefined && { oldName }),
      pluginId: obj.pluginId,
      objectId: obj.objectId,
      timestamp: new Date().toISOString(),
    });

  return {
    registerObject(pluginId, objectId, meta, name) {
      const k = key(pluginId, objectId);
      if (objects.has(k)) throw new Error(`Object already registered: ${k}`);

      if (!isValidName(name)) {
        throw new Error(`Invalid object name: "${name}". Use alphanumeric characters and underscores only.`);
      }

      if (getObjectByName(name)) {
        throw new Error(`Object name already in use: ${name}`);
      }

      const obj: HomfyObject = {
        pluginId,
        objectId,
        name,
        meta,
        displayNameWritable: false,
        properties: new Map(),
        events: new Map(),
        actions: new Map(),
      };
      objects.set(k, obj);
      emitChanged(obj, "added");
    },

    removeObject(pluginId, objectId) {
      const k = key(pluginId, objectId);
      const obj = objects.get(k);
      if (!obj) return;
      for (const [propName, prop] of obj.properties) {
        stash.set(`${pluginId}.${objectId}.${propName}`, prop.value);
      }
      objects.delete(k);
      emitChanged(obj, "removed");
    },

    removeAllObjects(pluginId) {
      for (const [k, obj] of objects) {
        if (k.startsWith(`${pluginId}.`)) {
          for (const [propName, prop] of obj.properties) {
            stash.set(`${pluginId}.${obj.objectId}.${propName}`, prop.value);
          }
          objects.delete(k);
          emitChanged(obj, "removed");
        }
      }
    },

    forgetValues(pluginId) {
      for (const k of stash.keys()) if (k.startsWith(`${pluginId}.`)) stash.delete(k);
    },

    defineProperty(pluginId, objectId, name, def) {
      const obj = requireObject(pluginId, objectId);
      if (obj.properties.has(name)) {
        throw new Error(`Property already exists: ${pluginId}.${objectId}.${name}`);
      }
      // Restore stashed value from a previous registration (e.g. plugin reload),
      // falling back to the definition's default value.
      const stashKey = `${pluginId}.${objectId}.${name}`;
      const stashedValue = stash.get(stashKey);
      stash.delete(stashKey);
      const defaultValue = def.value ?? null;
      const value = stashedValue !== undefined && validateValue(stashedValue, def.type) ? stashedValue : defaultValue;
      if (!validateValue(value, def.type)) {
        throw new Error(`Invalid value for type ${def.type}: ${value}`);
      }
      obj.properties.set(name, {
        name,
        type: def.type,
        writable: def.writable,
        ...(def.statistics && { statistics: def.statistics }),
        value,
      });
      emitChanged(obj, "updated");
    },

    defineEvent(pluginId, objectId, name, def) {
      const obj = requireObject(pluginId, objectId);
      if (obj.events.has(name)) {
        throw new Error(`Event already defined: ${pluginId}.${objectId}.${name}`);
      }
      obj.events.set(name, def);
      emitChanged(obj, "updated");
    },

    defineAction(pluginId, objectId, name, def) {
      const obj = requireObject(pluginId, objectId);
      if (obj.actions.has(name)) {
        throw new Error(`Action already defined: ${pluginId}.${objectId}.${name}`);
      }
      obj.actions.set(name, { params: def.params ?? [] });
      emitChanged(obj, "updated");
    },

    emitEvent(pluginId, objectId, name, attributes) {
      const obj = requireObject(pluginId, objectId);
      if (!obj.events.has(name)) {
        throw new Error(`Event not defined: ${pluginId}.${objectId}.${name}`);
      }
      if (eventBus) {
        eventBus.emit({
          type: "object_event",
          objectName: obj.name,
          pluginId,
          objectId,
          event: name,
          attributes,
          timestamp: new Date().toISOString(),
        });
      }
    },

    getObject,
    getObjectByName,

    getAllObjects() {
      return [...objects.values()];
    },

    getObjectsByPlugin(pluginId) {
      return [...objects.values()].filter((o) => o.pluginId === pluginId);
    },

    getProperty(pluginId, objectId, propertyPath) {
      const obj = getObject(pluginId, objectId);
      return obj?.properties.get(propertyPath);
    },

    setProperty(pluginId, objectId, propertyPath, value, source = "object") {
      const obj = requireObject(pluginId, objectId);
      const prop = obj.properties.get(propertyPath);
      if (!prop) {
        throw new Error(`Property not found: ${pluginId}.${objectId}.${propertyPath}`);
      }
      if (!validateValue(value, prop.type)) {
        throw new Error(`Invalid value for type ${prop.type}: ${value}`);
      }
      const oldValue = prop.value;
      prop.value = value;

      if (eventBus && oldValue !== value) {
        eventBus.emit({
          type: "property_changed",
          source,
          objectName: obj.name,
          pluginId,
          objectId,
          property: propertyPath,
          oldValue,
          newValue: value,
          timestamp: new Date().toISOString(),
        });
      }
    },

    renameObject(oldName, newName) {
      if (!isValidName(newName)) {
        throw new Error(`Invalid object name: "${newName}". Use alphanumeric characters and underscores only.`);
      }

      const obj = getObjectByName(oldName);
      if (!obj) throw new Error(`Object not found: ${oldName}`);

      const existing = getObjectByName(newName);
      if (existing && existing !== obj) {
        throw new Error(`Object name already in use: ${newName}`);
      }

      if (newName === oldName) return;
      obj.name = newName;
      emitChanged(obj, "renamed", oldName);
    },

    setDisplayName(pluginId, objectId, name) {
      const obj = requireObject(pluginId, objectId);
      if (obj.meta.name === name) return;
      obj.meta = { ...obj.meta, name };
      emitChanged(obj, "updated");
    },

    setDisplayNameWritable(pluginId, objectId) {
      const obj = requireObject(pluginId, objectId);
      if (obj.displayNameWritable) return;
      obj.displayNameWritable = true;
      emitChanged(obj, "updated");
    },
  };
};
