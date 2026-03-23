/**
 * Clock built-in — provides a `clock` object with a `time` property
 * that ticks every second and a configurable timezone.
 *
 * The clock is not a worker-based plugin. It registers directly with
 * the ObjectRegistry and runs on the main thread.
 *
 * Properties:
 *   - `time`          — ISO 8601 string, read-only, updates every second
 *   - `config.timezone`   — IANA timezone name, writable (e.g. "Europe/Berlin")
 */

import type { ObjectRegistry } from "../core/registry.js";
import type { PropertyValue } from "../core/types.js";

export const CLOCK_PLUGIN_ID = "_clock";
export const CLOCK_OBJECT_ID = "clock";

export interface ClockBuiltin {
  /** Start the clock ticker. */
  start(): void;
  /** Stop the clock ticker and clean up. */
  stop(): void;
  /** Handle a property set request (from HTTP API or scripts). */
  handleSet(objectId: string, name: string, value: PropertyValue): void;
}

/** Detect the server's default timezone via Intl. */
const getDefaultTimezone = (): string => {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone;
  } catch {
    return "UTC";
  }
};

/** Format a Date as ISO 8601 with timezone offset (e.g. "2026-03-08T16:02:42+01:00"). */
/** Format a Date as "YYYY-MM-DD HH:MM:SS" in the given timezone. */
export const formatDateTimeInTz = (date: Date, timezone: string): string => {
  // Use Intl to get the local date/time components in the target timezone
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: timezone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hour12: false,
  })
    .formatToParts(date)
    .reduce(
      (acc, p) => {
        acc[p.type] = p.value;
        return acc;
      },
      {} as Record<string, string>,
    );

  // Handle the midnight edge case: "24" → "00"
  const hour = parts.hour === "24" ? "00" : parts.hour;

  return `${parts.year}-${parts.month}-${parts.day} ${hour}:${parts.minute}:${parts.second}`;
};

/** Validate that a string is a known IANA timezone. */
const isValidTimezone = (tz: string): boolean => {
  try {
    Intl.DateTimeFormat(undefined, { timeZone: tz });
    return true;
  } catch {
    return false;
  }
};

export const createClock = (registry: ObjectRegistry): ClockBuiltin => {
  const pluginId = CLOCK_PLUGIN_ID;
  const objectId = CLOCK_OBJECT_ID;

  // Register the clock object
  registry.registerObject(pluginId, objectId, { name: "clock" }, "clock");
  registry.defineProperty(pluginId, objectId, "time", {
    type: "string",
    writable: false,
  });
  registry.defineProperty(pluginId, objectId, "config.timezone", {
    type: "string",
    writable: true,
    value: getDefaultTimezone(),
  });

  let timeout: ReturnType<typeof setTimeout> | null = null;

  const tick = () => {
    const tzProp = registry.getProperty(pluginId, objectId, "config.timezone");
    const timezone = (typeof tzProp?.value === "string" && tzProp.value) || "UTC";
    const now = new Date();
    const iso = formatDateTimeInTz(now, timezone);
    registry.setProperty(pluginId, objectId, "time", iso);
  };

  const scheduleNext = () => {
    const now = Date.now();
    // Align to the next second boundary (+ small buffer to avoid firing early)
    const delay = 1000 - (now % 1000) + 5;
    timeout = setTimeout(() => {
      tick();
      scheduleNext();
    }, delay);
  };

  return {
    start() {
      tick();
      scheduleNext();
    },

    stop() {
      if (timeout) {
        clearTimeout(timeout);
        timeout = null;
      }
    },

    handleSet(_objectId: string, name: string, value: PropertyValue) {
      if (_objectId !== objectId) return;

      if (name === "config.timezone") {
        const tz = String(value);
        if (!isValidTimezone(tz)) {
          throw new Error(`Invalid timezone: "${tz}"`);
        }
        registry.setProperty(pluginId, objectId, "config.timezone", tz, "client");
        // Re-tick immediately to reflect the new timezone
        tick();
      }
    },
  };
};
