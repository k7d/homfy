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
import type { Property, PropertyStatistics } from "../core/types.js";

const __dirname = dirname(fileURLToPath(import.meta.url));

export interface RecordedChange {
  pluginId: string;
  objectId: string;
  property: string;
  name: string;
  type: string;
  statistics: PropertyStatistics;
  ts: number;
  value: boolean | number | string | null;
}

export interface HistoryQuery {
  /** Property path filter without a value match, e.g. "*.brightness". Omit for every series. */
  filter?: string;
  /** Range start and end, in epoch milliseconds. */
  from: number;
  to: number;
  /** Maximum points per series; the latest are kept. */
  limit: number;
  /** Raw changes, 5-minute or hourly buckets, or the finest tier that holds the range within the limit. */
  resolution: "raw" | "5m" | "1h" | "auto";
}

export interface HistorySeries {
  pluginId: string;
  objectId: string;
  objectName: string;
  property: string;
  type: string;
  statistics: PropertyStatistics;
  /** Series with statistics "none" are always raw. */
  resolution: "raw" | "5m" | "1h";
  /**
   * Raw: [ISO time, value] pairs, oldest first; a value holds until the next point.
   * Measurement buckets: [ISO bucket start, time-weighted mean, min, max]; for booleans, the mean is the
   * fraction of time true. Total buckets: [ISO bucket start, increase].
   */
  points: Array<
    [string, boolean | number | string | null] | [string, number, number, number] | [string, number | null]
  >;
  /** True when more than `limit` points were in range and older ones were dropped. */
  truncated: boolean;
}

export type RecorderMessage =
  | { kind: "changes"; changes: RecordedChange[] }
  | { kind: "query"; id: number; query: HistoryQuery; names: Record<string, string> }
  | { kind: "purge"; id: number; pluginId: string }
  | { kind: "stop" };

export type RecorderReply = { id: number; series: HistorySeries[] } | { id: number; error: string };

export interface HistoryRecorder {
  /** Read recorded changes, including any not yet flushed. */
  query(query: HistoryQuery): Promise<HistorySeries[]>;
  /** Delete everything a plugin recorded, including changes not yet flushed. */
  purge(pluginId: string): Promise<void>;
  /** Flush pending changes, then close the database. */
  stop(): Promise<void>;
}

const workerJsPath = resolve(__dirname, "recorder-worker.js");
const workerTsPath = resolve(__dirname, "recorder-worker.ts");
const useSourceWorker = !existsSync(workerJsPath) && existsSync(workerTsPath);

// Only numbers can be totals, booleans roll up as measurements, and other types stay raw.
const statisticsOf = ({ type, statistics }: Property): PropertyStatistics => {
  if (type === "integer" || type === "float") return statistics ?? "measurement";
  if (type === "boolean") return statistics === "none" ? "none" : "measurement";
  return "none";
};

export const createHistoryRecorder = (
  baseDir: string,
  settings: HistorySettings,
  registry: ObjectRegistry,
  eventBus: EventBus,
): HistoryRecorder => {
  const worker = new Worker(useSourceWorker ? workerTsPath : workerJsPath, {
    workerData: {
      dbPath: join(baseDir, "history.db"),
      rawRetentionDays: settings.rawRetentionDays,
      fiveMinuteRetentionDays: settings.fiveMinuteRetentionDays,
    },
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
      statistics: statisticsOf(prop),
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
        statistics: statisticsOf(prop),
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

  // Queries and purges run in the worker, after any writes queued before them, so they never block the server.
  let nextQueryId = 0;
  const queries = new Map<number, { resolve: (s: HistorySeries[]) => void; reject: (e: Error) => void }>();
  worker.on("message", (reply: RecorderReply) => {
    const pendingQuery = queries.get(reply.id);
    queries.delete(reply.id);
    if ("error" in reply) pendingQuery?.reject(new Error(reply.error));
    else pendingQuery?.resolve(reply.series);
  });
  let stopped = false;
  worker.on("exit", () => {
    stopped = true;
    for (const q of queries.values()) q.reject(new Error("History recorder stopped"));
    queries.clear();
  });

  const request = (message: (id: number) => RecorderMessage): Promise<HistorySeries[]> => {
    if (stopped) return Promise.reject(new Error("History recorder stopped"));
    flush();
    const id = nextQueryId++;
    return new Promise((resolveQuery, rejectQuery) => {
      queries.set(id, { resolve: resolveQuery, reject: rejectQuery });
      worker.postMessage(message(id));
    });
  };

  return {
    query(query) {
      // Match series by current object names, so a renamed object is found under its new name.
      const names: Record<string, string> = {};
      for (const obj of registry.getAllObjects()) names[`${obj.pluginId}\0${obj.objectId}`] = obj.name;
      return request((id) => ({ kind: "query", id, query, names }));
    },
    async purge(pluginId) {
      await request((id) => ({ kind: "purge", id, pluginId }));
    },
    async stop() {
      if (stopped) return;
      stopped = true;
      eventBus.off(listener);
      clearInterval(flushTimer);
      flush();
      worker.postMessage({ kind: "stop" } satisfies RecorderMessage);
      await once(worker, "exit");
    },
  };
};
