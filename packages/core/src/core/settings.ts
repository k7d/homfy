import { chmod, mkdir, readFile, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";

export interface HistorySettings {
  enabled: boolean;
  /** Days to keep raw property changes. */
  rawRetentionDays: number;
  /** Days to keep 5-minute buckets. Hourly buckets are kept forever. */
  fiveMinuteRetentionDays: number;
  /** Property filters to skip, e.g. "*.rssi". */
  exclude: string[];
  /** Property filters to record even when excluded by default or by `exclude`. */
  include: string[];
}

export interface ClientSettings {
  https?: boolean;
  host?: string;
  port?: number;
  /** API token from `homfy login` or `homfy token create`. */
  token?: string;
}

export interface Settings {
  server: { host: string; port: number };
  mcp: { enabled: boolean };
  history: HistorySettings;
  logLevel: string;
  /**
   * Used by the desktop app and CLI to reach a Homfy on another machine, written by `homfy login`. Kept apart from
   * `server`, which is where `homfy serve` listens.
   */
  client?: ClientSettings;
  /** Desktop preferences. A custom local server home can have its own bind address. */
  app?: { home?: string };
}

const DEFAULT_SETTINGS: Settings = {
  server: { host: "127.0.0.1", port: 7331 },
  mcp: { enabled: false },
  history: { enabled: true, rawRetentionDays: 14, fiveMinuteRetentionDays: 90, exclude: [], include: [] },
  logLevel: "info",
};

export const getHomfyDir = (): string => process.env.HOMFY_HOME ?? join(homedir(), ".homfy");

export const ensureDirs = async (baseDir: string): Promise<void> => {
  await mkdir(join(baseDir, "plugins"), { recursive: true });
  await mkdir(join(baseDir, "scripts"), { recursive: true });
  await mkdir(join(baseDir, "config"), { recursive: true });
};

const mergeSettings = (overrides: Record<string, unknown>): Settings => ({
  ...DEFAULT_SETTINGS,
  ...overrides,
  server: {
    ...DEFAULT_SETTINGS.server,
    ...(overrides.server as Record<string, unknown> | undefined),
  },
  mcp: {
    ...DEFAULT_SETTINGS.mcp,
    ...(overrides.mcp as Record<string, unknown> | undefined),
  },
  history: {
    ...DEFAULT_SETTINGS.history,
    ...(overrides.history as Record<string, unknown> | undefined),
  },
});

export const loadSettings = async (baseDir: string): Promise<Settings> => {
  const settingsPath = join(baseDir, "settings.json");
  try {
    const raw = await readFile(settingsPath, "utf-8");
    return mergeSettings(JSON.parse(raw));
  } catch {
    // Write defaults
    await writeFile(settingsPath, JSON.stringify(DEFAULT_SETTINGS, null, 2) + "\n");
    return { ...DEFAULT_SETTINGS };
  }
};

/** Replace the `client` section of settings.json, leaving the rest of the file as it is. */
export const writeClientSettings = async (baseDir: string, client: ClientSettings | undefined): Promise<void> => {
  const settingsPath = join(baseDir, "settings.json");
  const raw = await readFile(settingsPath, "utf-8").catch(() => "{}");
  const settings = JSON.parse(raw) as Record<string, unknown>;
  if (client) settings.client = client;
  else delete settings.client;
  await mkdir(baseDir, { recursive: true });
  // The file may now hold a token, so only its owner can read it.
  await writeFile(settingsPath, JSON.stringify(settings, null, 2) + "\n", { mode: 0o600 });
  await chmod(settingsPath, 0o600);
};

/** Read-only version — returns defaults if settings.json doesn't exist. */
export const readSettings = async (baseDir: string): Promise<Settings> => {
  const settingsPath = join(baseDir, "settings.json");
  try {
    const raw = await readFile(settingsPath, "utf-8");
    return mergeSettings(JSON.parse(raw));
  } catch {
    return { ...DEFAULT_SETTINGS };
  }
};
