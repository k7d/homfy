// Updates from GitHub Releases, asking before downloading and again before restarting.

import { join } from "node:path";
import { app, dialog } from "electron";
import electronUpdater from "electron-updater";

const { autoUpdater } = electronUpdater;
const CHECK_INTERVAL = 6 * 60 * 60 * 1000;

export interface Updater {
  /** `manual` reports "up to date" and errors, which background checks keep quiet. */
  check(manual: boolean): void;
  /** Set when a downloaded update waits for a restart. */
  readonly ready: boolean;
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
  let ready = false;
  autoUpdater.autoDownload = false;
  autoUpdater.autoInstallOnAppQuit = true;

  autoUpdater.on("update-available", async (info) => {
    const notes = typeof info.releaseNotes === "string" ? info.releaseNotes.replace(/<[^>]+>/g, "") : "";
    const { response } = await dialog.showMessageBox({
      type: "info",
      message: `Homfy ${info.version} is available`,
      detail: `You have ${app.getVersion()}.${notes ? `\n\n${notes.trim().slice(0, 1500)}` : ""}`,
      buttons: ["Download", "Later"],
      defaultId: 0,
      cancelId: 1,
    });
    if (response === 0) void autoUpdater.downloadUpdate();
  });

  autoUpdater.on("update-not-available", () => {
    if (manual) void dialog.showMessageBox({ type: "info", message: `Homfy ${app.getVersion()} is up to date` });
  });

  autoUpdater.on("update-downloaded", async (info) => {
    ready = true;
    onStateChange();
    const { response } = await dialog.showMessageBox({
      type: "info",
      message: `Homfy ${info.version} is ready to install`,
      detail: "Restart now, or it installs the next time you quit Homfy.",
      buttons: ["Restart", "Later"],
      defaultId: 0,
      cancelId: 1,
    });
    if (response === 0) autoUpdater.quitAndInstall();
  });

  autoUpdater.on("error", (err) => {
    if (manual)
      void dialog.showMessageBox({ type: "error", message: "Couldn't check for updates", detail: err.message });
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
