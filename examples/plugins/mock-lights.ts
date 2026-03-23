// Mock Lights — demo plugin for testing Homfy
// Place this in ~/.homfy/plugins/mock-lights.ts

import type { PluginAPI } from "homfy";

export default function (plugin: PluginAPI) {
  // ── Living Room Light ───────────────────────────────────
  const living = plugin.registerObject("livingRoom", { name: "Living Room Light" });
  living.defineProperty("on", { type: "boolean", writable: true, value: false });
  living.defineProperty("brightness", { type: "integer", writable: true, value: 100 });
  living.defineProperty("power", { type: "float", writable: false, value: 0.0 });

  // Local state tracking (mirrors property values for use in actions)
  let livingOn = false;
  let livingBrightness = 100;

  living.onSet("on", async (value) => {
    livingOn = value as boolean;
    plugin.log.info(`Living room light → ${livingOn ? "ON" : "OFF"}`);
    living.set("on", livingOn);
    living.set("power", livingOn ? 8.5 : 0.0);
  });

  living.onSet("brightness", async (value) => {
    livingBrightness = value as number;
    plugin.log.info(`Living room brightness → ${livingBrightness}`);
    living.set("brightness", livingBrightness);
  });

  // Toggle the light on/off and return the new state
  living.defineAction("toggle", () => {
    livingOn = !livingOn;
    living.set("on", livingOn);
    living.set("power", livingOn ? 8.5 : 0.0);
    plugin.log.info(`Living room light toggled → ${livingOn ? "ON" : "OFF"}`);
    return { message: `Living room light toggled ${livingOn ? "ON" : "OFF"}`, on: livingOn };
  });

  // Flash the light a given number of times (simulated)
  living.defineAction(
    "flash",
    async (times: unknown) => {
      const count = typeof times === "number" ? times : 3;
      plugin.log.info(`Living room light flashing ${count} times`);
      return { message: `Flashed living room light ${count} time(s)`, times: count };
    },
    ["times"],
  );

  // ── Kitchen Light ───────────────────────────────────────
  const kitchen = plugin.registerObject("kitchen", { name: "Kitchen Light" });
  kitchen.defineProperty("on", { type: "boolean", writable: true, value: true });
  kitchen.defineProperty("brightness", { type: "integer", writable: true, value: 80 });
  kitchen.defineProperty("power", { type: "float", writable: false, value: 12.3 });

  let kitchenOn = true;

  kitchen.onSet("on", async (value) => {
    kitchenOn = value as boolean;
    plugin.log.info(`Kitchen light → ${kitchenOn ? "ON" : "OFF"}`);
    kitchen.set("on", kitchenOn);
    kitchen.set("power", kitchenOn ? 12.3 : 0.0);
  });

  kitchen.onSet("brightness", async (value) => {
    plugin.log.info(`Kitchen brightness → ${value}`);
    kitchen.set("brightness", value);
  });

  // Toggle the kitchen light
  kitchen.defineAction("toggle", () => {
    kitchenOn = !kitchenOn;
    kitchen.set("on", kitchenOn);
    kitchen.set("power", kitchenOn ? 12.3 : 0.0);
    plugin.log.info(`Kitchen light toggled → ${kitchenOn ? "ON" : "OFF"}`);
    return { message: `Kitchen light toggled ${kitchenOn ? "ON" : "OFF"}`, on: kitchenOn };
  });

  plugin.log.info("Mock Lights plugin started");

  plugin.on("stop", async () => {
    plugin.log.info("Mock Lights plugin stopped");
  });
}
