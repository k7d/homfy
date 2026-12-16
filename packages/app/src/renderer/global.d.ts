// The bridge from preload.cts. These pages are plain scripts, so the types are declared here.

type Display = "menubar" | "dock" | "none";

interface ShellConfig {
  mode: "local" | "remote";
  remoteUrl: string;
  home: string;
  display: Display;
  openAtLogin: boolean;
  configured: boolean;
}

type ServerState =
  | { kind: "stopped" }
  | { kind: "starting" }
  | { kind: "running"; url: string; owned: boolean }
  | { kind: "failed"; error: string };

interface ShellState {
  config: ShellConfig;
  platform: string;
  version: string;
  /** What the main window is waiting for or why it can't show Homfy. */
  status: { title: string; message: string; busy: boolean };
}

interface Window {
  homfyShell: {
    getState(): Promise<ShellState>;
    discoverServers(): Promise<{ name: string; address: string }[]>;
    saveConfig(config: ShellConfig): Promise<{ error?: string }>;
    chooseHome(): Promise<string | undefined>;
    retry(): Promise<void>;
    openSettings(): Promise<void>;
    openLog(): Promise<void>;
    checkForUpdates(): Promise<void>;
    installCli(): Promise<void>;
    quit(): Promise<void>;
  };
}
