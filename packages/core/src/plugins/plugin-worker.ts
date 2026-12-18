import { mkdirSync, readdirSync, readFileSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { parentPort, workerData } from "node:worker_threads";
import type {
  EventDef,
  MainToWorkerMessage,
  ObjectHandle,
  ObjectMeta,
  PluginAPI,
  PluginConfigStore,
  PluginFactory,
  PluginHandler,
  PluginStopEvent,
  PropertyDef,
  PropertyValue,
  WorkerToMainMessage,
} from "../core/types.js";

// ── Helpers ─────────────────────────────────────────────────

const send = (msg: WorkerToMainMessage) => parentPort!.postMessage(msg);

/** Format an error for logging, preserving the stack trace when available. */
const formatError = (err: unknown): string => {
  if (err instanceof Error) return err.stack ?? err.message;
  return String(err);
};

// Tracks properties being set in response to a client request (property-set-request).
// Key: "objectId.propertyName". Entries are added before the onSet handler runs
// and cleaned up in finally to handle errors.
const pendingClientSets = new Set<string>();

// ── Worker-side ObjectHandle ────────────────────────────────

const createObjectHandle = (objectId: string): ObjectHandle => {
  const setHandlers = new Map<string, (value: PropertyValue) => Promise<void> | void>();
  const actionHandlers = new Map<string, (...args: unknown[]) => Promise<unknown> | unknown>();
  let displayNameHandler: ((name: string) => Promise<void> | void) | undefined;

  const handle: ObjectHandle = {
    defineProperty(name: string, def: PropertyDef) {
      send({
        kind: "add-property",
        objectId,
        name,
        def: { type: def.type, writable: def.writable, value: def.value ?? null, statistics: def.statistics },
      });
    },
    set(propertyName: string, value: PropertyValue) {
      const key = `${objectId}.${propertyName}`;
      const source = pendingClientSets.has(key) ? ("client" as const) : ("object" as const);
      pendingClientSets.delete(key);
      send({ kind: "set-property", objectId, name: propertyName, value, source });
    },
    onSet(propertyName: string, handler: (value: PropertyValue) => Promise<void> | void) {
      setHandlers.set(propertyName, handler);
    },
    defineEvent(name: string, def?: EventDef) {
      send({ kind: "define-event", objectId, name, def: def ?? {} });
    },
    emitEvent(name: string, attributes?: Record<string, unknown>) {
      send({ kind: "emit-event", objectId, name, attributes: attributes ?? {} });
    },
    defineAction(name: string, handler: (...args: unknown[]) => Promise<unknown> | unknown, params?: string[]) {
      actionHandlers.set(name, handler);
      send({ kind: "define-action", objectId, name, params: params ?? [] });
    },
    setDisplayName(name: string) {
      send({ kind: "set-display-name", objectId, name });
    },
    onDisplayNameSet(handler: (name: string) => Promise<void> | void) {
      displayNameHandler = handler;
      send({ kind: "define-display-name-handler", objectId });
    },
  };

  return new Proxy(handle, {
    get(target, prop) {
      if (prop === "_setHandlers") return setHandlers;
      if (prop === "_actionHandlers") return actionHandlers;
      if (prop === "_displayNameHandler") return displayNameHandler;
      return Reflect.get(target, prop);
    },
  });
};

// Collect all object handles so we can route incoming set requests
const objectHandles = new Map<string, ObjectHandle>();

// ── Worker-side PluginAPI ────────────────────────────────────

const pluginId: string = workerData.pluginId;
const pluginPath: string = workerData.pluginPath;
const baseDir: string = workerData.baseDir;
const sourceDir: string = workerData.sourceDir;

// Expose plugin path as env var for config loading
process.env.HOMFY_PLUGIN_PATH = pluginPath;

// ── Object store (filesystem-backed) ────────────────────────

const configDir = join(baseDir, "config", pluginId);

const configStore: PluginConfigStore = {
  dir: configDir,
  list() {
    try {
      return readdirSync(configDir)
        .filter((f) => f.endsWith(".json"))
        .map((f) => f.replace(/\.json$/, ""));
    } catch {
      return [];
    }
  },
  load<T = unknown>(objectId: string): T | null {
    try {
      return JSON.parse(readFileSync(join(configDir, `${objectId}.json`), "utf-8")) as T;
    } catch {
      return null;
    }
  },
  save(objectId: string, config: unknown) {
    mkdirSync(configDir, { recursive: true });
    writeFileSync(join(configDir, `${objectId}.json`), JSON.stringify(config, null, 2) + "\n");
  },
  remove(objectId: string) {
    try {
      unlinkSync(join(configDir, `${objectId}.json`));
    } catch {}
  },
};

// ── Event handlers ──────────────────────────────────────────

const stopHandlers: PluginHandler<PluginStopEvent>[] = [];

const plugin: PluginAPI = {
  pluginId,
  config: configStore,
  log: {
    info: (msg: string) => send({ kind: "log", level: "info", msg }),
    warn: (msg: string) => send({ kind: "log", level: "warn", msg }),
    error: (msg: string) => send({ kind: "log", level: "error", msg }),
  },
  registerObject(objectId: string, meta: ObjectMeta): ObjectHandle {
    send({ kind: "register-object", objectId, meta });
    const handle = createObjectHandle(objectId);
    objectHandles.set(objectId, handle);
    return handle;
  },
  on(event: "stop", handler: PluginHandler<PluginStopEvent>) {
    if (event === "stop") {
      stopHandlers.push(handler);
    }
  },
};

// ── Load and run the plugin ─────────────────────────────────

const run = async () => {
  // Use jiti for TS loading with "homfy" alias so plugins can import core modules
  const { createJiti } = await import("jiti");
  const jiti = createJiti(pluginPath, {
    alias: { homfy: join(sourceDir, "index") },
  });
  const mod = (await jiti.import(pluginPath)) as { default?: PluginFactory } | PluginFactory;

  const factory: PluginFactory =
    typeof mod === "function"
      ? mod
      : typeof (mod as { default?: PluginFactory }).default === "function"
        ? (mod as { default: PluginFactory }).default
        : (() => {
            throw new Error(`Plugin ${pluginId} does not export a default function`);
          })();

  // Run the factory — start logic is inline
  await factory(plugin);

  // Signal ready (fully initialized and running)
  send({ kind: "ready" });

  // Listen for messages from main thread
  parentPort!.on("message", async (msg: MainToWorkerMessage) => {
    try {
      switch (msg.kind) {
        case "stop": {
          const event: PluginStopEvent = { type: "stop" };
          for (const handler of stopHandlers) {
            await handler(event);
          }
          send({ kind: "stopped" });
          break;
        }

        case "property-set-request": {
          const handle = objectHandles.get(msg.objectId);
          if (!handle) {
            send({ kind: "log", level: "error", msg: `Unknown object: ${msg.objectId}` });
            break;
          }
          const handlers = (
            handle as unknown as {
              _setHandlers: Map<string, (v: PropertyValue) => Promise<void> | void>;
            }
          )._setHandlers;
          const handler = handlers.get(msg.name);
          if (handler) {
            const clientKey = `${msg.objectId}.${msg.name}`;
            pendingClientSets.add(clientKey);
            try {
              await handler(msg.value);
            } finally {
              pendingClientSets.delete(clientKey);
            }
          } else {
            send({
              kind: "log",
              level: "warn",
              msg: `No onSet handler for ${msg.objectId}.${msg.name}`,
            });
          }
          break;
        }

        case "display-name-set-request": {
          const handle = objectHandles.get(msg.objectId);
          const handler = (handle as unknown as { _displayNameHandler?: (name: string) => Promise<void> | void })
            ?._displayNameHandler;
          try {
            if (!handle || !handler) throw new Error(`${msg.objectId} can't be renamed`);
            await handler(msg.name);
            handle.setDisplayName(msg.name);
            send({ kind: "action-result", requestId: msg.requestId, value: null });
          } catch (err) {
            // Only the message: it's shown to the person who renamed the device
            const error = err instanceof Error ? err.message : String(err);
            send({ kind: "action-result", requestId: msg.requestId, value: null, error });
          }
          break;
        }

        case "action-invoke": {
          const handle = objectHandles.get(msg.objectId);
          if (!handle) {
            send({
              kind: "action-result",
              requestId: msg.requestId,
              value: null,
              error: `Unknown object: ${msg.objectId}`,
            });
            break;
          }
          const actionHandlers = (
            handle as unknown as {
              _actionHandlers: Map<string, (...args: unknown[]) => Promise<unknown> | unknown>;
            }
          )._actionHandlers;
          const actionHandler = actionHandlers.get(msg.name);
          if (!actionHandler) {
            send({
              kind: "action-result",
              requestId: msg.requestId,
              value: null,
              error: `No handler for action: ${msg.objectId}.${msg.name}`,
            });
            break;
          }
          try {
            const result = await actionHandler(...msg.args);
            send({ kind: "action-result", requestId: msg.requestId, value: result ?? null });
          } catch (err) {
            send({
              kind: "action-result",
              requestId: msg.requestId,
              value: null,
              error: formatError(err),
            });
          }
          break;
        }
      }
    } catch (err) {
      send({ kind: "log", level: "error", msg: `Error handling ${msg.kind}: ${formatError(err)}` });
    }
  });
};

run().catch((err) => {
  send({ kind: "log", level: "error", msg: `Plugin failed to load: ${formatError(err)}` });
  process.exit(1);
});
