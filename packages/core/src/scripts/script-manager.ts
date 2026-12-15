/**
 * Script manager — discovers and runs Homfy scripts.
 *
 * Scripts are loaded after all plugins have started and the schema is
 * fully initialized. All scripts run in a single Worker thread.
 *
 * The script manager owns the trigger engine and routes trigger-fired
 * events to the script worker.
 */

import { existsSync, watch, type FSWatcher } from "node:fs";
import { mkdir, readdir, stat } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { Worker } from "node:worker_threads";
import type { EventBus, HomfyEvent, PropertyChangedEvent } from "../core/events.js";
import type { ObjectRegistry } from "../core/registry.js";
import type { TriggerEngine } from "../core/triggers.js";
import { createTriggerEngine } from "../core/triggers.js";
import type { MainToScriptMessage, PropertyValue, ScriptToMainMessage } from "../core/types.js";
import type { PluginManager } from "../plugins/plugin-manager.js";

const __dirname = dirname(fileURLToPath(import.meta.url));

export interface ScriptManager {
  /** Discover scripts in the scripts directory and start the worker. */
  discoverAndStart(scriptDir: string): Promise<void>;
  /** Stop the script worker and clean up. */
  stop(): Promise<void>;
}

const log = (level: string, msg: string) => {
  const ts = new Date().toISOString().replace("T", " ").replace("Z", "");
  const lvl = level.toUpperCase().padEnd(5);
  // Messages from scripts are prefixed with "scriptName: ..." — extract
  // the name to build a tag like [scripts:automations].
  const colonIdx = msg.indexOf(": ");
  let tag = "scripts";
  let body = msg;
  if (colonIdx > 0 && /^[a-zA-Z0-9_]+$/.test(msg.slice(0, colonIdx))) {
    tag = `scripts:${msg.slice(0, colonIdx)}`;
    body = msg.slice(colonIdx + 2);
  }
  const line = `${ts} ${lvl} [${tag}] ${body}`;
  if (level === "error") console.error(line);
  else if (level === "warn") console.warn(line);
  else console.log(line);
};

export const createScriptManager = (
  registry: ObjectRegistry,
  pluginManager: PluginManager,
  eventBus: EventBus,
): ScriptManager => {
  let worker: Worker | null = null;
  let triggerEngine: TriggerEngine | null = null;
  let propertyForwarder: ((event: HomfyEvent) => void) | null = null;
  const watchers: FSWatcher[] = [];
  let scriptDir: string | null = null;

  // ── Worker spawning ───────────────────────────────────────

  const workerJsPath = resolve(__dirname, "script-worker.js");
  const workerTsPath = resolve(__dirname, "script-worker.ts");
  const useSourceWorker = !existsSync(workerJsPath) && existsSync(workerTsPath);
  const workerPath = useSourceWorker ? workerTsPath : workerJsPath;
  const workerExecArgv = useSourceWorker ? ["--import", "jiti/register"] : [];

  const spawnWorker = (scriptPaths: string[]): Promise<void> => {
    return new Promise((resolvePromise) => {
      // Create trigger engine
      triggerEngine = createTriggerEngine(
        registry,
        (listener) => eventBus.on(listener),
        (listener) => eventBus.off(listener),
      );

      // Collect current property values for the worker's local cache
      const propertyValues: Record<string, Record<string, PropertyValue>> = {};
      for (const obj of registry.getAllObjects()) {
        const props: Record<string, PropertyValue> = {};
        for (const [propName, prop] of obj.properties) {
          props[propName] = prop.value;
        }
        propertyValues[obj.name] = props;
      }

      const w = new Worker(workerPath, {
        workerData: {
          scriptPaths,
          sourceDir: resolve(__dirname, ".."),
          propertyValues,
        },
        execArgv: workerExecArgv,
      });
      worker = w;

      // Forward property changes to the worker so its cache stays current
      const propertyChangeForwarder = (event: HomfyEvent) => {
        if (event.type === "property_changed" && worker) {
          const pe = event as PropertyChangedEvent;
          worker.postMessage({
            kind: "property-update",
            objectName: pe.objectName,
            propertyName: pe.property,
            value: pe.newValue,
          } satisfies MainToScriptMessage);
        }
      };
      eventBus.on(propertyChangeForwarder);
      propertyForwarder = propertyChangeForwarder;

      // Route trigger fires to the worker
      triggerEngine.onFired((triggerId, _pluginId, event) => {
        if (worker) {
          worker.postMessage({
            kind: "trigger-fired",
            triggerId,
            event,
          } satisfies MainToScriptMessage);
        }
      });

      let readyResolved = false;

      w.on("message", (msg: ScriptToMainMessage) => {
        switch (msg.kind) {
          case "register-trigger":
            if (triggerEngine) {
              try {
                triggerEngine.register(msg.triggerId, "_scripts", msg.target);
              } catch (err) {
                log("error", `Failed to register trigger: ${err}`);
              }
            }
            break;

          case "set-ref":
            pluginManager.setRef(msg.objectName, msg.propertyName, msg.value);
            break;

          case "invoke-action": {
            // Resolve object by name to find pluginId/objectId, then forward to plugin manager
            const targetObj = registry.getObjectByName(msg.objectName);
            if (!targetObj) {
              if (worker) {
                worker.postMessage({
                  kind: "action-result",
                  requestId: msg.requestId,
                  value: null,
                  error: `Object not found: ${msg.objectName}`,
                } satisfies MainToScriptMessage);
              }
              break;
            }
            pluginManager
              .invokeAction(targetObj.pluginId, targetObj.objectId, msg.actionName, msg.args)
              .then((value) => {
                if (worker) {
                  worker.postMessage({
                    kind: "action-result",
                    requestId: msg.requestId,
                    value,
                  } satisfies MainToScriptMessage);
                }
              })
              .catch((err) => {
                if (worker) {
                  worker.postMessage({
                    kind: "action-result",
                    requestId: msg.requestId,
                    value: null,
                    error: err instanceof Error ? err.message : String(err),
                  } satisfies MainToScriptMessage);
                }
              });
            break;
          }

          case "log":
            log(msg.level, msg.msg);
            break;

          case "ready":
            if (!readyResolved) {
              readyResolved = true;
              log("info", "All scripts loaded");
              resolvePromise();
            }
            break;
        }
      });

      w.on("error", (err) => {
        log("error", `Script worker error: ${err.message}`);
        if (!readyResolved) {
          readyResolved = true;
          resolvePromise();
        }
      });

      w.on("exit", (code) => {
        if (code !== 0) {
          log("error", `Script worker exited with code ${code}`);
        }
        if (worker === w) worker = null;
        if (!readyResolved) {
          readyResolved = true;
          resolvePromise();
        }
      });
    });
  };

  // ── Reload ────────────────────────────────────────────────

  const reload = async () => {
    if (!scriptDir) return;
    log("info", "Reloading scripts...");
    await stopWorker();
    const paths = await discoverScripts(scriptDir);
    if (paths.length > 0) {
      await spawnWorker(paths);
    }
  };

  const stopWorker = async (): Promise<void> => {
    if (!worker) return;
    if (propertyForwarder) {
      eventBus.off(propertyForwarder);
      propertyForwarder = null;
    }
    if (triggerEngine) {
      triggerEngine.unregisterAll("_scripts");
      triggerEngine.destroy();
      triggerEngine = null;
    }
    const w = worker;
    worker = null;
    await w.terminate();
  };

  // ── Discovery ─────────────────────────────────────────────

  const discoverScripts = async (dir: string): Promise<string[]> => {
    const paths: string[] = [];
    let entries: string[];
    try {
      entries = await readdir(dir);
    } catch {
      return paths;
    }
    for (const entry of entries) {
      if (!entry.endsWith(".ts")) continue;
      const fullPath = join(dir, entry);
      const s = await stat(fullPath);
      if (s.isFile()) {
        paths.push(fullPath);
      }
    }
    return paths.toSorted();
  };

  // ── Public API ──────────────────────────────────────────

  return {
    async discoverAndStart(dir: string) {
      scriptDir = resolve(dir);
      await mkdir(scriptDir, { recursive: true });

      const paths = await discoverScripts(scriptDir);
      log("info", `Discovered ${paths.length} script(s) in ${dir}`);

      if (paths.length > 0) {
        await spawnWorker(paths);
      }

      // Watch the scripts directory for changes (edits, additions, deletions)
      let debounce: ReturnType<typeof setTimeout> | null = null;
      const watcher = watch(scriptDir, (_eventType, filename) => {
        if (filename && !filename.endsWith(".ts")) return;
        if (debounce) clearTimeout(debounce);
        debounce = setTimeout(() => reload(), 300);
      });
      watchers.push(watcher);
    },

    async stop() {
      for (const w of watchers) w.close();
      watchers.length = 0;
      await stopWorker();
    },
  };
};
