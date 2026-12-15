// Runs the bundled Homfy server, or reuses one that is already running on this machine.

import { spawn, type ChildProcess } from "node:child_process";
import { once } from "node:events";
import { createWriteStream, existsSync, mkdirSync, readFileSync, statSync, truncateSync } from "node:fs";
import { createRequire } from "node:module";
import { homedir } from "node:os";
import { dirname, join, sep } from "node:path";

export type ServerState =
  | { kind: "stopped" }
  | { kind: "starting" }
  | { kind: "running"; url: string; owned: boolean }
  | { kind: "failed"; error: string };

export interface LocalServer {
  readonly state: ServerState;
  /** Reuse a Homfy already listening on the configured port, or start the bundled one. */
  start(): Promise<ServerState>;
  /** Stop the server if this app started it. */
  stop(): Promise<void>;
  onChange(listener: (state: ServerState) => void): void;
}

const LOG_LIMIT = 5 * 1024 * 1024;
const WILDCARD_HOSTS = new Set(["0.0.0.0", "::", "127.0.0.1", "localhost", "::1", ""]);

export const resolveHome = (home: string) => home || process.env.HOMFY_HOME || join(homedir(), ".homfy");

/** The address to reach the server at, from its settings.json (which `homfy serve` creates if missing). */
const serverUrl = (home: string) => {
  let host = "127.0.0.1";
  let port = 7331;
  try {
    const settings = JSON.parse(readFileSync(join(home, "settings.json"), "utf-8")) as {
      server?: { host?: string; port?: number };
    };
    port = settings.server?.port ?? port;
    const configured = settings.server?.host ?? "";
    if (!WILDCARD_HOSTS.has(configured)) host = configured.includes(":") ? `[${configured}]` : configured;
  } catch {
    // Defaults, as Homfy uses them.
  }
  return `http://${host}:${port}`;
};

const isHomfy = async (url: string) => {
  try {
    const res = await fetch(`${url}/api/health-check`, { method: "POST", signal: AbortSignal.timeout(1500) });
    return res.ok && ((await res.json()) as { status?: string }).status === "ok";
  } catch {
    return false;
  }
};

const cliPath = () => {
  const require = createRequire(import.meta.url);
  // homfy's package exports only its entry point (dist/index.js), so locate the CLI next to it.
  // In a packaged app, run it from the unpacked copy: plugin workers and jiti need real files.
  return join(dirname(require.resolve("homfy")), "cli", "main.js").replace(`app.asar${sep}`, `app.asar.unpacked${sep}`);
};

export const createLocalServer = (homeSetting: string, logDir: string): LocalServer => {
  const home = resolveHome(homeSetting);
  let state: ServerState = { kind: "stopped" };
  let child: ChildProcess | undefined;
  let stopping = false;
  const listeners: Array<(s: ServerState) => void> = [];
  const set = (next: ServerState) => {
    state = next;
    for (const l of listeners) l(next);
  };

  const logPath = join(logDir, "server.log");

  return {
    get state() {
      return state;
    },

    onChange(listener) {
      listeners.push(listener);
    },

    async start() {
      if (state.kind === "starting" || state.kind === "running") return state;
      set({ kind: "starting" });

      const url = serverUrl(home);
      if (await isHomfy(url)) {
        set({ kind: "running", url, owned: false });
        return state;
      }

      mkdirSync(logDir, { recursive: true });
      if (existsSync(logPath) && statSync(logPath).size > LOG_LIMIT) truncateSync(logPath);
      const log = createWriteStream(logPath, { flags: "a" });
      log.write(`\n── ${new Date().toISOString()} starting Homfy (home: ${home}) ──\n`);

      // Electron's own binary runs as plain Node with ELECTRON_RUN_AS_NODE, so no separate runtime is needed.
      stopping = false;
      const proc = spawn(process.execPath, [cliPath(), "--home", home, "serve"], {
        env: { ...process.env, ELECTRON_RUN_AS_NODE: "1", NO_COLOR: "1" },
        stdio: ["ignore", "pipe", "pipe"],
      });
      child = proc;
      proc.stdout?.pipe(log, { end: false });
      proc.stderr?.pipe(log, { end: false });

      let exitCode: number | null | undefined;
      proc.on("exit", (code) => {
        exitCode = code;
        child = undefined;
        log.end();
        if (!stopping) {
          set({ kind: "failed", error: `Homfy stopped unexpectedly (exit code ${code}). See ${logPath}` });
        }
      });

      // Wait for the HTTP API; settings.json may only now exist, so re-read the address each time.
      const deadline = Date.now() + 30_000;
      // eslint-disable-next-line no-unmodified-loop-condition -- set by the exit handler
      while (Date.now() < deadline && exitCode === undefined) {
        const current = serverUrl(home);
        if (await isHomfy(current)) {
          set({ kind: "running", url: current, owned: true });
          return state;
        }
        await new Promise((resolve) => setTimeout(resolve, 300));
      }
      if (exitCode === undefined) {
        stopping = true;
        proc.kill();
        set({ kind: "failed", error: `Homfy did not start within 30 seconds. See ${logPath}` });
      }
      // Otherwise the exit handler has already reported the failure.
      return state;
    },

    async stop() {
      const proc = child;
      if (!proc) {
        set({ kind: "stopped" });
        return;
      }
      stopping = true;
      proc.kill("SIGTERM");
      // Homfy flushes history and stops plugins on SIGTERM; it forces its own exit after 10 seconds.
      const timer = setTimeout(() => proc.kill("SIGKILL"), 12_000);
      await once(proc, "exit");
      clearTimeout(timer);
      set({ kind: "stopped" });
    },
  };
};
