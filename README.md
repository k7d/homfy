# Homfy

Scriptable home automation server with a fully typed object scheme, and a desktop app for it.

| Directory       | Package     | What it is                                                                              |
| --------------- | ----------- | --------------------------------------------------------------------------------------- |
| `packages/core` | `homfy`     | Server, CLI, web UI and plugin API, published to npm. [README](packages/core/README.md) |
| `packages/app`  | `homfy-app` | Desktop app that bundles the core. [README](packages/app/README.md)                     |

## Development

Use Node.js 22.13 or newer. From this directory:

```sh
npm install
npm run build
npm test
npm run start:app
```

npm workspaces link the app to the local core, so the app always builds and ships with the core in this repository.

## Releases

The core and the app release in lockstep with one version number, so Desktop 0.1.10 ships core 0.1.10. One tag, `app-v<version>`, starts the Release app workflow, which builds the app as a GitHub release of this repository and then publishes the core to npm as `homfy` with npm trusted publishing. The app's updater follows the release GitHub marks as Latest, so only app versions become GitHub releases, and the core has no GitHub release of its own.
