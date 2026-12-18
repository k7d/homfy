// Updates from GitHub Releases: downloads them in the background, then waits for the user to restart.

import { join } from "node:path";
import { app, dialog } from "electron";
import electronUpdater from "electron-updater";

const { autoUpdater } = electronUpdater;
const CHECK_INTERVAL = 6 * 60 * 60 * 1000;

export interface Updater {
  /** `manual` reports "up to date" and errors. Found updates show only in the menus. */
  check(manual: boolean): void;
  /** The downloaded version waiting for a restart. */
  readonly ready: string | undefined;
  install(): void;
}

export const createUpdater = (onStateChange: () => void): Updater => {
  // electron-updater uses the OS cache independently of Electron's userData.
  // Keep the built-in adapter and HTTP executor; only redirect this instance's downloads.
  Object.defineProperty(autoUpdater["app"], "baseCachePath", {
    value: join(app.getPath("userData"), "updates"),
    configurable: true,
  });
  let manual = false;
  let ready: string | undefined;
  autoUpdater.autoDownload = true;
  autoUpdater.autoInstallOnAppQuit = true;

  autoUpdater.on("update-not-available", () => {
    if (manual) void dialog.showMessageBox({ type: "info", message: `Homfy ${app.getVersion()} is up to date` });
  });

  autoUpdater.on("update-downloaded", (info) => {
    ready = info.version;
    onStateChange();
  });

  autoUpdater.on("error", (err) => {
    if (manual) void dialog.showMessageBox({ type: "error", message: "Couldn't update Homfy", detail: err.message });
  });

  const check = (isManual: boolean) => {
    // Unpackaged development builds have no release to compare against.
    if (!app.isPackaged) {
      if (isManual)
        void dialog.showMessageBox({ type: "info", message: "Updates are only checked in packaged builds" });
      return;
    }
    manual = isManual;
    void autoUpdater.checkForUpdates().catch(() => undefined);
  };

  setInterval(() => check(false), CHECK_INTERVAL).unref();

  return {
    check,
    get ready() {
      return ready;
    },
    install: () => autoUpdater.quitAndInstall(),
  };
};
