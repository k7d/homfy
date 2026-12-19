#!/usr/bin/env node

process.title = "homfy";

import { createRequire } from "node:module";
import { Command } from "commander";
import { dirname, join, resolve } from "node:path";
import { getHomfyDir, readDesktopSession, readSettings } from "../core/settings.js";
import { serve } from "../server/main.js";
import { setColorEnabled } from "./color.js";
import {
  get,
  history,
  login,
  logout,
  ConnectionRefusedError,
  installPlugin,
  plugins,
  printInstalled,
  printUninstalled,
  printUpdated,
  reloadPlugins,
  rename,
  setDisplayName,
  run,
  set,
  uninstallPlugin,
  updatePlugins,
  watch,
  clientOrigin,
  type ClientOptions,
  type GetOptions,
  type HistoryOptions,
  type WatchOptions,
} from "./commands.js";
import { purgeHistoryFile } from "../history/purge.js";
import { install, uninstall, update } from "../plugins/install.js";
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
// Hosts that mean this machine, including the wildcard addresses `server.host` may bind to.
const LOCAL_HOSTS = ["localhost", "127.0.0.1", "::1", "0.0.0.0", "::"];
const DEFAULT_PORT = 7331;

const { version } = createRequire(import.meta.url)("../../package.json") as { version: string };
const program = new Command();

program
  .name("homfy")
  .description("An open source platform for managing home objects")
  .version(process.env.HOMFY_APP_VERSION || version)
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
  const { client, app } = settings;
  const server = !client?.host && app?.home ? (await readSettings(app.home)).server : settings.server;
  const host = client?.host ?? server.host ?? DEFAULT_HOST;
  const port = client?.port ?? server.port ?? DEFAULT_PORT;
  const sameServer = (!opts.host || opts.host === host) && (!opts.port || Number(opts.port) === port);
  const result: ClientOptions = {
    host: opts.host ?? host,
    port: opts.port ? Number(opts.port) : port,
    https: client?.https,
    json: opts.json ?? false,
    token: process.env.HOMFY_TOKEN || (sameServer ? client?.token : undefined),
  };
  if (!result.token && sameServer && client?.host)
    result.session = await readDesktopSession(resolveHome(), clientOrigin(result));
  return result;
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

objectCmd
  .command("display-name <name> <displayName>")
  .description('Rename the device behind an object (e.g. homfy object display-name kitchenLamp "Kitchen lamp")')
  .action(async (name: string, displayName: string) => {
    await setDisplayName(await resolveClientOpts(), name, displayName);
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
  .description("Revoke the saved API token or sign out of the shared desktop session")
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

/**
 * Run a plugin change on the server, which installs on its own machine. When a server on this machine is not
 * running, change this machine's plugins folder instead; the server picks the change up when it starts.
 */
const onServerOrLocally = async <T>(
  remote: (opts: ClientOptions) => Promise<T>,
  local: (pluginDir: string) => Promise<T>,
) => {
  const opts = await resolveClientOpts();
  try {
    return await remote(opts);
  } catch (err) {
    if (!(err instanceof ConnectionRefusedError) || !LOCAL_HOSTS.includes(opts.host)) throw err;
    return local(join(resolveHome(), "plugins"));
  }
};

program
  .command("install <source>")
  .description("Install a plugin from npm or git on the server's machine")
  .option("-f, --force", "Overwrite existing plugin")
  .option("-n, --name <name>", "Override plugin directory name")
  .action(async (source: string, cmdOpts: { force?: boolean; name?: string }) => {
    const installOpts = { force: cmdOpts.force, name: cmdOpts.name };
    const installed = await onServerOrLocally(
      (opts) => installPlugin(opts, source, installOpts),
      (dir) => install(dir, source, installOpts),
    );
    printInstalled(await resolveClientOpts(), installed);
  });

program
  .command("uninstall <name>")
  .description("Remove an installed plugin from the server's machine")
  .option("--purge", "Also delete the plugin's config, devices and recorded history")
  .action(async (name: string, cmdOpts: { purge?: boolean }) => {
    const uninstallOpts = { purge: cmdOpts.purge === true };
    await onServerOrLocally(
      (opts) => uninstallPlugin(opts, name, uninstallOpts),
      async (dir) => {
        await uninstall(dir, name, uninstallOpts);
        if (uninstallOpts.purge) purgeHistoryFile(join(dirname(dir), "history.db"), name);
      },
    );
    printUninstalled(await resolveClientOpts(), name, uninstallOpts.purge);
  });

program
  .command("update [name]")
  .description("Update installed plugin(s) on the server's machine — updates all if no name given")
  .action(async (name?: string) => {
    const result = await onServerOrLocally(
      (opts) => updatePlugins(opts, name),
      (dir) => update(dir, name),
    );
    printUpdated(await resolveClientOpts(), result);
    if (result.failed.length > 0) process.exitCode = 1;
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
