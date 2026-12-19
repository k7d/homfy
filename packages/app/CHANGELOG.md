# Changelog

## [Unreleased]

## [0.1.11] - 2026-12-19

### Fixed

- The menu bar icon matches the other icons while an update waits. It used to follow Light or Dark mode, so it turned black on a menu bar showing white icons, such as over a dark wallpaper. The update dot stays orange.

## [0.1.10] - 2026-12-19

### Changed

- The app and its bundled core share one version number and release together.

## [0.1.9] - 2026-12-18

### Added

- Rename a Hue or Shelly device by clicking its card's title. The new name is written to the device, and names changed in the Hue or Shelly app show up right away.

### Fixed

- The window no longer shows outdated values after the Mac sleeps or the network changes. It reconnects when the live connection goes silent, when the window is shown again and when the network comes back, and picks up added, removed and renamed devices without a reload.

## [0.1.8] - 2026-12-18

### Changed

- Updates download in the background without asking. When one is ready, the menu bar icon's dot turns orange and the menu offers to restart and install it.

## [0.1.7] - 2026-12-18

### Changed

- Store desktop profiles, caches, downloads and logs under the Homfy home and share the active remote login with the CLI.

### Fixed

- The bundled CLI reports the desktop version. The installer explains that the command updates with the app.

## [0.1.6] - 2026-12-18

### Changed

- Share the remote server address with the CLI in `settings.json` and migrate desktop preferences from `shell.json` to the `app` section.

## [0.1.5] - 2026-12-16

### Changed

- The desktop app now uses Homfy’s logo in the Dock, menu bar and system tray.

## [0.1.4] - 2026-12-16

### Added

- First-run setup selects the first Homfy server found on your local network unless you’ve already made a choice.

## [0.1.3] - 2026-12-15

### Changed

- Updates come from GitHub releases of `k7d/homfy`, where the app now lives with Homfy core, instead of `k7d/homfy-app`.

## [0.1.2] - 2026-12-14

### Fixed

- Restart to Update now quits and installs the update while the Homfy window is open, instead of only hiding the window.

## [0.1.1] - 2026-12-14

### Added

- Install Command Line Tool, in the Homfy menu and Settings on macOS, links a `homfy` command into `/usr/local/bin` that runs the app's bundled CLI, asking for an administrator password when needed.

## [0.1.0] - 2026-12-14

### Added

- Desktop app that shows the Homfy web UI from a local server it runs or reuses, or from a Homfy on another computer, in the menu bar, the Dock, or neither, with open at login and confirmed updates from GitHub Releases.
