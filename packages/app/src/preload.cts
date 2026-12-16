// Bridge for the app's own pages (settings and status). Homfy's web UI never gets it: it loads over
// http(s), and the main process also rejects calls from any page that isn't one of the app's files.

import { contextBridge, ipcRenderer } from "electron";

declare const globalThis: { location?: { protocol: string } };

if (globalThis.location?.protocol === "file:") {
  contextBridge.exposeInMainWorld("homfyShell", {
    getState: () => ipcRenderer.invoke("shell:get-state"),
    discoverServers: () => ipcRenderer.invoke("shell:discover-servers"),
    saveConfig: (config: unknown) => ipcRenderer.invoke("shell:save-config", config),
    chooseHome: () => ipcRenderer.invoke("shell:choose-home"),
    retry: () => ipcRenderer.invoke("shell:retry"),
    openSettings: () => ipcRenderer.invoke("shell:open-settings"),
    openLog: () => ipcRenderer.invoke("shell:open-log"),
    checkForUpdates: () => ipcRenderer.invoke("shell:check-updates"),
    installCli: () => ipcRenderer.invoke("shell:install-cli"),
    quit: () => ipcRenderer.invoke("shell:quit"),
  });
}
