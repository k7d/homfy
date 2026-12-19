import { join } from "node:path";
import { CLOCK_PLUGIN_ID, createClock } from "../builtins/clock.js";
import { createEventBus } from "../core/events.js";
import { createObjectRegistry } from "../core/registry.js";
import { ensureDirs, loadSettings } from "../core/settings.js";
import { createAuth } from "../core/users.js";
import { purgeHistoryFile } from "../history/purge.js";
import { createHistoryRecorder } from "../history/recorder.js";
import { createPluginManager } from "../plugins/plugin-manager.js";
import { createScriptManager } from "../scripts/script-manager.js";
import { advertiseServer } from "./discovery.js";
import { createHttpServer } from "./http-server.js";

export interface ServeOptions {
  home: string;
}

export const serve = async (opts: ServeOptions) => {
  const baseDir = opts.home;
  await ensureDirs(baseDir);
  const settings = await loadSettings(baseDir);

  console.log(`Homfy 0.1 — base dir: ${baseDir}`);

  const eventBus = createEventBus();
  const registry = createObjectRegistry(eventBus);
  const pluginManager = createPluginManager(registry, baseDir);

  // Start built-in clock (before plugins so it's available in schemas)
  const clock = createClock(registry);
  pluginManager.registerBuiltinHandler(CLOCK_PLUGIN_ID, clock.handleSet);
  clock.start();

  // Discover and start plugins
  const pluginDir = join(baseDir, "plugins");
  await pluginManager.discoverAndStart(pluginDir);

  // Record property history (after plugins, so the startup snapshot includes their objects)
  const recorder = settings.history.enabled
    ? createHistoryRecorder(baseDir, settings.history, registry, eventBus)
    : undefined;

  // Start scripts (after all plugins have loaded and schema is initialized)
  const scriptManager = createScriptManager(registry, pluginManager, eventBus);
  const scriptDir = join(baseDir, "scripts");
  await scriptManager.discoverAndStart(scriptDir);

  // Start HTTP server
  const auth = createAuth(baseDir);
  const server = createHttpServer(registry, pluginManager, eventBus, {
    mcp: settings.mcp.enabled,
    history: recorder,
    // With history off, no recorder holds the database, so purge it directly.
    purgeHistory: async (id) => (recorder ? recorder.purge(id) : purgeHistoryFile(join(baseDir, "history.db"), id)),
    auth,
  });
  const bound = await server.listen(settings.server.host, settings.server.port);
  const stopAdvertising = advertiseServer(bound, baseDir, auth);

  // Graceful shutdown
  let shuttingDown = false;
  const shutdown = async () => {
    if (shuttingDown) return;
    shuttingDown = true;

    // Hard exit safety net — if graceful shutdown stalls, force exit.
    const hardExit = setTimeout(() => {
      console.error("Shutdown timed out, forcing exit");
      process.exit(1);
    }, 10_000);
    hardExit.unref();

    console.log("\nShutting down...");
    await stopAdvertising?.();
    await scriptManager.stop();
    await pluginManager.stopAll();
    clock.stop();
    await recorder?.stop();
    await server.close();
    process.exit(0);
  };

  process.on("SIGINT", shutdown);
  process.on("SIGTERM", shutdown);

  // Allow shutdown by pressing Esc
  if (process.stdin.isTTY) {
    process.stdin.setRawMode(true);
    process.stdin.resume();
    process.stdin.on("data", (data) => {
      // Esc = 0x1b, Ctrl-C = 0x03
      if (data[0] === 0x1b || data[0] === 0x03) {
        shutdown();
      }
    });
  }
};
