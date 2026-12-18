import { app, session, type Cookie, type Session } from "electron";
import { mkdirSync } from "node:fs";
import { join, resolve } from "node:path";
import { resolveHome } from "./server.js";
import { migrateProfile, profilePath, saveSession } from "./storage.js";

// Set these before ready, when Chromium initializes the default session.
export const home = resolve(resolveHome(""));
const root = join(home, "app");
export const legacy = process.env.HOMFY_HOME ? root : app.getPath("userData");
mkdirSync(root, { recursive: true, mode: 0o700 });
app.setPath("userData", root);
app.setPath("sessionData", root);
const crashes = join(root, "crashes");
mkdirSync(crashes, { recursive: true, mode: 0o700 });
app.setPath("crashDumps", crashes);
app.setAppLogsPath(join(root, "logs"));

let detach: (() => void) | undefined;
export let remoteSession: Session | undefined;

export const selectSession = async (origin: string) => {
  detach?.();
  migrateProfile(root, legacy, legacy !== root ? origin : "");
  const path = profilePath(root, origin);
  if (origin) mkdirSync(path, { recursive: true, mode: 0o700 });
  remoteSession = origin ? session.fromPath(path) : undefined;
  const cookies = remoteSession?.cookies;
  if (!cookies) {
    saveSession(root, "");
    return;
  }
  const name = "homfy_session";
  const sync = async () => {
    const matches = await cookies.get({ url: origin, name });
    if (remoteSession?.cookies !== cookies) return;
    saveSession(
      root,
      origin,
      matches.find((cookie) => cookie.httpOnly && cookie.hostOnly && cookie.path === "/"),
    );
  };
  const changed = (_event: Electron.Event, cookie: Cookie) => {
    if (cookie.name === name) void sync().catch(() => console.error("Could not update the shared Homfy login"));
  };
  cookies.on("changed", changed);
  detach = () => cookies.off("changed", changed);
  await sync();
};
