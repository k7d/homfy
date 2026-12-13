# Changelog

## [Unreleased]

### Added

- Opt-in MCP server at `/mcp` for discovering objects and plugins, reading and setting properties, and running actions over Streamable HTTP. Requires a loopback bind and validates Host and Origin headers.
- Record property changes to `history.db` in the home directory, on by default, with `history.exclude` and `history.include` filters and 14 days of raw retention. Requires Node.js 22.13 or newer.
- Read recorded history with `POST /api/history.get`, the `homfy history` CLI command, and the `get_history` MCP tool.
- Roll recorded numbers and booleans up into time-weighted 5-minute buckets, kept for 90 days, and hourly buckets, kept forever. History queries take a `resolution`, and `auto` picks the finest one that fits the range.
- `statistics` hint on property definitions. History buckets for `total` properties, such as energy meters, keep the increase and handle counter resets; `none` keeps only raw changes.
- Web UI at `/` for the local machine, with live values, property controls, actions, renaming and history charts.

### Fixed

- Reject HTTP API requests from non-localhost browser origins, and from non-localhost Host headers on loopback binds, so web pages can no longer control devices through `/api`.
- Upgrade HTTP server and test dependencies to patched versions and refresh the standalone dependency lockfile.

## [0.1.2] - 2026-03-23

## [0.1.1] - 2026-03-23

- Initial release
