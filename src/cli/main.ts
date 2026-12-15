#!/usr/bin/env node

process.title = "homfy";

import { Command } from "commander";
import { join, resolve } from "node:path";
import { getHomfyDir, readSettings } from "../core/settings.js";
import { serve } from "../server/main.js";
import { setColorEnabled } from "./color.js";
import {
  get,
  history,
  login,
  logout,
  plugins,
  reloadPlugins,
  reloadPluginsAfterChange,
  rename,
  run,
  set,
  watch,
  type ClientOptions,
  type GetOptions,
  type HistoryOptions,
  type WatchOptions,
} from "./commands.js";
import { install, uninstall, update } from "./install.js";
import {
  readPassword,
  tokenCreate,
  tokenList,
  tokenRevoke,
  userAdd,
  userList,
  userPasswd,
  userRemove,
} from "./users.js";

const DEFAULT_HOST = "localhost";
const DEFAULT_PORT = 7331;

const program = new Command();

program
  .name("homfy")
  .description("An open source platform for managing home objects")
  .version("0.1.0")
  .option("-H, --home <dir>", "Home directory (plugins/, objects/, settings.json)")
  .option("--host <host>", "Server host")
  .option("--port <port>", "Server port", String)
  .option("--json", "Output as JSON")
  .option("--no-color", "Disable colored output");

// Disable colors early, before any command runs
program.hook("preAction", () => {
  const opts = program.opts();
  if (!opts.color) setColorEnabled(false);
});

const resolveHome = (): string => {
  const opts = program.opts();
  return opts.home ? resolve(opts.home) : getHomfyDir();
};

const resolveClientOpts = async (): Promise<ClientOptions> => {
  const opts = program.opts();
  const settings = await readSettings(resolveHome());
  return {
    host: opts.host ?? settings.client?.host ?? settings.server.host ?? DEFAULT_HOST,
    port: opts.port ? Number(opts.port) : (settings.client?.port ?? settings.server.port ?? DEFAULT_PORT),
    json: opts.json ?? false,
    token: process.env.HOMFY_TOKEN || settings.client?.token,
  };
};

program
  .command("serve")
  .description("Start the Homfy server")
  .action(async () => {
    await serve({ home: resolveHome() });
  });

program
  .command("get [filter]")
  .description("Get object properties and actions (optional filter)")
  .option("-a, --actions", "Show actions only")
  .option("-c, --config", "Show config properties only")
  .option("-s, --state", "Show state properties only")
  .action(async (filter: string | undefined, cmdOpts: { actions?: boolean; config?: boolean; state?: boolean }) => {
    const getOpts: GetOptions = {
      actions: cmdOpts.actions,
      config: cmdOpts.config,
      state: cmdOpts.state,
    };
    await get(await resolveClientOpts(), filter, getOpts);
  });

program
  .command("set <filter> <value>")
  .description("Set property value(s) matching a filter (supports wildcards and =value filter)")
  .action(async (filter: string, value: string) => {
    await set(await resolveClientOpts(), filter, value);
  });

program
  .command("run <action> [args...]")
  .description("Run an action (e.g. homfy run livingRoomLight.toggle)")
  .action(async (name: string, args: string[]) => {
    await run(await resolveClientOpts(), name, args);
  });

const pluginsCommand = program
  .command("plugins")
  .description("List loaded plugins and their status")
  .action(async () => {
    await plugins(await resolveClientOpts());
  });

pluginsCommand
  .command("reload [name]")
  .description("Load added plugins and unload removed ones; also restart <name> if given")
  .action(async (name?: string) => {
    await reloadPlugins(await resolveClientOpts(), name ? [name] : []);
  });

program
  .command("watch [filter]")
  .description("Watch property changes in real-time (optional filter, press Esc or Ctrl-C to stop)")
  .option("-t, --timestamp", "Show timestamps")
  .action(async (filter: string | undefined, cmdOpts: { timestamp?: boolean }) => {
    const watchOpts: WatchOptions = { timestamp: cmdOpts.timestamp };
    await watch(await resolveClientOpts(), filter, watchOpts);
  });

program
  .command("history [filter]")
  .description("Show recorded property changes (e.g. homfy history '*.power' --since 7d)")
  .option("-s, --since <time>", "Range start: duration ago (30m, 24h, 7d) or ISO time", "24h")
  .option("-u, --until <time>", "Range end: duration ago or ISO time (default: now)")
  .option("-l, --limit <n>", "Maximum points per series", (v) => Number(v))
  .option("-r, --resolution <res>", "raw, 5m, 1h, or auto (default: auto)")
  .action(async (filter: string | undefined, cmdOpts: HistoryOptions) => {
    await history(await resolveClientOpts(), filter, cmdOpts);
  });

const objectCmd = program.command("object").description("Object management commands");

objectCmd
  .command("rename <oldName> <newName>")
  .description("Rename an object (e.g. homfy object rename livingRoom kitchen)")
  .action(async (oldName: string, newName: string) => {
    await rename(await resolveClientOpts(), oldName, newName);
  });

const userCmd = program.command("user").description("Manage users who can log in to the web UI");

userCmd
  .command("add <name>")
  .description("Add a user; prompts for a password, or reads it from stdin")
  .option("-a, --admin", "Allow managing settings and renaming objects")
  .action(async (name: string, cmdOpts: { admin?: boolean }) => {
    await userAdd(resolveHome(), name, cmdOpts.admin ? "admin" : "member");
  });

userCmd
  .command("remove <name>")
  .description("Remove a user and end their sessions")
  .action((name: string) => userRemove(resolveHome(), name));

userCmd
  .command("passwd <name>")
  .description("Change a user's password and end their sessions")
  .action(async (name: string) => {
    await userPasswd(resolveHome(), name);
  });

userCmd
  .command("list")
  .description("List users")
  .action(() => userList(resolveHome(), program.opts().json ?? false));

program
  .command("login <user>")
  .description("Log in to a Homfy, usually on another machine (use --host and --port), and save an API token")
  .action(async (user: string) => {
    const opts = await resolveClientOpts();
    await login(opts, resolveHome(), user, await readPassword("Password: "));
  });

program
  .command("logout")
  .description("Revoke and forget the saved API token")
  .action(async () => {
    const settings = await readSettings(resolveHome());
    await logout(await resolveClientOpts(), resolveHome(), settings.client?.host);
  });

const tokenCmd = program.command("token").description("Manage API tokens for clients on other machines");

tokenCmd
  .command("create <user>")
  .description("Create a token that acts as the user; shown once")
  .option("-n, --name <name>", "What the token is for, such as the machine using it", "cli")
  .action((user: string, cmdOpts: { name: string }) => tokenCreate(resolveHome(), user, cmdOpts.name));

tokenCmd
  .command("list")
  .description("List tokens")
  .action(() => tokenList(resolveHome(), program.opts().json ?? false));

tokenCmd
  .command("revoke <id>")
  .description("Revoke a token")
  .action((id: string) => tokenRevoke(resolveHome(), id));

program
  .command("install <source>")
  .description("Install a plugin from npm or git")
  .option("-f, --force", "Overwrite existing plugin")
  .option("-n, --name <name>", "Override plugin directory name")
  .action(async (source: string, cmdOpts: { force?: boolean; name?: string }) => {
    const home = resolveHome();
    const pluginDir = join(home, "plugins");
    const opts = program.opts();
    const id = await install(pluginDir, source, {
      force: cmdOpts.force,
      name: cmdOpts.name,
      json: opts.json ?? false,
    });
    await reloadPluginsAfterChange(await resolveClientOpts(), [id]);
  });

program
  .command("uninstall <name>")
  .description("Remove an installed plugin")
  .action(async (name: string) => {
    const home = resolveHome();
    const pluginDir = join(home, "plugins");
    const opts = program.opts();
    await uninstall(pluginDir, name, { json: opts.json ?? false });
    await reloadPluginsAfterChange(await resolveClientOpts(), []);
  });

program
  .command("update [name]")
  .description("Update installed plugin(s) — updates all if no name given")
  .action(async (name?: string) => {
    const home = resolveHome();
    const pluginDir = join(home, "plugins");
    const opts = program.opts();
    const updated = await update(pluginDir, name, { json: opts.json ?? false });
    if (updated.length > 0) await reloadPluginsAfterChange(await resolveClientOpts(), updated);
  });

// Always parse as a Node script: under Electron (ELECTRON_RUN_AS_NODE, as the Homfy app runs it), Commander
// would otherwise treat the script path as a command.
program.parseAsync(process.argv, { from: "node" }).catch((err) => {
  if (program.opts().json) {
    console.log(JSON.stringify({ error: err.message }));
  } else {
    console.error(err.message);
  }
  process.exit(1);
});
