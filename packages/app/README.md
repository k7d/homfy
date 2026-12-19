# Homfy app

Desktop app for [Homfy](../homfy). It shows the Homfy web UI in a window, either from a Homfy server it runs on this computer or from a Homfy on another computer. macOS is supported first; the code already handles the Windows and Linux equivalents.

## Features

- **Local server:** runs the bundled `homfy` server with Electron's own Node, so no separate Node install is needed. If a Homfy already answers on the configured port, such as one started with `homfy serve`, the app uses it and leaves it running on quit. A server the app started stops cleanly when the app quits. Its output goes to `server.log` in the app's log folder.
- **Remote server:** first-run setup uses Bonjour to find Homfy servers on your local network and selects the first one unless you’ve already made a choice. Check that you recognize the server and its address, then click Save and sign in. The session persists across restarts. If your network blocks multicast or you use an HTTPS proxy, enter the address manually.
- **Display:** menu bar (with the Dock icon hidden), Dock, or neither. With neither, open Homfy again from Applications to show its window. Closing the window keeps Homfy running; quit from the menu bar, the app menu, or Settings.
- **Command line tool (macOS):** Install Command Line Tool, in the Homfy menu or at the bottom of Settings, links `/usr/local/bin/homfy` to a script in the app that runs the bundled CLI with Electron's Node. The link points into the app, so updates keep it current. Commands that install plugins still need npm.
- **Open at login**, and updates from GitHub Releases that download in the background. A downloaded update turns the menu bar icon's dot orange, and the menu's Restart to Install item installs it; otherwise it installs when Homfy quits.

The app and CLI share `~/.homfy/settings.json` (or `$HOMFY_HOME/settings.json`). Desktop preferences live under `app`. A remote server uses `client.host`, `client.port` and, for HTTPS, `client.https`. Sign in once in the desktop app. The CLI uses that session for the same scheme, host and port, even when the app is closed, until logout or expiry. `HOMFY_TOKEN` and an explicit `homfy login` take precedence. Switching servers clears the saved CLI token.

Electron profiles, caches, update downloads and logs are under `~/.homfy/app/`. The owner-only `app/session.json` contains the active remote login. Treat it and `settings.json` as secrets. Without an explicit API token, `homfy logout` revokes the shared desktop session.

On first launch the app imports its previous browser profile and old `shell.json` preferences, keeping an existing CLI server address. Restart the app to pick up server changes made by the CLI.

To make a server discoverable on a trusted home network, add a user with `homfy user add <name> --admin`, set `server.host` to the machine's LAN address or `0.0.0.0` in its `settings.json`, and restart the server. The default `127.0.0.1` stays private. Discovered connections use plain HTTP.

## Development

From the repository root:

```sh
npm install
npm run build
npm run start:app
```

## Releases

The app and the core release together with one version. Run `npm run release:patch -- homfy` in the root repository. It bumps both packages and pushes a matching tag, such as `app-v0.1.10`, to this repository. The Release app workflow checks that both versions match the tag, builds, signs and notarizes the app on a GitHub macOS runner, and uploads it to a draft release. Then it publishes the core to npm. Publish the draft to make the update available. The workflow needs these repository secrets: `CSC_LINK`, `CSC_KEY_PASSWORD`, `APPLE_API_KEY` (the contents of the `.p8` file), `APPLE_API_KEY_ID` and `APPLE_API_ISSUER`.

To build locally, `npm run dist` builds a DMG and a zip for Apple silicon and Intel in `release/`. `npm run release` also publishes them, with the `latest-mac.yml` update manifest, to a GitHub release of `k7d/homfy` tagged `app-v<version>`; set `GH_TOKEN`. Versions 0.1.0 to 0.1.2 check `k7d/homfy-app` for updates instead.

Signing and notarization need a Developer ID Application certificate, plus these environment variables for electron-builder:

- `CSC_LINK` and `CSC_KEY_PASSWORD`: the certificate as a base64 `.p12` and its password.
- `APPLE_API_KEY`, `APPLE_API_KEY_ID` and `APPLE_API_ISSUER`: an App Store Connect API key for notarization.

macOS only installs updates for signed, notarized builds.
