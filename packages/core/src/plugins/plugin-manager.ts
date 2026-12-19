import { existsSync, type FSWatcher, mkdirSync, readFileSync, watch, writeFileSync } from "node:fs";
import { readdir, stat } from "node:fs/promises";
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { Worker } from "node:worker_threads";
import { type ConfigProperty, flattenConfig } from "../core/config-props.js";
import { generateUniqueName } from "../core/names.js";
import type { ObjectRegistry } from "../core/registry.js";
import { generateSchemaFiles } from "../core/schema-gen.js";
import {
  type InstalledPlugin,
  type InstallOptions,
  install,
  uninstall,
  type UninstallOptions,
  type UpdateResult,
  update,
} from "./install.js";
import type {
  MainToWorkerMessage,
  PluginInfo,
  PluginStatus,
  PropertyValue,
  WorkerToMainMessage,
} from "../core/types.js";

const __dirname = dirname(fileURLToPath(import.meta.url));

export interface PluginManager {
  discoverAndStart(pluginDir: string): Promise<void>;
  /**
   * Discover plugins again: start added ones, unload removed ones, and restart the plugins in `restart`,
   * such as ones just reinstalled or updated. Returns the plugins afterwards.
   */
  rescan(restart?: readonly string[]): Promise<readonly PluginInfo[]>;
  /** Install a plugin from npm or git into the plugins directory and start it. */
  install(source: string, opts?: InstallOptions): Promise<InstalledPlugin>;
  /** Remove a plugin from the plugins directory and unload it. `purge` also deletes its config and devices. */
  uninstall(name: string, opts?: UninstallOptions): Promise<void>;
  /** Update one installed plugin, or all of them, and restart the updated ones. */
  update(name?: string): Promise<UpdateResult>;
  stopAll(): Promise<void>;
  getPlugins(): readonly PluginInfo[];
  requestSetProperty(pluginId: string, objectId: string, name: string, value: PropertyValue): void;
  renameObject(oldName: string, newName: string): void;
  /** Ask the owning plugin to rename the device, which then shows the new display name. */
  setDisplayName(objectName: string, displayName: string): Promise<void>;
  /** Forward a set-ref from scripts to the owning plugin's worker. */
  setRef(objectName: string, propertyName: string, value: PropertyValue): void;
  /** Invoke an action on a plugin object. Returns the action result. */
  invokeAction(pluginId: string, objectId: string, actionName: string, args: unknown[]): Promise<unknown>;
  /** Return flattened config properties for an object (from its JSON config file). */
  getConfigProperties(pluginId: string, objectId: string): ConfigProperty[];
  /** Register a set handler for a built-in (non-worker) plugin. */
  registerBuiltinHandler(pluginId: string, handler: BuiltinSetHandler): void;
}

export type BuiltinSetHandler = (objectId: string, name: string, value: PropertyValue) => void;

interface ManagedPlugin {
  info: PluginInfo;
  worker: Worker | null;
  watcher: FSWatcher | null;
}

const log = (pluginId: string, level: string, msg: string) => {
  const ts = new Date().toISOString().replace("T", " ").replace("Z", "");
  const lvl = level.toUpperCase().padEnd(5);
  const line = `${ts} ${lvl} [plugin:${pluginId}] ${msg}`;
  if (level === "error") console.error(line);
  else if (level === "warn") console.warn(line);
  else console.log(line);
};

export const createPluginManager = (registry: ObjectRegistry, baseDir: string): PluginManager => {
  const plugins = new Map<string, ManagedPlugin>();
  const builtinHandlers = new Map<string, BuiltinSetHandler>();
  let nextActionRequestId = 0;
  const pendingActionRequests = new Map<string, { resolve: (v: unknown) => void; reject: (e: Error) => void }>();

  const setStatus = (pluginId: string, status: PluginStatus, error?: string) => {
    const p = plugins.get(pluginId);
    if (p) {
      p.info.status = status;
      (p.info as { error?: string }).error = error;
    }
  };

  // ── Object JSON helpers ───────────────────────────────────

  const objectJsonPath = (pluginId: string, objectId: string) => join(baseDir, "config", pluginId, `${objectId}.json`);

  const readObjectJson = (pluginId: string, objectId: string): Record<string, unknown> | null => {
    try {
      return JSON.parse(readFileSync(objectJsonPath(pluginId, objectId), "utf-8"));
    } catch {
      return null;
    }
  };

  const writeNameToObjectJson = (pluginId: string, objectId: string, name: string): void => {
    const path = objectJsonPath(pluginId, objectId);
    let data: Record<string, unknown> = {};
    try {
      data = JSON.parse(readFileSync(path, "utf-8"));
    } catch {}
    data.name = name;
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, JSON.stringify(data, null, 2) + "\n");
  };

  /** Send a request to a plugin's worker and wait for its action-result reply. */
  const request = (
    pluginId: string,
    timeoutMessage: string,
    message: (requestId: string) => MainToWorkerMessage,
  ): Promise<unknown> => {
    const worker = plugins.get(pluginId)?.worker;
    if (!worker) return Promise.reject(new Error(`Plugin not running: ${pluginId}`));

    const requestId = `act_${nextActionRequestId++}`;
    return new Promise((res, rej) => {
      const timeout = setTimeout(() => {
        pendingActionRequests.delete(requestId);
        rej(new Error(timeoutMessage));
      }, 30_000);

      pendingActionRequests.set(requestId, {
        resolve: (v) => {
          clearTimeout(timeout);
          res(v);
        },
        reject: (e) => {
          clearTimeout(timeout);
          rej(e);
        },
      });

      worker.postMessage(message(requestId));
    });
  };

  // ── Name resolution ───────────────────────────────────────

  const resolveObjectName = (pluginId: string, objectId: string, metaName: string): string => {
    // 1. Use name persisted in object JSON if available
    const json = readObjectJson(pluginId, objectId);
    const persisted = json?.name;
    if (typeof persisted === "string" && persisted) return persisted;

    // 2. Generate from meta.name (display name), or fall back to objectId
    const source = metaName || objectId;
    const existing = new Set(registry.getAllObjects().map((o) => o.name));
    let name = generateUniqueName(source, existing);
    if (!name) name = generateUniqueName(objectId, existing);
    if (!name) name = objectId; // ultimate fallback

    // Persist into object JSON
    writeNameToObjectJson(pluginId, objectId, name);

    return name;
  };

  // ── Worker spawning ───────────────────────────────────────

  // Resolve the worker entry point — .js when built, .ts when running from source
  const workerJsPath = resolve(__dirname, "plugin-worker.js");
  const workerTsPath = resolve(__dirname, "plugin-worker.ts");
  const useSourceWorker = !existsSync(workerJsPath) && existsSync(workerTsPath);
  const workerPath = useSourceWorker ? workerTsPath : workerJsPath;
  const workerExecArgv = useSourceWorker ? ["--import", "jiti/register"] : [];

  const spawnWorker = (pluginId: string, pluginPath: string): Promise<void> => {
    return new Promise((resolvePromise, _rejectPromise) => {
      const worker = new Worker(workerPath, {
        workerData: { pluginId, pluginPath, baseDir, sourceDir: resolve(__dirname, "..") },
        execArgv: workerExecArgv,
      });

      const managed = plugins.get(pluginId)!;
      managed.worker = worker;

      let readyResolved = false;

      worker.on("message", (msg: WorkerToMainMessage) => {
        switch (msg.kind) {
          case "register-object":
            try {
              const name = resolveObjectName(pluginId, msg.objectId, msg.meta.name);
              registry.registerObject(pluginId, msg.objectId, msg.meta, name);
              scheduleSchemaRegen();
            } catch (err) {
              log(pluginId, "error", `Failed to register object: ${err}`);
            }
            break;

          case "add-property":
            try {
              registry.defineProperty(pluginId, msg.objectId, msg.name, msg.def);
              scheduleSchemaRegen();
            } catch (err) {
              log(pluginId, "error", `Failed to add property: ${err}`);
            }
            break;

          case "define-event":
            try {
              registry.defineEvent(pluginId, msg.objectId, msg.name, msg.def);
              scheduleSchemaRegen();
            } catch (err) {
              log(pluginId, "error", `Failed to define event: ${err}`);
            }
            break;

          case "emit-event":
            try {
              registry.emitEvent(pluginId, msg.objectId, msg.name, msg.attributes);
            } catch (err) {
              log(pluginId, "error", `Failed to emit event: ${err}`);
            }
            break;

          case "define-action":
            try {
              registry.defineAction(pluginId, msg.objectId, msg.name, { params: msg.params });
              scheduleSchemaRegen();
            } catch (err) {
              log(pluginId, "error", `Failed to define action: ${err}`);
            }
            break;

          case "set-display-name":
            try {
              registry.setDisplayName(pluginId, msg.objectId, msg.name);
            } catch (err) {
              log(pluginId, "error", `Failed to set display name: ${err}`);
            }
            break;

          case "define-display-name-handler":
            try {
              registry.setDisplayNameWritable(pluginId, msg.objectId);
            } catch (err) {
              log(pluginId, "error", `Failed to define display name handler: ${err}`);
            }
            break;

          case "action-result": {
            const pending = pendingActionRequests.get(msg.requestId);
            if (pending) {
              pendingActionRequests.delete(msg.requestId);
              if (msg.error) {
                pending.reject(new Error(msg.error));
              } else {
                pending.resolve(msg.value);
              }
            }
            break;
          }

          case "set-property":
            try {
              registry.setProperty(pluginId, msg.objectId, msg.name, msg.value, msg.source);
            } catch (err) {
              log(pluginId, "error", `Failed to set property: ${err}`);
            }
            break;

          case "log":
            log(pluginId, msg.level, msg.msg);
            break;

          case "ready":
            if (!readyResolved) {
              readyResolved = true;
              setStatus(pluginId, "running");
              log(pluginId, "info", "Plugin started");
              resolvePromise();
            }
            break;

          case "stopped":
            setStatus(pluginId, "stopped");
            log(pluginId, "info", "Plugin stopped");
            break;
        }
      });

      worker.on("error", (err) => {
        log(pluginId, "error", `Worker error: ${err.message}`);
        setStatus(pluginId, "error", err.message);
        if (!readyResolved) {
          readyResolved = true;
          resolvePromise(); // don't block startup
        }
      });

      worker.on("exit", (code) => {
        // A stopped worker exits after its plugin was reloaded or removed, and no longer owns the entry.
        if (plugins.get(pluginId)?.worker === worker) {
          if (code !== 0) {
            log(pluginId, "error", `Worker exited with code ${code}`);
            setStatus(pluginId, "error", `Exited with code ${code}`);
          }
          managed.worker = null;
        }
        if (!readyResolved) {
          readyResolved = true;
          resolvePromise();
        }
      });
    });
  };

  // ── Stop a single plugin ────────────────────────────────

  const stopPlugin = async (pluginId: string): Promise<void> => {
    const managed = plugins.get(pluginId);
    if (!managed?.worker) return;

    return new Promise<void>((res) => {
      let resolved = false;
      const done = () => {
        if (resolved) return;
        resolved = true;
        clearTimeout(timeout);
        managed.worker?.off("message", onMsg);
        managed.worker?.off("exit", onExit);
        managed.worker?.terminate();
        res();
      };

      const timeout = setTimeout(() => {
        log(pluginId, "warn", "Plugin stop timed out, terminating worker");
        done();
      }, 5000);

      const onMsg = (msg: WorkerToMainMessage) => {
        if (msg.kind === "stopped") {
          done();
        }
      };

      // If the worker exits (e.g. crashes) before sending "stopped",
      // resolve immediately instead of waiting for the 5s timeout.
      const onExit = () => {
        done();
      };

      managed.worker!.on("message", onMsg);
      managed.worker!.on("exit", onExit);
      managed.worker!.postMessage({ kind: "stop" } satisfies MainToWorkerMessage);
    });
  };

  // ── Reload a plugin ─────────────────────────────────────

  const reloadPlugin = async (pluginId: string, pluginPath: string) => {
    if (!plugins.has(pluginId)) return;
    log(pluginId, "info", "Reloading plugin...");
    await stopPlugin(pluginId);
    registry.removeAllObjects(pluginId);
    setStatus(pluginId, "loading");
    await spawnWorker(pluginId, pluginPath);
    regenerateSchema();
  };

  // ── Schema generation ────────────────────────────────────

  const schemaDir = join(baseDir, "schema");

  const regenerateSchema = () => {
    try {
      generateSchemaFiles(registry.getAllObjects(), schemaDir);
    } catch (err) {
      log("manager", "error", `Failed to generate schema: ${err}`);
    }
  };

  /** Debounced schema regen for async object registration (e.g. mDNS discovery). */
  let schemaDebounce: ReturnType<typeof setTimeout> | null = null;
  const scheduleSchemaRegen = () => {
    if (schemaDebounce) clearTimeout(schemaDebounce);
    schemaDebounce = setTimeout(regenerateSchema, 500);
  };

  // ── Discover plugins ────────────────────────────────────

  const discoverPlugins = async (pluginDir: string): Promise<Array<{ id: string; path: string; after: string[] }>> => {
    const found: Array<{ id: string; path: string; after: string[] }> = [];

    let entries: string[];
    try {
      entries = await readdir(pluginDir);
    } catch {
      return found;
    }

    for (const entry of entries) {
      const fullPath = join(pluginDir, entry);
      const s = await stat(fullPath);

      if (s.isFile() && entry.endsWith(".ts")) {
        // Single-file plugin: hue.ts → id "hue"
        const after = parsePluginAfter(fullPath);
        found.push({ id: basename(entry, ".ts"), path: fullPath, after });
      } else if (s.isDirectory()) {
        // Directory plugin — check for package.json first, then index.ts
        const pkgJsonPath = join(fullPath, "package.json");
        const srcIndexPath = join(fullPath, "src", "index.ts");
        const indexPath = join(fullPath, "index.ts");

        let entryPath: string | null = null;

        try {
          await stat(pkgJsonPath);
          // Has package.json → use src/index.ts
          try {
            await stat(srcIndexPath);
            entryPath = srcIndexPath;
          } catch {
            // Fall back to index.ts even with package.json
            try {
              await stat(indexPath);
              entryPath = indexPath;
            } catch {
              // No entry point found
            }
          }
        } catch {
          // No package.json → use index.ts
          try {
            await stat(indexPath);
            entryPath = indexPath;
          } catch {
            // Not a plugin directory
          }
        }

        if (entryPath) {
          const after = parsePluginAfter(entryPath, pkgJsonPath);
          found.push({ id: entry, path: entryPath, after });
        }
      }
    }

    return found;
  };

  /**
   * Extract `after` metadata from a plugin.
   *
   * For single-file plugins: parse `export const after = ["dep1", "dep2"]` from the source.
   * For directory plugins: also check `package.json` → `homfy.after`.
   */
  const parsePluginAfter = (entryPath: string, pkgJsonPath?: string): string[] => {
    // Try package.json "homfy.after" first (directory plugins)
    if (pkgJsonPath) {
      try {
        const pkg = JSON.parse(readFileSync(pkgJsonPath, "utf-8"));
        const after = pkg?.homfy?.after;
        if (Array.isArray(after)) return after.filter((s: unknown) => typeof s === "string");
      } catch {}
    }

    // Parse source for `export const after = [...]`
    try {
      const source = readFileSync(entryPath, "utf-8");
      const match = source.match(/export\s+const\s+after\s*=\s*\[([^\]]*)\]/);
      if (match) {
        return match[1]
          .split(",")
          .map((s) => s.trim().replace(/^["']|["']$/g, ""))
          .filter(Boolean);
      }
    } catch {}

    return [];
  };

  /**
   * Topological sort of plugins based on `after` declarations.
   * Falls back to alphabetical order for plugins with no dependency relationship.
   */
  const sortPlugins = (
    items: Array<{ id: string; path: string; after: string[] }>,
  ): Array<{ id: string; path: string; after: string[] }> => {
    const pluginIds = new Set(items.map((p) => p.id));
    const sorted: Array<{ id: string; path: string; after: string[] }> = [];
    const visited = new Set<string>();
    const visiting = new Set<string>();
    const byId = new Map(items.map((p) => [p.id, p]));

    // Sort input alphabetically so topo-sort is stable
    const alphabetical = items.toSorted((a, b) => a.id.localeCompare(b.id));

    const visit = (p: { id: string; path: string; after: string[] }) => {
      if (visited.has(p.id)) return;
      if (visiting.has(p.id)) {
        log("manager", "warn", `Circular plugin dependency involving "${p.id}", ignoring`);
        return;
      }
      visiting.add(p.id);
      for (const depId of p.after) {
        if (!pluginIds.has(depId)) {
          log("manager", "warn", `Plugin "${p.id}" declares after: ["${depId}"] but "${depId}" was not found`);
          continue;
        }
        visit(byId.get(depId)!);
      }
      visiting.delete(p.id);
      visited.add(p.id);
      sorted.push(p);
    };

    for (const p of alphabetical) visit(p);
    return sorted;
  };

  // ── Watch for changes ───────────────────────────────────

  const watchPlugin = (pluginId: string, pluginPath: string): FSWatcher => {
    let debounce: ReturnType<typeof setTimeout> | null = null;
    const watcher = watch(pluginPath, () => {
      if (debounce) clearTimeout(debounce);
      debounce = setTimeout(() => reloadPlugin(pluginId, pluginPath), 300);
    });
    watcher.on("close", () => {
      if (debounce) clearTimeout(debounce);
    });
    return watcher;
  };

  // ── Start and unload ────────────────────────────────────

  const startPlugin = async (pluginId: string, pluginPath: string) => {
    plugins.set(pluginId, { info: { id: pluginId, path: pluginPath, status: "loading" }, worker: null, watcher: null });
    await spawnWorker(pluginId, pluginPath);
    // Watch the plugin file for hot-reload
    const managed = plugins.get(pluginId);
    if (managed) managed.watcher = watchPlugin(pluginId, pluginPath);
  };

  const unloadPlugin = async (pluginId: string) => {
    const managed = plugins.get(pluginId);
    if (!managed) return;
    managed.watcher?.close();
    await stopPlugin(pluginId);
    managed.worker?.terminate();
    registry.removeAllObjects(pluginId);
    plugins.delete(pluginId);
  };

  let pluginDir: string | null = null;
  // Installs and rescans change the plugins directory and start and stop workers, so they run one at a time.
  let queue: Promise<unknown> = Promise.resolve();
  const serial = <T>(fn: () => Promise<T>): Promise<T> => {
    const result = queue.then(fn);
    queue = result.catch(() => {});
    return result;
  };

  const getPlugins = () => [...plugins.values()].map((p) => Object.assign({}, p.info));

  const requirePluginDir = () => {
    if (!pluginDir) throw new Error("Plugins have not been loaded yet");
    return pluginDir;
  };

  const rescanNow = async (restart: readonly string[] = []) => {
    if (!pluginDir) return getPlugins();
    const sorted = sortPlugins(await discoverPlugins(pluginDir));
    const found = new Set(sorted.map((p) => p.id));
    for (const id of plugins.keys()) {
      if (found.has(id)) continue;
      log(id, "info", "Plugin removed, unloading");
      await unloadPlugin(id);
    }
    for (const { id, path } of sorted) {
      const managed = plugins.get(id);
      if (managed && managed.info.path === path && !restart.includes(id)) continue;
      if (managed) {
        log(id, "info", "Restarting plugin...");
        await unloadPlugin(id);
      }
      await startPlugin(id, path);
    }
    regenerateSchema();
    return getPlugins();
  };

  // ── Public API ──────────────────────────────────────────

  return {
    async discoverAndStart(dir: string) {
      pluginDir = resolve(dir);
      // Topological sort: respects `after` declarations, falls back to alphabetical.
      const sorted = sortPlugins(await discoverPlugins(pluginDir));
      log("manager", "info", `Discovered ${sorted.length} plugin(s) in ${dir}`);

      for (const { id, path } of sorted) await startPlugin(id, path);

      // Generate schema files now that all plugins have registered objects
      regenerateSchema();
    },

    // A failed install or update may already have replaced or deleted the plugin's files, so rescan either way.
    install: (source, opts) =>
      serial(async () => {
        let id: string | undefined;
        try {
          const installed = await install(requirePluginDir(), source, opts);
          id = installed.id;
          return installed;
        } finally {
          await rescanNow(id ? [id] : []);
        }
      }),

    uninstall: (name, opts) =>
      serial(async () => {
        // Stop the plugin first, so it can't save its config again while it shuts down.
        await unloadPlugin(name);
        try {
          await uninstall(requirePluginDir(), name, opts);
        } finally {
          await rescanNow();
        }
        // Otherwise a reinstall would get back the values its objects had, such as deleted config.
        if (opts?.purge) registry.forgetValues(name);
      }),

    update: (name) =>
      serial(async () => {
        let changed = name ? [name] : [];
        try {
          const result = await update(requirePluginDir(), name);
          changed = [...result.updated, ...result.failed.map((f) => f.name)];
          return result;
        } finally {
          await rescanNow(changed);
        }
      }),

    rescan: (restart) => serial(() => rescanNow(restart)),

    async stopAll() {
      const ids = [...plugins.keys()];
      await Promise.all(
        ids.map(async (id) => {
          const managed = plugins.get(id)!;
          managed.watcher?.close();
          await stopPlugin(id);
          managed.worker?.terminate();
        }),
      );
      plugins.clear();
    },

    getPlugins,

    requestSetProperty(pluginId: string, objectId: string, name: string, value: PropertyValue) {
      // Check built-in handler first (e.g. clock)
      const builtin = builtinHandlers.get(pluginId);
      if (builtin) {
        builtin(objectId, name, value);
        return;
      }
      const managed = plugins.get(pluginId);
      if (!managed?.worker) throw new Error(`Plugin not running: ${pluginId}`);
      managed.worker.postMessage({
        kind: "property-set-request",
        objectId,
        name,
        value,
      } satisfies MainToWorkerMessage);
    },

    setRef(objectName: string, propertyName: string, value: PropertyValue) {
      const targetObj = registry.getObjectByName(objectName);
      if (!targetObj) {
        log("scripts", "error", `set-ref: object not found: ${objectName}`);
        return;
      }
      const targetProp = targetObj.properties.get(propertyName);
      if (!targetProp) {
        log("scripts", "error", `set-ref: property not found: ${objectName}.${propertyName}`);
        return;
      }
      if (!targetProp.writable) {
        log("scripts", "error", `set-ref: property is read-only: ${objectName}.${propertyName}`);
        return;
      }
      // Forward to the owning plugin's worker as a property-set-request
      const builtinHandler = builtinHandlers.get(targetObj.pluginId);
      if (builtinHandler) {
        builtinHandler(targetObj.objectId, propertyName, value);
        return;
      }
      const targetPlugin = plugins.get(targetObj.pluginId);
      if (targetPlugin?.worker) {
        targetPlugin.worker.postMessage({
          kind: "property-set-request",
          objectId: targetObj.objectId,
          name: propertyName,
          value,
        } satisfies MainToWorkerMessage);
      } else {
        log("scripts", "error", `set-ref: target plugin not running: ${targetObj.pluginId}`);
      }
    },

    invokeAction(pluginId: string, objectId: string, actionName: string, args: unknown[]): Promise<unknown> {
      return request(pluginId, `Action timed out: ${actionName}`, (requestId) => ({
        kind: "action-invoke",
        requestId,
        objectId,
        name: actionName,
        args,
      }));
    },

    renameObject(oldName: string, newName: string) {
      const obj = registry.getObjectByName(oldName);
      if (!obj) throw new Error(`Object not found: ${oldName}`);

      registry.renameObject(oldName, newName);

      // Persist into object JSON
      writeNameToObjectJson(obj.pluginId, obj.objectId, newName);
    },

    async setDisplayName(objectName: string, displayName: string) {
      const obj = registry.getObjectByName(objectName);
      if (!obj) throw new Error(`Object not found: ${objectName}`);
      if (!obj.displayNameWritable) throw new Error(`${objectName} can't be renamed`);
      await request(obj.pluginId, `Renaming ${objectName} timed out`, (requestId) => ({
        kind: "display-name-set-request",
        requestId,
        objectId: obj.objectId,
        name: displayName,
      }));
    },

    getConfigProperties(pluginId: string, objectId: string): ConfigProperty[] {
      const json = readObjectJson(pluginId, objectId);
      if (!json) return [];
      return flattenConfig(json);
    },

    registerBuiltinHandler(pluginId: string, handler: BuiltinSetHandler) {
      builtinHandlers.set(pluginId, handler);
    },
  };
};
