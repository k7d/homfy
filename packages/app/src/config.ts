// Shell settings, kept in Electron's user data folder. Homfy's own settings stay in its home directory.

import { app } from "electron";
import { existsSync, readFileSync, renameSync, writeFileSync } from "node:fs";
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

const configPath = () => join(app.getPath("userData"), "shell.json");

export const loadConfig = (): ShellConfig => {
  if (!existsSync(configPath())) return { ...DEFAULTS };
  try {
    return { ...DEFAULTS, ...(JSON.parse(readFileSync(configPath(), "utf-8")) as Partial<ShellConfig>) };
  } catch {
    return { ...DEFAULTS };
  }
};

export const saveConfig = (config: ShellConfig) => {
  writeFileSync(`${configPath()}.tmp`, `${JSON.stringify(config, null, 2)}\n`);
  renameSync(`${configPath()}.tmp`, configPath());
};

/** Normalise a remote address typed by the user, such as `homfy.lan:7331`, into an origin URL. */
export const parseRemoteUrl = (raw: string): string => {
  const trimmed = raw.trim();
  const url = new URL(/^https?:\/\//i.test(trimmed) ? trimmed : `http://${trimmed}`);
  if (url.protocol !== "http:" && url.protocol !== "https:") throw new Error("Use an http or https address");
  return url.origin;
};
