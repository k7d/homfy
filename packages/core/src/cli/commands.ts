import type { HomfyEvent } from "../core/events.js";
import type { PropertyValue } from "../core/types.js";
import { request as httpRequest } from "node:http";
import { request as httpsRequest } from "node:https";
import { rm } from "node:fs/promises";
import { join } from "node:path";
import { hostname } from "node:os";
import { writeClientSettings } from "../core/settings.js";
import type { InstalledPlugin, InstallOptions, UninstallOptions, UpdateResult } from "../plugins/install.js";
import { black, blue, gray, green, lightGray, orange, purple, red } from "./color.js";

// ── HTTP client for CLI → Server communication ──────────────

export interface ClientOptions {
  https?: boolean;
  host: string;
  port: number;
  json: boolean;
  /** API token for a Homfy on another machine, from `homfy token create`. */
  token?: string;
  session?: string;
}

const headers = (opts: ClientOptions) => ({
  "Content-Type": "application/json",
  ...(opts.token
    ? { Authorization: `Bearer ${opts.token}` }
    : opts.session
      ? { Cookie: `homfy_session=${opts.session}` }
      : {}),
});

export const clientOrigin = (opts: ClientOptions) =>
  new URL(`${opts.https ? "https" : "http"}://${opts.host.includes(":") ? `[${opts.host}]` : opts.host}:${opts.port}`)
    .origin;
const apiUrl = (opts: ClientOptions, method: string) => `${clientOrigin(opts)}/api/${method}`;

/** Nothing listens on the server's address, as when it is not running. */
export class ConnectionRefusedError extends Error {}

/**
 * POST without a response timeout: installing a plugin answers only once npm finishes, which can take longer
 * than fetch waits for response headers.
 */
const post = (opts: ClientOptions, method: string, payload: string) =>
  new Promise<{ status: number; body: string }>((resolve, reject) => {
    const request = opts.https ? httpsRequest : httpRequest;
    const req = request(apiUrl(opts, method), { method: "POST", headers: headers(opts) }, (res) => {
      let body = "";
      res.setEncoding("utf8");
      res.on("data", (chunk: string) => (body += chunk));
      res.on("end", () => resolve({ status: res.statusCode ?? 0, body }));
      res.on("error", reject);
    });
    // Give up on an unreachable host after 10 seconds, as fetch did, but wait as long as the answer takes.
    req.on("socket", (socket) => {
      if (!socket.connecting) return;
      socket.setTimeout(10_000, () => req.destroy(new Error("timed out")));
      socket.once("connect", () => socket.setTimeout(0));
    });
    req.on("error", (err: NodeJS.ErrnoException) => {
      const msg = `Cannot connect to Homfy server at ${opts.host}:${opts.port}`;
      if (err.code === "ECONNREFUSED") reject(new ConnectionRefusedError(`${msg}. Is it running?`));
      else reject(new Error(`${msg}: ${err.message}`));
    });
    req.end(payload);
  });

const rpc = async (opts: ClientOptions, method: string, params: Record<string, unknown> = {}): Promise<unknown> => {
  const res = await post(opts, method, JSON.stringify(params));

  let data: unknown;
  try {
    data = JSON.parse(res.body);
  } catch {
    throw new Error(`Unexpected error: ${res.body}`);
  }

  if (res.status === 401 && !opts.token && !method.startsWith("auth.")) {
    throw new Error("This Homfy requires a login. Run `homfy login <user>`, or set HOMFY_TOKEN.");
  }
  if (res.status < 200 || res.status >= 300) {
    throw new Error((data as { error?: string }).error ?? `HTTP ${res.status}`);
  }
  return data;
};

// ── Formatters ──────────────────────────────────────────────

const formatValue = (value: unknown, readOnly = false): string => {
  if (value === null || value === undefined) return lightGray("unknown");
  if (readOnly) return gray(String(value));
  if (typeof value === "boolean") return value ? green("true") : red("false");
  if (typeof value === "number") return blue(String(value));
  return purple(String(value));
};

// ── Commands ────────────────────────────────────────────────

export interface GetOptions {
  actions?: boolean;
  config?: boolean;
  state?: boolean;
}

export const get = async (opts: ClientOptions, filter?: string, getOpts: GetOptions = {}) => {
  const showActions = getOpts.actions ?? false;
  const showConfig = getOpts.config ?? false;
  const showState = getOpts.state ?? false;
  const showAll = !showActions && !showConfig && !showState;

  // Fetch props and actions in parallel (skip calls we don't need)
  const needProps = showAll || showState || showConfig;
  const needActions = showAll || showActions;

  const [propsRaw, actionsRaw] = await Promise.all([
    needProps
      ? (rpc(opts, "props.get", filter ? { filter } : {}) as Promise<
          Array<{
            objectName: string;
            name: string;
            writable: boolean;
            value: unknown;
            source: "state" | "config";
          }>
        >)
      : Promise.resolve([]),
    needActions
      ? (rpc(opts, "actions.list", filter ? { filter } : {}) as Promise<
          Array<{
            objectName: string;
            name: string;
            params: string[];
          }>
        >)
      : Promise.resolve([]),
  ]);

  // Filter props by source
  const props = propsRaw.filter((p) => {
    if (showAll) return true;
    if (showState && p.source === "state") return true;
    if (showConfig && p.source === "config") return true;
    return false;
  });

  type Entry =
    | {
        kind: "prop";
        objectName: string;
        name: string;
        writable: boolean;
        value: unknown;
        source: string;
      }
    | { kind: "action"; objectName: string; name: string; params: string[] };

  const entries: Entry[] = [];
  for (const p of props) entries.push({ kind: "prop", ...p });
  for (const a of actionsRaw) entries.push({ kind: "action", ...a });

  // Sort by objectName.name for consistent output
  entries.sort((a, b) => {
    const pa = `${a.objectName}.${a.name}`;
    const pb = `${b.objectName}.${b.name}`;
    return pa.localeCompare(pb);
  });

  if (entries.length === 0) {
    if (opts.json) console.log("[]");
    process.exitCode = 1;
    return;
  }

  if (opts.json) {
    console.log(JSON.stringify(entries));
    return;
  }

  for (const e of entries) {
    if (e.kind === "action") {
      const args = orange(`(${e.params.join(", ")})`);
      console.log(`${black(`${e.objectName}.${e.name}`)}${args}`);
    } else {
      const ro = e.writable === false;
      console.log(`${black(`${e.objectName}.${e.name}`)}: ${formatValue(e.value, ro)}`);
    }
  }
};

export const set = async (opts: ClientOptions, filter: string, rawValue: string) => {
  // Try to parse as JSON first (for booleans/numbers), otherwise treat as string
  let value: PropertyValue;
  try {
    value = JSON.parse(rawValue);
  } catch {
    value = rawValue;
  }

  const results = (await rpc(opts, "props.set", { filter, value })) as Array<{
    objectName: string;
    name: string;
    value: unknown;
  }>;

  if (results.length === 0) {
    if (opts.json) console.log("[]");
    process.exitCode = 1;
    return;
  }

  if (opts.json) {
    console.log(JSON.stringify(results));
    return;
  }

  for (const p of results) {
    console.log(`${black(`${p.objectName}.${p.name}`)}: ${formatValue(p.value)}`);
  }
};

type PluginList = Array<{ id: string; path: string; status: string; error?: string }>;

export const plugins = async (opts: ClientOptions) => {
  printPlugins(opts, (await rpc(opts, "plugins.list")) as PluginList);
};

/** Load added plugins, unload removed ones, and restart `ids`. */
export const reloadPlugins = async (opts: ClientOptions, ids: string[] = []) => {
  printPlugins(opts, (await rpc(opts, "plugins.reload", { ids })) as PluginList);
};

// Install, uninstall and update run on the server's machine, which also starts or stops the plugin.

export const installPlugin = (opts: ClientOptions, source: string, installOpts: InstallOptions) =>
  rpc(opts, "plugins.install", { source, ...installOpts }) as Promise<InstalledPlugin>;

export const uninstallPlugin = async (opts: ClientOptions, name: string, uninstallOpts: UninstallOptions) => {
  await rpc(opts, "plugins.uninstall", { name, ...uninstallOpts });
};

export const updatePlugins = (opts: ClientOptions, name?: string) =>
  rpc(opts, "plugins.update", name ? { name } : {}) as Promise<UpdateResult>;

export const printInstalled = (opts: ClientOptions, p: InstalledPlugin) => {
  if (opts.json) {
    console.log(JSON.stringify(p));
    return;
  }
  console.log(`${green("✓")} Installed plugin ${black(p.id)} from ${gray(p.source)}`);
  console.log(`  ${gray(p.path)}`);
};

export const printUninstalled = (opts: ClientOptions, name: string, purged = false) => {
  if (opts.json) console.log(JSON.stringify({ name, removed: true }));
  else console.log(`${green("✓")} Removed plugin ${black(name)}${purged ? " with its config and history" : ""}`);
};

export const printUpdated = (opts: ClientOptions, result: UpdateResult) => {
  if (opts.json) {
    console.log(JSON.stringify(result));
    return;
  }
  for (const name of result.updated) console.log(`${green("✓")} Updated ${black(name)}`);
  for (const f of result.failed) console.error(`${red("✗")} Failed to update ${black(f.name)}: ${f.error}`);
  if (result.updated.length === 0 && result.failed.length === 0) console.log("No plugins to update");
};

const printPlugins = (opts: ClientOptions, data: PluginList) => {
  if (opts.json) {
    console.log(JSON.stringify(data));
    return;
  }

  if (data.length === 0) {
    console.log("No plugins loaded");
    return;
  }

  console.log("Plugins:\n");
  for (const p of data) {
    const errStr = p.error ? ` (${p.error})` : "";
    console.log(`  ${p.id} [${p.status}]${errStr}`);
    console.log(`    ${p.path}`);
  }
};

export const rename = async (opts: ClientOptions, oldName: string, newName: string) => {
  await rpc(opts, "objects.rename", { oldName, newName });
  if (opts.json) {
    console.log(JSON.stringify({ oldName, newName }));
    return;
  }
  console.log(`Renamed ${oldName} → ${newName}`);
};

export const setDisplayName = async (opts: ClientOptions, name: string, displayName: string) => {
  await rpc(opts, "objects.setDisplayName", { name, displayName });
  if (opts.json) {
    console.log(JSON.stringify({ name, displayName }));
    return;
  }
  console.log(`Renamed the device of ${name} to "${displayName}"`);
};

export const run = async (opts: ClientOptions, name: string, rawArgs: string[]) => {
  // Parse each argument: try JSON first (booleans, numbers), fall back to string
  const args = rawArgs.map((a) => {
    try {
      return JSON.parse(a);
    } catch {
      return a;
    }
  });

  const data = (await rpc(opts, "actions.run", { name, args })) as { result: unknown };

  if (opts.json) {
    console.log(JSON.stringify(data.result));
    return;
  }

  if (data.result && typeof data.result === "object" && "message" in data.result) {
    console.log(String((data.result as Record<string, unknown>).message));
  } else if (data.result != null) {
    console.log(JSON.stringify(data.result));
  }
};

const formatNumber = (n: number | undefined) => String(Number(n?.toFixed(3)));

/** Trade a name and password for an API token, and save it with the server address for later commands. */
export const login = async (opts: ClientOptions, home: string, name: string, password: string) => {
  const { token, user } = (await rpc({ ...opts, token: undefined, session: undefined }, "auth.token", {
    name,
    password,
    label: `login from ${hostname()}`,
  })) as { token: string; user: { name: string; role: string } };
  await writeClientSettings(home, { host: opts.host, port: opts.port, https: opts.https, token });
  if (opts.json) {
    console.log(JSON.stringify({ user, host: opts.host, port: opts.port }));
    return;
  }
  console.log(`Logged in to ${opts.host}:${opts.port} as ${user.name} (${user.role})`);
};

/** Revoke the saved token on the server, then forget it. */
export const logout = async (opts: ClientOptions, home: string, savedHost: string | undefined) => {
  if (opts.session && !opts.token) {
    await rpc(opts, "auth.logout");
    await rm(join(home, "app", "session.json"), { force: true });
    if (!opts.json) console.log("Signed out of the shared desktop session");
    return;
  }
  if (!opts.token) {
    console.log("Not logged in");
    return;
  }
  try {
    await rpc(opts, "auth.logout");
  } catch (e) {
    console.error(`Could not revoke the token on the server (${(e as Error).message}); forgetting it anyway`);
  }
  // Keep the server address so `homfy login` can reuse it.
  await writeClientSettings(home, savedHost ? { host: opts.host, port: opts.port, https: opts.https } : undefined);
  if (!opts.json) console.log("Logged out");
};

export interface HistoryOptions {
  since?: string;
  until?: string;
  limit?: number;
  resolution?: string;
}

export const history = async (opts: ClientOptions, filter?: string, historyOpts: HistoryOptions = {}) => {
  const series = (await rpc(opts, "history.get", {
    filter,
    from: historyOpts.since,
    to: historyOpts.until,
    limit: historyOpts.limit,
    resolution: historyOpts.resolution,
  })) as Array<{
    objectName: string;
    property: string;
    resolution: string;
    statistics: string;
    points: Array<[string, unknown, number?, number?]>;
    truncated: boolean;
  }>;

  if (opts.json) {
    console.log(JSON.stringify(series));
    return;
  }

  if (series.length === 0) {
    console.log("No history in this range");
    return;
  }

  for (const [i, s] of series.entries()) {
    if (i > 0) console.log();
    const bucketed = s.resolution !== "raw";
    const notes = [bucketed ? `${s.resolution} ${s.statistics === "total" ? "increase" : "buckets"}` : ""];
    if (s.truncated) notes.push(`latest ${s.points.length} points`);
    const note = notes.filter(Boolean).join(", ");
    console.log(`${black(`${s.objectName}.${s.property}`)}${note ? gray(` (${note})`) : ""}`);
    for (const [time, value, min, max] of s.points) {
      // Buckets show the time-weighted mean with its range.
      const range = min === undefined ? "" : gray(`  ${formatNumber(min)} … ${formatNumber(max)}`);
      const shown = typeof value === "number" && bucketed ? formatNumber(value) : value;
      console.log(`  ${gray(formatTimestamp(time))}  ${formatValue(shown)}${range}`);
    }
  }
};

export interface WatchOptions {
  timestamp?: boolean;
}

export const watch = async (opts: ClientOptions, filter?: string, watchOpts: WatchOptions = {}) => {
  const url = apiUrl(opts, "props.watch");
  const showTimestamp = watchOpts.timestamp ?? false;

  let aborted = false;
  let controller = new AbortController();

  // Handle Ctrl-C gracefully
  const cleanup = () => {
    aborted = true;
    controller.abort();
    process.exit(0);
  };
  process.on("SIGINT", cleanup);
  process.on("SIGTERM", cleanup);

  // Handle Esc key
  if (process.stdin.isTTY) {
    process.stdin.setRawMode(true);
    process.stdin.resume();
    process.stdin.on("data", (data) => {
      // Esc = 0x1b, Ctrl-C = 0x03
      if (data[0] === 0x1b || data[0] === 0x03) {
        cleanup();
      }
    });
  }

  // Reconnect with exponential backoff: 1s, 2s, 4s, 8s, …, max 30s
  const MIN_BACKOFF = 1000;
  const MAX_BACKOFF = 30_000;
  let backoff = MIN_BACKOFF;

  // eslint-disable-next-line no-unmodified-loop-condition -- modified in cleanup()
  while (!aborted) {
    controller = new AbortController();

    try {
      const res = await fetch(url, {
        method: "POST",
        headers: headers(opts),
        body: JSON.stringify(filter ? { filter } : {}),
        redirect: "error",
        signal: controller.signal,
      });

      if (!res.ok || !res.body) {
        throw new Error(`HTTP ${res.status}`);
      }

      // Connected — reset backoff
      backoff = MIN_BACKOFF;

      const decoder = new TextDecoder();
      let buffer = "";

      for await (const chunk of res.body) {
        buffer += decoder.decode(chunk as Uint8Array, { stream: true });

        // Process complete SSE messages (double newline delimited)
        let idx: number;
        while ((idx = buffer.indexOf("\n\n")) !== -1) {
          const message = buffer.slice(0, idx);
          buffer = buffer.slice(idx + 2);

          // Skip comments (keepalive)
          if (message.startsWith(":")) continue;

          // Parse "data: ..." lines
          const dataLine = message.split("\n").find((l) => l.startsWith("data: "));
          if (!dataLine) continue;

          try {
            const event = JSON.parse(dataLine.slice(6)) as HomfyEvent;
            if (opts.json) {
              console.log(JSON.stringify(event));
            } else {
              printEvent(event, showTimestamp);
            }
          } catch {
            // Skip malformed events
          }
        }
      }

      // Stream ended (server closed connection) — reconnect
    } catch (err) {
      if (aborted || (err as Error).name === "AbortError") return;
    }

    if (aborted) return;

    // Wait before reconnecting
    if (!opts.json) {
      console.error(`Connection lost, reconnecting in ${(backoff / 1000).toFixed(0)}s...`);
    }
    await new Promise((r) => setTimeout(r, backoff));
    backoff = Math.min(backoff * 2, MAX_BACKOFF);
  }
};

const formatTimestamp = (ts: string): string => ts.replace("T", " ").replace("Z", "").slice(0, 23);

const printEvent = (event: HomfyEvent, showTimestamp: boolean) => {
  const tsPrefix = showTimestamp ? `${formatTimestamp(event.timestamp)} ` : "";

  switch (event.type) {
    case "property_current": {
      console.log(`${tsPrefix}${black(`${event.objectName}.${event.property}`)}: ${formatValue(event.value)}`);
      break;
    }
    case "property_changed": {
      console.log(
        `${tsPrefix}${black(`${event.objectName}.${event.property}`)}: ${formatValue(event.oldValue)} → ${formatValue(event.newValue)} (${event.source})`,
      );
      break;
    }
    case "object_event": {
      const attrs = Object.keys(event.attributes).length > 0 ? ` ${JSON.stringify(event.attributes)}` : "";
      console.log(`${tsPrefix}${black(`${event.objectName}.${event.event}`)}${attrs}`);
      break;
    }
    case "object_changed": {
      const detail = event.oldName ? ` (was ${event.oldName})` : "";
      console.log(`${tsPrefix}${black(event.objectName)} ${event.change}${detail}`);
      break;
    }
  }
};
