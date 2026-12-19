// Homfy app shell: shows the Homfy web UI in a window, from a local server it runs or reuses, or from a
// Homfy on another computer. It lives in the menu bar, the Dock, or neither.

import {
  app,
  autoUpdater,
  BrowserWindow,
  dialog,
  ipcMain,
  Menu,
  nativeImage,
  shell,
  Tray,
  type IpcMainInvokeEvent,
} from "electron";
import { createRequire } from "node:module";
import { join } from "node:path";
import { installCommandLineTool } from "./command-line.js";
import { loadConfig, parseRemoteUrl, saveConfig, type ShellConfig } from "./config.js";
import { discoverServers } from "./discovery.js";
import { home, legacy, remoteSession, selectSession } from "./profile.js";
import { createLocalServer, type LocalServer } from "./server.js";
import { createUpdater, type Updater } from "./updater.js";

const STATIC_DIR = join(import.meta.dirname, "static");
const PRELOAD = join(import.meta.dirname, "preload.cjs");
const isMac = process.platform === "darwin";
// A waiting update turns the logo's dot orange. macOS colors the template icon from the wallpaper as well as the
// appearance, which Electron can't detect, so native code draws the dot over the icon instead.
const menuBar: { setMenuBarDot(visible: boolean): void } | undefined = isMac
  ? createRequire(import.meta.url)("../native/build/Release/menu_bar.node")
  : undefined;

let config: ShellConfig;
let server: LocalServer | undefined;
let updater: Updater;
let mainWindow: BrowserWindow | undefined;
let settingsWindow: BrowserWindow | undefined;
let tray: Tray | undefined;
let quitting = false;

// ── Where the UI comes from ─────────────────────────────────

/** The Homfy origin to show, or undefined while it isn't available. */
const homfyUrl = (): string | undefined => {
  if (config.mode === "remote") return config.remoteUrl || undefined;
  return server?.state.kind === "running" ? server.state.url : undefined;
};

const status = (): { title: string; message: string; busy: boolean } => {
  if (config.mode === "remote") {
    return config.remoteUrl
      ? { title: "Connecting…", message: config.remoteUrl, busy: true }
      : { title: "No server address", message: "Choose a Homfy to connect to in Settings.", busy: false };
  }
  const state = server?.state ?? { kind: "stopped" };
  if (state.kind === "failed") return { title: "Homfy couldn't start", message: state.error, busy: false };
  if (state.kind === "stopped") return { title: "Homfy is stopped", message: "", busy: false };
  return { title: "Starting Homfy…", message: "", busy: true };
};

/** What the main window shows: a Homfy origin, or the status page. Avoids reloading what is already shown. */
let shown: string | undefined;

const showStatusPage = () => {
  shown = "status";
  void mainWindow?.loadFile(join(STATIC_DIR, "status.html"));
};

/** Load Homfy's UI if it is available, otherwise the status page. */
const refreshMainWindow = () => {
  if (!mainWindow) return;
  const url = homfyUrl();
  if (!url) {
    showStatusPage();
    return;
  }
  updateTray();
  if (shown === url) return;
  shown = url;
  void mainWindow.loadURL(url).catch((err: Error & { code?: string }) => {
    // A newer load replaced this one; it reports its own result.
    if (err.code === "ERR_ABORTED" || shown !== url) return;
    console.error(`Couldn't load ${url}: ${err.message}`);
    // Server unreachable: say so, with a way to retry or change the address.
    shown = "status";
    void mainWindow?.loadFile(join(STATIC_DIR, "status.html"), { query: { error: `Couldn't reach ${url}` } });
  });
};

/** Start (or reuse) the local server for local mode; stop one this app started otherwise. */
const applyServerMode = async () => {
  if (config.mode === "local") {
    if (!server) {
      server = createLocalServer(config.home, app.getPath("logs"));
      server.onChange(() => {
        refreshMainWindow();
        updateTray();
      });
    }
    await server.start();
  } else if (server) {
    await server.stop();
    server = undefined;
  }
  refreshMainWindow();
};

// ── Windows ─────────────────────────────────────────────────

/** The main window stays on the Homfy origin and the app's own pages; everything else opens in the browser. */
const allowed = (url: string) => url.startsWith("file:") || (!!homfyUrl() && new URL(url).origin === homfyUrl());

const createMainWindow = () => {
  const win = new BrowserWindow({
    width: 1100,
    height: 760,
    minWidth: 360,
    minHeight: 400,
    title: "Homfy",
    show: false,
    webPreferences: {
      session: remoteSession,
      preload: PRELOAD,
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
    },
  });
  win.once("ready-to-show", () => win.show());

  win.webContents.on("will-navigate", (e, url) => {
    if (!allowed(url)) {
      e.preventDefault();
      void shell.openExternal(url);
    }
  });
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:/.test(url)) void shell.openExternal(url);
    return { action: "deny" };
  });

  // Closing hides the window: Homfy keeps running in the menu bar, Dock, or background.
  win.on("close", (e) => {
    if (!quitting) {
      e.preventDefault();
      win.hide();
    }
  });
  win.on("closed", () => {
    mainWindow = undefined;
    shown = undefined;
  });
  mainWindow = win;
  refreshMainWindow();
};

const showMainWindow = () => {
  if (!config.configured) {
    openSettings();
    return;
  }
  if (!mainWindow) createMainWindow();
  else mainWindow.show();
  mainWindow?.focus();
};

const openSettings = () => {
  if (settingsWindow) {
    settingsWindow.show();
    settingsWindow.focus();
    return;
  }
  settingsWindow = new BrowserWindow({
    width: 480,
    height: 640,
    resizable: false,
    minimizable: false,
    title: "Homfy Settings",
    show: false,
    webPreferences: { preload: PRELOAD, contextIsolation: true, sandbox: true, nodeIntegration: false },
  });
  settingsWindow.once("ready-to-show", () => settingsWindow?.show());
  settingsWindow.on("closed", () => {
    settingsWindow = undefined;
  });
  void settingsWindow.loadFile(join(STATIC_DIR, "settings.html"));
};

// ── Menu bar, Dock, or neither ──────────────────────────────

const trayIcon = () => {
  if (!isMac) return nativeImage.createFromPath(join(STATIC_DIR, "tray.png"));
  const icon = nativeImage.createFromPath(join(STATIC_DIR, "trayTemplate.png"));
  icon.setTemplateImage(true);
  return icon;
};

/** The menu item that checks for updates, or restarts into a downloaded one. */
const updateMenuItem = () =>
  updater?.ready
    ? { label: `Restart to Install Homfy ${updater.ready}`, click: () => updater.install() }
    : { label: "Check for Updates…", click: () => updater.check(true) };

function updateTray() {
  if (!tray) return;
  tray.setImage(trayIcon());
  menuBar?.setMenuBarDot(Boolean(updater?.ready));
  const state = server?.state;
  const statusLabel =
    config.mode === "remote"
      ? `Connected to ${config.remoteUrl}`
      : state?.kind === "running"
        ? state.owned
          ? "Homfy is running"
          : "Using Homfy already running here"
        : state?.kind === "failed"
          ? "Homfy couldn't start"
          : "Homfy is starting…";
  tray.setContextMenu(
    Menu.buildFromTemplate([
      { label: statusLabel, enabled: false },
      { type: "separator" },
      { label: "Open Homfy", click: showMainWindow },
      { label: "Settings…", click: openSettings },
      updateMenuItem(),
      { type: "separator" },
      { label: "Quit Homfy", click: () => app.quit() },
    ]),
  );
}

const applyDisplay = () => {
  if (config.display === "menubar") {
    if (!tray) {
      tray = new Tray(trayIcon());
      tray.setToolTip("Homfy");
    }
    updateTray();
  } else {
    tray?.destroy();
    tray = undefined;
  }
  if (isMac) {
    if (config.display === "dock") void app.dock?.show();
    else app.dock?.hide();
  } else {
    // Windows and Linux: taskbar entries come from windows.
    mainWindow?.setSkipTaskbar(config.display !== "dock");
  }
};

const applyAppMenu = () => {
  // Shown on macOS while Homfy is in the Dock; also provides copy and paste shortcuts in all modes.
  Menu.setApplicationMenu(
    Menu.buildFromTemplate([
      ...(isMac
        ? [
            {
              label: "Homfy",
              submenu: [
                { role: "about" as const },
                updateMenuItem(),
                { type: "separator" as const },
                { label: "Settings…", accelerator: "Cmd+,", click: openSettings },
                { label: "Install Command Line Tool…", click: () => void installCommandLineTool() },
                { type: "separator" as const },
                { role: "hide" as const },
                { role: "quit" as const },
              ],
            },
          ]
        : []),
      { role: "editMenu" as const },
      { role: "viewMenu" as const },
      { role: "windowMenu" as const },
    ]),
  );
};

// ── IPC from the app's own pages ────────────────────────────

/** Only the app's own pages may call the shell; Homfy's web UI and remote pages never can. */
const handle = (channel: string, fn: (...args: unknown[]) => unknown) =>
  ipcMain.handle(channel, (event: IpcMainInvokeEvent, ...args: unknown[]) => {
    if (!event.senderFrame?.url.startsWith("file:")) throw new Error("Not allowed");
    return fn(...args);
  });

const registerIpc = () => {
  handle("shell:get-state", () => ({
    config,
    platform: process.platform,
    version: app.getVersion(),
    status: status(),
  }));

  handle("shell:discover-servers", discoverServers);

  handle("shell:save-config", async (raw) => {
    const next = raw as ShellConfig;
    try {
      if (next.mode === "remote") next.remoteUrl = parseRemoteUrl(next.remoteUrl);
    } catch {
      return { error: "Enter an address such as homfy.lan:7331 or https://homfy.example.com" };
    }
    const connectionChanged =
      next.mode !== config.mode || (next.mode === "remote" && next.remoteUrl !== config.remoteUrl);
    const serverChanged = connectionChanged || next.home !== config.home;
    next.configured = true;
    try {
      saveConfig(home, next, connectionChanged);
      if (connectionChanged) {
        await selectSession(next.mode === "remote" ? next.remoteUrl : "");
        mainWindow?.destroy();
      }
    } catch (error) {
      return { error: `Could not save settings: ${(error as Error).message}` };
    }
    if (next.home !== config.home && server) {
      await server.stop();
      server = undefined;
    }
    config = next;
    app.setLoginItemSettings({ openAtLogin: config.openAtLogin });
    applyDisplay();
    settingsWindow?.close();
    showMainWindow();
    if (serverChanged || server?.state.kind !== "running") await applyServerMode();
    return {};
  });

  handle("shell:choose-home", async () => {
    const result = await dialog.showOpenDialog({ properties: ["openDirectory", "createDirectory"] });
    return result.canceled ? undefined : result.filePaths[0];
  });
  handle("shell:retry", () => {
    shown = undefined;
    return applyServerMode();
  });
  handle("shell:open-settings", () => openSettings());
  handle("shell:open-log", () => void shell.openPath(join(app.getPath("logs"), "server.log")));
  handle("shell:check-updates", () => updater.check(true));
  handle("shell:install-cli", installCommandLineTool);
  handle("shell:quit", () => app.quit());
};

// ── Lifecycle ───────────────────────────────────────────────

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  // Opening Homfy again (from Applications, Finder or Spotlight) shows its window.
  app.on("second-instance", showMainWindow);
  app.on("activate", showMainWindow);

  app.on("window-all-closed", () => {
    // Keep running: the window hides, and Homfy stays available from the menu bar, Dock or Applications.
  });

  // Installing an update closes all windows before before-quit, so let them close instead of hiding.
  autoUpdater.on("before-quit-for-update", () => {
    quitting = true;
  });

  let serverStopping = false;
  app.on("before-quit", (e) => {
    quitting = true;
    if (serverStopping) return;
    // Stop a server this app started, so history is flushed and plugins shut down cleanly.
    if (server?.state.kind === "running" && server.state.owned) {
      serverStopping = true;
      e.preventDefault();
      void server.stop().finally(() => app.quit());
    }
  });

  void app.whenReady().then(async () => {
    try {
      config = loadConfig(home, legacy);
      await selectSession(homfyUrl() ?? "");
    } catch (error) {
      dialog.showErrorBox("Could not load Homfy settings", (error as Error).message);
      app.quit();
      return;
    }
    updater = createUpdater(() => {
      updateTray();
      applyAppMenu();
    });
    registerIpc();
    applyAppMenu();
    applyDisplay();
    showMainWindow();
    if (config.configured) await applyServerMode();
    updater.check(false);
  });
}
