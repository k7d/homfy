// History recorder — records property changes from the event bus into <home>/history.db.

import { once } from "node:events";
import { existsSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { Worker } from "node:worker_threads";
import { CLOCK_PLUGIN_ID } from "../builtins/clock.js";
import type { EventBus, HomfyEvent } from "../core/events.js";
import { matchesFilter } from "../core/filter.js";
import type { ObjectRegistry } from "../core/registry.js";
import type { HistorySettings } from "../core/settings.js";

const __dirname = dirname(fileURLToPath(import.meta.url));

export interface RecordedChange {
  pluginId: string;
  objectId: string;
  property: string;
  name: string;
  type: string;
  ts: number;
  value: boolean | number | string | null;
}

export type RecorderMessage = { kind: "changes"; changes: RecordedChange[] } | { kind: "stop" };

export interface HistoryRecorder {
  /** Flush pending changes, then close the database. */
  stop(): Promise<void>;
}

const workerJsPath = resolve(__dirname, "recorder-worker.js");
const workerTsPath = resolve(__dirname, "recorder-worker.ts");
const useSourceWorker = !existsSync(workerJsPath) && existsSync(workerTsPath);

export const createHistoryRecorder = (
  baseDir: string,
  settings: HistorySettings,
  registry: ObjectRegistry,
  eventBus: EventBus,
): HistoryRecorder => {
  const worker = new Worker(useSourceWorker ? workerTsPath : workerJsPath, {
    workerData: { dbPath: join(baseDir, "history.db"), rawRetentionDays: settings.rawRetentionDays },
    execArgv: useSourceWorker ? ["--import", "jiti/register"] : [],
  });
  worker.on("error", (err) => console.error(`History recorder failed: ${err.message}`));

  // `include` overrides both the default exclusions and `exclude`. Blobs are never recorded.
  const isRecorded = (pluginId: string, path: string, property: string, type: string) => {
    if (type === "blob") return false;
    if (settings.include.some((filter) => matchesFilter(path, filter))) return true;
    // The clock's time changes every second and is derivable; config values are settings, not state.
    if (pluginId === CLOCK_PLUGIN_ID || property.startsWith("config.")) return false;
    return !settings.exclude.some((filter) => matchesFilter(path, filter));
  };

  let pending: RecordedChange[] = [];
  const listener = (event: HomfyEvent) => {
    if (event.type !== "property_changed") return;
    const prop = registry.getProperty(event.pluginId, event.objectId, event.property);
    if (!prop || !isRecorded(event.pluginId, `${event.objectName}.${event.property}`, event.property, prop.type)) {
      return;
    }
    pending.push({
      pluginId: event.pluginId,
      objectId: event.objectId,
      property: event.property,
      name: event.objectName,
      type: prop.type,
      ts: Date.parse(event.timestamp),
      value: event.newValue as RecordedChange["value"],
    });
  };

  // Default values set by defineProperty emit no change event, so record every current value at
  // startup. This also marks where each series resumes after a restart.
  const now = Date.now();
  for (const obj of registry.getAllObjects()) {
    for (const prop of obj.properties.values()) {
      if (prop.value === null || !isRecorded(obj.pluginId, `${obj.name}.${prop.name}`, prop.name, prop.type)) continue;
      pending.push({
        pluginId: obj.pluginId,
        objectId: obj.objectId,
        property: prop.name,
        name: obj.name,
        type: prop.type,
        ts: now,
        value: prop.value as RecordedChange["value"],
      });
    }
  }

  // Batch writes once a second: one transaction per batch keeps disk writes (and SD card wear) low.
  const flush = () => {
    if (pending.length === 0) return;
    worker.postMessage({ kind: "changes", changes: pending } satisfies RecorderMessage);
    pending = [];
  };
  const flushTimer = setInterval(flush, 1000);
  flushTimer.unref();
  eventBus.on(listener);

  return {
    async stop() {
      eventBus.off(listener);
      clearInterval(flushTimer);
      flush();
      worker.postMessage({ kind: "stop" } satisfies RecorderMessage);
      await once(worker, "exit");
    },
  };
};
