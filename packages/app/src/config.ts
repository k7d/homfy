import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";

export type Display = "menubar" | "dock" | "none";

export interface ShellConfig {
  /** `local` runs (or reuses) a Homfy server on this machine; `remote` connects to `remoteUrl`. */
  mode: "local" | "remote";
  remoteUrl: string;
  /** Homfy home directory for the local server; empty means Homfy's default (~/.homfy or HOMFY_HOME). */
  home: string;
  display: Display;
  openAtLogin: boolean;
  /** False until the user has saved settings once, so the first launch shows them. */
  configured: boolean;
}

const DEFAULTS: ShellConfig = {
  mode: "local",
  remoteUrl: "",
  home: "",
  display: "menubar",
  openAtLogin: false,
  configured: false,
};

type AppSettings = Pick<ShellConfig, "home" | "display" | "openAtLogin" | "configured"> & {
  lastRemoteUrl?: string;
};

interface Settings {
  app?: AppSettings;
  client?: { host?: string; port?: number; https?: boolean; token?: string };
  server?: { port?: number };
}

// Never pass the shared settings (which may contain a CLI token) to a renderer.
const readSettings = (home: string): Settings => {
  const path = join(home, "settings.json");
  if (!existsSync(path)) return {};
  const settings: unknown = JSON.parse(readFileSync(path, "utf8"));
  if (!settings || typeof settings !== "object" || Array.isArray(settings)) throw new Error("Invalid settings.json");
  return settings;
};

const clientUrl = ({ client, server }: Settings) => {
  if (!client?.host) return "";
  const host = client.host.includes(":") ? `[${client.host}]` : client.host;
  return new URL(`${client.https ? "https" : "http"}://${host}:${client.port ?? server?.port ?? 7331}`).origin;
};

export const loadConfig = (home: string, userData: string): ShellConfig => {
  const settings = readSettings(home);
  const remoteUrl = clientUrl(settings);
  const legacy = join(userData, "shell.json");
  if (!settings.app && existsSync(legacy)) {
    const config: ShellConfig = { ...DEFAULTS, ...JSON.parse(readFileSync(legacy, "utf8")) };
    // An existing CLI connection takes precedence over the old desktop address.
    if (remoteUrl) Object.assign(config, { mode: "remote", remoteUrl, configured: true });
    saveConfig(home, config, config.mode === "remote" && !remoteUrl);
    return config;
  }
  const prefs = settings.app;
  return {
    mode: remoteUrl ? "remote" : "local",
    remoteUrl: remoteUrl || prefs?.lastRemoteUrl || "",
    home: prefs?.home ?? "",
    display: prefs?.display ?? DEFAULTS.display,
    openAtLogin: prefs?.openAtLogin ?? false,
    configured: Boolean(remoteUrl || prefs?.configured),
  };
};

export const saveConfig = (home: string, config: ShellConfig, changeServer: boolean) => {
  // Re-read on save: the CLI may have logged in since the app started.
  const settings = readSettings(home);
  settings.app = {
    home: config.home,
    display: config.display,
    openAtLogin: config.openAtLogin,
    configured: config.configured,
    lastRemoteUrl: config.mode === "local" ? config.remoteUrl || undefined : undefined,
  };
  if (changeServer) {
    if (config.mode === "local") delete settings.client;
    else {
      const url = new URL(parseRemoteUrl(config.remoteUrl));
      const https = url.protocol === "https:";
      // Never forward the previous server's token to a new address.
      if (clientUrl(settings) !== url.origin)
        settings.client = {
          host: url.hostname.startsWith("[") ? url.hostname.slice(1, -1) : url.hostname,
          port: Number(url.port || (https ? 443 : 80)),
          https: https || undefined,
        };
    }
  }
  mkdirSync(home, { recursive: true });
  const path = join(home, "settings.json");
  const tmp = `${path}.${process.pid}.tmp`;
  writeFileSync(tmp, JSON.stringify(settings, null, 2) + "\n", { mode: 0o600, flag: "wx" });
  renameSync(tmp, path);
};

/** Normalise a remote address typed by the user, such as `homfy.lan:7331`, into an origin URL. */
export const parseRemoteUrl = (raw: string): string => {
  const trimmed = raw.trim();
  const url = new URL(/^https?:\/\//i.test(trimmed) ? trimmed : `http://${trimmed}`);
  if (url.protocol !== "http:" && url.protocol !== "https:") throw new Error("Use an http or https address");
  return url.origin;
};
