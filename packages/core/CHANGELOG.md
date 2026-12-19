# Changelog

## [Unreleased]

## [0.1.11] - 2026-12-19

## [0.1.10] - 2026-12-19

### Breaking Changes

- `homfy update --json` prints one object, `{"updated": [...], "failed": [{"name", "error"}]}`, instead of a line per plugin, and exits with code 1 when any plugin fails to update.

### Added

- Opt-in MCP server at `/mcp` for discovering objects and plugins, reading and setting properties, and running actions over Streamable HTTP. Requires a loopback bind and validates Host and Origin headers.
- Record property changes to `history.db` in the home directory, on by default, with `history.exclude` and `history.include` filters and 14 days of raw retention. Requires Node.js 22.13 or newer.
- Read recorded history with `POST /api/history.get`, the `homfy history` CLI command, and the `get_history` MCP tool.
- Roll recorded numbers and booleans up into time-weighted 5-minute buckets, kept for 90 days, and hourly buckets, kept forever. History queries take a `resolution`, and `auto` picks the finest one that fits the range.
- `statistics` hint on property definitions. History buckets for `total` properties, such as energy meters, keep the increase and handle counter resets; `none` keeps only raw changes.
- Web UI at `/` with live values, property controls, actions, renaming and history charts.
- Users with `admin` and `member` roles, managed with `homfy user`. Once a user exists, the web UI and clients on other machines need a login session, so the UI can be used from other devices; local clients without a browser `Origin`, such as the CLI, keep full access. Members can't rename objects or change settings.
- API tokens for clients on other machines, managed with `homfy token`. The CLI sends one from `HOMFY_TOKEN` or `client.token` in settings.json.
- `homfy login` and `homfy logout` create and revoke an API token with a user's password, saving it with the server address under `client` in settings.json.
- `homfy install`, `uninstall` and `update` make a running server load, restart or unload the plugin right away, instead of on the next start.
- `homfy uninstall --purge` and `purge` on `POST /api/plugins.uninstall` also delete the plugin's config, cached devices and recorded history, which a plain uninstall keeps. It also cleans up after a plugin already uninstalled.
- `homfy plugins reload [name]` and `POST /api/plugins.reload` load plugins added to the plugins folder by hand and unload removed ones.
- `homfy install`, `uninstall` and `update` run on the server's machine through `POST /api/plugins.install`, `plugins.uninstall` and `plugins.update`, so they manage a Homfy on another machine with `--host`. They need an admin, refuse requests from browsers, and change the local plugins folder when no local server is running.
- `homfy serve` advertises itself over Bonjour (`_homfy._tcp`) when listening on the network with at least one user.
- `object_changed` events on the event bus and `props.watch` when an object is added, removed or renamed, or gets a new property, event or action. `homfy watch` prints them, and the web UI uses them to keep its object list current.
- Plugins can update an object's display name with `setDisplayName()` and let admins rename the device behind it with `onDisplayNameSet()`. Rename devices with `homfy object display-name`, `POST /api/objects.setDisplayName`, or by clicking a card's title in the web UI.

### Changed

- The CLI follows desktop server settings, including HTTPS and custom local server homes, and no longer sends the saved token to a different host or port.
- `homfy install` drops a `homfy-`, `homfy_` or `homfy` prefix from the default plugin name, so `homfy-hue` installs as `hue`. Pass `--name` to keep another name.

- Without users, the HTTP API rejects every client on another machine, not only browsers. Add a user to use Homfy from other machines.
- The core now shares its version with the desktop app and releases together with it, so this release jumps from 0.1.2 to the app's next version.
- Published from GitHub Actions with npm trusted publishing, with provenance linking each version to its source in `k7d/homfy`.

### Fixed

- The CLI parses its arguments correctly when run by Electron with `ELECTRON_RUN_AS_NODE`, as the Homfy app does.
- Reject HTTP API requests from non-localhost browser origins, and from non-localhost Host headers on loopback binds, so web pages can no longer control devices through `/api`.
- Upgrade HTTP server and test dependencies to patched versions and refresh the standalone dependency lockfile.
- The CLI reports its installed version and uses the matching desktop login when no explicit token is configured.

## [0.1.2] - 2026-03-23

## [0.1.1] - 2026-03-23

- Initial release
