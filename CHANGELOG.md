# Changelog

## [Unreleased]

### Added

- Opt-in MCP server at `/mcp` for discovering objects and plugins, reading and setting properties, and running actions over Streamable HTTP. Requires a loopback bind and validates Host and Origin headers.

### Fixed

- Reject HTTP API requests from non-localhost browser origins, and from non-localhost Host headers on loopback binds, so web pages can no longer control devices through `/api`.
- Upgrade HTTP server and test dependencies to patched versions and refresh the standalone dependency lockfile.

## [0.1.2] - 2026-03-23

## [0.1.1] - 2026-03-23

- Initial release
