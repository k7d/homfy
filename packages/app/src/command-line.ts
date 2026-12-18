// Puts a `homfy` command on the PATH, like VS Code's "Install 'code' command": a link in /usr/local/bin to
// bin/homfy in the app bundle, which runs the bundled CLI. The link points into the app, so it survives updates.

import { app, dialog } from "electron";
import { execFile } from "node:child_process";
import { existsSync, lstatSync, mkdirSync, readlinkSync, rmSync, symlinkSync } from "node:fs";
import { dirname, join } from "node:path";
import { promisify } from "node:util";

const LINK = "/usr/local/bin/homfy";

const appleScriptString = (s: string) => `"${s.replace(/[\\"]/g, "\\$&")}"`;

/** What LINK is now: undefined when missing, the link target for a link, or LINK itself for a plain file. */
const currentLink = () => {
  try {
    return lstatSync(LINK).isSymbolicLink() ? readlinkSync(LINK) : LINK;
  } catch {
    return undefined;
  }
};

const link = async (script: string) => {
  try {
    mkdirSync(dirname(LINK), { recursive: true });
    rmSync(LINK, { force: true });
    symlinkSync(script, LINK);
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    if (code !== "EACCES" && code !== "EPERM") throw err;
    // /usr/local/bin belongs to root on a new Mac, so ask macOS for an administrator password.
    const command = `mkdir -p ${dirname(LINK)} && ln -sf " & quoted form of ${appleScriptString(script)} & " ${LINK}`;
    await promisify(execFile)("osascript", ["-e", `do shell script "${command}" with administrator privileges`]);
  }
};

export const installCommandLineTool = async () => {
  const script = join(process.resourcesPath, "bin", "homfy");
  if (!existsSync(script)) {
    await dialog.showMessageBox({ type: "error", message: "Only the packaged Homfy app can install the command." });
    return;
  }
  // macOS runs a downloaded app from a temporary copy until it is moved, so a link to it would break.
  if (script.includes("/AppTranslocation/")) {
    await dialog.showMessageBox({
      type: "warning",
      message: "Move Homfy to Applications first",
      detail: "Then open it from there and install the command again.",
    });
    return;
  }

  const detail = `${LINK} runs Homfy ${app.getVersion()} and updates with the app. Sign in to your remote server in Homfy to use the same session in Terminal.`;
  const existing = currentLink();
  if (existing === script) {
    await dialog.showMessageBox({ message: "The homfy command is already installed", detail });
    return;
  }
  if (existing) {
    const { response } = await dialog.showMessageBox({
      type: "question",
      message: `Replace the existing homfy command?`,
      detail:
        existing === LINK
          ? `${LINK} already exists.`
          : `${LINK} points to ${existing}, such as from npm install -g homfy.`,
      buttons: ["Replace", "Cancel"],
      defaultId: 0,
      cancelId: 1,
    });
    if (response !== 0) return;
  }

  try {
    await link(script);
  } catch (err) {
    // -128: the user cancelled the password prompt.
    if (String(err).includes("-128")) return;
    await dialog.showMessageBox({
      type: "error",
      message: "Couldn't install the homfy command",
      detail: (err as Error).message,
    });
    return;
  }
  await dialog.showMessageBox({
    message: "The homfy command is installed",
    detail,
  });
};
