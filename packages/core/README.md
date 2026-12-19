# 🔺 Homfy

Homfy is scriptable home automation server with auto-generated, fully typed home object scheme, plugin system, and CLI.

## Install

```bash
npm install -g homfy
```

## Quick Start

```bash
# Start the server
homfy serve

# List all properties
homfy get

# Set a property value
homfy set livingRoom.on true

# Run an action
homfy run livingRoom.toggle

# See additional options
homfy -h
```

## Key concepts

- **Plugins** register **objects** (lights, sensors, switches, etc.)
- Objects have **properties** (boolean, integer, float, string, color), **events**, and **actions**
- **Scripts** define automations with type-safe triggers and conditions
- **Schemas** are auto-generated TypeScript types for your objects
- Plugins run in isolated Worker threads for stability and security

## Writing a Plugin

Plugins are TypeScript files placed in `~/.homfy/plugins/`. Each plugin exports a default function that receives a `PluginAPI`:

```typescript
import type { PluginAPI } from "homfy";

export default function (plugin: PluginAPI) {
  const light = plugin.registerObject("livingRoom", { name: "Living Room Light" });

  light.defineProperty("on", { type: "boolean", writable: true, value: false });
  light.defineProperty("brightness", { type: "integer", writable: true, value: 100 });

  light.onSet("on", async (value) => {
    plugin.log.info(`Light → ${value ? "ON" : "OFF"}`);
    light.set("on", value);
  });

  light.defineAction("toggle", () => {
    const current = light.get?.("on") ?? false;
    light.set("on", !current);
    return { on: !current };
  });

  plugin.on("stop", () => {
    plugin.log.info("Plugin stopped");
  });
}
```

The `name` given to `registerObject` is the object's display name. Call `light.setDisplayName(name)` when the device reports a new name. Register `light.onDisplayNameSet(async (name) => { ... })` to let admins rename the device from Homfy: write the name to the device and throw if that fails. Homfy then shows the new name.

Install plugins from npm or git with `homfy install <source>`, and remove them with `homfy uninstall <name>`. Uninstalling keeps the plugin's config, devices and recorded history, so a reinstall picks them up again; `--purge` deletes them too, and also works after a plain uninstall. The plugin is named after its package or repository without a `homfy-`, `homfy_` or `homfy` prefix, so `homfy-hue` becomes `hue`; `--name` picks another name. These commands run on the server's machine, so with `--host` they manage a Homfy on another machine; that needs an admin, and browsers can't use them. Without a running local server, they change the local plugins folder. A running server loads, restarts or unloads the plugin right away, and reloads a plugin when its entry file changes. After adding or removing plugin files by hand, run `homfy plugins reload`.

## Writing a script

Scripts use auto-generated schemas for type-safe automations:

```typescript
import { log, trigger } from "homfy";
import $ from "../schema/index.js";

// Toggle the living room light every day at 8:00 AM
trigger({
  when: () => $.clock.time.is({ hour: 8, minute: 0, second: 0 }),
  then: async () => {
    const result = await $.livingRoomLight.toggle();
    log.info(`Morning toggle: ${JSON.stringify(result)}`);
  },
});

// Flash the light when the kitchen light turns on
trigger({
  when: () => $.kitchenLight.on.eq(true),
  then: async () => {
    await $.livingRoomLight.flash(2);
  },
});
```

## Homfy home directory structure

```
~/.homfy/
├── settings.json       # Server settings (port, host, MCP, history)
├── history.db          # Recorded property history (SQLite)
├── users.json          # Users who can log in (password and API token hashes)
├── sessions.json       # Login sessions
├── plugins/            # Plugin files (.ts)
├── scripts/            # Automation scripts (.ts)
└── schema/             # Auto-generated TypeScript schemas
```

## Tech Stack

- **Runtime:** Node.js ≥ 22.13, ESM, strict TypeScript
- **HTTP:** [Hono](https://hono.dev)
- **Web UI:** [React](https://react.dev) and [uPlot](https://github.com/leeoniya/uPlot), built with [Vite](https://vite.dev) and shipped prebuilt
- **CLI:** [Commander](https://github.com/tj/commander.js)
- **Plugin loader:** [jiti](https://github.com/unjs/jiti) (TypeScript without a build step)
- Intentionally minimal dependencies

## Web UI

`homfy serve` also serves a web UI at `http://localhost:7331`. It lists objects by plugin with live values, controls for writable properties, action buttons, renaming, and history charts for numbers and booleans.

Without users, Homfy only works on the machine running it: the API rejects every client on another machine, browser or not. To use it from a phone or another computer, add users and bind Homfy to your network.

To work on the UI with hot reload, run `homfy serve` and then `npm run dev:ui` in `homfy/`. It proxies the API to port 7331, or to `HOMFY_PORT`.

## Users

Add an admin first, then other users. The commands prompt for a password, or read it from stdin:

```sh
homfy user add alice --admin
homfy user add bob
homfy user list
homfy user passwd bob
homfy user remove bob
```

Once a user exists, the web UI asks for a login, and every client except local ones needs a session. Members can view everything, control devices, and run actions. Admins can also rename objects and change `config.*` settings. Clients on the same machine that send no browser `Origin`, such as the CLI, scripts, and local MCP clients, keep full access without logging in.

To reach the UI from other devices, set `server.host` to `0.0.0.0` (or the machine's address) in `settings.json` and restart. Sessions last 30 days in an HttpOnly cookie. Changing a password or removing a user ends their sessions, including open live-update streams within 30 seconds. Homfy serves plain HTTP, so passwords cross your network unencrypted: for anything beyond a trusted home network, put Homfy behind a reverse proxy with HTTPS, or use a VPN such as Tailscale.

### API tokens

The CLI on another machine authenticates with an API token, which acts as its user, with their role. The easiest way to get one is to log in from that machine:

```sh
homfy login bob --host homfy.lan --port 7331   # prompts for bob's password
homfy get kitchenLight                          # later commands reuse the saved login
homfy logout                                    # revokes the token on the server
```

`homfy login` saves the server address and token under `client` in that machine's `settings.json`, readable only by your account. `client` is separate from `server`, which is where `homfy serve` listens.

You can also create tokens on the machine running Homfy, for scripts or other tools. They are shown only once:

```sh
homfy token create bob --name backup-script
homfy token list
homfy token revoke <id>
```

Set such a token as `HOMFY_TOKEN`, or as `client.token` in `settings.json`. Other HTTP clients send the token as `Authorization: Bearer <token>`. Homfy stores only a hash of each token. Revoking a token or removing its user takes effect on the next request, and ends open live-update streams within 30 seconds.

## HTTP API

All endpoints are `POST` with JSON bodies, RPC-style:

| Endpoint                 | Description                                                             |
| ------------------------ | ----------------------------------------------------------------------- |
| `health-check`           | Server status and uptime                                                |
| `plugins.list`           | List loaded plugins                                                     |
| `plugins.reload`         | Load added plugins, unload removed ones (admin)                         |
| `plugins.install`        | Install a plugin from npm or git (admin)                                |
| `plugins.uninstall`      | Remove an installed plugin, with its data when `purge` is true (admin)  |
| `plugins.update`         | Update one installed plugin, or all (admin)                             |
| `objects.list`           | List all objects with properties                                        |
| `objects.get`            | Get a single object                                                     |
| `objects.rename`         | Rename an object                                                        |
| `objects.setDisplayName` | Rename the device behind an object, when its plugin supports it (admin) |
| `props.get`              | Get a property value                                                    |
| `props.set`              | Set a writable property                                                 |
| `props.watch`            | SSE stream for property changes                                         |
| `actions.list`           | List available actions                                                  |
| `actions.run`            | Invoke an action                                                        |
| `history.get`            | Recorded property changes                                               |
| `auth.me`                | Whether login is required, and who is logged in                         |
| `auth.login`             | Log in and set the session cookie                                       |
| `auth.token`             | Trade a name and password for an API token                              |
| `auth.logout`            | End the current session, or revoke the API token used                   |

All paths are prefixed with `/api/` (e.g. `POST /api/objects.list`).

Requests carrying a non-localhost `Origin` header are rejected with `403`, so web pages cannot control devices through the API. Once users exist, pages Homfy serves itself are also accepted, from any address, and need a login session; see [Users](#users). When `server.host` is a loopback address, requests with a non-localhost `Host` header are also rejected, which blocks DNS-rebinding attacks. Clients outside a browser, such as the CLI, send no `Origin` and are unaffected.

## MCP

Homfy core includes a Model Context Protocol server for AI clients. It uses Streamable HTTP on the same port as the HTTP API; no separate process or plugin is needed.

MCP is disabled by default because its tools can control physical devices. Merge these settings into `~/.homfy/settings.json` (or your custom home directory), then restart `homfy serve`:

```json
{
  "server": { "host": "127.0.0.1", "port": 7331 },
  "mcp": { "enabled": true }
}
```

Configure a Streamable HTTP MCP client on the same machine to connect to `http://127.0.0.1:7331/mcp`. Clients using either the 2025-era initialization handshake or the 2026-era discovery protocol are supported. Stdio and the older standalone SSE transport are not provided.

| Tool             | Purpose                                                      |
| ---------------- | ------------------------------------------------------------ |
| `list_plugins`   | List loaded plugins and their status                         |
| `list_objects`   | Discover objects, optionally by plugin                       |
| `get_object`     | Inspect one object by its exact name                         |
| `get_properties` | Read state and configuration properties, optionally filtered |
| `set_properties` | Set all writable properties matching a filter                |
| `get_history`    | Read recorded property changes over a time range             |
| `list_actions`   | Discover actions and positional parameter names              |
| `run_action`     | Invoke an action with positional arguments                   |

The tools use the same handlers and validation as the HTTP API. Property filters support paths, `*` wildcards, and value matches such as `*.on=true`. Inspect matches before a write: bulk writes are not atomic, and a successful property write means it was dispatched to the plugin, not that the device has confirmed its new state. Read back to confirm. Action calls return the plugin's result. Errors are returned as MCP tool errors.

When MCP is enabled, `server.host` must be `127.0.0.1`, `::1`, or `localhost`, and both `/mcp` and `/api` reject non-localhost Host and Origin headers. These checks keep web pages out; they are not authentication. Any local process that can reach the endpoint can use all its tools. Only connect trusted clients, and do not expose it through a public proxy. Remote authentication and per-tool permissions are not implemented.

## History

Homfy records property changes to `history.db`, a SQLite file in the home directory, for charts and dashboards. Recording is on by default. Blob properties, the built-in clock, and `config.*` properties are skipped.

Older history becomes coarser automatically. Every 5 minutes, numbers and booleans are rolled up into buckets that keep a time-weighted mean, min, and max. A value counts for as long as it held, so a burst of changes doesn't skew the mean. For booleans, the mean is the fraction of time the property was true. Strings and colors keep only their raw changes.

Counters that only grow, such as energy meters, should declare `statistics: "total"` in their property definition. Their buckets keep the increase within each bucket instead of a mean. A drop of more than 10% counts as a counter reset, a smaller dip counts as meter jitter, and readings on either side of a disconnect are compared directly. Properties declared with `statistics: "none"` keep only raw changes.

```typescript
meter.defineProperty("energy", { type: "float", writable: false, statistics: "total" });
```

| Tier      | Kept for (default) |
| --------- | ------------------ |
| Raw       | 14 days            |
| 5 minutes | 90 days            |
| Hourly    | Forever            |

Tune it in `settings.json`. Filters use the same syntax as the CLI, matched against `objectName.property`:

```json
{
  "history": {
    "enabled": true,
    "rawRetentionDays": 14,
    "fiveMinuteRetentionDays": 90,
    "exclude": ["*.rssi"],
    "include": ["kitchenLight.config.host"]
  }
}
```

`include` overrides both `exclude` and the default exclusions, except for blobs, which are never recorded. Series are keyed by plugin, object ID, and property, so renaming an object keeps its history. The file is plain SQLite, so tools such as `sqlite3` or DuckDB can open it for analysis.

Read history with the CLI, for example `homfy history '*.power' --since 7d`, or with `POST /api/history.get`:

```json
{ "filter": "*.power", "from": "7d", "to": "2026-12-13T12:00:00Z", "limit": 10000, "resolution": "auto" }
```

`from` and `to` take an ISO time, epoch milliseconds, or a duration back from now (`30m`, `24h`, `7d`, `2w`). They default to the last 24 hours. `resolution` is `raw`, `5m`, `1h`, or `auto` (the default), which picks the finest tier that still holds the whole range within `limit` points per series. Each series reports its `resolution`:

- Raw series list `[time, value]` points, oldest first, and a value holds until the next point. The first point may come before `from`: it is the value at the start of the range.
- Bucketed series list `[bucket start, mean, min, max]`, or `[bucket start, increase]` when their `statistics` is `total`. A bucket appears once it has closed, so the newest 5 minutes, or the newest hour, are only in raw data.

When a series has more than `limit` points in range, only the latest are returned and `truncated` is `true`.

## License

[MIT](./LICENSE)
