import { beforeEach, describe, expect, it } from "vitest";
import { createEventBus, type EventBus, type HomfyEvent } from "../../src/core/events.js";
import { createObjectRegistry, type ObjectRegistry } from "../../src/core/registry.js";

describe("ObjectRegistry", () => {
  let registry: ObjectRegistry;

  beforeEach(() => {
    registry = createObjectRegistry();
  });

  describe("registerObject", () => {
    it("registers an object with a name", () => {
      registry.registerObject("hue", "livingRoom", { name: "Living Room" }, "livingRoom");
      const obj = registry.getObject("hue", "livingRoom");
      expect(obj?.pluginId).toBe("hue");
      expect(obj?.objectId).toBe("livingRoom");
      expect(obj?.name).toBe("livingRoom");
      expect(obj?.meta.name).toBe("Living Room");
    });

    it("throws on duplicate registration", () => {
      registry.registerObject("hue", "livingRoom", { name: "Living Room" }, "livingRoom");
      expect(() => registry.registerObject("hue", "livingRoom", { name: "Dup" }, "dup")).toThrow(/already registered/);
    });

    it("throws on duplicate name globally", () => {
      registry.registerObject("hue", "a", { name: "A" }, "myObject");
      expect(() => registry.registerObject("hue", "b", { name: "B" }, "myObject")).toThrow(/already in use/);
    });

    it("throws on duplicate name across plugins", () => {
      registry.registerObject("hue", "a", { name: "A" }, "myObject");
      expect(() => registry.registerObject("shelly", "b", { name: "B" }, "myObject")).toThrow(/already in use/);
    });

    it("throws on invalid name", () => {
      expect(() => registry.registerObject("hue", "a", { name: "A" }, "invalid name")).toThrow(/Invalid object name/);
    });
  });

  describe("removeObject", () => {
    it("removes an object", () => {
      registry.registerObject("hue", "a", { name: "A" }, "a");
      registry.removeObject("hue", "a");
      expect(registry.getObject("hue", "a")).toBeUndefined();
    });
  });

  describe("removeAllObjects", () => {
    it("removes all objects for a plugin", () => {
      registry.registerObject("hue", "a", { name: "A" }, "a");
      registry.registerObject("hue", "b", { name: "B" }, "b");
      registry.registerObject("shelly", "c", { name: "C" }, "c");
      registry.removeAllObjects("hue");
      expect(registry.getObjectsByPlugin("hue").length).toBe(0);
      expect(registry.getObjectsByPlugin("shelly").length).toBe(1);
    });
  });

  describe("property value stashing across remove/re-add", () => {
    it("preserves property values when object is removed and re-added (plugin reload)", () => {
      registry.registerObject("hue", "lr", { name: "LR" }, "lr");
      registry.defineProperty("hue", "lr", "on", { type: "boolean", writable: true, value: false });
      registry.setProperty("hue", "lr", "on", true);

      // Simulate plugin reload: remove all, then re-register
      registry.removeAllObjects("hue");
      registry.registerObject("hue", "lr", { name: "LR" }, "lr");
      registry.defineProperty("hue", "lr", "on", { type: "boolean", writable: true, value: false });

      // Property should have the stashed value (true), not the default (false)
      expect(registry.getProperty("hue", "lr", "on")?.value).toBe(true);
    });

    it("preserves values on single object removal", () => {
      registry.registerObject("hue", "lr", { name: "LR" }, "lr");
      registry.defineProperty("hue", "lr", "brightness", {
        type: "integer",
        writable: true,
        value: 0,
      });
      registry.setProperty("hue", "lr", "brightness", 75);

      registry.removeObject("hue", "lr");
      registry.registerObject("hue", "lr", { name: "LR" }, "lr");
      registry.defineProperty("hue", "lr", "brightness", {
        type: "integer",
        writable: true,
        value: 0,
      });

      expect(registry.getProperty("hue", "lr", "brightness")?.value).toBe(75);
    });

    it("does not emit event when stashed value matches re-synced value", () => {
      const eventBus = createEventBus();
      const events: HomfyEvent[] = [];
      eventBus.on((e) => e.type !== "object_changed" && events.push(e));
      const reg = createObjectRegistry(eventBus);

      reg.registerObject("shelly", "sw", { name: "SW" }, "sw");
      reg.defineProperty("shelly", "sw", "on", { type: "boolean", writable: true, value: false });
      reg.setProperty("shelly", "sw", "on", true); // event 1: false → true
      expect(events.length).toBe(1);

      // Simulate reload
      reg.removeAllObjects("shelly");
      reg.registerObject("shelly", "sw", { name: "SW" }, "sw");
      reg.defineProperty("shelly", "sw", "on", { type: "boolean", writable: true, value: false });

      // Re-sync from object — value is still true, should be deduped
      reg.setProperty("shelly", "sw", "on", true);
      expect(events.length).toBe(1); // no new event
    });

    it("falls back to default when stashed value has wrong type", () => {
      registry.registerObject("hue", "lr", { name: "LR" }, "lr");
      registry.defineProperty("hue", "lr", "on", { type: "boolean", writable: true, value: false });
      registry.setProperty("hue", "lr", "on", true);

      registry.removeAllObjects("hue");
      registry.registerObject("hue", "lr", { name: "LR" }, "lr");
      // Re-add with a different type — stashed boolean should be ignored
      registry.defineProperty("hue", "lr", "on", { type: "integer", writable: true, value: 0 });
      expect(registry.getProperty("hue", "lr", "on")?.value).toBe(0);
    });
  });

  describe("defineProperty / getProperty", () => {
    it("adds and retrieves a property", () => {
      registry.registerObject("hue", "lr", { name: "LR" }, "lr");
      registry.defineProperty("hue", "lr", "on", { type: "boolean", writable: true, value: false });
      const prop = registry.getProperty("hue", "lr", "on");
      expect(prop?.name).toBe("on");
      expect(prop?.type).toBe("boolean");
      expect(prop?.writable).toBe(true);
      expect(prop?.value).toBe(false);
    });

    it("defaults value to null", () => {
      registry.registerObject("hue", "lr", { name: "LR" }, "lr");
      registry.defineProperty("hue", "lr", "brightness", { type: "integer", writable: true });
      expect(registry.getProperty("hue", "lr", "brightness")?.value).toBeNull();
    });

    it("throws on invalid value type", () => {
      registry.registerObject("hue", "lr", { name: "LR" }, "lr");
      expect(() => registry.defineProperty("hue", "lr", "on", { type: "boolean", writable: true, value: 42 })).toThrow(
        /Invalid value/,
      );
    });

    it("throws on duplicate property", () => {
      registry.registerObject("hue", "lr", { name: "LR" }, "lr");
      registry.defineProperty("hue", "lr", "on", { type: "boolean", writable: true });
      expect(() => registry.defineProperty("hue", "lr", "on", { type: "boolean", writable: true })).toThrow(
        /already exists/,
      );
    });
  });

  describe("setProperty", () => {
    it("updates a property value", () => {
      registry.registerObject("hue", "lr", { name: "LR" }, "lr");
      registry.defineProperty("hue", "lr", "on", { type: "boolean", writable: true, value: false });
      registry.setProperty("hue", "lr", "on", true);
      expect(registry.getProperty("hue", "lr", "on")?.value).toBe(true);
    });

    it("throws on unknown property", () => {
      registry.registerObject("hue", "lr", { name: "LR" }, "lr");
      expect(() => registry.setProperty("hue", "lr", "nope", true)).toThrow(/not found/);
    });

    it("throws on type mismatch", () => {
      registry.registerObject("hue", "lr", { name: "LR" }, "lr");
      registry.defineProperty("hue", "lr", "on", { type: "boolean", writable: true, value: false });
      expect(() => registry.setProperty("hue", "lr", "on", 42)).toThrow(/Invalid value/);
    });
  });

  describe("getAllObjects", () => {
    it("returns all objects", () => {
      registry.registerObject("hue", "a", { name: "A" }, "a");
      registry.registerObject("shelly", "b", { name: "B" }, "b");
      expect(registry.getAllObjects().length).toBe(2);
    });
  });

  describe("getObjectByName", () => {
    it("finds object by name", () => {
      registry.registerObject("hue", "lr-id", { name: "Living Room" }, "livingRoom");
      const obj = registry.getObjectByName("livingRoom");
      expect(obj?.objectId).toBe("lr-id");
      expect(obj?.pluginId).toBe("hue");
      expect(obj?.name).toBe("livingRoom");
    });

    it("returns undefined for unknown name", () => {
      registry.registerObject("hue", "a", { name: "A" }, "myObject");
      expect(registry.getObjectByName("nope")).toBeUndefined();
    });
  });

  describe("renameObject", () => {
    it("renames an object", () => {
      registry.registerObject("hue", "lr", { name: "LR" }, "livingRoom");
      registry.renameObject("livingRoom", "kitchen");
      expect(registry.getObjectByName("kitchen")?.objectId).toBe("lr");
      expect(registry.getObjectByName("livingRoom")).toBeUndefined();
    });

    it("throws if old name not found", () => {
      registry.registerObject("hue", "lr", { name: "LR" }, "livingRoom");
      expect(() => registry.renameObject("nope", "kitchen")).toThrow(/not found/);
    });

    it("throws if new name already in use", () => {
      registry.registerObject("hue", "a", { name: "A" }, "kitchen");
      registry.registerObject("hue", "b", { name: "B" }, "livingRoom");
      expect(() => registry.renameObject("livingRoom", "kitchen")).toThrow(/already in use/);
    });

    it("throws if new name in use by another plugin", () => {
      registry.registerObject("hue", "a", { name: "A" }, "kitchen");
      registry.registerObject("shelly", "b", { name: "B" }, "livingRoom");
      expect(() => registry.renameObject("livingRoom", "kitchen")).toThrow(/already in use/);
    });

    it("throws on invalid new name", () => {
      registry.registerObject("hue", "lr", { name: "LR" }, "livingRoom");
      expect(() => registry.renameObject("livingRoom", "bad name")).toThrow(/Invalid object name/);
    });

    it("allows renaming to the same name (no-op)", () => {
      registry.registerObject("hue", "lr", { name: "LR" }, "livingRoom");
      registry.renameObject("livingRoom", "livingRoom");
      expect(registry.getObjectByName("livingRoom")?.objectId).toBe("lr");
    });
  });

  describe("event bus integration", () => {
    let eventBus: EventBus;
    let events: HomfyEvent[];
    let registryWithEvents: ObjectRegistry;

    beforeEach(() => {
      eventBus = createEventBus();
      events = [];
      eventBus.on((e) => e.type !== "object_changed" && events.push(e));
      registryWithEvents = createObjectRegistry(eventBus);
    });

    it("emits property_changed when value changes", () => {
      registryWithEvents.registerObject("hue", "lr", { name: "LR" }, "livingRoom");
      registryWithEvents.defineProperty("hue", "lr", "on", {
        type: "boolean",
        writable: true,
        value: false,
      });
      registryWithEvents.setProperty("hue", "lr", "on", true);

      expect(events.length).toBe(1);
      const e = events[0]!;
      expect(e.type).toBe("property_changed");
      expect(e.source).toBe("object");
      expect(e.objectName).toBe("livingRoom");
      expect(e.pluginId).toBe("hue");
      expect(e.objectId).toBe("lr");
      expect(e.property).toBe("on");
      expect(e.oldValue).toBe(false);
      expect(e.newValue).toBe(true);
      expect(e.timestamp).toBeTruthy();
    });

    it("does not emit when value is unchanged", () => {
      registryWithEvents.registerObject("hue", "lr", { name: "LR" }, "livingRoom");
      registryWithEvents.defineProperty("hue", "lr", "on", {
        type: "boolean",
        writable: true,
        value: false,
      });
      registryWithEvents.setProperty("hue", "lr", "on", false);

      expect(events.length).toBe(0);
    });

    it("emits multiple events for multiple changes", () => {
      registryWithEvents.registerObject("hue", "lr", { name: "LR" }, "livingRoom");
      registryWithEvents.defineProperty("hue", "lr", "brightness", {
        type: "integer",
        writable: true,
        value: 0,
      });
      registryWithEvents.setProperty("hue", "lr", "brightness", 50);
      registryWithEvents.setProperty("hue", "lr", "brightness", 100);

      expect(events.length).toBe(2);
      expect(events[0]!.oldValue).toBe(0);
      expect(events[0]!.newValue).toBe(50);
      expect(events[1]!.oldValue).toBe(50);
      expect(events[1]!.newValue).toBe(100);
    });

    it("includes source in event", () => {
      registryWithEvents.registerObject("hue", "lr", { name: "LR" }, "livingRoom");
      registryWithEvents.defineProperty("hue", "lr", "on", {
        type: "boolean",
        writable: true,
        value: false,
      });

      registryWithEvents.setProperty("hue", "lr", "on", true, "client");
      expect(events.length).toBe(1);
      expect(events[0]!.source).toBe("client");

      registryWithEvents.setProperty("hue", "lr", "on", false, "object");
      expect(events.length).toBe(2);
      expect(events[1]!.source).toBe("object");

      registryWithEvents.setProperty("hue", "lr", "on", true);
      expect(events.length).toBe(3);
      expect(events[2]!.source).toBe("object"); // default
    });

    it("emits object_changed when objects are added, updated, renamed and removed", () => {
      const changes: unknown[] = [];
      eventBus.on((e) => {
        if (e.type === "object_changed") changes.push([e.change, e.objectName, e.oldName, e.objectId]);
      });

      registryWithEvents.registerObject("hue", "lr", { name: "LR" }, "livingRoom");
      registryWithEvents.registerObject("hue", "k", { name: "K" }, "kitchen");
      registryWithEvents.defineProperty("hue", "lr", "on", { type: "boolean", writable: true });
      registryWithEvents.defineEvent("hue", "lr", "pressed", {});
      registryWithEvents.defineAction("hue", "lr", "blink", {});
      registryWithEvents.renameObject("livingRoom", "lounge");
      registryWithEvents.renameObject("lounge", "lounge");
      registryWithEvents.removeObject("hue", "k");
      registryWithEvents.removeObject("hue", "missing");
      registryWithEvents.removeAllObjects("hue");

      expect(changes).toEqual([
        ["added", "livingRoom", undefined, "lr"],
        ["added", "kitchen", undefined, "k"],
        ["updated", "livingRoom", undefined, "lr"],
        ["updated", "livingRoom", undefined, "lr"],
        ["updated", "livingRoom", undefined, "lr"],
        ["renamed", "lounge", "livingRoom", "lr"],
        ["removed", "kitchen", undefined, "k"],
        ["removed", "lounge", undefined, "lr"],
      ]);
    });
  });

  describe("object events", () => {
    it("defines and emits an event", () => {
      registry.registerObject("shelly", "sw", { name: "SW" }, "sw");
      registry.defineEvent("shelly", "sw", "singlePush", {});

      const obj = registry.getObject("shelly", "sw")!;
      expect(obj.events.has("singlePush")).toBe(true);
    });

    it("throws on duplicate event definition", () => {
      registry.registerObject("shelly", "sw", { name: "SW" }, "sw");
      registry.defineEvent("shelly", "sw", "singlePush", {});
      expect(() => registry.defineEvent("shelly", "sw", "singlePush", {})).toThrow(/already defined/);
    });

    it("throws on emit for undefined event", () => {
      registry.registerObject("shelly", "sw", { name: "SW" }, "sw");
      expect(() => registry.emitEvent("shelly", "sw", "singlePush", {})).toThrow(/not defined/);
    });

    it("emits object_event through event bus", () => {
      const eventBus = createEventBus();
      const events: HomfyEvent[] = [];
      eventBus.on((e) => e.type !== "object_changed" && events.push(e));
      const reg = createObjectRegistry(eventBus);

      reg.registerObject("shelly", "sw", { name: "SW" }, "wallSwitch");
      reg.defineEvent("shelly", "sw", "singlePush", {});
      reg.emitEvent("shelly", "sw", "singlePush", { duration: 120 });

      expect(events.length).toBe(1);
      const e = events[0]!;
      expect(e.type).toBe("object_event");
      expect(e.objectName).toBe("wallSwitch");
      expect(e.pluginId).toBe("shelly");
      expect(e.objectId).toBe("sw");
      expect(e.event).toBe("singlePush");
      expect(e.attributes).toEqual({ duration: 120 });
      expect(e.timestamp).toBeTruthy();
    });

    it("emits event with empty attributes", () => {
      const eventBus = createEventBus();
      const events: HomfyEvent[] = [];
      eventBus.on((e) => e.type !== "object_changed" && events.push(e));
      const reg = createObjectRegistry(eventBus);

      reg.registerObject("shelly", "sw", { name: "SW" }, "sw");
      reg.defineEvent("shelly", "sw", "longPush", {});
      reg.emitEvent("shelly", "sw", "longPush", {});

      expect(events.length).toBe(1);
      expect(events[0]!.attributes).toEqual({});
    });
  });
});
