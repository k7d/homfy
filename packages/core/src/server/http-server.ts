import { serve, type HttpBindings, type ServerType } from "@hono/node-server";
import { serveStatic } from "@hono/node-server/serve-static";
import { localhostHostValidation } from "@modelcontextprotocol/hono";
import type { ErrorHandler, MiddlewareHandler } from "hono";
import { Hono, type Context } from "hono";
import { deleteCookie, getCookie, setCookie } from "hono/cookie";
import { HTTPException } from "hono/http-exception";
import { existsSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { fileURLToPath } from "node:url";
import type { EventBus, HomfyEvent } from "../core/events.js";
import { filterProps, matchesFilter } from "../core/filter.js";
import { isValidName } from "../core/names.js";
import type { ObjectRegistry } from "../core/registry.js";
import type { Auth, Role, SessionUser } from "../core/users.js";
import type { HistoryRecorder } from "../history/recorder.js";
import type { HomfyObject, PropertyType, PropertyValue } from "../core/types.js";
import type { PluginManager } from "../plugins/plugin-manager.js";
import { createMcpEndpoint } from "./mcp.js";

const LOOPBACK_HOSTS = ["127.0.0.1", "::1", "localhost"];
const LOCALHOST_ORIGIN_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]"]);
const LOOPBACK_ADDRESSES = new Set(["127.0.0.1", "::1", "::ffff:127.0.0.1"]);
const SESSION_COOKIE = "homfy_session";
// Reachable without a session, so the UI can find out whether to show its login form.
const OPEN_PATHS = new Set([
  "/api/health-check",
  "/api/auth.me",
  "/api/auth.login",
  "/api/auth.token",
  "/api/auth.logout",
]);

type Env = {
  Bindings: HttpBindings;
  /** `stillValid` re-checks the session or API token the request was made with. */
  Variables: { user?: SessionUser; role?: Role; stillValid?: () => boolean };
};

/**
 * A request from this machine. In-process requests from the MCP endpoint have no socket; MCP only
 * listens on loopback and checks its own clients.
 */
const isFromThisMachine = (c: Context<Env>) => {
  const socket = c.env?.incoming?.socket;
  return !socket || LOOPBACK_ADDRESSES.has(socket.remoteAddress ?? "");
};

/** A request without an Origin header from this machine, such as the CLI or a script. */
const isLocalClient = (c: Context<Env>) => !c.req.header("origin") && isFromThisMachine(c);

const isAllowedOrigin = (origin: string, host: string | undefined, authEnabled: boolean) => {
  try {
    const url = new URL(origin);
    // Pages Homfy serves itself may call the API from any address once logins protect it.
    return LOCALHOST_ORIGIN_HOSTS.has(url.hostname) || (authEnabled && url.host === host);
  } catch {
    return false;
  }
};

// The web UI, built by `npm run build` next to the compiled server (absent when running from source).
const UI_DIR = fileURLToPath(new URL("../ui", import.meta.url));

// ── Middleware ───────────────────────────────────────────────

const requestLogger = (): MiddlewareHandler => {
  return async (c, next) => {
    const start = Date.now();

    await next();

    const duration = Date.now() - start;
    const status = c.res.status;
    const method = c.req.method;
    const path = c.req.path;

    let level = "INFO ";
    if (status >= 500) {
      level = "ERROR";
    } else if (status >= 400) {
      level = "WARN ";
    }

    const now = new Date();
    const timestamp = now.toISOString().replace("T", " ").replace("Z", "");

    const logLine = `${timestamp} ${level} ${status} ${method} ${path} ${duration}ms`;

    if (status >= 500) {
      const err = c.get("error");
      if (err instanceof Error) {
        console.error(`${logLine} (${err.message})\n`, err);
      } else {
        console.error(`${logLine} (${err})`);
      }
    } else if (status >= 400) {
      const err = c.get("error");
      console.warn(`${logLine} (${err})`);
    } else {
      console.log(logLine);
    }
  };
};

const errorHandler = (): ErrorHandler => {
  return (err, c) => {
    if (err instanceof HTTPException) {
      c.set("error", err.message);
      return c.json({ error: err.message }, err.status);
    }
    c.set("error", err);
    return c.json({ error: "Internal Server Error" }, 500);
  };
};

// ── Helpers ─────────────────────────────────────────────────

const serializeObject = (o: HomfyObject) => ({
  pluginId: o.pluginId,
  objectId: o.objectId,
  name: o.name,
  meta: o.meta,
  displayNameWritable: o.displayNameWritable,
  properties: Object.fromEntries(o.properties),
  events: Object.fromEntries(o.events),
  actions: Object.fromEntries(o.actions),
});

const coerceValue = (raw: unknown, type: string): unknown => {
  if (raw === null) return null;
  switch (type) {
    case "boolean":
      if (raw === true || raw === "true") return true;
      if (raw === false || raw === "false") return false;
      throw new Error(`Cannot coerce "${raw}" to boolean`);
    case "integer": {
      const n = Number(raw);
      if (!Number.isInteger(n)) throw new Error(`Cannot coerce "${raw}" to integer`);
      return n;
    }
    case "float": {
      const n = Number(raw);
      if (Number.isNaN(n)) throw new Error(`Cannot coerce "${raw}" to float`);
      return n;
    }
    case "color": {
      const s = String(raw).replace(/^#/, "").toLowerCase();
      if (!/^[0-9a-f]{6}$/.test(s)) throw new Error(`Cannot coerce "${raw}" to color (expected 6-digit hex)`);
      return s;
    }
    case "string":
      return String(raw);
    default:
      return raw;
  }
};

const DURATION_UNITS: Record<string, number> = { s: 1000, m: 60_000, h: 3_600_000, d: 86_400_000, w: 604_800_000 };

/** Parse an ISO time, epoch milliseconds, or a duration back from `now` such as "24h". Throws 400. */
const parseTime = (raw: unknown, now: number, field: string): number => {
  if (typeof raw === "number" && Number.isFinite(raw)) return raw;
  if (typeof raw === "string") {
    const duration = /^(\d+(?:\.\d+)?)([smhdw])$/.exec(raw.trim());
    if (duration) return now - Number(duration[1]) * DURATION_UNITS[duration[2]];
    const ms = Date.parse(raw);
    if (!Number.isNaN(ms)) return ms;
  }
  throw new HTTPException(400, {
    message: `Invalid ${field}: expected an ISO time, epoch milliseconds, or a duration such as 24h`,
  });
};

/** Resolve an object by name. Throws 404 if not found. */
const resolveObject = (registry: ObjectRegistry, name: string): HomfyObject => {
  const obj = registry.getObjectByName(name);
  if (!obj) throw new HTTPException(404, { message: `Object not found: ${name}` });
  return obj;
};

// ── Server factory ──────────────────────────────────────────

export interface HomfyServer {
  listen(host: string, port: number): Promise<AddressInfo>;
  close(): Promise<void>;
}

export const createHttpServer = (
  registry: ObjectRegistry,
  pluginManager: PluginManager,
  eventBus: EventBus,
  options: {
    mcp?: boolean;
    history?: HistoryRecorder;
    /** Delete a plugin's recorded history, for `plugins.uninstall` with `purge`. */
    purgeHistory?: (pluginId: string) => Promise<void>;
    auth?: Auth;
  } = {},
): HomfyServer => {
  const { history, purgeHistory, auth } = options;
  const app = new Hono<Env>();

  app.onError(errorHandler());
  app.use(requestLogger());

  // Block web pages from driving the API: reject browser requests from other sites, and, on loopback
  // binds, requests whose Host is not localhost (DNS rebinding). The CLI sends no Origin header.
  // Without users, only this machine may use the API; once users exist, every client except local ones
  // needs a login session.
  let boundHost = "";
  const validateHost = localhostHostValidation();
  app.use("/api/*", async (c, next) => {
    const authEnabled = auth?.enabled() ?? false;
    const origin = c.req.header("origin");
    if (origin && !isAllowedOrigin(origin, c.req.header("host"), authEnabled)) {
      throw new HTTPException(403, { message: `Origin not allowed: ${origin}` });
    }
    if (!authEnabled && !isFromThisMachine(c) && c.req.path !== "/api/health-check") {
      throw new HTTPException(403, {
        message: "Add a user to use Homfy from other machines: homfy user add <name> --admin",
      });
    }
    const local = isLocalClient(c);
    // API tokens are for clients outside a browser, such as the CLI on another machine.
    const bearer = /^Bearer (\S+)$/i.exec(c.req.header("authorization") ?? "")?.[1];
    const cookie = getCookie(c, SESSION_COOKIE);
    const lookup = () => (bearer ? auth!.tokenUser(bearer) : auth!.sessionUser(cookie));
    const user = authEnabled ? lookup() : undefined;
    if (authEnabled && bearer && !user) throw new HTTPException(401, { message: "Invalid or revoked API token" });
    if (authEnabled && !local && !user && !OPEN_PATHS.has(c.req.path)) {
      throw new HTTPException(401, { message: "Login required" });
    }
    c.set("user", user);
    if (user) c.set("stillValid", () => lookup() !== undefined);
    c.set("role", !authEnabled || local ? "admin" : user?.role);
    await next();
  });
  app.use("/api/*", (c, next) => (LOOPBACK_HOSTS.includes(boundHost) ? validateHost(c, next) : next()));

  const requireAdmin = (c: Context<Env>, what: string) => {
    if (c.get("role") !== "admin") throw new HTTPException(403, { message: `Only admins can ${what}` });
  };

  // ── auth ────────────────────────────────────────────────

  app.post("/api/auth.me", (c) =>
    c.json({ authRequired: auth?.enabled() ?? false, user: c.get("user") ?? null, role: c.get("role") ?? null }),
  );

  app.post("/api/auth.login", async (c) => {
    if (!auth?.enabled()) throw new HTTPException(404, { message: "No users are configured" });
    const { name, password } = await c.req
      .json<{ name?: unknown; password?: unknown }>()
      .catch(() => ({}) as Record<string, undefined>);
    const session =
      typeof name === "string" && typeof password === "string" ? await auth.login(name, password) : undefined;
    if (!session) {
      // Slow down password guessing.
      await new Promise((resolve) => setTimeout(resolve, 1000));
      throw new HTTPException(401, { message: "Wrong user name or password" });
    }
    setCookie(c, SESSION_COOKIE, session.token, {
      httpOnly: true,
      sameSite: "Strict",
      path: "/",
      maxAge: session.maxAge,
      secure: new URL(c.req.url).protocol === "https:" || c.req.header("x-forwarded-proto") === "https",
    });
    return c.json({ user: session.user });
  });

  // `homfy login`: trade a name and password for an API token, which the CLI keeps.
  app.post("/api/auth.token", async (c) => {
    if (!auth?.enabled()) throw new HTTPException(404, { message: "No users are configured" });
    const { name, password, label } = await c.req
      .json<{ name?: unknown; password?: unknown; label?: unknown }>()
      .catch(() => ({}) as Record<string, undefined>);
    const created =
      typeof name === "string" && typeof password === "string"
        ? await auth.createToken(name, password, typeof label === "string" && label ? label.slice(0, 64) : "cli")
        : undefined;
    if (!created) {
      await new Promise((resolve) => setTimeout(resolve, 1000));
      throw new HTTPException(401, { message: "Wrong user name or password" });
    }
    return c.json(created);
  });

  app.post("/api/auth.logout", (c) => {
    const token = getCookie(c, SESSION_COOKIE);
    if (token) auth?.logout(token);
    // `homfy logout` revokes the API token it logged in with.
    const bearer = /^Bearer (\S+)$/i.exec(c.req.header("authorization") ?? "")?.[1];
    if (bearer && c.get("user")) auth?.revokeToken(bearer);
    deleteCookie(c, SESSION_COOKIE, { path: "/" });
    return c.json({ ok: true });
  });

  // ── system ──────────────────────────────────────────────

  app.post("/api/health-check", (c) => c.json({ status: "ok", uptime: process.uptime() }));

  // ── plugins ─────────────────────────────────────────────

  app.post("/api/plugins.list", (c) => c.json(pluginManager.getPlugins()));

  app.post("/api/plugins.reload", async (c) => {
    requireAdmin(c, "reload plugins");
    const { ids } = await c.req.json<{ ids?: unknown }>().catch(() => ({}) as { ids?: unknown });
    const restart = Array.isArray(ids) ? ids.filter((id): id is string => typeof id === "string") : [];
    return c.json(await pluginManager.rescan(restart));
  });

  // Install, uninstall and update run on this machine, so a CLI on another machine manages this server's plugins.
  // Installing runs the plugin's code, so web pages may not ask for it, even ones allowed to use the rest of the
  // API, such as another app on localhost, which a logged-in admin's session cookie would reach.
  const requirePluginAdmin = (c: Context<Env>, what: string) => {
    if (c.req.header("origin")) throw new HTTPException(403, { message: `Browsers can't ${what}` });
    requireAdmin(c, what);
  };

  const pluginChange = async <T>(run: () => Promise<T>): Promise<T> => {
    try {
      return await run();
    } catch (err) {
      throw new HTTPException(400, { message: err instanceof Error ? err.message : String(err) });
    }
  };

  app.post("/api/plugins.install", async (c) => {
    requirePluginAdmin(c, "install plugins");
    const { source, name, force } = await c.req
      .json<{ source?: unknown; name?: unknown; force?: unknown }>()
      .catch(() => ({}) as Record<string, undefined>);
    if (typeof source !== "string" || !source) throw new HTTPException(400, { message: "Missing source" });
    const opts = { name: typeof name === "string" && name ? name : undefined, force: force === true };
    return c.json(await pluginChange(() => pluginManager.install(source, opts)));
  });

  app.post("/api/plugins.uninstall", async (c) => {
    requirePluginAdmin(c, "uninstall plugins");
    const { name, purge } = await c.req
      .json<{ name?: unknown; purge?: unknown }>()
      .catch(() => ({}) as Record<string, undefined>);
    if (typeof name !== "string" || !name) throw new HTTPException(400, { message: "Missing name" });
    await pluginChange(() => pluginManager.uninstall(name, { purge: purge === true }));
    if (purge === true) await purgeHistory?.(name);
    return c.json({ name, removed: true });
  });

  app.post("/api/plugins.update", async (c) => {
    requirePluginAdmin(c, "update plugins");
    const { name } = await c.req.json<{ name?: unknown }>().catch(() => ({}) as Record<string, undefined>);
    return c.json(await pluginChange(() => pluginManager.update(typeof name === "string" && name ? name : undefined)));
  });

  // ── objects ─────────────────────────────────────────────

  app.post("/api/objects.list", async (c) => {
    const body = await c.req.json<{ pluginId?: string }>().catch(() => ({}) as { pluginId?: string });
    let objects = registry.getAllObjects();
    if (body.pluginId) {
      objects = objects.filter((o) => o.pluginId === body.pluginId);
    }
    return c.json(objects.map(serializeObject));
  });

  app.post("/api/objects.get", async (c) => {
    const { name } = await c.req.json<{ name: string }>();
    const obj = resolveObject(registry, name);
    return c.json(serializeObject(obj));
  });

  app.post("/api/objects.rename", async (c) => {
    requireAdmin(c, "rename objects");
    const { oldName, newName } = await c.req.json<{ oldName: string; newName: string }>();

    if (!isValidName(newName)) {
      throw new HTTPException(400, {
        message: "Invalid name. Use alphanumeric characters and underscores only.",
      });
    }

    try {
      pluginManager.renameObject(oldName, newName);
    } catch (e) {
      throw new HTTPException(400, { message: (e as Error).message });
    }

    const obj = registry.getObjectByName(newName);
    return c.json(serializeObject(obj!));
  });

  app.post("/api/objects.setDisplayName", async (c) => {
    requireAdmin(c, "rename devices");
    const { name, displayName } = await c.req.json<{ name: string; displayName: unknown }>();
    const trimmed = typeof displayName === "string" ? displayName.trim() : "";
    if (!trimmed) throw new HTTPException(400, { message: "displayName must be a non-empty string" });

    try {
      await pluginManager.setDisplayName(name, trimmed);
    } catch (e) {
      throw new HTTPException(400, { message: (e as Error).message });
    }

    return c.json(serializeObject(resolveObject(registry, name)));
  });

  // ── props ───────────────────────────────────────────────

  /** Prop entry returned from listings — includes type & writable for config and regular props. */
  interface PropEntry {
    objectName: string;
    name: string;
    type: PropertyType;
    writable: boolean;
    value: unknown;
    source: "state" | "config";
  }

  /** Collect all properties (plugin-defined + config) across all objects. */
  const listAllProps = (): PropEntry[] => {
    const result: PropEntry[] = [];
    for (const o of registry.getAllObjects()) {
      // Plugin-defined properties
      const pluginPropNames = new Set<string>();
      for (const p of o.properties.values()) {
        pluginPropNames.add(p.name);
        result.push({
          objectName: o.name,
          name: p.name,
          type: p.type,
          writable: p.writable,
          value: p.value,
          source: p.name.startsWith("config.") ? "config" : "state",
        });
      }
      // Config properties (flattened from JSON file), skipping any already defined by the plugin
      for (const cp of pluginManager.getConfigProperties(o.pluginId, o.objectId)) {
        if (!pluginPropNames.has(cp.name)) {
          result.push({
            objectName: o.name,
            name: cp.name,
            type: cp.type,
            writable: cp.writable,
            value: cp.value,
            source: "config",
          });
        }
      }
    }
    return result;
  };

  app.post("/api/props.get", async (c) => {
    const { filter } = await c.req.json<{ filter?: string }>().catch(() => ({}) as { filter?: string });
    const allProps = listAllProps();
    const result = filter ? filterProps(allProps, filter) : allProps;
    return c.json(result);
  });

  app.post("/api/props.set", async (c) => {
    const { filter, value: rawValue } = await c.req.json<{
      filter: string;
      value: unknown;
    }>();

    const allProps = listAllProps();
    const matched = filterProps(allProps, filter);

    if (matched.length === 0) {
      throw new HTTPException(404, { message: `No properties match filter: ${filter}` });
    }
    if (matched.some((p) => p.source === "config")) requireAdmin(c, "change settings");

    const results: Array<{ objectName: string; name: string; value: unknown }> = [];
    for (const p of matched) {
      if (!p.writable)
        throw new HTTPException(403, {
          message: `Property is read-only: ${p.objectName}.${p.name}`,
        });

      const obj = resolveObject(registry, p.objectName);

      let value: unknown;
      try {
        value = coerceValue(rawValue, p.type);
      } catch (e) {
        throw new HTTPException(400, {
          message: `${p.objectName}.${p.name}: ${(e as Error).message}`,
        });
      }

      try {
        pluginManager.requestSetProperty(obj.pluginId, obj.objectId, p.name, value as PropertyValue);
      } catch (e) {
        throw new HTTPException(503, { message: (e as Error).message });
      }

      results.push({ objectName: p.objectName, name: p.name, value });
    }

    return c.json(results);
  });

  // ── actions ──────────────────────────────────────────────

  /** List all available actions, optionally filtered. */
  app.post("/api/actions.list", async (c) => {
    const { filter } = await c.req.json<{ filter?: string }>().catch(() => ({}) as { filter?: string });
    const result: Array<{ objectName: string; name: string; params: string[] }> = [];
    for (const o of registry.getAllObjects()) {
      for (const [name, def] of o.actions) {
        const fullPath = `${o.name}.${name}`;
        if (!filter || matchesFilter(fullPath, filter)) {
          result.push({ objectName: o.name, name, params: def.params });
        }
      }
    }
    return c.json(result);
  });

  /** Invoke an action on an object. */
  app.post("/api/actions.run", async (c) => {
    const { name, args } = await c.req.json<{ name: string; args?: unknown[] }>();

    if (!name || !name.includes(".")) {
      throw new HTTPException(400, { message: "Expected name as objectName.actionName" });
    }

    const dotIdx = name.indexOf(".");
    const objectName = name.slice(0, dotIdx);
    const actionName = name.slice(dotIdx + 1);

    const obj = resolveObject(registry, objectName);

    if (!obj.actions.has(actionName)) {
      throw new HTTPException(404, { message: `Action not found: ${name}` });
    }

    try {
      const result = await pluginManager.invokeAction(obj.pluginId, obj.objectId, actionName, args ?? []);
      return c.json({ result: result ?? null });
    } catch (e) {
      throw new HTTPException(500, { message: (e as Error).message });
    }
  });

  // ── history ─────────────────────────────────────────────

  app.post("/api/history.get", async (c) => {
    const body = await c.req
      .json<{ filter?: string; from?: unknown; to?: unknown; limit?: unknown; resolution?: unknown }>()
      .catch(() => ({}) as Record<string, undefined>);
    if (!history) throw new HTTPException(404, { message: "History is disabled in settings" });
    if (body.filter?.includes("=")) {
      throw new HTTPException(400, { message: "History filters match property paths, not values" });
    }
    const now = Date.now();
    const to = body.to === undefined ? now : parseTime(body.to, now, "to");
    const from = body.from === undefined ? to - DURATION_UNITS.d : parseTime(body.from, now, "from");
    if (from > to) throw new HTTPException(400, { message: "from must not be after to" });
    const limit = body.limit ?? 10_000;
    if (typeof limit !== "number" || !Number.isInteger(limit) || limit < 1 || limit > 100_000) {
      throw new HTTPException(400, { message: "limit must be an integer from 1 to 100000" });
    }
    const resolution = body.resolution ?? "auto";
    if (resolution !== "raw" && resolution !== "5m" && resolution !== "1h" && resolution !== "auto") {
      throw new HTTPException(400, { message: "resolution must be raw, 5m, 1h or auto" });
    }
    return c.json(await history.query({ filter: body.filter || undefined, from, to, limit, resolution }));
  });

  // ── events (SSE) ────────────────────────────────────────

  app.post("/api/props.watch", async (c) => {
    const { filter } = await c.req.json<{ filter?: string }>().catch(() => ({}) as { filter?: string });

    const { readable, writable } = new TransformStream();
    const writer = writable.getWriter();
    const encoder = new TextEncoder();

    const write = (data: string) => writer.write(encoder.encode(data)).catch(() => {});

    const listener = (event: HomfyEvent) => {
      if (filter) {
        if (event.type === "object_changed") {
          // Match the object part of the filter, so `kitchen.on` still hears about `kitchen` itself.
          const objectFilter = filter.split(".")[0]!;
          const names = [event.objectName, ...(event.oldName ? [event.oldName] : [])];
          if (!names.some((name) => matchesFilter(name, objectFilter))) return;
        } else {
          const fullPath =
            event.type === "object_event"
              ? `${event.objectName}.${event.event}`
              : `${event.objectName}.${event.property}`;
          if (!matchesFilter(fullPath, filter)) return;
        }
      }
      write(`data: ${JSON.stringify(event)}\n\n`);
    };

    // Attach listener first to avoid missing events during snapshot
    eventBus.on(listener);

    // Send current values of matching properties as initial snapshot
    const allProps = listAllProps();
    const matchedProps = filter ? filterProps(allProps, filter) : allProps;
    const now = new Date().toISOString();
    for (const p of matchedProps) {
      const obj = registry.getObjectByName(p.objectName);
      const event: HomfyEvent = {
        type: "property_current",
        objectName: p.objectName,
        pluginId: obj?.pluginId ?? "",
        objectId: obj?.objectId ?? "",
        property: p.name,
        value: p.value as PropertyValue,
        timestamp: now,
      };
      write(`data: ${JSON.stringify(event)}\n\n`);
    }

    const stop = () => {
      eventBus.off(listener);
      clearInterval(keepalive);
      writer.close().catch(() => {});
    };

    // Send keepalive comment every 30s to detect dead connections. A stream opened with a session or
    // API token ends once that credential does (logout, password change, revoked token, removed user).
    const stillValid = c.get("stillValid");
    const keepalive = setInterval(() => {
      if (stillValid && !stillValid()) stop();
      else write(": keepalive\n\n");
    }, 30_000);

    // Clean up when the client disconnects
    c.req.raw.signal.addEventListener("abort", stop);

    return new Response(readable, {
      headers: {
        "Content-Type": "text/event-stream",
        "Cache-Control": "no-cache",
        Connection: "keep-alive",
      },
    });
  });

  const mcp = options.mcp ? createMcpEndpoint(app) : undefined;
  if (mcp) {
    // MCP only listens on loopback, so clients without an Origin are local. Browsers need a login.
    app.use("/mcp/*", (c, next) => {
      if (auth?.enabled() && !isLocalClient(c) && !auth.sessionUser(getCookie(c, SESSION_COOKIE))) {
        throw new HTTPException(401, { message: "Login required" });
      }
      return next();
    });
    app.route("/mcp", mcp.app);
  }

  if (existsSync(UI_DIR)) app.get("/*", serveStatic({ root: UI_DIR }));

  let serverInstance: ServerType | null = null;

  return {
    listen(host: string, port: number) {
      if (mcp && !LOOPBACK_HOSTS.includes(host)) {
        throw new Error(
          "MCP requires server.host to be 127.0.0.1, ::1, or localhost; remote authentication is not configured.",
        );
      }
      boundHost = host;
      return new Promise<AddressInfo>((resolve) => {
        serverInstance = serve(
          {
            fetch: app.fetch,
            hostname: host,
            port,
          },
          (info) => {
            console.log(`Homfy server listening on http://${host}:${info.port}`);
            resolve(info);
          },
        );
      });
    },
    async close() {
      await mcp?.close();
      return new Promise<void>((resolve, reject) => {
        if (!serverInstance) return resolve();
        // Force-close all active connections (keep-alive, SSE, etc.)
        // so server.close() resolves immediately instead of waiting for drain.
        (serverInstance as unknown as { closeAllConnections(): void }).closeAllConnections();
        serverInstance.close((err) => (err ? reject(err) : resolve()));
      });
    },
  };
};
